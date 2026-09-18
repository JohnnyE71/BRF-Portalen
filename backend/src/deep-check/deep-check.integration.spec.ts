import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { DeepCheckCurrentStateService } from './current-state.service';
import { DeepCheckService } from './deep-check.service';
import { BrfBolagsverketCompareService } from '../bolagsverket/compare/brf-bolagsverket-compare.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { BoardContactService } from '../external-sources/board-contact.service';
import { BrfWebsiteProvider } from '../document-discovery/providers/brf-website.provider';
import { SvenskBrfDocumentProvider } from '../document-discovery/providers/svenskbrf-document.provider';
import { BolagsverketDocumentSourceService } from '../bolagsverket/documents/bolagsverket-document-source.service';
import { BjurforsMunicipalityDiscoveryService } from '../broker-discovery/bjurfors-municipality-discovery.service';
import { LundinMunicipalityDiscoveryService } from '../broker-discovery/lundin-municipality-discovery.service';
import { BrokerSourceSettingsService } from '../broker-discovery/broker-source-settings.service';
import { SearchDiscoveryPipelineService } from '../search-discovery/search-discovery-pipeline.service';

/**
 * BRF-100: integrationstester för Deep Check mot dev-databasen.
 *
 * FIXTURE-ISOLATION (BRF-092): varje test skapar sina EGNA BRF-rader med
 * unika organisationsnummer och städar bort dem i `afterAll`. Ingen delad
 * fil-nivå-fixtur används, och inget test förlitar sig på ordningen i ett
 * `findMany()`-resultat.
 *
 * STÄDNING (BRF-068): id-listorna filtreras på `undefined` INNAN `deleteMany`,
 * så att ett enda misslyckat testfall aldrig kan blockera städningen av alla
 * andra rader.
 *
 * De externa tjänsterna är fejkade - syftet är att verifiera ORKESTRERINGEN
 * (stegordning, felisolering, förändringsdetektering, 0 skrivningar), inte att
 * anropa Bolagsverket eller SCB på riktigt.
 */

const TEST_MARKER = 'BRF-100-deepcheck-test';

function uniqueOrgNumber(seed: number): string {
  // Luhn-giltigt 10-siffrigt nummer, unikt per seed. `7699`-prefixet är valt
  // för att ligga utanför det intervall verkliga BRF-organisationsnummer i
  // portalen använder (7164xx/7572xx/7696xx), så testrader aldrig kan krocka
  // med skarp data.
  const base = `7699${String(10000 + seed)}`;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  return `${base.slice(0, 9)}${check}`;
}

