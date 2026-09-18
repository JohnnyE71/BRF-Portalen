import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { BrfPopulationDiscoveryService } from './brf-population-discovery.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { BolagsverketCandidateVerificationService } from './verification/bolagsverket-candidate-verification.service';
import type { BolagsverketVerificationResult } from './verification/bolagsverket-candidate-verification.service';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import {
  PopulationProvider,
  PopulationFetchResult,
  PopulationRecordInput,
  emptyPopulationFetchQuality,
} from './providers/population-provider.interface';
import { BrfPopulationSource } from '../../generated/prisma/client';

/**
 * BRF-019E: testdubblett för BolagsverketCandidateVerificationService -
 * returnerar ett i förväg konfigurerat facit per organisationsnummer istället
 * för att göra ett riktigt Bolagsverket-anrop. Kastar (medvetet) om ett
 * anrop görs för ett org.nr utan konfigurerat facit, så att ett test som
 * OAVSIKTLIGT triggar ett extra/oväntat verifieringsanrop upptäcks direkt.
 */
class FakeVerificationService {
  private resultsByOrgNumber = new Map<
    string,
    BolagsverketVerificationResult
  >();
  public calls: string[] = [];

  setResult(orgNumber: string, result: BolagsverketVerificationResult) {
    this.resultsByOrgNumber.set(normalizeOrgNumberDigits(orgNumber), result);
  }

  verify(
    record: PopulationRecordInput,
  ): Promise<BolagsverketVerificationResult> {
    if (!record.organisationNumber) {
      return Promise.resolve(
        verificationResult({
          outcome: 'NOT_VERIFIABLE',
          organisationNumberRequested: null,
          requestUrl: null,
        }),
      );
    }
    const normalized = normalizeOrgNumberDigits(record.organisationNumber);
    if (normalized.length !== 10) {
      return Promise.resolve(
        verificationResult({
          outcome: 'NOT_VERIFIABLE',
          organisationNumberRequested: null,
          requestUrl: null,
        }),
      );
    }
    this.calls.push(normalized);
    const preset = this.resultsByOrgNumber.get(normalized);
    if (!preset) {
      return Promise.reject(
        new Error(`FakeVerificationService: inget facit för ${normalized}`),
      );
    }
    return Promise.resolve(preset);
  }
}

function verificationResult(
  overrides: Partial<BolagsverketVerificationResult> = {},
): BolagsverketVerificationResult {
  return {
    outcome: 'VERIFIED_BRF',
    organisationNumberRequested: '7696211437',
    bolagsverketName: null,
    bolagsverketOrganisationForm: null,
    bolagsverketOrganisationFormKod: 'BRF',
    bolagsverketRawOrganisationNumber: null,
    bolagsverketStreet: null,
    bolagsverketPostalCode: null,
    bolagsverketPostalCity: null,
    bolagsverketCareOf: null,
    nameComparison: null,
    nameConflict: false,
    errorMessage: null,
    requestUrl: 'https://example.test/api/organisationer',
    verifiedAt: new Date(),
    ...overrides,
  };
}

/** Testdubblett - returnerar ett i förväg bestämt facit istället för att crawla svenskbrf.se. */
class FakePopulationProvider implements PopulationProvider {
  readonly source = BrfPopulationSource.SVENSKBRF_DIRECTORY;
  public callCount = 0;

  constructor(
    private resultsByMunicipality: Map<string, PopulationFetchResult>,
  ) {}

  fetchMunicipality(municipality: string): Promise<PopulationFetchResult> {
    this.callCount += 1;
    const result = this.resultsByMunicipality.get(municipality);
    if (!result)
      throw new Error(
        `FakePopulationProvider: inget facit för "${municipality}"`,
      );
    return Promise.resolve(result);
  }

  setResult(municipality: string, result: PopulationFetchResult) {
    this.resultsByMunicipality.set(municipality, result);
  }
}

/**
 * BRF-019J: preview-jobb körs fire-and-forget i bakgrunden (samma mönster
 * som discovery/BulkDiscovery) - ett test kan inte `await` starten direkt.
 * Pollar den PERSISTERADE raden (exakt som en riktig HTTP-poller skulle)
 * tills den når ett slutgiltigt status, istället för att gissa på ett
 * fast antal microtask-flushes.
 */
