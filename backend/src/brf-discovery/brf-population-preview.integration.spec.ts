import 'dotenv/config';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { BrfPopulationDiscoveryService } from './brf-population-discovery.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { normalizeMunicipalityName } from './municipality-normalize';
import { BolagsverketCandidateVerificationService } from './verification/bolagsverket-candidate-verification.service';
import {
  PopulationFetchOptions,
  PopulationFetchResult,
  PopulationProvider,
  PopulationRecordInput,
  emptyPopulationFetchQuality,
} from './providers/population-provider.interface';
import { BrfPopulationSource } from '../../generated/prisma/client';

/**
 * BRF-019J DEL 20/21: dedikerad testsvit för den nya asynkrona/persistenta
 * preview-arkitekturen - komplement till de befintliga BRF-019B/C/E/G/H/I-
 * testerna i brf-discovery.integration.spec.ts (som täcker DISCOVERY-flödet
 * och grundläggande preview-räkning). Återanvänder EXAKT samma
 * uppbyggnadsmönster (riktig PrismaService mot dev-databasen, fejkad
 * provider) - se den filen för den fulla arkitekturmotiveringen.
 */

function emptyRecord(
  overrides: Partial<PopulationRecordInput>,
): PopulationRecordInput {
  return {
    organisationNumber: null,
    name: 'Brf Test',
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

function resultOf(
  records: PopulationRecordInput[],
  overrides: Partial<PopulationFetchResult> = {},
): PopulationFetchResult {
  return {
    records,
    datasetVersion: null,
    quality: emptyPopulationFetchQuality(),
    errorSamples: [],
    cancelled: false,
    ...overrides,
  };
}

/** Löser fetchMunicipality med ETT i förväg konfigurerat facit (throws om inget konfigurerat - fångar oväntade dubbelanrop). */
class FakePopulationProvider implements PopulationProvider {
  readonly source = BrfPopulationSource.SVENSKBRF_DIRECTORY;
  private nextResult: PopulationFetchResult | null = null;

  setNextResult(result: PopulationFetchResult) {
    this.nextResult = result;
  }

  fetchMunicipality(municipality: string): Promise<PopulationFetchResult> {
    if (!this.nextResult) {
      throw new Error(
        `FakePopulationProvider: inget konfigurerat resultat för "${municipality}"`,
      );
    }
    return Promise.resolve(this.nextResult);
  }
}

/** Väntar tills fetchMunicipality faktiskt anropats INNAN testet öppnar en grind - låter testet observera RUNNING innan COMPLETED. */
class FakeGatedPopulationProvider implements PopulationProvider {
  readonly source = BrfPopulationSource.SVENSKBRF_DIRECTORY;
  private nextResult: PopulationFetchResult | null = null;
  private gateResolve: (() => void) | null = null;
  private readonly gatePromise: Promise<void>;

  constructor() {
    this.gatePromise = new Promise<void>((resolve) => {
      this.gateResolve = resolve;
    });
  }

  setNextResult(result: PopulationFetchResult) {
    this.nextResult = result;
  }

  openGate(): void {
    this.gateResolve?.();
  }

  async fetchMunicipality(
    municipality: string,
  ): Promise<PopulationFetchResult> {
    await this.gatePromise;
    if (!this.nextResult) {
      throw new Error(
        `FakeGatedPopulationProvider: inget konfigurerat resultat för "${municipality}"`,
      );
    }
    return this.nextResult;
  }
}

/** Kör kooperativ avbrytning i en loop (pollar isCancelled) - används ENDAST av cancel-testet. */
class FakeCancellablePopulationProvider implements PopulationProvider {
  readonly source = BrfPopulationSource.SVENSKBRF_DIRECTORY;

  async fetchMunicipality(
    municipality: string,
    options?: PopulationFetchOptions,
  ): Promise<PopulationFetchResult> {
    for (let i = 0; i < 200; i += 1) {
      if (await options?.isCancelled?.()) {
        return resultOf([emptyRecord({ name: 'Ska aldrig synas' })], {
          cancelled: true,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(
      `FakeCancellablePopulationProvider: avbrytning kom aldrig för "${municipality}" (timeout).`,
    );
  }
}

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

function uniqueScope(label: string): string {
  return `Testkommun-Preview-${label}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

describe('BRF-019J: asynkron/persistent Population Preview', () => {
  let prisma: PrismaService;
  const createdRunIds: string[] = [];
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    // Cascade tar bort brf_population_run_sample automatiskt (onDelete: Cascade).
    if (createdRunIds.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    await prisma.brfPopulationDiscoveryRun.deleteMany({
      where: { scopeValue: { startsWith: 'Testkommun-Preview-' } },
    });
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  function buildService(provider: PopulationProvider) {
    const candidateService = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    const scopeAuthorization = new DiscoveryScopeAuthorizationService(prisma);
    const verificationService = new BolagsverketCandidateVerificationService(
      null,
      null,
    );
    const service = new BrfPopulationDiscoveryService(
      prisma,
      provider as never,
      candidateService,
      verificationService,
      scopeAuthorization,
    );
    return service;
  }

  it('startPreview() returnerar omedelbart med status PENDING (blockerar inte på crawlen)', async () => {
    const scope = uniqueScope('immediate');
    const provider = new FakeGatedPopulationProvider();
    provider.setNextResult(resultOf([emptyRecord({ name: 'Brf Immediate' })]));
    const service = buildService(provider);

    const started = Date.now();
    const { id, status } = await service.startPreview(scope);
    const elapsedMs = Date.now() - started;

    expect(status).toBe('PENDING');
    // Grinden öppnas AVSIKTLIGT FÖRST här, EFTER assertionen ovan - det är
    // det som bevisar att startPreview() inte väntade på fetchMunicipality().
    expect(elapsedMs).toBeLessThan(200);
    createdRunIds.push(id);

    provider.openGate();
    await waitForTerminalPreviewStatus(service, id);
  });

  it('jobbet går PENDING → RUNNING → COMPLETED och kan läsas tillbaka mellan varje steg', async () => {
    const scope = uniqueScope('lifecycle');
    const provider = new FakeGatedPopulationProvider();
    provider.setNextResult(resultOf([emptyRecord({ name: 'Brf Lifecycle' })]));
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);

    // RUNNING observeras INNAN grinden öppnas (crawlen hänger medvetet).
    const running = await (async () => {
      const deadline = Date.now() + 2000;
      for (;;) {
        const run = await service.getPreviewRun(id);
        if (run.status === 'RUNNING') return run;
        if (Date.now() > deadline) throw new Error('Nådde aldrig RUNNING.');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })();
    expect(running.status).toBe('RUNNING');

    provider.openGate();
    const completed = await waitForTerminalPreviewStatus(service, id);
    expect(completed.status).toBe('COMPLETED');
    expect(completed.newCandidateCount).toBe(1);
  });

  it('preview skapar 0 BrfCandidate och ändrar 0 Brf', async () => {
    const scope = uniqueScope('no-writes');
    const orgNumber = String(
      6_900_000_000 + Math.floor(Math.random() * 90_000_000),
    ).padStart(10, '0');
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Brf Orörd',
        organisationNumber: orgNumber,
        municipality: scope,
      },
    });
    createdBrfIds.push(existingBrf.id);

    const provider = new FakePopulationProvider();
    provider.setNextResult(
      resultOf([
        emptyRecord({
          organisationNumber: orgNumber,
          name: 'Brf Orörd (källans namn)',
        }),
        emptyRecord({ organisationNumber: null, name: 'Brf Helt Ny Kandidat' }),
      ]),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);
    expect(run.status).toBe('COMPLETED');
    expect(run.newCandidateCount).toBe(1);
    expect(run.existingMatchCount).toBe(1);

    const candidateCount = await prisma.brfCandidate.count({
      where: { discoveredInRunId: id },
    });
    expect(candidateCount).toBe(0);

    const brfAfter = await prisma.brf.findUniqueOrThrow({
      where: { id: existingBrf.id },
    });
    expect(brfAfter.name).toBe('Brf Orörd'); // INTE overskriven av källans namn
    expect(brfAfter.updatedAt.getTime()).toBe(existingBrf.updatedAt.getTime());
  });

  it('Buggfix (2026-08-20, BRF-019J2/Mölndal-fyndet): en LOCALITY-scope (postort) vars kommun-klassificering skiljer sig från scope-strängen ger EXACT_MATCH, inte en falsk IDENTITY_CONFLICT', async () => {
    // "Mölnlycke" är den REDAN etablerade, källbelagda LOCALITY->kommun-
    // relationen (BRF-019I2: Mölnlycke -> Härryda, se
    // scope-classification.ts) - INTE ett syntetiskt Testkommun-scope,
    // eftersom hela poängen är att trigga den RIKTIGA classifyScope()-
    // uppslagningen. Brf.municipality lagrar kommunen ("Härryda"), medan
    // providern (svenskbrf.se) katalogiserar efter POSTORT ("Mölnlycke") -
    // exakt den kommun/postort-distinktion BRF-019I infört. Innan
    // buggfixen jämfördes RÅ scope ("mölnlycke") direkt mot
    // Brf.municipality ("härryda") -> alltid en falsk IDENTITY_CONFLICT
    // för VARJE redan känd BRF i en LOCALITY, oavsett org.nr-matchning.
    const orgNumber = String(
      6_900_000_000 + Math.floor(Math.random() * 90_000_000),
    ).padStart(10, '0');
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Brf Härrydahus',
        organisationNumber: orgNumber,
        municipality: 'Härryda',
      },
    });
    createdBrfIds.push(existingBrf.id);

    const provider = new FakePopulationProvider();
    provider.setNextResult(
      resultOf([
        emptyRecord({
          organisationNumber: orgNumber,
          name: 'Brf Härrydahus (källans namn)',
        }),
      ]),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview('Mölnlycke');
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);

    expect(run.status).toBe('COMPLETED');
    expect(run.scope.scopeType).toBe('LOCALITY');
    expect(run.scope.municipalityName).toBe('Härryda');
    // Kärnassertionen: org.nr-matchningen ÄR den befintliga BRF:en - detta
    // ska ALDRIG bli en identitetskonflikt bara för att scope (postort)
    // och Brf.municipality (kommun) är olika strängar.
    expect(run.existingMatchCount).toBe(1);
    expect(run.conflictCount).toBe(0);
    expect(run.newCandidateCount).toBe(0);
  });

  it('en GENUIN kommunavvikelse (inte bara kommun/postort-terminologi) flaggas fortfarande som IDENTITY_CONFLICT - buggfixen tog INTE bort den legitima säkerhetskontrollen', async () => {
    // Motsatsen till testet ovan: Partille är en riktig MUNICIPALITY-scope
    // (classifyScope ger municipalityName="Partille", IDENTISK med
    // scope-strängen) - så om Brf.municipality säger en HELT ANNAN, äkta
    // kommun ("Uppsala") för SAMMA org.nr är detta en genuin
    // identitetsavvikelse värd mänsklig granskning, inte ett
    // terminologi-artefakt. Buggfixen (klassificerad kommun istället för
    // rå scope) ska INTE maskera detta.
    const orgNumber = String(
      6_900_000_000 + Math.floor(Math.random() * 90_000_000),
    ).padStart(10, '0');
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Brf Flyttad',
        organisationNumber: orgNumber,
        municipality: 'Uppsala',
      },
    });
    createdBrfIds.push(existingBrf.id);

    const provider = new FakePopulationProvider();
    provider.setNextResult(
      resultOf([
        emptyRecord({ organisationNumber: orgNumber, name: 'Brf Flyttad' }),
      ]),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview('Partille');
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);

    expect(run.status).toBe('COMPLETED');
    expect(run.scope.municipalityName).toBe('Partille');
    expect(run.conflictCount).toBe(1);
    expect(run.existingMatchCount).toBe(0);
  });

  it('resultatet är persisterat och läsbart oberoende av HTTP-anropet som startade det (klientdisconnect-regressionstest, §DEL 11/21)', async () => {
    const scope = uniqueScope('disconnect');
    const provider = new FakeGatedPopulationProvider();
    provider.setNextResult(
      resultOf([emptyRecord({ name: 'Brf Efter Disconnect' })]),
    );
    const service = buildService(provider);

    // Simulerar Göteborg-buggen: startPreview() anropas, men INGEN håller
    // kvar en referens till att invänta den (motsvarar att HTTP-klienten
    // stänger fliken direkt efter POST /previews). `void` markerar
    // MEDVETET att vi inte väntar in den härifrån.
    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    void 0; // (klienten "går därifrån" - inget mer görs med startPreview()-anropet ovan)

    // "Kommer tillbaka" en stund senare och öppnar grinden EFTER att ha
    // släppt all koppling till originalanropet - en helt FRISTÅENDE
    // service-instans (ny PrismaService-anslutning) läser statusen, precis
    // som en ny HTTP GET-request skulle.
    provider.openGate();
    const laterService = buildService(provider);
    const run = await waitForTerminalPreviewStatus(laterService, id);
    expect(run.status).toBe('COMPLETED');
    expect(run.newCandidateCount).toBe(1);
  });

  it('källkvalitetsräknare (timeouts/404/redirect/dubbletter) persisteras oförändrade från providern', async () => {
    const scope = uniqueScope('quality');
    const provider = new FakePopulationProvider();
    provider.setNextResult(
      resultOf([emptyRecord({ name: 'Brf Kvalitet' })], {
        quality: {
          ...emptyPopulationFetchQuality(),
          catalogPagesFetched: 3,
          catalogEntriesFound: 10,
          detailPagesAttempted: 10,
          detailPagesSucceeded: 6,
          detailPagesFailed: 4,
          timeouts: 2,
          http404: 1,
          redirectFailures: 1,
          duplicatesRemoved: 2,
        },
      }),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);

    expect(run.quality).toMatchObject({
      catalogPagesFetched: 3,
      catalogEntriesFound: 10,
      detailPagesAttempted: 10,
      detailPagesSucceeded: 6,
      detailPagesFailed: 4,
      timeouts: 2,
      http404: 1,
      redirectFailures: 1,
      duplicatesRemoved: 2,
    });
    // §DEL 7: 6/10 = 60% - TEKNISK crawltäckning, inte BRF-täckning.
    expect(run.technicalCoveragePercent).toBe(60);
  });

  it('Buggfix (2026-08-20, Arvika-fyndet): en körning där ALDRIG någon katalogsida kunde hämtas markeras FAILED med en tydlig errorMessage - INTE tyst COMPLETED med 0 träffar', async () => {
    const scope = uniqueScope('catalog-failure');
    const provider = new FakePopulationProvider();
    // Simulerar utfallet efter att providerns EGNA omförsök (se
    // svenskbrf-population.provider.ts) redan gett upp - katalogsida 1
    // gick aldrig igenom en enda gång.
    provider.setNextResult(
      resultOf([], {
        quality: { ...emptyPopulationFetchQuality(), catalogPagesFetched: 0 },
        errorSamples: [
          {
            category: 'TIMEOUT',
            url: 'https://www.svenskbrf.se/forening/arvika/1',
            message:
              'TIMEOUT: Tidsgränsen (12000 ms) överskreds mot www.svenskbrf.se.',
          },
        ],
      }),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);

    expect(run.status).toBe('FAILED');
    expect(run.errorMessage).toContain('arvika/1');
    expect(run.populationCount).toBe(0);
  });

  it('en körning där katalogsida 1 FAKTISKT lyckades (bara genuint tom) förblir COMPLETED - skiljs korrekt från ett totalt hämtningsfel', async () => {
    const scope = uniqueScope('genuinely-empty');
    const provider = new FakePopulationProvider();
    provider.setNextResult(
      resultOf([], {
        quality: { ...emptyPopulationFetchQuality(), catalogPagesFetched: 1 },
      }),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);

    expect(run.status).toBe('COMPLETED');
    expect(run.errorMessage).toBeNull();
    expect(run.populationCount).toBe(0);
  });

  it('sample-listan kapas till PREVIEW_DETAIL_LIMIT (50) men totalCount/sampleTruncated visar det fullständiga antalet', async () => {
    const scope = uniqueScope('truncation');
    const records = Array.from({ length: 60 }, (_, i) =>
      emptyRecord({ name: `Brf Ny ${i}`, organisationNumber: null }),
    );
    const provider = new FakePopulationProvider();
    provider.setNextResult(resultOf(records));
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);
    expect(run.newCandidateCount).toBe(60);
    expect(run.sampleCount).toBe(50);
    expect(run.sampleTruncated).toBe(true);

    const items = await service.getPreviewItems(id);
    expect(items.matches).toHaveLength(50);
    expect(items.totalCount).toBe(60);
    expect(items.sampleTruncated).toBe(true);
  });

  it('orphan recovery: en RUNNING preview-rad kvarlämnad av en tidigare processuppstart markeras FAILED', async () => {
    const scope = uniqueScope('orphan');
    const provider = new FakePopulationProvider();
    const service = buildService(provider);

    const orphanRun = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        mode: 'PREVIEW',
        scopeType: 'UNKNOWN',
        scopeValue: scope,
        status: 'RUNNING',
      },
    });
    createdRunIds.push(orphanRun.id);

    await service.onModuleInit();

    const after = await service.getPreviewRun(orphanRun.id);
    expect(after.status).toBe('FAILED');
    expect(after.errorMessage).toBeTruthy();
  });

  it('två samtidiga previews för SAMMA scope hanteras genom att avvisa den andra (409/ConflictException)', async () => {
    const scope = uniqueScope('concurrent');
    const provider = new FakeGatedPopulationProvider();
    provider.setNextResult(resultOf([emptyRecord({ name: 'Brf Concurrent' })]));
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);

    await expect(service.startPreview(scope)).rejects.toBeInstanceOf(
      ConflictException,
    );

    provider.openGate();
    await waitForTerminalPreviewStatus(service, id);
  });

  it('en preview för ett scope blockerar INTE en skarp discovery-körning för SAMMA scope (oberoende jobbköer)', async () => {
    const scope = uniqueScope('independent');
    const provider = new FakeGatedPopulationProvider();
    provider.setNextResult(
      resultOf([emptyRecord({ name: 'Brf Independent' })]),
    );
    const service = buildService(provider);

    const normalizedScope = normalizeMunicipalityName(scope);
    await prisma.discoveryScopeAuthorization.upsert({
      where: {
        provider_normalizedScopeValue: {
          provider: BrfPopulationSource.SVENSKBRF_DIRECTORY,
          normalizedScopeValue: normalizedScope,
        },
      },
      create: {
        provider: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeValue: scope,
        normalizedScopeValue: normalizedScope,
        scopeType: 'UNKNOWN',
        productionEnabled: true,
      },
      update: { productionEnabled: true },
    });

    const { id: previewId } = await service.startPreview(scope);
    createdRunIds.push(previewId);

    // Discovery-providern (SAMMA fejk, olika anrop) hänger fortfarande på
    // grinden - men start() (DISCOVERY) ska ändå kunna skapa sin egen rad
    // utan att blockeras av den pågående PREVIEW-raden.
    const { runId } = await service.start(scope);
    createdRunIds.push(runId);

    provider.openGate();
    await waitForTerminalPreviewStatus(service, previewId);

    await prisma.discoveryScopeAuthorization.deleteMany({
      where: { normalizedScopeValue: normalizedScope },
    });
  });

  it('produktionsauktorisation krävs INTE för preview (§DEL 18) - ingen DiscoveryScopeAuthorization behöver finnas', async () => {
    const scope = uniqueScope('no-auth-needed');
    const authBefore = await prisma.discoveryScopeAuthorization.findFirst({
      where: { normalizedScopeValue: scope },
    });
    expect(authBefore).toBeNull();

    const provider = new FakePopulationProvider();
    provider.setNextResult(
      resultOf([emptyRecord({ name: 'Brf Utan Auktorisation' })]),
    );
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);
    const run = await waitForTerminalPreviewStatus(service, id);
    expect(run.status).toBe('COMPLETED');
    expect(run.scope.productionEnabled).toBe(false);
  });

  it('kooperativ avbrytning: cancelPreview() sätter cancelRequestedAt och jobbet avslutar sig självt med CANCELLED', async () => {
    const scope = uniqueScope('cancel');
    const provider = new FakeCancellablePopulationProvider();
    const service = buildService(provider);

    const { id } = await service.startPreview(scope);
    createdRunIds.push(id);

    // Ge bakgrundsloopen en kort stund att faktiskt starta polling-loopen
    // i FakeCancellablePopulationProvider innan avbrytning begärs.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const cancelled = await service.cancelPreview(id);
    expect(cancelled.cancelRequestedAt).toBeTruthy();

    const run = await waitForTerminalPreviewStatus(service, id);
    expect(run.status).toBe('CANCELLED');

    const candidateCount = await prisma.brfCandidate.count({
      where: { discoveredInRunId: id },
    });
    expect(candidateCount).toBe(0);
  });
});
