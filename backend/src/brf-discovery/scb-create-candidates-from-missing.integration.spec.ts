import 'dotenv/config';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbPopulationDiscoveryService } from './scb-population-discovery.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { BolagsverketCandidateVerificationService } from './verification/bolagsverket-candidate-verification.service';
import { ScbCoverageService } from './scb-coverage.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import {
  PopulationFetchResult,
  PopulationRecordInput,
  emptyPopulationFetchQuality,
} from './providers/population-provider.interface';
import { BrfPopulationSource } from '../../generated/prisma/client';
import type { ScbBusinessRegistryPopulationProvider } from '../scb-business-registry/population/scb-business-registry-population.provider';
import type { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';

/**
 * BRF-024A DEL 7-11/16/22/34: `ScbPopulationDiscoveryService.
 * createCandidatesFromMissing()` - skapar `BrfCandidate` ENDAST för ett
 * explicit urval av redan klassificerade NEW_CANDIDATE_POTENTIAL-poster
 * från en TIDIGARE COMPLETED förhandsgranskning. Samma mockningsmönster
 * som `scb-population-discovery.integration.spec.ts` (FakeScbProvider,
 * riktig PrismaService).
 */

function emptyRecord(
  overrides: Partial<PopulationRecordInput>,
): PopulationRecordInput {
  return {
    organisationNumber: null,
    name: 'Brf SCB Test',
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

  countMunicipality(
    municipalityCode: string,
  ): Promise<{ count: number; tooLarge: boolean }> {
    this.countCalls += 1;
    if (!this.nextCount) {
      throw new Error(
        `FakeScbProvider: inget konfigurerat count-facit för "${municipalityCode}".`,
      );
    }
    return Promise.resolve(this.nextCount);
  }

  fetchMunicipality(municipalityCode: string): Promise<PopulationFetchResult> {
    this.fetchCalls += 1;
    if (!this.nextFetch) {
      throw new Error(
        `FakeScbProvider: inget konfigurerat fetch-facit för "${municipalityCode}".`,
      );
    }
    return Promise.resolve(this.nextFetch);
  }
}

function randomOrgNumber(): string {
  return String(
    6_900_000_000 + Math.floor(Math.random() * 90_000_000),
  ).padStart(10, '0');
}

async function waitForTerminalStatus(
  service: ScbPopulationDiscoveryService,
  id: string,
  mode: 'preview' | 'discovery',
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run =
      mode === 'preview'
        ? await service.getScbPreviewRun(id)
        : await service.getScbRun(id);
    if (run.status !== 'PENDING' && run.status !== 'RUNNING') return run;
    if (Date.now() > deadline) {
      throw new Error(
        `SCB-run ${id} nådde inget slutstatus inom ${timeoutMs}ms (senast: ${run.status}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('BRF-024A: createCandidatesFromMissing()', () => {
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
    municipalityName = `Testkommun-Missing-${suffix}`;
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

    // BRF-024A: createCandidatesFromMissing() kräver samma
    // DiscoveryScopeAuthorization-gate som startScbDiscovery() - aktivera
    // testkommunen en gång för alla tester i denna fil.
    const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
    const authorization = await scopeAuthorization.activate(
      BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      municipalityName,
    );
    createdAuthorizationIds.push(authorization.id);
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

  function buildService(provider: FakeScbProvider | null) {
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
      provider as unknown as ScbBusinessRegistryPopulationProvider | null,
      candidateService,
      verificationService,
      scopeAuthorization,
      // BRF-052: den kombinerade discoveryn behövs inte av dessa (rena
      // SCB-) tester - en tom stub räcker.
      {} as unknown as SvenskBrfPopulationProvider,
    );
  }

  async function runCompletedPreview(
    service: ScbPopulationDiscoveryService,
  ): Promise<string> {
    const { id } = await service.startScbPreview(municipalityName);
    createdRunIds.push(id);
    await waitForTerminalStatus(service, id, 'preview');
    return id;
  }

  function buildCoverageService(): ScbCoverageService {
    const discrepancy = new ScbDiscrepancyService(prisma, null);
    return new ScbCoverageService(prisma, discrepancy);
  }

  it('DEL 7/9: kastar BadRequestException för en okänd/aldrig startad körning', async () => {
    const service = buildService(new FakeScbProvider());
    await expect(
      service.createCandidatesFromMissing('does-not-exist', ['1234567890']),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('DEL 9: tomt urval avvisas', async () => {
    const provider = new FakeScbProvider();
    provider.setNextCount(0);
    provider.setNextFetch(resultOf([]));
    const service = buildService(provider);
    const previewId = await runCompletedPreview(service);
    await expect(
      service.createCandidatesFromMissing(previewId, []),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('DEL 7/11/22: skapar BrfCandidate ENDAST för NEW_CANDIDATE_POTENTIAL-urvalet, gör INGEN ny SCB-hämtning, skapar aldrig Brf', async () => {
    const missingOrgNumber = randomOrgNumber();
    const existingBrfOrgNumber = randomOrgNumber();
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Redan registrerad BRF',
        organisationNumber: existingBrfOrgNumber,
        municipality: municipalityName,
      },
    });

    const provider = new FakeScbProvider();
    provider.setNextCount(2);
    provider.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Saknad BRF',
          organisationNumber: missingOrgNumber,
        }),
        emptyRecord({
          name: 'Redan registrerad BRF',
          organisationNumber: existingBrfOrgNumber,
        }),
      ]),
    );
    const service = buildService(provider);
    const previewId = await runCompletedPreview(service);

    const fetchCallsBeforeCreate = provider.fetchCalls;
    const countCallsBeforeCreate = provider.countCalls;

    // Väljer BÅDA org.nr - men EXISTING_BRF-org.nr:t ska tyst ignoreras
    // (matchar ingen NEW_CANDIDATE_POTENTIAL-sample), inte krascha.
    const { runId } = await service.createCandidatesFromMissing(previewId, [
      missingOrgNumber,
      existingBrfOrgNumber,
    ]);
    createdRunIds.push(runId);
    const completed = await waitForTerminalStatus(service, runId, 'discovery');
    expect(completed.status).toBe('COMPLETED');

    // DEL 6/9: INGEN ny SCB-hämtning - fetchCalls/countCalls oförändrade.
    expect(provider.fetchCalls).toBe(fetchCallsBeforeCreate);
    expect(provider.countCalls).toBe(countCallsBeforeCreate);

    const created = await prisma.brfCandidate.findUnique({
      where: { organisationNumber: missingOrgNumber },
    });
    expect(created).not.toBeNull();
    if (created) createdCandidateIds.push(created.id);
    expect(created?.candidateStatus).toBe('PENDING');

    // DEL 11: aldrig en Brf skapad av kandidatgenerering.
    const brfCountAfter = await prisma.brf.count({
      where: { organisationNumber: { in: [missingOrgNumber] } },
    });
    expect(brfCountAfter).toBe(0);

    await prisma.brf.delete({ where: { id: existingBrf.id } });
  });

  it('DEL 21: idempotent - samma urval en andra gång skapar 0 nya dubbletter', async () => {
    const orgNumber = randomOrgNumber();
    const provider = new FakeScbProvider();
    provider.setNextCount(1);
    provider.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Idempotent BRF', organisationNumber: orgNumber }),
      ]),
    );
    const service = buildService(provider);
    const previewId = await runCompletedPreview(service);

    const first = await service.createCandidatesFromMissing(previewId, [
      orgNumber,
    ]);
    createdRunIds.push(first.runId);
    await waitForTerminalStatus(service, first.runId, 'discovery');
    const created = await prisma.brfCandidate.findUnique({
      where: { organisationNumber: orgNumber },
    });
    expect(created).not.toBeNull();
    if (created) createdCandidateIds.push(created.id);

    const second = await service.createCandidatesFromMissing(previewId, [
      orgNumber,
    ]);
    createdRunIds.push(second.runId);
    await waitForTerminalStatus(service, second.runId, 'discovery');

    const countAfter = await prisma.brfCandidate.count({
      where: { organisationNumber: orgNumber },
    });
    expect(countAfter).toBe(1);
  });

  it('DEL 16: cross-provider dedupe - en kandidat som dyker upp (t.ex. från SvenskBRF) MELLAN preview och kandidatgenerering ger 0 dubbletter', async () => {
    const orgNumber = randomOrgNumber();

    const provider = new FakeScbProvider();
    provider.setNextCount(1);
    provider.setNextFetch(
      resultOf([
        emptyRecord({ name: 'Samma BRF', organisationNumber: orgNumber }),
      ]),
    );
    const service = buildService(provider);
    // Förhandsgranskningen klassificerar org.nr:t som NEW_CANDIDATE_
    // POTENTIAL - ÄNNU ingen kandidat finns.
    const previewId = await runCompletedPreview(service);

    // En ANNAN källa (SvenskBRF) skapar en kandidat med SAMMA org.nr
    // EFTER förhandsgranskningen men FÖRE kandidatgenereringen - den
    // realistiska race-situationen DEL 16 skyddar mot.
    const preExisting = await prisma.brfCandidate.create({
      data: {
        name: 'Redan skapad av SvenskBRF',
        organisationNumber: orgNumber,
        municipality: municipalityName,
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
      },
    });
    createdCandidateIds.push(preExisting.id);

    const { runId } = await service.createCandidatesFromMissing(previewId, [
      orgNumber,
    ]);
    createdRunIds.push(runId);
    const completed = await waitForTerminalStatus(service, runId, 'discovery');
    expect(completed.status).toBe('COMPLETED');

    // `processCandidateRecords()` gör en FÄRSK `findExistingForRecord()`-
    // kontroll (inte bara litar på preview-klassificeringen) - fångar
    // alltså den nytillkomna kandidaten och skapar INGEN dubblett.
    const countAfter = await prisma.brfCandidate.count({
      where: { organisationNumber: orgNumber },
    });
    expect(countAfter).toBe(1);
  });

  it('DEL 9: max 50 organisationsnummer per anrop', async () => {
    const provider = new FakeScbProvider();
    provider.setNextCount(0);
    provider.setNextFetch(resultOf([]));
    const service = buildService(provider);
    const previewId = await runCompletedPreview(service);
    const tooMany = Array.from({ length: 51 }, () => randomOrgNumber());
    await expect(
      service.createCandidatesFromMissing(previewId, tooMany),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('DEL 25/34: coverage reagerar korrekt efter kandidatgenerering - knownCoverage ökar, registeredCoverage oförändrad (kräver en FÄRSK preview - täckningen är en ögonblicksbild av senaste PREVIEW-körningen, inte live)', async () => {
    const missingOrgNumber = randomOrgNumber();
    const existingBrfOrgNumber = randomOrgNumber();
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Redan registrerad BRF (coverage-test)',
        organisationNumber: existingBrfOrgNumber,
        municipality: municipalityName,
      },
    });

    const provider = new FakeScbProvider();
    provider.setNextCount(2);
    provider.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Saknad BRF (coverage-test)',
          organisationNumber: missingOrgNumber,
        }),
        emptyRecord({
          name: 'Redan registrerad BRF (coverage-test)',
          organisationNumber: existingBrfOrgNumber,
        }),
      ]),
    );
    const service = buildService(provider);
    const coverage = buildCoverageService();

    // Preview 1: baseline - 1 REGISTERED_BRF, 1 MISSING.
    const previewId = await runCompletedPreview(service);
    const before = await coverage.getDetail(municipalityCode);
    expect(before.registeredBrfCount).toBe(1);
    expect(before.missingCount).toBe(1);
    expect(before.knownCoveragePercent).toBe(50);
    expect(before.registeredCoveragePercent).toBe(50);

    const { runId } = await service.createCandidatesFromMissing(previewId, [
      missingOrgNumber,
    ]);
    createdRunIds.push(runId);
    const completed = await waitForTerminalStatus(service, runId, 'discovery');
    expect(completed.status).toBe('COMPLETED');
    const created = await prisma.brfCandidate.findUnique({
      where: { organisationNumber: missingOrgNumber },
    });
    if (created) createdCandidateIds.push(created.id);

    // BRF-024A DEL 24: täckningen är en ögonblicksbild av senaste PREVIEW-
    // körningen (frusen `matchResult` per sample) - en färsk, read-only
    // preview krävs för att se den uppdaterade klassificeringen. Detta är
    // MEDVETET (samma read-only-princip som BRF-023C), inte en bugg.
    const previewId2 = await runCompletedPreview(service);
    const after = await coverage.getDetail(municipalityCode);
    expect(after.runId).toBe(previewId2);
    // DEL 25: registeredCoverage OFÖRÄNDRAD (ingen Brf skapades).
    expect(after.registeredBrfCount).toBe(1);
    expect(after.registeredCoveragePercent).toBe(50);
    // DEL 25: knownCoverage ÖKAR (kandidaten räknas nu som KNOWN_CANDIDATE).
    expect(after.candidateCount).toBe(1);
    expect(after.missingCount).toBe(0);
    expect(after.knownCoveragePercent).toBe(100);

    await prisma.brf.delete({ where: { id: existingBrf.id } });
  });
});