async function waitForTerminalPreviewStatus(
  service: BrfPopulationDiscoveryService,
  id: string,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await service.getPreviewRun(id);
    if (run.status !== 'PENDING' && run.status !== 'RUNNING') return run;
    if (Date.now() > deadline) {
      throw new Error(
        `Preview-run ${id} nådde inget slutstatus inom ${timeoutMs}ms (senast: ${run.status}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function uniqueOrgNumber(seed: number): string {
  // 10 siffror, unikt per test - ingen Luhn-validering görs i denna pipeline
  // (till skillnad från Bolagsverket-uppslag), så ett syntetiskt nummer räcker.
  return String(7_000_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('BRF-019B: Population Discovery + BrfCandidate (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];
  const createdRunIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      // cascade: brf_candidate.linkedBrfId sätts till NULL (onDelete SetNull)
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdRunIds.length > 0) {
      // cascade tar INTE bort brf_candidate (discoveredInRunId är SetNull) -
      // kandidaterna själva städas separat nedan via municipality-prefix.
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    // BRF-019E: Bolagsverket-verifieringens Source/SourceReference-id:n
    // samlas in INNAN kandidaterna raderas nedan - verificationSourceReferenceId
    // är onDelete: SetNull, inte cascade, så efter raderingen finns ingen FK
    // kvar att hitta dem via.
    const testCandidates = await prisma.brfCandidate.findMany({
      where: { municipality: { startsWith: 'Testkommun-' } },
      select: { verificationSourceReferenceId: true },
    });
    const verificationSourceReferenceIds = testCandidates
      .map((c) => c.verificationSourceReferenceId)
      .filter((id): id is string => id !== null);

    await prisma.brfCandidate.deleteMany({
      where: { municipality: { startsWith: 'Testkommun-' } },
    });
    // execute() skapar en Source (+SourceReference) per körning via
    // createPopulationRunSource/-RecordReference - dessa har inget FK
    // tillbaka hit att samla id:n från, så städningen sker istället på
    // samma "Testkommun-"-mönster som beskrivningen (se
    // BrfPopulationDiscoveryService.execute()) alltid innehåller.
    await prisma.sourceReference.deleteMany({
      where: { source: { description: { contains: 'Testkommun-' } } },
    });
    await prisma.source.deleteMany({
      where: { description: { contains: 'Testkommun-' } },
    });

    if (verificationSourceReferenceIds.length > 0) {
      const verificationSources = await prisma.sourceReference.findMany({
        where: { id: { in: verificationSourceReferenceIds } },
        select: { sourceId: true },
      });
      await prisma.sourceReference.deleteMany({
        where: { id: { in: verificationSourceReferenceIds } },
      });
      await prisma.source.deleteMany({
        where: { id: { in: verificationSources.map((s) => s.sourceId) } },
      });
    }

    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(overrides: {
    name: string;
    organisationNumber: string;
    municipality?: string | null;
  }) {
    const brf = await prisma.brf.create({
      data: {
        name: overrides.name,
        organisationNumber: overrides.organisationNumber,
        municipality: overrides.municipality ?? null,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  function buildService(
    resultsByMunicipality: Map<string, PopulationFetchResult> = new Map(),
    // BRF-019E: default = ingen Bolagsverket-konfiguration (samma som en
    // dev-miljö utan credentials) - varje verifieringsförsök blir då
    // LOOKUP_ERROR, vilket INTE ändrar candidateStatus/identityConfidence
    // (se deriveCandidateStatusFromVerification) och därmed inte påverkar
    // de befintliga BRF-019B/C-assertionerna nedan. BRF-019E-specifika
    // tester skickar in en egen fejk-tjänst för att styra utfallet.
    verificationService: BolagsverketCandidateVerificationService = new BolagsverketCandidateVerificationService(
      null,
      null,
    ),
  ) {
    const provider = new FakePopulationProvider(resultsByMunicipality);
    const candidateService = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
    const service = new BrfPopulationDiscoveryService(
      prisma,
      provider as never,
      candidateService,
      verificationService,
      scopeAuthorization,
    );
    return { service, provider, candidateService, scopeAuthorization };
  }

  it('preview: räknar EXACT_MATCH/NEW/CONFLICT korrekt utan att skriva något till databasen', async () => {
    const seed = Date.now();
    const municipality = `Testkommun-${seed}`;
    const orgA = uniqueOrgNumber(seed + 1);
    const orgB = uniqueOrgNumber(seed + 2);
    await createTestBrf({
      name: 'Brf Redan Känd',
      organisationNumber: orgA,
      municipality,
    });

    const { service } = buildService(
      new Map([
        [
          municipality,
          {
            records: [
              {
                organisationNumber: orgA,
                name: 'Brf Redan Känd',
                organisationForm: null,
                municipality: null,
                municipalityCode: null,
                county: null,
                address: null,
                postalCode: null,
                city: null,
                registrationDate: null,
                sourceStatus: null,
                sourceRecordIdentity: null,
              },
              {
                organisationNumber: orgB,
                name: 'Brf Helt Ny',
                organisationForm: null,
                municipality: null,
                municipalityCode: null,
                county: null,
                address: null,
                postalCode: null,
                city: null,
                registrationDate: null,
                sourceStatus: null,
                sourceRecordIdentity: null,
              },
            ],
            datasetVersion: null,
            quality: emptyPopulationFetchQuality(),
            errorSamples: [],
            cancelled: false,
          },
        ],
      ]),
    );

    // BRF-019J DEL 4/5: preview är nu ett persistent, asynkront jobb -
    // startPreview() returnerar OMEDELBART (PENDING); vi väntar in
    // bakgrundskörningen direkt (ingen HTTP-lager i detta test) och läser
    // sedan tillbaka det PERSISTERADE resultatet, exakt som en poller skulle.
    const { id } = await service.startPreview(municipality);
    expect(id).toBeTruthy();
    const preview = await waitForTerminalPreviewStatus(service, id);
    expect(preview.status).toBe('COMPLETED');
    expect(preview.populationCount).toBe(2);
    expect(preview.existingMatchCount).toBe(1);
    expect(preview.newCandidateCount).toBe(1);
    expect(preview.conflictCount).toBe(0);
    expect(preview.sampleCount).toBe(1);
    expect(preview.sampleTruncated).toBe(false);

    const items = await service.getPreviewItems(id);
    expect(items.matches).toEqual([
      {
        name: 'Brf Helt Ny',
        organisationNumber: orgB,
        sourceUrl: null,
        matchResult: 'NEW',
      },
    ]);
    expect(items.sampleTruncated).toBe(false);

    // §DEL 22: preview skriver ALDRIG en BrfCandidate/Brf - bara sin egen
    // run/sample-data (verkställt även av en DB-trigger, se
    // brf-population-preview.integration.spec.ts).
    const candidateCountAfter = await prisma.brfCandidate.count({
      where: { municipality },
    });
    expect(candidateCountAfter).toBe(0);
    const previewRunRow =
      await prisma.brfPopulationDiscoveryRun.findUniqueOrThrow({
        where: { id },
      });
    expect(previewRunRow.mode).toBe('PREVIEW');
    createdRunIds.push(id);
  });

  it('start (via execute) skapar BrfCandidate ENDAST för NEW/IDENTITY_CONFLICT, aldrig för EXACT_MATCH', async () => {
    const seed = Date.now() + 1000;
    const municipality = `Testkommun-${seed}`;
    const orgKnown = uniqueOrgNumber(seed + 1);
    const orgNew = uniqueOrgNumber(seed + 2);
    await createTestBrf({
      name: 'Brf Känd Sedan Förut',
      organisationNumber: orgKnown,
      municipality,
    });

    const { service } = buildService(
      new Map([
        [
          municipality,
          {
            records: [
              {
                organisationNumber: orgKnown,
                name: 'Brf Känd Sedan Förut',
                organisationForm: null,
                municipality: null,
                municipalityCode: null,
                county: null,
                address: null,
                postalCode: null,
                city: null,
                registrationDate: null,
                sourceStatus: null,
                sourceRecordIdentity: 'https://example.invalid/kand',
              },
              {
                organisationNumber: orgNew,
                name: 'Brf Nyupptäckt',
                organisationForm: 'Bostadsrättsförening',
                municipality: null,
                municipalityCode: null,
                county: null,
                address: 'Testgatan 1',
                postalCode: '12345',
                city: 'Testort',
                registrationDate: null,
                sourceStatus: null,
                sourceRecordIdentity: 'https://example.invalid/ny',
              },
            ],
            datasetVersion: null,
            quality: emptyPopulationFetchQuality(),
            errorSamples: [],
            cancelled: false,
          },
        ],
      ]),
    );

    // Kringgår §10:s produktions-allowlist genom att anropa execute() direkt
    // (private, men tillgängligt via bracket-notation i test) - detta test
    // handlar om matchnings-/candidate-logiken, inte om allowlist-blockeringen
    // (den täcks separat nedan).
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(run.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(run.id, municipality);

    const candidates = await prisma.brfCandidate.findMany({
      where: { municipality },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].name).toBe('Brf Nyupptäckt');
    expect(candidates[0].candidateStatus).toBe('PENDING');
    expect(candidates[0].identityConfidence).toBe('VERY_HIGH'); // org.nr + organisationForm satt

    const updatedRun = await prisma.brfPopulationDiscoveryRun.findUniqueOrThrow(
      { where: { id: run.id } },
    );
    expect(updatedRun.status).toBe('COMPLETED');
    expect(updatedRun.totalBrfRecords).toBe(2);
    expect(updatedRun.exactMatches).toBe(1);
    expect(updatedRun.newCandidates).toBe(1);
    expect(updatedRun.conflicts).toBe(0);
    expect(updatedRun.errors).toBe(0);
  });

  it('IDENTITY_CONFLICT skapar en BrfCandidate länkad till den befintliga BRF:en, med CONFLICT-confidence', async () => {
    const seed = Date.now() + 2000;
    const municipality = `Testkommun-${seed}`;
    const otherMunicipality = `Testkommun-annan-${seed}`;
    const org = uniqueOrgNumber(seed + 1);
    const existingBrf = await createTestBrf({
      name: 'Brf Flyttad',
      organisationNumber: org,
      municipality: otherMunicipality, // BEFINTLIG kommun skiljer sig från scope nedan
    });

    const { service } = buildService(
      new Map([
        [
          municipality,
          {
            records: [
              {
                organisationNumber: org,
                name: 'Brf Flyttad',
                organisationForm: null,
                municipality: null,
                municipalityCode: null,
                county: null,
                address: null,
                postalCode: null,
                city: null,
                registrationDate: null,
                sourceStatus: null,
                sourceRecordIdentity: null,
              },
            ],
            datasetVersion: null,
            quality: emptyPopulationFetchQuality(),
            errorSamples: [],
            cancelled: false,
          },
        ],
      ]),
    );
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(run.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(run.id, municipality);

    const candidates = await prisma.brfCandidate.findMany({
      where: { municipality },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].candidateStatus).toBe('IDENTITY_CONFLICT');
    expect(candidates[0].identityConfidence).toBe('CONFLICT');
    expect(candidates[0].linkedBrfId).toBe(existingBrf.id);

    const updatedRun = await prisma.brfPopulationDiscoveryRun.findUniqueOrThrow(
      { where: { id: run.id } },
    );
    expect(updatedRun.conflicts).toBe(1);
    expect(updatedRun.newCandidates).toBe(0);
  });

  it('idempotens: en andra körning med samma population uppdaterar lastObservedAt men skapar INGEN dubblettkandidat', async () => {
    const seed = Date.now() + 3000;
    const municipality = `Testkommun-${seed}`;
    const orgNew = uniqueOrgNumber(seed + 1);
    const fetchResult: PopulationFetchResult = {
      records: [
        {
          organisationNumber: orgNew,
          name: 'Brf Återfunnen',
          organisationForm: null,
          municipality: null,
          municipalityCode: null,
          county: null,
          address: null,
          postalCode: null,
          city: null,
          registrationDate: null,
          sourceStatus: null,
          sourceRecordIdentity: null,
        },
      ],
      datasetVersion: null,
      quality: emptyPopulationFetchQuality(),
      errorSamples: [],
      cancelled: false,
    };
    const { service } = buildService(new Map([[municipality, fetchResult]]));

    const runA = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runA.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runA.id, municipality);
    const afterFirst = await prisma.brfCandidate.findMany({
      where: { municipality },
    });
    expect(afterFirst).toHaveLength(1);
    const firstObservedAt = afterFirst[0].lastObservedAt;

    await new Promise((resolve) => setTimeout(resolve, 20));

    const runB = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runB.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runB.id, municipality);
    const afterSecond = await prisma.brfCandidate.findMany({
      where: { municipality },
    });

    expect(afterSecond).toHaveLength(1); // fortfarande bara EN rad
    expect(afterSecond[0].id).toBe(afterFirst[0].id);
    expect(afterSecond[0].lastObservedAt.getTime()).toBeGreaterThan(
      firstObservedAt.getTime(),
    );
    expect(afterSecond[0].discoveredInRunId).toBe(runA.id); // "först upptäckt i" ändras ALDRIG vid re-observation
  });

  it('en REJECTED kandidat blir INTE PENDING igen vid en ny körning som återfinner samma organisationsnummer', async () => {
    const seed = Date.now() + 4000;
    const municipality = `Testkommun-${seed}`;
    const org = uniqueOrgNumber(seed + 1);
    const fetchResult: PopulationFetchResult = {
      records: [
        {
          organisationNumber: org,
          name: 'Brf Avvisad',
          organisationForm: null,
          municipality: null,
          municipalityCode: null,
          county: null,
          address: null,
          postalCode: null,
          city: null,
          registrationDate: null,
          sourceStatus: null,
          sourceRecordIdentity: null,
        },
      ],
      datasetVersion: null,
      quality: emptyPopulationFetchQuality(),
      errorSamples: [],
      cancelled: false,
    };
    const { service, candidateService } = buildService(
      new Map([[municipality, fetchResult]]),
    );

    const runA = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runA.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runA.id, municipality);
    const created = await prisma.brfCandidate.findFirstOrThrow({
      where: { municipality },
    });

    await candidateService.reject(created.id, 'Inte en bostadsrättsförening');

    const runB = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runB.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runB.id, municipality);

    const afterSecondRun = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(afterSecondRun.candidateStatus).toBe('REJECTED');
    expect(afterSecondRun.rejectionReason).toBe('Inte en bostadsrättsförening');
  });

  it('en APPROVED kandidat behåller sin status vid re-observation', async () => {
    const seed = Date.now() + 5000;
    const municipality = `Testkommun-${seed}`;
    const org = uniqueOrgNumber(seed + 1);
    const fetchResult: PopulationFetchResult = {
      records: [
        {
          organisationNumber: org,
          name: 'Brf Godkänd',
          organisationForm: null,
          municipality: null,
          municipalityCode: null,
          county: null,
          address: null,
          postalCode: null,
          city: null,
          registrationDate: null,
          sourceStatus: null,
          sourceRecordIdentity: null,
        },
      ],
      datasetVersion: null,
      quality: emptyPopulationFetchQuality(),
      errorSamples: [],
      cancelled: false,
    };
    const { service, candidateService } = buildService(
      new Map([[municipality, fetchResult]]),
    );

    const runA = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runA.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runA.id, municipality);
    const created = await prisma.brfCandidate.findFirstOrThrow({
      where: { municipality },
    });
    await candidateService.approve(created.id);

    const runB = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runB.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runB.id, municipality);

    const afterSecondRun = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(afterSecondRun.candidateStatus).toBe('APPROVED');
  });

  it('en DUPLICATE kandidat behåller status och länk vid re-observation', async () => {
    const seed = Date.now() + 5500;
    const municipality = `Testkommun-${seed}`;
    const org = uniqueOrgNumber(seed + 1);
    const linkTarget = await createTestBrf({
      name: 'Brf Länkmål',
      organisationNumber: uniqueOrgNumber(seed + 99),
      municipality,
    });
    const fetchResult: PopulationFetchResult = {
      records: [
        {
          organisationNumber: org,
          name: 'Brf Dubblettmisstänkt',
          organisationForm: null,
          municipality: null,
          municipalityCode: null,
          county: null,
          address: null,
          postalCode: null,
          city: null,
          registrationDate: null,
          sourceStatus: null,
          sourceRecordIdentity: null,
        },
      ],
      datasetVersion: null,
      quality: emptyPopulationFetchQuality(),
      errorSamples: [],
      cancelled: false,
    };
    const { service, candidateService } = buildService(
      new Map([[municipality, fetchResult]]),
    );

    const runA = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runA.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runA.id, municipality);
    const created = await prisma.brfCandidate.findFirstOrThrow({
      where: { municipality },
    });
    await candidateService.markDuplicate(created.id, linkTarget.id);

    const runB = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(runB.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(runB.id, municipality);

    const afterSecondRun = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(afterSecondRun.candidateStatus).toBe('DUPLICATE');
    expect(afterSecondRun.linkedBrfId).toBe(linkTarget.id);
  });

  it('markDuplicate länkar kandidaten till en befintlig BRF och skapar INGEN ny Brf', async () => {
    const seed = Date.now() + 6000;
    const municipality = `Testkommun-${seed}`;
    const org = uniqueOrgNumber(seed + 1);
    const existingBrf = await createTestBrf({
      name: 'Brf Redan Registrerad Annorlunda',
      organisationNumber: uniqueOrgNumber(seed + 99),
      municipality,
    });
    const candidateService = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );

    const created = await prisma.brfCandidate.create({
      data: {
        organisationNumber: org,
        name: 'Brf Dubblettmisstanke',
        municipality,
        candidateStatus: 'PENDING',
        identityConfidence: 'LOW',
      },
    });

    const brfCountBefore = await prisma.brf.count();
    const result = await candidateService.markDuplicate(
      created.id,
      existingBrf.id,
    );
    const brfCountAfter = await prisma.brf.count();

    expect(result.candidateStatus).toBe('DUPLICATE');
    expect(result.linkedBrfId).toBe(existingBrf.id);
    expect(brfCountAfter).toBe(brfCountBefore); // ingen ny Brf skapad
  });

  it('felisolering: en trasig post stoppar inte resten av körningen', async () => {
    const seed = Date.now() + 7000;
    const municipality = `Testkommun-${seed}`;
    const orgGood = uniqueOrgNumber(seed + 1);
    // Ett organisationsnummer som INTE är 10 siffror efter normalisering
    // klassas som NEW (inget org.nr att matcha på) - inget "fel" i sig, men
    // vi verifierar ändå att en post med udda/ofullständig data inte stoppar
    // bearbetningen av övriga poster i samma körning.
    const fetchResult: PopulationFetchResult = {
      records: [
        {
          organisationNumber: 'ogiltigt-nummer',
          name: 'Brf Trasig Post',
          organisationForm: null,
          municipality: null,
          municipalityCode: null,
          county: null,
          address: null,
          postalCode: null,
          city: null,
          registrationDate: null,
          sourceStatus: null,
          sourceRecordIdentity: null,
        },
        {
          organisationNumber: orgGood,
          name: 'Brf Fungerande Post',
          organisationForm: null,
          municipality: null,
          municipalityCode: null,
          county: null,
          address: null,
          postalCode: null,
          city: null,
          registrationDate: null,
          sourceStatus: null,
          sourceRecordIdentity: null,
        },
      ],
      datasetVersion: null,
      quality: emptyPopulationFetchQuality(),
      errorSamples: [],
      cancelled: false,
    };
    const { service } = buildService(new Map([[municipality, fetchResult]]));
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipality,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(run.id);
    await (
      service as unknown as {
        execute: (runId: string, m: string) => Promise<void>;
      }
    ).execute(run.id, municipality);

    const candidates = await prisma.brfCandidate.findMany({
      where: { municipality },
    });
    expect(candidates.map((c) => c.name).sort()).toEqual(
      ['Brf Fungerande Post', 'Brf Trasig Post'].sort(),
    );
  });

  it('start() blockerar en icke-godkänd kommun (§BRF-019I: persistent DiscoveryScopeAuthorization, inte en hårdkodad allowlist)', async () => {
    const { service } = buildService();
    await expect(service.start('Göteborg')).rejects.toThrow(/inte aktiverad/);
  });

  it('BRF-019I DEL 5/16: getConfig() speglar den FAKTISKA, persistenta authorization-listan (Partille OCH Mölndal, backfyllda), inte en föråldrad UI-hårdkodning', async () => {
    // BRF-021B2 DEL 0: getConfig() läser MEDVETET direkt från den delade,
    // PERSISTENTA DiscoveryScopeAuthorization-tabellen (se kommentaren i
    // getConfig() - "backend är alltid source of truth", inte en
    // hårdkodad allowlist). Den tabellen växer legitimt över tid i takt med
    // riktig produktionsanvändning (t.ex. Askersund aktiverades under
    // BRF-021A:s riktiga pilot) - ett exakt `toEqual` mot en sluten lista
    // härifrån är alltså en felaktig testdesign, inte en kodbugg: det
    // antar ett fruset universum i en tabell som ARKITEKTUR-MÄSSIGT ska
    // kunna växa. Testet kontrollerar därför bara att de rader DENNA
    // beskrivnings egna scenario handlar om (Partille/Mölndal) verkligen
    // är aktiverade - inte att de är de ENDA raderna i en delad dev-databas.
    const { service } = buildService();
    const config = await service.getConfig();
    expect(config.previewEnabled).toBe(true);
    expect(config.productionAllowedMunicipalities).toEqual(
      expect.arrayContaining(['Mölndal', 'Partille']),
    );
  });

  it('BRF-019H DEL 1: start() blockerar INTE Mölndal (godkänd sedan BRF-019F, nu via DiscoveryScopeAuthorization) - samma authorization som getConfig()', async () => {
    // start() är fire-and-forget (§BRF-019C) och returnerar OMEDELBART -
    // allowlist-kontrollen körs synkront INNAN dess, så att den passerade
    // bevisas av att start() inte kastar HÄR. Bakgrundskörningen misslyckas
    // sedan av ett ANNAT skäl (inget facit för "Mölndal" i
    // FakePopulationProvider) - pollas till FAILED med det felmeddelandet,
    // vilket bekräftar att felet kom EFTER allowlist-kontrollen, inte från den.
    const { service } = buildService();
    const { runId } = await service.start('Mölndal');
    createdRunIds.push(runId);

    let run = await service.getRun(runId);
    const deadline = Date.now() + 5000;
    while (run.status !== 'FAILED' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      run = await service.getRun(runId);
    }
    expect(run.status).toBe('FAILED');
    expect(run.errorMessage).toContain('FakePopulationProvider');
  });

  it('BRF-019H DEL 11: listRuns() filtrerar på kommun (scopeValue) när municipality anges', async () => {
    const seed = Date.now() + 42_000;
    const municipalityA = `Testkommun-${seed}-A`;
    const municipalityB = `Testkommun-${seed}-B`;
    const runA = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipalityA,
      },
    });
    const runB = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeType: 'MUNICIPALITY',
        scopeValue: municipalityB,
      },
    });
    createdRunIds.push(runA.id, runB.id);

    const { service } = buildService();
    const filtered = await service.listRuns({ municipality: municipalityA });
    expect(filtered.items.map((r) => r.id)).toEqual([runA.id]);
    expect(filtered.total).toBe(1);
  });

  describe('BRF-019C: asynkron körning (fire-and-forget)', () => {
    it('start() returnerar omedelbart (väntar INTE på att bakgrundskörningen slutförs) och kan följas till FAILED via GET-status', async () => {
      // Medvetet INGET facit för "Partille" i FakePopulationProvider ->
      // fetchMunicipality() kastar direkt. Detta låter oss verifiera HELA
      // den riktiga start()-vägen (allowlist, konflikt-spärr, fire-and-
      // forget-uppstart, felhantering) mot den enda tillåtna produktions-
      // kommunen UTAN att någonsin skriva till Brf/BrfCandidate/Source -
      // felet kastas innan execute() hinner skriva något alls.
      const { service } = buildService();

      const before = Date.now();
      const { runId } = await service.start('Partille');
      const startReturnDurationMs = Date.now() - before;
      createdRunIds.push(runId);

      // Hela poängen med fire-and-forget: start() väntar INTE in
      // bakgrundsloopen - den ska returnera nästan omedelbart.
      expect(startReturnDurationMs).toBeLessThan(1000);

      let run = await service.getRun(runId);
      const deadline = Date.now() + 5000;
      while (run.status !== 'FAILED' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        run = await service.getRun(runId);
      }

      expect(run.status).toBe('FAILED');
      expect(run.errorMessage).toContain('FakePopulationProvider');

      const leakedCandidates = await prisma.brfCandidate.count({
        where: { discoveredInRunId: runId },
      });
      expect(leakedCandidates).toBe(0); // inget skrevs - felet kastades före all skrivning
    });

    it('start() blockerar en ny körning om en Population Discovery-körning för SAMMA kommun redan pågår', async () => {
      const decoy = await prisma.brfPopulationDiscoveryRun.create({
        data: {
          source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
          scopeType: 'MUNICIPALITY',
          scopeValue: 'Partille',
          status: 'RUNNING',
        },
      });
      try {
        const { service } = buildService();
        await expect(service.start('Partille')).rejects.toThrow(/pågår redan/);
      } finally {
        await prisma.brfPopulationDiscoveryRun.delete({
          where: { id: decoy.id },
        });
      }
    });

    it('onModuleInit(): en RUNNING-körning kvarlämnad av en tidigare processuppstart markeras FAILED (orphan-återhämtning, samma princip som BulkDiscoveryService)', async () => {
      const seed = Date.now() + 9500;
      const municipality = `Testkommun-${seed}`;
      const run = await prisma.brfPopulationDiscoveryRun.create({
        data: {
          source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
          scopeType: 'MUNICIPALITY',
          scopeValue: municipality,
          status: 'RUNNING',
        },
      });
      createdRunIds.push(run.id);
      const { service } = buildService();

      await service.onModuleInit();

      const after = await prisma.brfPopulationDiscoveryRun.findUniqueOrThrow({
        where: { id: run.id },
      });
      expect(after.status).toBe('FAILED');
      expect(after.errorMessage).toContain('serveromstart');
    });
  });

  describe('BrfCandidateService.list() - filter/sortering/paginering', () => {
    const seed = Date.now() + 8000;
    const municipality = `Testkommun-${seed}`;
    let candidateService: BrfCandidateService;

    beforeAll(async () => {
      candidateService = new BrfCandidateService(
        prisma,
        new ScbDiscrepancyService(prisma, null),
      );
      await prisma.brfCandidate.createMany({
        data: [
          {
            organisationNumber: uniqueOrgNumber(seed + 1),
            name: 'Brf Alfa',
            municipality,
            candidateStatus: 'PENDING',
            identityConfidence: 'HIGH',
          },
          {
            organisationNumber: uniqueOrgNumber(seed + 2),
            name: 'Brf Beta',
            municipality,
            candidateStatus: 'PENDING',
            identityConfidence: 'LOW',
          },
          {
            organisationNumber: uniqueOrgNumber(seed + 3),
            name: 'Brf Gamma',
            municipality,
            candidateStatus: 'REJECTED',
            identityConfidence: 'MEDIUM',
          },
          // BRF-019G §4: fixturer för de nya verificationOutcome/
          // nameConflict-filtren - medvetet skilda kolumner från
          // candidateStatus/identityConfidence ovan.
          {
            organisationNumber: uniqueOrgNumber(seed + 4),
            name: 'Brf Delta',
            municipality,
            candidateStatus: 'PENDING',
            identityConfidence: 'HIGH',
            verificationOutcome: 'VERIFIED_BRF',
            nameConflict: true,
            bolagsverketName: 'Bostadsrättsföreningen Helt Annat Namn',
          },
          {
            organisationNumber: null,
            name: 'Brf Epsilon',
            municipality,
            candidateStatus: 'PENDING',
            identityConfidence: 'VERY_HIGH',
            verificationOutcome: 'NOT_VERIFIABLE',
          },
        ],
      });
    });

    it('filtrerar på status', async () => {
      const res = await candidateService.list({
        municipality,
        status: 'REJECTED',
      });
      expect(res.items).toHaveLength(1);
      expect(res.items[0].name).toBe('Brf Gamma');
    });

    it('filtrerar på identityConfidence', async () => {
      const res = await candidateService.list({
        municipality,
        identityConfidence: 'LOW',
      });
      expect(res.items.map((i) => i.name)).toEqual(['Brf Beta']);
    });

    it('fritextsöker på namn', async () => {
      const res = await candidateService.list({ municipality, search: 'Alfa' });
      expect(res.items.map((i) => i.name)).toEqual(['Brf Alfa']);
    });

    it('paginerar databas-sidigt', async () => {
      const page1 = await candidateService.list({
        municipality,
        page: 1,
        pageSize: 2,
      });
      expect(page1.items).toHaveLength(2);
      expect(page1.total).toBe(5);
      expect(page1.totalPages).toBe(3);
      const page2 = await candidateService.list({
        municipality,
        page: 2,
        pageSize: 2,
      });
      expect(page2.items).toHaveLength(2);
    });

    it('sorterar explicit på namn (A-Ö)', async () => {
      const res = await candidateService.list({
        municipality,
        sortBy: 'name',
        sortOrder: 'asc',
      });
      expect(res.items.map((i) => i.name)).toEqual([
        'Brf Alfa',
        'Brf Beta',
        'Brf Delta',
        'Brf Epsilon',
        'Brf Gamma',
      ]);
    });

    it('getSummary räknar status korrekt', async () => {
      const summary = await candidateService.getSummary();
      expect(summary.byStatus.PENDING).toBeGreaterThanOrEqual(2);
      expect(summary.byStatus.REJECTED).toBeGreaterThanOrEqual(1);
    });

    it('BRF-019G: filtrerar på verificationOutcome (medvetet skilt från candidateStatus)', async () => {
      const res = await candidateService.list({
        municipality,
        verificationOutcome: 'VERIFIED_BRF',
      });
      expect(res.items.map((i) => i.name)).toEqual(['Brf Delta']);
    });

    it('BRF-019G: filtrerar på NOT_VERIFIABLE-utfall', async () => {
      const res = await candidateService.list({
        municipality,
        verificationOutcome: 'NOT_VERIFIABLE',
      });
      expect(res.items.map((i) => i.name)).toEqual(['Brf Epsilon']);
    });

    it('BRF-019G: filtrerar på nameConflict=true', async () => {
      const res = await candidateService.list({
        municipality,
        nameConflict: true,
      });
      expect(res.items.map((i) => i.name)).toEqual(['Brf Delta']);
    });

    it('BRF-019G: filtrerar på nameConflict=false (utesluter INTE rader utan verifiering)', async () => {
      const res = await candidateService.list({
        municipality,
        nameConflict: false,
      });
      // Samtliga UTOM Brf Delta (som är den enda med nameConflict=true) -
      // nameConflict default:ar till false på DB-nivå, så även overifierade
      // rader (t.ex. Alfa/Beta/Gamma) räknas korrekt som nameConflict=false.
      expect(res.items.map((i) => i.name).sort()).toEqual(
        ['Brf Alfa', 'Brf Beta', 'Brf Epsilon', 'Brf Gamma'].sort(),
      );
    });

    it('BRF-019G: verificationOutcome och candidateStatus kan kombineras fritt (t.ex. PENDING + VERIFIED_BRF + nameConflict=false)', async () => {
      const res = await candidateService.list({
        municipality,
        status: 'PENDING',
        verificationOutcome: 'VERIFIED_BRF',
        nameConflict: false,
      });
      // Delta är VERIFIED_BRF men har nameConflict=true, så den ska INTE
      // matcha detta filter - kombinationen ska ge noll träffar här.
      expect(res.items).toHaveLength(0);
    });

    it('okänt candidate-id ger NotFoundException', async () => {
      await expect(
        candidateService.findOne('does-not-exist'),
      ).rejects.toThrow();
    });
  });

  describe('BRF-019E: Bolagsverket Verification Gate', () => {
    function buildVerifiedService(
      resultsByMunicipality: Map<string, PopulationFetchResult>,
      fakeVerification: FakeVerificationService,
    ) {
      const provider = new FakePopulationProvider(resultsByMunicipality);
      const candidateService = new BrfCandidateService(
        prisma,
        new ScbDiscrepancyService(prisma, null),
      );
      const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
      const service = new BrfPopulationDiscoveryService(
        prisma,
        provider as never,
        candidateService,
        fakeVerification as unknown as BolagsverketCandidateVerificationService,
        scopeAuthorization,
      );
      return { service, candidateService };
    }

    async function runOnce(
      service: BrfPopulationDiscoveryService,
      municipality: string,
    ) {
      const run = await prisma.brfPopulationDiscoveryRun.create({
        data: {
          source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
          scopeType: 'MUNICIPALITY',
          scopeValue: municipality,
          status: 'RUNNING',
        },
      });
      createdRunIds.push(run.id);
      await (
        service as unknown as {
          execute: (runId: string, m: string) => Promise<void>;
        }
      ).execute(run.id, municipality);
      return run.id;
    }

    function fetchResultFor(
      record: PopulationRecordInput,
    ): PopulationFetchResult {
      return {
        records: [record],
        datasetVersion: null,
        quality: emptyPopulationFetchQuality(),
        errorSamples: [],
        cancelled: false,
      };
    }

    function newRecord(
      overrides: Partial<PopulationRecordInput> = {},
    ): PopulationRecordInput {
      return {
        organisationNumber: null,
        name: 'Brf Verifieringstest',
        organisationForm: null,
        municipality: null,
        municipalityCode: null,
        county: null,
        address: null,
        postalCode: null,
        city: null,
        registrationDate: null,
        sourceStatus: null,
        sourceRecordIdentity: null,
        ...overrides,
      };
    }

    it('VERIFIED_BRF: skapar en normal PENDING-kandidat med verifieringsfälten satta (INTE auto-godkänd)', async () => {
      const seed = Date.now() + 20000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          organisationNumberRequested: org,
          bolagsverketName: 'Bostadsrättsföreningen Verifieringstest',
        }),
      );
      const { service } = buildVerifiedService(
        new Map([
          [
            municipality,
            fetchResultFor(newRecord({ organisationNumber: org })),
          ],
        ]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(candidate.candidateStatus).toBe('PENDING'); // §2: INTE auto-godkänd
      expect(candidate.verificationOutcome).toBe('VERIFIED_BRF');
      expect(candidate.bolagsverketName).toBe(
        'Bostadsrättsföreningen Verifieringstest',
      );
      expect(candidate.verifiedAt).not.toBeNull();
      expect(fake.calls).toEqual([org]);
    });

    it('NOT_BRF: blir INTE en normal PENDING-kandidat, men observationen bevaras (§3)', async () => {
      const seed = Date.now() + 21000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'NOT_BRF',
          organisationNumberRequested: org,
          bolagsverketName: 'Solkatten i Lerum ekonomiska förening',
          bolagsverketOrganisationForm: 'Ekonomisk förening',
          bolagsverketOrganisationFormKod: 'EK',
        }),
      );
      const { service } = buildVerifiedService(
        new Map([
          [
            municipality,
            fetchResultFor(
              newRecord({ organisationNumber: org, name: 'Brf Felklassad' }),
            ),
          ],
        ]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
        include: { evidence: true },
      });
      expect(candidate.candidateStatus).toBe('NOT_BRF');
      expect(candidate.candidateStatus).not.toBe('PENDING');
      expect(candidate.name).toBe('Brf Felklassad'); // observerat namn bevarat
      expect(candidate.organisationNumber).toBe(org); // org.nr bevarat
      expect(candidate.bolagsverketName).toBe(
        'Solkatten i Lerum ekonomiska förening',
      );
      expect(candidate.bolagsverketOrganisationForm).toBe('Ekonomisk förening');
      expect(candidate.verifiedAt).not.toBeNull(); // verifieringstidpunkt bevarad
      expect(
        candidate.evidence.some(
          (e) => e.type === 'BOLAGSVERKET_VERIFICATION_REJECTED',
        ),
      ).toBe(true);

      const summary = await prisma.brfCandidate.groupBy({
        by: ['candidateStatus'],
        where: { municipality },
        _count: { _all: true },
      });
      expect(
        summary.find((s) => s.candidateStatus === 'PENDING'),
      ).toBeUndefined();
    });

    it('NOT_FOUND är INTE samma som NOT_BRF - kandidaten förblir PENDING för uppföljning', async () => {
      const seed = Date.now() + 22000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'NOT_FOUND',
          organisationNumberRequested: org,
        }),
      );
      const { service } = buildVerifiedService(
        new Map([
          [
            municipality,
            fetchResultFor(newRecord({ organisationNumber: org })),
          ],
        ]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(candidate.candidateStatus).toBe('PENDING');
      expect(candidate.verificationOutcome).toBe('NOT_FOUND');
    });

    it('saknat organisationsnummer -> NOT_VERIFIABLE, kandidaten bevaras för manuell granskning, INGET Bolagsverket-anrop', async () => {
      const seed = Date.now() + 23000;
      const municipality = `Testkommun-${seed}`;
      const fake = new FakeVerificationService();
      const { service } = buildVerifiedService(
        new Map([
          [
            municipality,
            fetchResultFor(newRecord({ organisationNumber: null })),
          ],
        ]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(candidate.candidateStatus).toBe('PENDING');
      expect(candidate.verificationOutcome).toBe('NOT_VERIFIABLE');
      expect(candidate.identityConfidence).toBe('LOW');
      expect(fake.calls).toEqual([]); // inget nätverksanrop
    });

    it('BRF-055B DEL 7: Bolagsverkets registrerade adress (street/postalCode/postalCity/careOf) persisteras på BrfCandidate vid VERIFIED_BRF', async () => {
      const seed = Date.now() + 23500;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'VERIFIED_BRF',
          organisationNumberRequested: org,
          bolagsverketStreet: 'Box 24016',
          bolagsverketPostalCode: '40022',
          bolagsverketPostalCity: 'GÖTEBORG',
          bolagsverketCareOf: 'c/o Bredablick Förvaltning',
        }),
      );
      const { service } = buildVerifiedService(
        new Map([
          [
            municipality,
            fetchResultFor(newRecord({ organisationNumber: org })),
          ],
        ]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(candidate.bolagsverketStreet).toBe('Box 24016');
      expect(candidate.bolagsverketPostalCode).toBe('40022');
      expect(candidate.bolagsverketPostalCity).toBe('GÖTEBORG');
      expect(candidate.bolagsverketCareOf).toBe('c/o Bredablick Förvaltning');
    });

    it('org.nr-mismatch i Bolagsverkets svar -> IDENTITY_CONFLICT, CONFLICT-confidence, INGEN länk till en befintlig Brf', async () => {
      const seed = Date.now() + 24000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'IDENTITY_CONFLICT',
          organisationNumberRequested: org,
          bolagsverketRawOrganisationNumber: uniqueOrgNumber(seed + 99),
        }),
      );
      const { service } = buildVerifiedService(
        new Map([
          [
            municipality,
            fetchResultFor(newRecord({ organisationNumber: org })),
          ],
        ]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(candidate.candidateStatus).toBe('IDENTITY_CONFLICT');
      expect(candidate.identityConfidence).toBe('CONFLICT');
      expect(candidate.verificationOutcome).toBe('IDENTITY_CONFLICT');
      expect(candidate.linkedBrfId).toBeNull(); // detta är INTE ett ExistingBrfMatcher-konflikt-fall
    });

    it('LOOKUP_ERROR: kan retryas vid en ny körning - ett andra Bolagsverket-anrop görs faktiskt', async () => {
      const seed = Date.now() + 25000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'LOOKUP_ERROR',
          organisationNumberRequested: org,
          errorMessage: 'timeout',
        }),
      );
      const fetchResult = fetchResultFor(
        newRecord({ organisationNumber: org }),
      );
      const { service } = buildVerifiedService(
        new Map([[municipality, fetchResult]]),
        fake,
      );

      await runOnce(service, municipality);
      const afterFirst = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(afterFirst.candidateStatus).toBe('PENDING');
      expect(afterFirst.verificationOutcome).toBe('LOOKUP_ERROR');
      expect(fake.calls).toEqual([org]);

      // Ny körning, samma facit-karta men nu med ett LYCKAT utfall för
      // samma org.nr - simulerar att felet var övergående.
      fake.setResult(
        org,
        verificationResult({
          outcome: 'VERIFIED_BRF',
          organisationNumberRequested: org,
        }),
      );
      await runOnce(service, municipality);

      const afterSecond = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: afterFirst.id },
      });
      expect(afterSecond.verificationOutcome).toBe('VERIFIED_BRF');
      expect(afterSecond.candidateStatus).toBe('PENDING');
      expect(fake.calls).toEqual([org, org]); // FAKTISKT retryat, inte bara hoppat över
    });

    it('mänsklig kandidatstatus (APPROVED) överlever en LOOKUP_ERROR-retry även om retryn ger NOT_BRF', async () => {
      const seed = Date.now() + 26000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'LOOKUP_ERROR',
          organisationNumberRequested: org,
        }),
      );
      const fetchResult = fetchResultFor(
        newRecord({ organisationNumber: org }),
      );
      const { service, candidateService } = buildVerifiedService(
        new Map([[municipality, fetchResult]]),
        fake,
      );

      await runOnce(service, municipality);
      const created = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      await candidateService.approve(created.id); // en människa godkänner TROTS LOOKUP_ERROR

      fake.setResult(
        org,
        verificationResult({
          outcome: 'NOT_BRF',
          organisationNumberRequested: org,
          bolagsverketOrganisationForm: 'Ekonomisk förening',
        }),
      );
      await runOnce(service, municipality);

      const after = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: created.id },
      });
      // Statusen fick INTE flippas till NOT_BRF - en människa har redan beslutat.
      expect(after.candidateStatus).toBe('APPROVED');
      // Men den informativa verifieringsdatan uppdaterades ändå.
      expect(after.verificationOutcome).toBe('NOT_BRF');
      expect(fake.calls).toEqual([org, org]);
    });

    it('idempotens: en redan VERIFIED_BRF-kandidat verifieras ALDRIG igen vid re-observation (inget extra Bolagsverket-anrop)', async () => {
      const seed = Date.now() + 27000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'VERIFIED_BRF',
          organisationNumberRequested: org,
        }),
      );
      const fetchResult = fetchResultFor(
        newRecord({ organisationNumber: org }),
      );
      const { service } = buildVerifiedService(
        new Map([[municipality, fetchResult]]),
        fake,
      );

      await runOnce(service, municipality);
      await runOnce(service, municipality);
      await runOnce(service, municipality);

      expect(fake.calls).toEqual([org]); // ETT enda anrop trots tre körningar
      const candidates = await prisma.brfCandidate.findMany({
        where: { municipality },
      });
      expect(candidates).toHaveLength(1); // fortfarande ingen dubblettkandidat
    });

    it('serveromstart/orphan-återhämtning under en pågående verifiering orsakar ingen dubblettkandidat vid omstart', async () => {
      const seed = Date.now() + 28000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      fake.setResult(
        org,
        verificationResult({
          outcome: 'VERIFIED_BRF',
          organisationNumberRequested: org,
        }),
      );
      const fetchResult = fetchResultFor(
        newRecord({ organisationNumber: org }),
      );
      const { service } = buildVerifiedService(
        new Map([[municipality, fetchResult]]),
        fake,
      );

      // Simulerar en körning som avbryts (t.ex. serveromstart) medan den är RUNNING.
      const orphanRun = await prisma.brfPopulationDiscoveryRun.create({
        data: {
          source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
          scopeType: 'MUNICIPALITY',
          scopeValue: municipality,
          status: 'RUNNING',
        },
      });
      createdRunIds.push(orphanRun.id);

      await service.onModuleInit(); // "processuppstart" - markerar orphanRun FAILED
      const afterRecovery =
        await prisma.brfPopulationDiscoveryRun.findUniqueOrThrow({
          where: { id: orphanRun.id },
        });
      expect(afterRecovery.status).toBe('FAILED');

      // En människa startar om körningen manuellt.
      await runOnce(service, municipality);

      const candidates = await prisma.brfCandidate.findMany({
        where: { municipality },
      });
      expect(candidates).toHaveLength(1); // ingen dubblett skapad av orphan-hanteringen
      expect(fake.calls).toEqual([org]); // exakt ETT verifieringsanrop, inte ett per (misslyckat) körningsförsök
    });

    it('Bolagsverkets postort/adress påverkar aldrig kommunmatchning - kandidatens kommun förblir källans egen scope-kommun', async () => {
      const seed = Date.now() + 29000;
      const municipality = `Testkommun-${seed}`;
      const org = uniqueOrgNumber(seed + 1);
      const fake = new FakeVerificationService();
      // Bolagsverkets svar innehåller MEDVETET inget kommun-/ortfält -
      // BolagsverketVerificationResult har strukturellt inget sådant fält
      // (se organisation-mapper.ts: municipality är alltid null för
      // Bolagsverket-data) - detta test bekräftar att kandidatens egen
      // `municipality` uteslutande kommer från källans scope, oavsett vad
      // som fanns i Bolagsverkets svar.
      fake.setResult(
        org,
        verificationResult({
          outcome: 'VERIFIED_BRF',
          organisationNumberRequested: org,
          bolagsverketName: 'Bostadsrättsföreningen Postort-oberoende',
        }),
      );
      const fetchResult = fetchResultFor(
        newRecord({ organisationNumber: org, name: 'Brf Postort-oberoende' }),
      );
      const { service } = buildVerifiedService(
        new Map([[municipality, fetchResult]]),
        fake,
      );

      await runOnce(service, municipality);

      const candidate = await prisma.brfCandidate.findFirstOrThrow({
        where: { municipality },
      });
      expect(candidate.municipality).toBe(municipality); // ENDAST källans scope-kommun
    });
  });
});