describe('BRF-100 Deep Check (integration mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: DeepCheckService;
  const createdBrfIds: (string | undefined)[] = [];
  const createdRunIds: (string | undefined)[] = [];

  // Mockarna hålls som fristående jest.fn()-referenser i stället för att nås
  // via objektet - annars flaggar @typescript-eslint/unbound-method varje
  // åtkomst, och referenserna blir dessutom lättare att verifiera direkt.
  const compareMock = jest.fn();
  const getLatestCheckMock = jest.fn();
  const checkOrganisationMock = jest.fn();
  const documentRunMock = jest.fn();
  const boardRunMock = jest.fn();
  const runDiscoveryScopedMock = jest.fn();

  // BRF-105: Deep Check hämtar nu aktivt en saknad/för gammal snapshot via
  // refresh() innan den jämför. Båda vägarna fejkas här.
  const refreshMock = jest.fn();
  const fakeBolagsverket = {
    compare: compareMock,
    refresh: refreshMock,
  } as unknown as BrfBolagsverketCompareService;
  const fakeScb = {
    getLatestCheck: getLatestCheckMock,
    checkOrganisation: checkOrganisationMock,
  } as unknown as ScbDiscrepancyService;
  const fakeDocumentDiscovery = {
    getLatestRunForBrf: documentRunMock,
    runDiscoveryScoped: runDiscoveryScopedMock,
  } as unknown as DocumentDiscoveryService;
  // BRF-101: webbplatssteget kör denna provider direkt. Den fejkas här -
  // integrationstestet verifierar ORKESTRERINGEN, inte en riktig crawl.
  const fakeWebsiteProvider = {
    method: 'BRF_WEBSITE',
    discover: jest.fn().mockResolvedValue([]),
  } as unknown as BrfWebsiteProvider;
  const fakeBoardContact = {
    getLatestRunForBrf: boardRunMock,
  } as unknown as BoardContactService;
  // BRF-102: mäklarsteget kör kommunbaserad Bjurfors-discovery. Den fejkas
  // här av samma skäl som övriga externa tjänster - testet verifierar
  // ORKESTRERINGEN, och sviten får aldrig göra riktiga anrop mot bjurfors.se.
  const brokerDiscoverMock = jest.fn();
  const fakeBrokerDiscovery = {
    discover: brokerDiscoverMock,
  } as unknown as BjurforsMunicipalityDiscoveryService;
  // BRF-105: webbplats- och dokumentstegen orkestrerar den befintliga
  // sökpipelinen. Den fejkas här av samma skäl som övriga externa tjänster -
  // sviten får aldrig göra riktiga sökanrop.
  const websiteStageMock = jest.fn().mockResolvedValue([]);
  const documentStageMock = jest.fn().mockResolvedValue([]);
  const fakeSearchPipeline = {
    runWebsiteAndLocalCrawlStage: websiteStageMock,
    runExternalDocumentSearchStage: documentStageMock,
  } as unknown as SearchDiscoveryPipelineService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PrismaService,
        DeepCheckCurrentStateService,
        DeepCheckService,
        { provide: BrfBolagsverketCompareService, useValue: fakeBolagsverket },
        { provide: ScbDiscrepancyService, useValue: fakeScb },
        { provide: DocumentDiscoveryService, useValue: fakeDocumentDiscovery },
        { provide: BoardContactService, useValue: fakeBoardContact },
        { provide: BrfWebsiteProvider, useValue: fakeWebsiteProvider },
        {
          // BRF-110: Bolagsverkets dokumentkälla - avstängd i testmiljön, exakt
          // som i produktion tills capability är verifierad. Enskilda tester
          // byter ut den för att simulera FOUND/UNAUTHORIZED.
          provide: BolagsverketDocumentSourceService,
          useValue: {
            isEnabled: () => false,
            listAnnualReports: (organisationNumber: string) =>
              Promise.resolve({
                status: 'NOT_CONFIGURED',
                organisationNumber,
                documents: [],
                skippedEntries: 0,
                actualRequests: 0,
                httpStatus: null,
                durationMs: 0,
                note: 'avstängd i test',
                notFoundSemantics: 'NOT_FOUND_AT_SOURCE',
              }),
          },
        },
        {
          // BRF-109: SvenskBRF ingår nu i källkedjan. Fejken gör aldrig ett
          // nätverksanrop - testerna ska mäta orkestreringen, inte källan.
          provide: SvenskBrfDocumentProvider,
          useValue: {
            method: 'SVENSKBRF',
            discover: () => Promise.resolve([]),
          },
        },
        {
          provide: BjurforsMunicipalityDiscoveryService,
          useValue: fakeBrokerDiscovery,
        },
        {
          provide: LundinMunicipalityDiscoveryService,
          useValue: {
            discover: jest.fn(() =>
              Promise.reject(new Error('Lundin ska inte anropas i detta test')),
            ),
          },
        },
        {
          // BRF-115: bara Bjurfors aktiverad i orkestreringstesterna - Lundin
          // testas separat. Ingen riktig inställningsläsning här.
          provide: BrokerSourceSettingsService,
          useValue: {
            list: jest.fn(() =>
              Promise.resolve([
                {
                  id: 'BJURFORS',
                  name: 'Bjurfors',
                  enabled: true,
                  municipalityDiscoveryEnabled: true,
                },
              ]),
            ),
            get: jest.fn(() =>
              Promise.resolve({
                id: 'BJURFORS',
                name: 'Bjurfors',
                enabled: true,
                municipalityDiscoveryEnabled: true,
                documentDiscoveryEnabled: true,
                telecomEnabled: true,
              }),
            ),
          },
        },
        {
          provide: SearchDiscoveryPipelineService,
          useValue: fakeSearchPipeline,
        },
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    service = moduleRef.get(DeepCheckService);
  });

  beforeEach(() => {
    jest.resetAllMocks();
    const comparisonResult = {
      brfId: 'x',
      brfName: 'x',
      localOrganisationNumber: null,
      queriedOrganisationNumber: '0000000000',
      identityConflict: false,
      // BRF-105: en jämförelse räknas bara som utförd när det FINNS en
      // fjärruppgift att jämföra mot - därav remoteFetchedAt.
      remoteFetchedAt: new Date(),
      fields: [
        { field: 'name', localValue: 'A', remoteValue: 'A', status: 'SAME' },
        {
          field: 'street',
          localValue: 'A',
          remoteValue: 'B',
          status: 'DIFFERENT',
        },
      ],
    };
    compareMock.mockResolvedValue(comparisonResult);
    refreshMock.mockResolvedValue(comparisonResult);
    // Färsk lagrad SCB-kontroll -> Deep Check ska ÅTERANVÄNDA den och aldrig
    // anropa checkOrganisation() (som skriver en provenance-rad).
    getLatestCheckMock.mockResolvedValue({
      reasonCode: 'PRESENT_IN_SCB',
      reason: 'Finns i SCB',
      detail: '',
      organisationNumber: '0000000000',
      municipalityCode: '1402',
      checkedAt: new Date(),
      scbResult: null,
    });
    documentRunMock.mockResolvedValue(null);
    runDiscoveryScopedMock.mockResolvedValue({
      id: 'fake-run',
      status: 'COMPLETED',
    });
    boardRunMock.mockResolvedValue(null);
    // Ett tomt men fullständigt mäklarresultat: kommunen indexerades, inga
    // annonser kunde knytas till föreningen. Inga externa anrop görs.
    brokerDiscoverMock.mockResolvedValue({
      broker: 'BJURFORS',
      municipalityCode: '1402',
      municipalityName: 'Partille',
      status: 'SUCCESS',
      inventoryReused: true,
      inventoryRetrievedAt: new Date(),
      inventoryListingCount: 0,
      checkedUrls: [],
      registerBrfCount: 1,
      relevantListingCount: 0,
      analyzed: [],
      requests: {
        municipalityDiscovery: 0,
        listingFetch: 0,
        documentValidation: 0,
      },
      budget: null,
      candidatesWritten: 0,
      warnings: [],
      reason: null,
    });
  });

  afterAll(async () => {
    const runIds = createdRunIds.filter((id): id is string => id !== undefined);
    if (runIds.length > 0) {
      await prisma.brfDeepCheckRun.deleteMany({
        where: { id: { in: runIds } },
      });
    }
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);
    if (brfIds.length > 0) {
      await prisma.brfDeepCheckRun.deleteMany({
        where: { brfId: { in: brfIds } },
      });
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    await prisma.$disconnect();
  });

  async function createTestBrf(
    seed: number,
    name: string,
    municipality = 'Partille',
  ): Promise<{ id: string; organisationNumber: string }> {
    const organisationNumber = uniqueOrgNumber(seed);
    let brf: { id: string };
    try {
      brf = await prisma.brf.create({
        data: {
          name: `${name} (${TEST_MARKER})`,
          organisationNumber,
          municipality,
        },
        select: { id: true },
      });
    } catch (err) {
      throw new Error(
        `Kunde inte skapa test-BRF (${organisationNumber}): ${(err as { code?: string }).code ?? String(err)}`,
      );
    }
    createdBrfIds.push(brf.id);
    return { id: brf.id, organisationNumber };
  }

  /** Kör en start och vänta tills bakgrundskörningen faktiskt är klar. */
  async function runToCompletion(params: { brfId?: string; raw?: string }) {
    const { runId } = await service.start(params);
    createdRunIds.push(runId);
    for (let i = 0; i < 60; i++) {
      const run = await prisma.brfDeepCheckRun.findUnique({
        where: { id: runId },
        select: { status: true },
      });
      if (
        run &&
        ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(run.status)
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    return prisma.brfDeepCheckRun.findUniqueOrThrow({ where: { id: runId } });
  }

  /**
   * BRF-062A-regeln: en assertion mot en DELAD, levande utvecklingsdatabas får
   * ALDRIG bygga på globala radräkningar - dev-backenden är ansluten till samma
   * databas och andra sprintars testrader kommer och går. Snapshoten scopas
   * därför till EXAKT den BRF testet självt äger, vilket är fullt deterministiskt.
   */
  async function brfScopedSnapshot(brfId: string) {
    const [
      documents,
      documentCandidates,
      externalSourceCandidates,
      boardMembers,
      contacts,
      agreements,
      fieldEvidence,
    ] = await Promise.all([
      prisma.document.count({ where: { brfId } }),
      prisma.documentCandidate.count({ where: { brfId } }),
      prisma.externalSourceCandidate.count({ where: { brfId } }),
      prisma.boardMember.count({ where: { brfId } }),
      prisma.brfContact.count({ where: { brfId } }),
      prisma.agreement.count({ where: { brfId } }),
      prisma.brfFieldEvidence.count({ where: { brfId } }),
    ]);
    return {
      documents,
      documentCandidates,
      externalSourceCandidates,
      boardMembers,
      contacts,
      agreements,
      fieldEvidence,
    };
  }

  // -------------------------------------------------------------------------
  // DEL 42 — Scenario A: känd BRF via organisationsnummer
  // -------------------------------------------------------------------------

  it('Scenario A: känd BRF via organisationsnummer kör alla tolv steg', async () => {
    const brf = await createTestBrf(1, 'Scenario A');
    const run = await runToCompletion({ raw: brf.organisationNumber });

    expect(run.status).toBe('COMPLETED');
    expect(run.brfId).toBe(brf.id);
    expect(run.currentStep).toBe(12);
    expect(run.totalSteps).toBe(12);

    const history = run.stepHistory as unknown as { step: string }[];
    expect(history).toHaveLength(12);
    expect(history[0].step).toBe('IDENTITY');
    expect(history[11].step).toBe('COMPARISON');
  });

  // -------------------------------------------------------------------------
  // DEL 43 — Scenario B: känd BRF via namn
  // -------------------------------------------------------------------------

  it('Scenario B: unikt namn löses och körningen startar', async () => {
    const brf = await createTestBrf(2, 'Scenario B Unik Förening');
    const resolution = await service.resolveTarget(
      `Scenario B Unik Förening (${TEST_MARKER})`,
    );
    expect(resolution.resolution).toBe('RESOLVED_EXISTING_BRF');
    expect(resolution.brfId).toBe(brf.id);
    expect(resolution.externalCallsAllowed).toBe(true);
  });

  it('Scenario B: tvetydigt namn kräver val och startar INGEN körning', async () => {
    await createTestBrf(3, 'Scenario B Tvetydig Alfa');
    await createTestBrf(4, 'Scenario B Tvetydig Beta');

    const resolution = await service.resolveTarget('Scenario B Tvetydig');
    expect(resolution.resolution).toBe('AMBIGUOUS_REQUIRES_SELECTION');
    expect(resolution.externalCallsAllowed).toBe(false);
    expect(resolution.candidates.length).toBeGreaterThanOrEqual(2);

    // Ett försök att ändå starta måste avvisas - inga externa anrop får ske.
    await expect(
      service.start({ raw: 'Scenario B Tvetydig' }),
    ).rejects.toThrow();
  });

  // -------------------------------------------------------------------------
  // DEL 44 — Scenario C: okänd BRF via organisationsnummer
  // -------------------------------------------------------------------------

  it('Scenario C: okänt men giltigt org.nr skapar ALDRIG en Brf-rad', async () => {
    const unknownOrgNumber = uniqueOrgNumber(9987);
    const resolution = await service.resolveTarget(unknownOrgNumber);
    expect(resolution.resolution).toBe('RESOLVED_UNKNOWN_ORGANISATION');
    expect(resolution.brfId).toBeNull();
    expect(resolution.message).toBe('BRF finns inte i portalen.');

    const run = await runToCompletion({ raw: unknownOrgNumber });
    expect(run.brfId).toBeNull();
    expect(run.inputOrganisationNumber).toBe(unknownOrgNumber);

    // Identiteten är entydig, så körningen genomförs - men utan registerrad
    // kan de BRF-beroende stegen inte köras och markeras SKIPPED.
    const history = run.stepHistory as unknown as {
      step: string;
      outcome: string;
    }[];
    const bolagsverket = history.find((h) => h.step === 'BOLAGSVERKET');
    expect(bolagsverket?.outcome).toBe('SKIPPED');

    // Scopad kontroll i stället för en global räkning: ingen Brf med DETTA
    // organisationsnummer får ha skapats.
    expect(
      await prisma.brf.count({
        where: { organisationNumber: unknownOrgNumber },
      }),
    ).toBe(0);
  });

  it('ogiltigt organisationsnummer avvisas utan att någon körning skapas', async () => {
    const runsBefore = await prisma.brfDeepCheckRun.count();
    await expect(service.start({ raw: '123456-7890' })).rejects.toThrow();
    expect(await prisma.brfDeepCheckRun.count()).toBe(runsBefore);
  });

  // -------------------------------------------------------------------------
  // DEL 41/50 — idempotens och inga permanenta skrivningar
  // -------------------------------------------------------------------------

  it('DEL 50: en körning ändrar ingen permanent produktdata', async () => {
    const brf = await createTestBrf(5, 'Scenario Integritet');
    const before = await brfScopedSnapshot(brf.id);
    await runToCompletion({ brfId: brf.id });
    const after = await brfScopedSnapshot(brf.id);
    expect(after).toEqual(before);
    // En nyskapad BRF ska efter en Deep Check fortfarande ha noll av allt -
    // kontrollen upptäcker och jämför, den skapar aldrig data.
    expect(after).toEqual({
      documents: 0,
      documentCandidates: 0,
      externalSourceCandidates: 0,
      boardMembers: 0,
      contacts: 0,
      agreements: 0,
      fieldEvidence: 0,
    });
  });

  it('DEL 41: två körningar i rad ger inga nya fynd och inga dubbletter', async () => {
    const brf = await createTestBrf(6, 'Scenario Idempotens');
    const first = await runToCompletion({ brfId: brf.id });
    const before = await brfScopedSnapshot(brf.id);
    const second = await runToCompletion({ brfId: brf.id });
    const after = await brfScopedSnapshot(brf.id);

    expect(after).toEqual(before);
    const firstSummary = first.summary as unknown as { totalChanges: number };
    const secondSummary = second.summary as unknown as { totalChanges: number };

    // BRF-106: Bolagsverket-fält räknas numera. Testfixturen har ett
    // DIFFERENT-fält, så en körning ger legitimt 1 förändring - poängen med
    // idempotenstestet är att den ANDRA körningen inte ska hitta något
    // ytterligare, inte att en jämförelse aldrig får ge utslag.
    expect(secondSummary.totalChanges).toBe(firstSummary.totalChanges);
    // Ingen dubbelräkning: samma avvikelse ska ge samma siffra, inte växa.
    expect(secondSummary.totalChanges).toBeLessThanOrEqual(1);
  });

  it('DEL 41: SCB-steget återanvänder en färsk lagrad kontroll i stället för att slå upp på nytt', async () => {
    const brf = await createTestBrf(7, 'Scenario SCB-återanvändning');
    await runToCompletion({ brfId: brf.id });
    expect(getLatestCheckMock).toHaveBeenCalled();
    // checkOrganisation() skriver en provenance-rad och får därför inte anropas
    // när en färsk kontroll redan finns.
    expect(checkOrganisationMock).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // DEL 40 — felisolering
  // -------------------------------------------------------------------------

  it('DEL 40: ett fel i Bolagsverket-steget stoppar inte övriga steg', async () => {
    const brf = await createTestBrf(8, 'Scenario Felisolering');
    compareMock.mockRejectedValue(
      new Error('Bolagsverket är inte konfigurerat'),
    );
    refreshMock.mockRejectedValue(
      new Error('Bolagsverket är inte konfigurerat'),
    );

    const run = await runToCompletion({ brfId: brf.id });
    const history = run.stepHistory as unknown as {
      step: string;
      outcome: string;
    }[];

    expect(history).toHaveLength(12);
    expect(history.find((h) => h.step === 'BOLAGSVERKET')?.outcome).toBe(
      'FAILED',
    );
    // Efterföljande steg kördes ändå.
    expect(history.find((h) => h.step === 'COMPARISON')?.outcome).toBe(
      'SUCCESS',
    );
    // Hela körningen är PARTIAL, aldrig FAILED.
    expect(run.status).toBe('PARTIAL');
    expect((run.errors as unknown as string[]).length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // DEL 4 — CURRENT_STATE
  // -------------------------------------------------------------------------

  it('DEL 4: nuläget läses in och innehåller föregående kontroll efter en körning', async () => {
    const brf = await createTestBrf(9, 'Scenario Nuläge');
    await runToCompletion({ brfId: brf.id });

    const currentState = await new DeepCheckCurrentStateService(prisma).capture(
      brf.id,
    );
    expect(currentState).not.toBeNull();
    expect(currentState?.brfId).toBe(brf.id);
    expect(currentState?.organisationNumber).toBe(brf.organisationNumber);
    // Efter en slutförd körning ska nästa nuläge känna till den.
    expect(currentState?.previousDeepCheckAt).not.toBeNull();
  });

  it('DEL 4: nuläget för en okänd BRF är null, inte ett kastat fel', async () => {
    const state = await new DeepCheckCurrentStateService(prisma).capture(
      'finns-inte-alls',
    );
    expect(state).toBeNull();
  });

  // -------------------------------------------------------------------------
  // DEL 37/38 — senaste kontroll per BRF
  // -------------------------------------------------------------------------

  it('DEL 37/38: senaste slutförda kontroll kan hämtas per BRF', async () => {
    const brf = await createTestBrf(10, 'Scenario Senaste');
    expect(await service.getLatestCompletedForBrf(brf.id)).toBeNull();

    await runToCompletion({ brfId: brf.id });
    const latest = await service.getLatestCompletedForBrf(brf.id);
    expect(latest).not.toBeNull();
    expect(latest?.completedAt).not.toBeNull();
    expect(latest?.summary).not.toBeNull();
  });
});
