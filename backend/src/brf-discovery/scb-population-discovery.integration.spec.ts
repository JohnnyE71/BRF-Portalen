import 'dotenv/config';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import {
  ScbPopulationDiscoveryService,
  ScbPreviewRunSummary,
} from './scb-population-discovery.service';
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
 * BRF-023B DEL 31: helt mockad vid SCB-gränsen (aldrig ett riktigt
 * certifikat/nätverksanrop) - men mot en RIKTIG PrismaService (dev-databasen)
 * för själva orkestreringslogiken, EXAKT samma etablerade mönster som
 * brf-population-preview.integration.spec.ts/brf-discovery.integration.spec.ts
 * (se de filerna för den fulla motiveringen: en fejkad DB skulle inte
 * fånga verkliga constraint-/transaktionsbeteenden i BrfCandidateService).
 *
 * En riktig, unik testkommun seedas i Municipality (kod "9800"+slumpad
 * suffix) - isolerar HELT från riktiga kommuner (Askersund m.fl.) samtidigt
 * som DEL 3:s krav ("en äkta kod från det officiella registret, aldrig
 * påhittad") testas genuint.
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

/** Löser count/fetch med i förväg konfigurerade facit - kastar vid oväntat anrop (fångar dubbelanrop/felaktig ordning). */
class FakeScbProvider {
  private nextCount: { count: number; tooLarge: boolean } | null = null;
  private nextFetch: PopulationFetchResult | null = null;
  private gatePromise: Promise<void> | null = null;
  private gateResolve: (() => void) | null = null;
  fetchCalls = 0;
  countCalls = 0;

  setNextCount(count: number) {
    this.nextCount = { count, tooLarge: count > 2000 };
  }

  setNextFetch(result: PopulationFetchResult) {
    this.nextFetch = result;
  }

  /** Gatear NÄSTA fetchMunicipality-anrop - låter ett test observera RUNNING/count-klar innan fetchen fortsätter (samma mönster som FakeGatedPopulationProvider). */
  gateNextFetch(): void {
    this.gatePromise = new Promise((resolve) => {
      this.gateResolve = resolve;
    });
  }

  openGate(): void {
    this.gateResolve?.();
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

  async fetchMunicipality(
    municipalityCode: string,
    options?: { isCancelled?: () => Promise<boolean> | boolean },
  ): Promise<PopulationFetchResult> {
    this.fetchCalls += 1;
    if (this.gatePromise) await this.gatePromise;
    if (await options?.isCancelled?.()) {
      return resultOf([], { cancelled: true });
    }
    if (!this.nextFetch) {
      throw new Error(
        `FakeScbProvider: inget konfigurerat fetch-facit för "${municipalityCode}".`,
      );
    }
    return this.nextFetch;
  }
}

function randomOrgNumber(): string {
  // Luhn-giltiga testnummer i ett tydligt testintervall (samma stil som
  // brf-discovery.integration.spec.ts) - aldrig ett riktigt organisationsnummer.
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
  return nineDigitsPlusAny.slice(0, 9) + String(check);
}

async function waitForTerminalStatus(
  service: ScbPopulationDiscoveryService,
  id: string,
  mode: 'preview' | 'discovery',
  timeoutMs = 5000,
): Promise<
  | ScbPreviewRunSummary
  | Awaited<ReturnType<ScbPopulationDiscoveryService['getScbRun']>>
> {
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

describe('BRF-023B: ScbPopulationDiscoveryService', () => {
  let prisma: PrismaService;
  let municipalityCode: string;
  let municipalityName: string;
  const createdRunIds: string[] = [];
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];
  const createdMunicipalityIds: string[] = [];
  const createdAuthorizationIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-6);
    municipalityCode = `98${suffix.slice(0, 2)}`;
    municipalityName = `Testkommun-Scb-${suffix}`;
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
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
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
      // SCB-) tester - en tom stub räcker, ingen av dem anropar
      // startCombinedDiscovery().
      {} as unknown as SvenskBrfPopulationProvider,
    );
  }

  it('startScbPreview() returnerar omedelbart PENDING och slutförs sedan asynkront', async () => {
    const provider = new FakeScbProvider();
    provider.setNextCount(1);
    provider.setNextFetch(resultOf([emptyRecord({ name: 'Brf Omedelbar' })]));
    const service = buildService(provider);

    const started = Date.now();
    const { id, status } = await service.startScbPreview(municipalityName);
    const elapsedMs = Date.now() - started;
    createdRunIds.push(id);

    expect(status).toBe('PENDING');
    expect(elapsedMs).toBeLessThan(500);

    const completed = await waitForTerminalStatus(service, id, 'preview');
    expect(completed.status).toBe('COMPLETED');
  });

  it('DEL 5: count > 2000 blockerar - fetch anropas ALDRIG, run FAILED med blockedTooLarge=true', async () => {
    const provider = new FakeScbProvider();
    provider.setNextCount(2001);
    const service = buildService(provider);

    const { id } = await service.startScbPreview(municipalityName);
    createdRunIds.push(id);

    const completed = (await waitForTerminalStatus(
      service,
      id,
      'preview',
    )) as ScbPreviewRunSummary;
    expect(completed.status).toBe('FAILED');
    expect(completed.blockedTooLarge).toBe(true);
    expect(completed.errorMessage).toContain('TOO_LARGE');
    expect(completed.populationTotal).toBe(2001);
    expect(provider.fetchCalls).toBe(0);
  });

  it('DEL 30: count/fetch-mismatch ger FAILED med tydligt COUNT_FETCH_MISMATCH-fel, ingen klassificering görs', async () => {
    const provider = new FakeScbProvider();
    provider.setNextCount(5);
    provider.setNextFetch(resultOf([emptyRecord({ name: 'Bara en' })]));
    const service = buildService(provider);

    const { id } = await service.startScbPreview(municipalityName);
    createdRunIds.push(id);

    const completed = (await waitForTerminalStatus(
      service,
      id,
      'preview',
    )) as ScbPreviewRunSummary;
    expect(completed.status).toBe('FAILED');
    expect(completed.errorMessage).toContain('COUNT_FETCH_MISMATCH');
    expect(completed.existingBrfCount).toBe(0);
    expect(completed.newCandidatePotentialCount).toBe(0);
  });

  it('en okänd kommun (ingen Municipality-träff) misslyckas tydligt UTAN att SCB någonsin anropas', async () => {
    const provider = new FakeScbProvider();
    const service = buildService(provider);
    const unknownScope = `Testkommun-Okand-${Date.now()}`;

    const { id } = await service.startScbPreview(unknownScope);
    createdRunIds.push(id);

    const completed = (await waitForTerminalStatus(
      service,
      id,
      'preview',
    )) as ScbPreviewRunSummary;
    expect(completed.status).toBe('FAILED');
    expect(completed.errorMessage).toContain('kunde inte identifieras');
    expect(provider.countCalls).toBe(0);
    expect(provider.fetchCalls).toBe(0);
  });

  it('provider=null (ej konfigurerat certifikat) ger ett tydligt fel, ingen krasch', async () => {
    const service = buildService(null);

    const { id } = await service.startScbPreview(municipalityName);
    createdRunIds.push(id);

    const completed = (await waitForTerminalStatus(
      service,
      id,
      'preview',
    )) as ScbPreviewRunSummary;
    expect(completed.status).toBe('FAILED');
    expect(completed.errorMessage).toContain('inte konfigurerat');

    const config = await service.getScbConfig();
    expect(config.previewEnabled).toBe(false);
  });

  it('DEL 9/10/11: klassificerar EXISTING_BRF / EXISTING_CANDIDATE / NEW_CANDIDATE_POTENTIAL / IDENTITY_CONFLICT / INVALID_ORG_NUMBER ömsesidigt uteslutande', async () => {
    const exactOrgNumber = randomOrgNumber();
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Brf Redan Befintlig',
        organisationNumber: exactOrgNumber,
        municipality: municipalityName,
      },
    });
    createdBrfIds.push(existingBrf.id);

    const conflictOrgNumber = randomOrgNumber();
    const conflictBrf = await prisma.brf.create({
      data: {
        name: 'Brf Annan Kommun',
        organisationNumber: conflictOrgNumber,
        municipality: 'En Helt Annan Kommun',
      },
    });
    createdBrfIds.push(conflictBrf.id);

    const existingCandidateOrgNumber = randomOrgNumber();
    const existingCandidate = await prisma.brfCandidate.create({
      data: {
        name: 'Brf Redan Kandidat',
        organisationNumber: existingCandidateOrgNumber,
        municipality: municipalityName,
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
      },
    });
    createdCandidateIds.push(existingCandidate.id);

    const newOrgNumber = randomOrgNumber();

    const provider = new FakeScbProvider();
    provider.setNextCount(5);
    provider.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Befintlig BRF',
          organisationNumber: exactOrgNumber,
        }),
        emptyRecord({
          name: 'Konflikt-BRF',
          organisationNumber: conflictOrgNumber,
        }),
        emptyRecord({
          name: 'Redan kandidat-BRF',
          organisationNumber: existingCandidateOrgNumber,
        }),
        emptyRecord({ name: 'Helt ny BRF', organisationNumber: newOrgNumber }),
        emptyRecord({ name: 'Utan org.nr', organisationNumber: null }),
      ]),
    );
    const service = buildService(provider);

    const { id } = await service.startScbPreview(municipalityName);
    createdRunIds.push(id);

    const completed = (await waitForTerminalStatus(
      service,
      id,
      'preview',
    )) as ScbPreviewRunSummary;
    expect(completed.status).toBe('COMPLETED');
    expect(completed.populationTotal).toBe(5);
    expect(completed.existingBrfCount).toBe(1);
    expect(completed.identityConflictCount).toBe(1);
    expect(completed.existingCandidateCount).toBe(1);
    expect(completed.newCandidatePotentialCount).toBe(1);
    expect(completed.invalidOrgNumberCount).toBe(1);

    // DEL 12: preview är read-only - ingen ny BrfCandidate/Brf ska ha skapats.
    const stillOnlyOneCandidate = await prisma.brfCandidate.count({
      where: { municipality: municipalityName },
    });
    expect(stillOnlyOneCandidate).toBe(1);

    const items = await service.getScbPreviewItems(id);
    const kinds = items.matches.map((m) => m.matchResult).sort();
    // BRF-023C DEL 4/7: sedan täckningsöversikten (ScbCoverageService)
    // behöver kunna visa VILKET org.nr som matchade en befintlig Brf, sparas
    // EXISTING_BRF nu OCKSÅ som sample-rad (ändrat medvetet i denna sprint -
    // se klasskommentaren vid `classifyAndPersistSamples()`). Tidigare
    // uteslöts EXISTING_BRF ur sample-listan (samma princip som SvenskBRF-
    // flödets exactMatches) - denna assertion uppdaterad i takt med det.
    expect(kinds).toEqual(
      [
        'EXISTING_BRF',
        'EXISTING_CANDIDATE',
        'IDENTITY_CONFLICT',
        'INVALID_ORG_NUMBER',
        'NEW_CANDIDATE_POTENTIAL',
      ].sort(),
    );
  });

  it('DEL 18/24: startScbDiscovery() utan aktiverad DiscoveryScopeAuthorization kastar BadRequestException', async () => {
    const provider = new FakeScbProvider();
    const service = buildService(provider);
    const unauthorizedScope = `${municipalityName}-Ej-Aktiverad`;
    // Klassificeras UNKNOWN (ingen Municipality-träff) - men gaten för
    // isProductionEnabled() ska ändå slå till FÖRE något SCB-anrop.
    await expect(
      service.startScbDiscovery(unauthorizedScope),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('DEL 18-22: startScbDiscovery() skapar kandidater ENDAST för NEW_CANDIDATE_POTENTIAL, är idempotent vid omkörning', async () => {
    const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
    const authorization = await scopeAuthorization.activate(
      BrfPopulationSource.SCB_BUSINESS_REGISTRY,
      municipalityName,
    );
    createdAuthorizationIds.push(authorization.id);

    const newOrgNumber = randomOrgNumber();
    const provider = new FakeScbProvider();
    provider.setNextCount(2);
    provider.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Ny BRF Att Skapa',
          organisationNumber: newOrgNumber,
        }),
        emptyRecord({
          name: 'Utan org.nr - ska hoppas över',
          organisationNumber: null,
        }),
      ]),
    );
    const service = buildService(provider);

    const { runId } = await service.startScbDiscovery(municipalityName);
    createdRunIds.push(runId);
    const completed = await waitForTerminalStatus(service, runId, 'discovery');
    expect(completed.status).toBe('COMPLETED');

    const created = await prisma.brfCandidate.findUnique({
      where: { organisationNumber: newOrgNumber },
    });
    expect(created).not.toBeNull();
    if (created) createdCandidateIds.push(created.id);
    expect(created?.candidateStatus).toBe('PENDING');

    const noCandidateForInvalid = await prisma.brfCandidate.count({
      where: {
        municipality: municipalityName,
        name: 'Utan org.nr - ska hoppas över',
      },
    });
    expect(noCandidateForInvalid).toBe(0);

    // Omkörning (samma facit) - inga dubbletter (org.nr @@unique + upsertFromMatch re-observerar).
    const provider2 = new FakeScbProvider();
    provider2.setNextCount(2);
    provider2.setNextFetch(
      resultOf([
        emptyRecord({
          name: 'Ny BRF Att Skapa',
          organisationNumber: newOrgNumber,
        }),
        emptyRecord({
          name: 'Utan org.nr - ska hoppas över',
          organisationNumber: null,
        }),
      ]),
    );
    const service2 = buildService(provider2);
    const { runId: runId2 } =
      await service2.startScbDiscovery(municipalityName);
    createdRunIds.push(runId2);
    const completed2 = await waitForTerminalStatus(
      service2,
      runId2,
      'discovery',
    );
    expect(completed2.status).toBe('COMPLETED');

    const countAfterRerun = await prisma.brfCandidate.count({
      where: { organisationNumber: newOrgNumber },
    });
    expect(countAfterRerun).toBe(1);
  });

  it('avbrytning: cancelScbPreview() under en pågående hämtning avslutar körningen med CANCELLED', async () => {
    const provider = new FakeScbProvider();
    provider.setNextCount(1);
    provider.gateNextFetch();
    const service = buildService(provider);

    const { id } = await service.startScbPreview(municipalityName);
    createdRunIds.push(id);

    const deadline = Date.now() + 2000;
    while (provider.fetchCalls === 0) {
      if (Date.now() > deadline) {
        throw new Error('fetchMunicipality anropades aldrig innan timeout.');
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    await service.cancelScbPreview(id);
    provider.openGate();

    const completed = (await waitForTerminalStatus(
      service,
      id,
      'preview',
    )) as ScbPreviewRunSummary;
    expect(completed.status).toBe('CANCELLED');
  });
});
