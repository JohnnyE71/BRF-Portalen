import 'dotenv/config';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { ScbPopulationDiscoveryService } from './scb-population-discovery.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { BolagsverketCandidateVerificationService } from './verification/bolagsverket-candidate-verification.service';
import {
  PopulationFetchResult,
  PopulationRecordInput,
  emptyPopulationFetchQuality,
} from './providers/population-provider.interface';
import type { ScbBusinessRegistryPopulationProvider } from '../scb-business-registry/population/scb-business-registry-population.provider';
import type { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';
import { BrfPopulationSource } from '../../generated/prisma/client';

/**
 * BRF-052 DEL 17: den kombinerade SCB+SvenskBrf-discoveryn (A-Q).
 * Helt mockad vid BÅDA källgränserna (aldrig ett riktigt certifikat/
 * nätverksanrop) - men mot en RIKTIG PrismaService (dev-databasen), samma
 * etablerade mönster som scb-population-discovery.integration.spec.ts.
 */

function emptyRecord(
  overrides: Partial<PopulationRecordInput>,
): PopulationRecordInput {
  return {
    organisationNumber: null,
    name: 'Brf Kombinerad Test',
    organisationForm: 'Bostadsrättsföreningar',
    municipality: null,
    municipalityCode: null,
    county: null,
    address: null,
    postalCode: null,
    city: null,
    registrationDate: null,
    sourceStatus: 'Är verksam',
    sourceRecordIdentity: null,
    ...overrides,
  };
}

function resultOf(
  records: PopulationRecordInput[],
  overrides: Partial<PopulationFetchResult> = {},
): PopulationFetchResult {
  const quality = emptyPopulationFetchQuality();
  quality.catalogEntriesFound = records.length;
  quality.catalogPagesFetched = 1;
  quality.detailPagesAttempted = records.length;
  quality.detailPagesSucceeded = records.length;
  return {
    records,
    datasetVersion: null,
    quality,
    errorSamples: [],
    cancelled: false,
    ...overrides,
  };
}

function randomOrgNumber(): string {
  const base = String(
    6_900_000_000 + Math.floor(Math.random() * 90_000_000),
  ).padStart(10, '0');
  return luhnFix(base);
}

function luhnFix(nineDigitsPlusAny: string): string {
  const digits = nineDigitsPlusAny.slice(0, 9).split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    let d = digits[i];
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  return digits.join('') + String(check);
}

class FakeScbProvider {
  private nextCount: { count: number; tooLarge: boolean } | null = null;
  private nextFetch: PopulationFetchResult | null = null;
  fetchCalls = 0;
  countCalls = 0;

  setNextCount(count: number) {
    this.nextCount = { count, tooLarge: count > 2000 };
  }
  setNextFetch(result: PopulationFetchResult) {
    this.nextFetch = result;
  }
  countMunicipality(): Promise<{ count: number; tooLarge: boolean }> {
    this.countCalls += 1;
    if (!this.nextCount)
      throw new Error('FakeScbProvider: inget count-facit konfigurerat.');
    return Promise.resolve(this.nextCount);
  }
  fetchMunicipality(): Promise<PopulationFetchResult> {
    this.fetchCalls += 1;
    if (!this.nextFetch)
      throw new Error('FakeScbProvider: inget fetch-facit konfigurerat.');
    return Promise.resolve(this.nextFetch);
  }
}

/** Mirrorar FakeScbProvider men implementerar bara den enda metoden den kombinerade discoveryn faktiskt anropar på SvenskBrf-providern. */
class FakeSvenskBrfProvider {
  private nextFetch: PopulationFetchResult | { throw: Error } | null = null;
  fetchCalls = 0;

  setNextFetch(result: PopulationFetchResult) {
    this.nextFetch = result;
  }
  setNextFailure(err: Error) {
    this.nextFetch = { throw: err };
  }
  fetchMunicipality(): Promise<PopulationFetchResult> {
    this.fetchCalls += 1;
    if (!this.nextFetch)
      throw new Error('FakeSvenskBrfProvider: inget fetch-facit konfigurerat.');
    if ('throw' in this.nextFetch) return Promise.reject(this.nextFetch.throw);
    return Promise.resolve(this.nextFetch);
  }
}

async function waitForCombinedTerminalStatus(
  service: ScbPopulationDiscoveryService,
  id: string,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await service.getCombinedRun(id);
    if (run.status !== 'PENDING' && run.status !== 'RUNNING') return run;
    if (Date.now() > deadline) {
      throw new Error(
        `Kombinerad run ${id} nådde inget slutstatus inom ${timeoutMs}ms (senast: ${run.status}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('BRF-052: kombinerad SCB+SvenskBrf discovery (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let municipalityCode: string;
  let municipalityName: string;
  const createdRunIds: string[] = [];
  const createdCandidateIds: string[] = [];
  const createdMunicipalityIds: string[] = [];
  const createdAuthorizationIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-6);
    municipalityCode = `97${suffix.slice(0, 2)}`;
    municipalityName = `Testkommun-Combined-${suffix}`;
    const municipality = await prisma.municipality.create({
      data: {
        code: municipalityCode,
        name: municipalityName,
        normalizedName: municipalityName,
        active: true,
        fetchedAt: new Date(),
      },
    });
    createdMunicipalityIds.push(municipality.id);
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.brfCandidateEvidence.deleteMany({
        where: { candidateId: { in: createdCandidateIds } },
      });
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    if (createdRunIds.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    if (createdAuthorizationIds.length > 0) {
      await prisma.discoveryScopeAuthorization.deleteMany({
        where: { id: { in: createdAuthorizationIds } },
      });
    }
    if (createdMunicipalityIds.length > 0) {
      await prisma.municipality.deleteMany({
        where: { id: { in: createdMunicipalityIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  function buildService(
    scb: FakeScbProvider | null,
    svenskBrf: FakeSvenskBrfProvider,
  ) {
    const candidateService = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
    const verificationService = new BolagsverketCandidateVerificationService(
      null,
      null,
    );
    return new ScbPopulationDiscoveryService(
      prisma,
      scb as unknown as ScbBusinessRegistryPopulationProvider | null,
      candidateService,
      verificationService,
      scopeAuthorization,
      svenskBrf as unknown as SvenskBrfPopulationProvider,
    );
  }

  async function activate() {
    const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
    const authorization = await scopeAuthorization.activate(
      BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      municipalityName,
    );
    createdAuthorizationIds.push(authorization.id);
  }

  it('A/D: SCB är primär källa - en SCB-only-post skapar en kandidat med scbObservedAt satt, svenskBrfObservedAt null', async () => {
    await activate();
    const orgA = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Brf Endast SCB', organisationNumber: orgA }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(resultOf([])); // SvenskBrf hittar ingenting alls denna gång

    const service = buildService(scb, svenskBrf);
    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.source).toBe('SCB_AND_SVENSKBRF');

    const candidate = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgA },
    });
    expect(candidate).not.toBeNull();
    createdCandidateIds.push(candidate!.id);
    expect(candidate!.scbObservedAt).not.toBeNull();
    expect(candidate!.svenskBrfObservedAt).toBeNull();
  });

  it('B/C/E/H: SvenskBrf kompletterar - samma org.nr från BÅDA källorna ger EN kandidat med BÅDA tidsstämplarna satta (aldrig två rader)', async () => {
    await activate();
    const orgShared = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Brf Bada Kallor', organisationNumber: orgShared }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Bada Kallor (SvenskBrf-namn)',
          organisationNumber: orgShared,
        }),
      ]),
    );

    const service = buildService(scb, svenskBrf);
    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');

    const candidates = await prisma.brfCandidate.findMany({
      where: { organisationNumber: orgShared },
    });
    expect(candidates).toHaveLength(1); // C: aldrig två kandidater för samma org.nr
    createdCandidateIds.push(candidates[0].id);
    expect(candidates[0].scbObservedAt).not.toBeNull(); // H: proveniens korrekt
    expect(candidates[0].svenskBrfObservedAt).not.toBeNull();
  });

  it('E: en SvenskBrf-only-post (SCB missade den) skapar ändå en kandidat - SCB-only får aldrig automatiskt betraktas som fel', async () => {
    await activate();
    const orgSvenskBrfOnly = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(0);
    scb.setNextFetch(resultOf([])); // SCB:s kommunpopulation innehåller den INTE
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Endast SvenskBrf',
          organisationNumber: orgSvenskBrfOnly,
        }),
      ]),
    );

    const service = buildService(scb, svenskBrf);
    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');

    const candidate = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgSvenskBrfOnly },
    });
    expect(candidate).not.toBeNull();
    createdCandidateIds.push(candidate!.id);
    expect(candidate!.svenskBrfObservedAt).not.toBeNull();
    expect(candidate!.scbObservedAt).toBeNull();
    expect(candidate!.discoveredInRunId).toBe(runId);
    expect(run.source).toBe('SCB_AND_SVENSKBRF'); // vi VET att SCB-passet kördes och missade den
  });

  it('F: en post som redan är en registrerad Brf räknas som EXACT_MATCH av båda passen - ingen kandidat skapas', async () => {
    await activate();
    const orgAlreadyBrf = randomOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Brf Redan Registrerad Kombinerad',
        organisationNumber: orgAlreadyBrf,
        municipality: municipalityName,
      },
    });
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Redan Registrerad Kombinerad',
          organisationNumber: orgAlreadyBrf,
          municipality: municipalityName,
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Redan Registrerad Kombinerad',
          organisationNumber: orgAlreadyBrf,
          municipality: municipalityName,
        }),
      ]),
    );

    const service = buildService(scb, svenskBrf);
    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.exactMatches).toBeGreaterThanOrEqual(1);

    const candidate = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgAlreadyBrf },
    });
    expect(candidate).toBeNull(); // P: ingen kandidat, ingen automatisk promotion/dubblett
    await prisma.brf.delete({ where: { id: brf.id } });
  });

  it('G/O: en redan existerande kandidat (från ett tidigare pass) uppdateras, körs igen är idempotent (0 nya rader andra gången)', async () => {
    await activate();
    const orgRerun = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Brf Omkorning', organisationNumber: orgRerun }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(resultOf([])); // Ingen SvenskBrf-träff första gången

    const service = buildService(scb, svenskBrf);
    const first = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(first.runId);
    await waitForCombinedTerminalStatus(service, first.runId);
    const candidate = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgRerun },
    });
    createdCandidateIds.push(candidate!.id);

    // Andra körningen: SCB hittar SAMMA post igen (existingCandidates-räknare, inte newCandidates).
    const scb2 = new FakeScbProvider();
    scb2.setNextCount(1);
    scb2.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Brf Omkorning', organisationNumber: orgRerun }),
      ]),
    );
    const svenskBrf2 = new FakeSvenskBrfProvider();
    svenskBrf2.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Brf Omkorning', organisationNumber: orgRerun }),
      ]),
    );
    const service2 = buildService(scb2, svenskBrf2);
    const second = await service2.startCombinedDiscovery(municipalityName);
    createdRunIds.push(second.runId);
    const secondRun = await waitForCombinedTerminalStatus(
      service2,
      second.runId,
    );
    expect(secondRun.status).toBe('COMPLETED');
    expect(secondRun.candidatesCreated).toBe(0); // O: idempotent - inga NYA rader

    const stillOne = await prisma.brfCandidate.findMany({
      where: { organisationNumber: orgRerun },
    });
    expect(stillOne).toHaveLength(1);
    expect(stillOne[0].svenskBrfObservedAt).not.toBeNull(); // G: kompletteringen skrev in sig på den redan existerande raden
  });

  it('I/J/K: run går PENDING/RUNNING -> COMPLETED med korrekt currentStep/totalSteps och steghistorik', async () => {
    await activate();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Steg Test',
          organisationNumber: randomOrgNumber(),
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(resultOf([]));
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.totalSteps).toBe(5);
    expect(run.currentStep).toBe(5);
    expect(run.stepName).toBe('Slutför');
    const history = (run.stepHistory ?? []) as {
      step: number;
      label: string;
    }[];
    expect(history.length).toBeGreaterThanOrEqual(4); // steg 2-5 loggar historik (steg 1 är rent förberedande)
    expect(history.some((h) => h.label === 'SCB')).toBe(true);
    expect(history.some((h) => h.label.startsWith('SvenskBrf'))).toBe(true);

    const created = await prisma.brfCandidate.findMany({
      where: { discoveredInRunId: runId },
    });
    createdCandidateIds.push(...created.map((c) => c.id));
  });

  it('BRF-057 C/D: totalItems/processedItems är korrekt satta efter varje pass - SvenskBrf-passets värden ersätter (nollställer) SCB-passets, ADDERAS aldrig ihop', async () => {
    await activate();
    const scb = new FakeScbProvider();
    scb.setNextCount(3);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Item A',
          organisationNumber: randomOrgNumber(),
        }),
        emptyRecord({
          name: 'Brf Item B',
          organisationNumber: randomOrgNumber(),
        }),
        emptyRecord({
          name: 'Brf Item C',
          organisationNumber: randomOrgNumber(),
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Item D',
          organisationNumber: randomOrgNumber(),
        }),
      ]),
    );
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    // Vid körningens SLUT speglar totalItems/processedItems det SIST körda
    // passet (SvenskBrf, 1 post) - INTE SCB-passets 3 eller summan (4).
    expect(run.totalItems).toBe(1);
    expect(run.processedItems).toBe(1);

    const created = await prisma.brfCandidate.findMany({
      where: { discoveredInRunId: runId },
    });
    createdCandidateIds.push(...created.map((c) => c.id));
  });

  it('BRF-057 C: processedItems räknar EXACT_MATCH-poster också (aldrig verifierade mot Bolagsverket) - garanteras av finally-blocket, inte bara verifieringsgrenen', async () => {
    await activate();
    const existingOrg = randomOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Redan Registrerad Brf',
        organisationNumber: existingOrg,
        municipality: municipalityName,
      },
    });

    const scb = new FakeScbProvider();
    scb.setNextCount(2);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Redan Registrerad Brf',
          organisationNumber: existingOrg,
        }), // EXACT_MATCH - ingen Bolagsverket-verifiering
        emptyRecord({
          name: 'Brf Ny Kandidat',
          organisationNumber: randomOrgNumber(),
        }),
      ]),
    );
    // SvenskBrf-passet får ALDRIG köra klart (kastar innan
    // processCandidateRecords() ens anropas för det passet) - så
    // run-radens totalItems/processedItems vid slutet speglar fortfarande
    // SCB-passets resultat, inte nollställda av ett tomt/lyckat SvenskBrf-pass.
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFailure(
      new Error('Simulerat SvenskBrf-fel för BRF-057 C'),
    );
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.exactMatches).toBe(1);
    expect(run.candidatesCreated).toBe(1);
    // SCB-passet hade 2 poster totalt (1 EXACT_MATCH + 1 ny) - BÅDA ska ha
    // räknats i processedItems, inte bara den Bolagsverket-verifierade.
    expect(run.totalItems).toBe(2);
    expect(run.processedItems).toBe(2);

    const created = await prisma.brfCandidate.findMany({
      where: { discoveredInRunId: runId },
    });
    createdCandidateIds.push(...created.map((c) => c.id));
    await prisma.brf.delete({ where: { id: brf.id } });
  });

  it('L: SvenskBrf-steget misslyckas -> SCB-delen (redan slutförd) går INTE förlorad, run markeras ändå COMPLETED med felet synligt i steghistoriken', async () => {
    await activate();
    const orgScbOnly = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf SCB Overlever SvenskBrf-fel',
          organisationNumber: orgScbOnly,
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFailure(new Error('Simulerat SvenskBrf-fel för DEL 13/L'));
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED'); // SCB (primär källa) lyckades - kastas inte bort
    const history = (run.stepHistory ?? []) as {
      step: number;
      label: string;
      detail: string | null;
    }[];
    const svenskBrfEntry = history.find((h) =>
      h.label.includes('misslyckades'),
    );
    expect(svenskBrfEntry).toBeDefined();
    expect(svenskBrfEntry?.detail).toContain('Simulerat SvenskBrf-fel');

    const candidate = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgScbOnly },
    });
    expect(candidate).not.toBeNull();
    createdCandidateIds.push(candidate!.id);
  });

  it('M: getCombinedRun() (statusuppslag) fungerar oberoende av vilken service-instans som frågar - motsvarar refresh/navigation', async () => {
    await activate();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Refresh Test',
          organisationNumber: randomOrgNumber(),
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(resultOf([]));
    const service = buildService(scb, svenskBrf);
    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    await waitForCombinedTerminalStatus(service, runId);

    // En HELT NY service-instans (motsvarar en ny HTTP-request/sidladdning/
    // frontend-omstart) - statusen läses uteslutande från databasen.
    const freshService = buildService(null, new FakeSvenskBrfProvider());
    const run = await freshService.getCombinedRun(runId);
    expect(run.status).toBe('COMPLETED');

    const created = await prisma.brfCandidate.findMany({
      where: { discoveredInRunId: runId },
    });
    createdCandidateIds.push(...created.map((c) => c.id));
  });

  it('N: dubbelklick - en andra kombinerad körning för SAMMA kommun medan en pågår avvisas med ConflictException', async () => {
    await activate();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Concurrency',
          organisationNumber: randomOrgNumber(),
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(resultOf([]));
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    // Den första körningen hinner troligen slutföras innan vi anropar igen
    // (synkron fake-provider) - så vi verifierar spärren MEDAN den
    // fortfarande är PENDING/RUNNING genom att sätta den tillbaka manuellt.
    await prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: { status: 'RUNNING' },
    });
    await expect(
      service.startCombinedDiscovery(municipalityName),
    ).rejects.toBeInstanceOf(ConflictException);
    await prisma.brfPopulationDiscoveryRun.update({
      where: { id: runId },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });

    const created = await prisma.brfCandidate.findMany({
      where: { discoveredInRunId: runId },
    });
    createdCandidateIds.push(...created.map((c) => c.id));
  });

  it('utan aktiverad DiscoveryScopeAuthorization kastar startCombinedDiscovery() BadRequestException (samma gate som ren SCB)', async () => {
    const scb = new FakeScbProvider();
    const svenskBrf = new FakeSvenskBrfProvider();
    const service = buildService(scb, svenskBrf);
    await expect(
      service.startCombinedDiscovery(`${municipalityName}-Ej-Aktiverad`),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('Q: Bolagsverket-verifieringsflödet är oförändrat - LOOKUP_ERROR (ingen klient konfigurerad, samma som ren SCB-testmiljö) sätts korrekt, kandidaten skapas ändå (textfynd ≠ verifiering)', async () => {
    await activate();
    const orgVerify = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf Bolagsverket Oforandrad',
          organisationNumber: orgVerify,
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    svenskBrf.setNextFetch(resultOf([]));
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.lookupErrors).toBeGreaterThanOrEqual(1);

    const candidate = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgVerify },
    });
    expect(candidate).not.toBeNull();
    createdCandidateIds.push(candidate!.id);
    expect(candidate!.verificationOutcome).toBe('LOOKUP_ERROR');
  });

  it('regression: verifieringsräknare (lookupErrors) ADDERAS över BÅDA passen - SvenskBrf-passets EGNA nya poster får aldrig skriva över SCB-passets redan sparade totaler', async () => {
    // Denna sprint hittade ett verkligt buggmönster under DEL 16:s
    // live-verifiering mot Mölndal: den ursprungliga implementationen
    // skrev `lookupErrors: counters.lookupErrors` som ett ABSOLUT värde
    // för VARJE pass separata counters-objekt - om SvenskBrf-passet någon
    // gång behövde verifiera en genuint ny post (needsVerification=true)
    // hade det tystat SCB-passets redan slutförda totaler. Fixat med
    // `increment` istället för ett absolut värde (se processCandidateRecords).
    await activate();
    const orgScbNew = randomOrgNumber();
    const orgSvenskBrfGenuinelyNew = randomOrgNumber();
    const scb = new FakeScbProvider();
    scb.setNextCount(1);
    scb.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf SCB Verifiering',
          organisationNumber: orgScbNew,
        }),
      ]),
    );
    const svenskBrf = new FakeSvenskBrfProvider();
    // En SvenskBrf-post SCB inte alls såg - genuint ny, kräver EGEN Bolagsverket-verifiering.
    svenskBrf.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Brf SvenskBrf Verifiering',
          organisationNumber: orgSvenskBrfGenuinelyNew,
        }),
      ]),
    );
    const service = buildService(scb, svenskBrf);

    const { runId } = await service.startCombinedDiscovery(municipalityName);
    createdRunIds.push(runId);
    const run = await waitForCombinedTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    // BÅDA posterna saknar en riktig Bolagsverket-klient (buildService ger
    // null) - BÅDA blir LOOKUP_ERROR. Om buggen fanns kvar skulle
    // run.lookupErrors vara 1 (SvenskBrf-passets sista skrivning skulle ha
    // skrivit över SCB-passets 1:a med sitt eget, också 1) - testet
    // fångar alltså ENDAST regressionen om vi verifierar den FAKTISKA
    // ackumulerade summan, inte bara "minst 1".
    expect(run.lookupErrors).toBe(2);

    const c1 = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgScbNew },
    });
    const c2 = await prisma.brfCandidate.findFirst({
      where: { organisationNumber: orgSvenskBrfGenuinelyNew },
    });
    expect(c1).not.toBeNull();
    expect(c2).not.toBeNull();
    createdCandidateIds.push(c1!.id, c2!.id);
    expect(c1!.scbObservedAt).not.toBeNull();
    expect(c2!.svenskBrfObservedAt).not.toBeNull();
  });
});
