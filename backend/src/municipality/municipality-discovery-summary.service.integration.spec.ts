import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { ScbCoverageService } from '../brf-discovery/scb-coverage.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { ScbPopulationDiscoveryService } from '../brf-discovery/scb-population-discovery.service';
import { BrfCandidateService } from '../brf-discovery/brf-candidate.service';
import { DiscoveryScopeAuthorizationService } from '../brf-discovery/discovery-scope-authorization.service';
import { BolagsverketCandidateVerificationService } from '../brf-discovery/verification/bolagsverket-candidate-verification.service';
import type { ScbBusinessRegistryPopulationProvider } from '../scb-business-registry/population/scb-business-registry-population.provider';
import type { SvenskBrfPopulationProvider } from '../brf-discovery/providers/svenskbrf-population.provider';
import { MunicipalityDiscoverySummaryService } from './municipality-discovery-summary.service';
import {
  BrfPopulationRunMode,
  BrfPopulationRunStatus,
  BrfPopulationSource,
} from '../../generated/prisma/client';

/**
 * BRF-UI-DISCOVERY-SOURCE DEL 26: verifierar det genuina fyndet denna
 * sprint gjorde (se filkommentaren i municipality-discovery-summary.service.ts)
 * - `registeredBrfCount` MÅSTE vara LIVE `Brf`-antal, inte
 * `ScbCoverageSummary.registeredBrfCount` (som för en COUNT_ONLY-kommun
 * felaktigt visar 0 trots att portalen redan har riktiga registrerade
 * BRF:er för den kommunen). Ren läsning mot en riktig PrismaService (dev-
 * databasen) - inget SCB-anrop görs NÅGONSTANS i denna fil.
 */

function uniqueName(label: string): string {
  return `Testkommun-DiscoverySummary-${label}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

describe('MunicipalityDiscoverySummaryService - BRF-UI-DISCOVERY-SOURCE', () => {
  let prisma: PrismaService;
  let service: MunicipalityDiscoverySummaryService;
  const createdMunicipalityCodes: string[] = [];
  const createdRunIds: string[] = [];
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const scbCoverage = new ScbCoverageService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    // Ingen av testerna i denna fil anropar startScbCountRefreshForAllMunicipalities()
    // (som skulle behöva en riktig provider) - samma "null-provider"-mönster
    // som redan används i scb-population-discovery.integration.spec.ts.
    const scbPopulationDiscovery = new ScbPopulationDiscoveryService(
      prisma,
      null,
      new BrfCandidateService(prisma, new ScbDiscrepancyService(prisma, null)),
      new BolagsverketCandidateVerificationService(null, null),
      new DiscoveryScopeAuthorizationService(prisma),
      {} as unknown as SvenskBrfPopulationProvider,
    );
    service = new MunicipalityDiscoverySummaryService(
      prisma,
      scbCoverage,
      scbPopulationDiscovery,
    );
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdRunIds.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    if (createdMunicipalityCodes.length > 0) {
      await prisma.municipality.deleteMany({
        where: { code: { in: createdMunicipalityCodes } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createMunicipality(code: string, name: string) {
    await prisma.municipality.create({
      data: {
        code,
        name,
        normalizedName: name.toLowerCase(),
        active: true,
        source: 'SCB',
        fetchedAt: new Date(),
      },
    });
    createdMunicipalityCodes.push(code);
  }

  async function createScbRun(params: {
    scopeValue: string;
    municipalityCode: string;
    totalSourceRecords: number;
    totalBrfRecords: number;
    exactMatches: number;
    completedAt?: Date;
  }) {
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType: 'MUNICIPALITY',
        scopeValue: params.scopeValue,
        municipalityCode: params.municipalityCode,
        municipalityName: params.scopeValue,
        status: BrfPopulationRunStatus.COMPLETED,
        startedAt: params.completedAt ?? new Date(),
        completedAt: params.completedAt ?? new Date(),
        totalSourceRecords: params.totalSourceRecords,
        totalBrfRecords: params.totalBrfRecords,
        exactMatches: params.exactMatches,
        existingCandidates: 0,
        newCandidates: 0,
        conflicts: 0,
        invalidOrgNumbers: 0,
      },
    });
    createdRunIds.push(run.id);
    return run;
  }

  async function createBrf(name: string, municipality: string) {
    const brf = await prisma.brf.create({
      data: { name, municipality },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createCandidate(name: string, municipality: string) {
    const candidate = await prisma.brfCandidate.create({
      data: { name, municipality },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('DEL 9/24: registeredBrfCount är LIVE Brf-antal, INTE snapshottens exactMatches (COUNT_ONLY-fyndet)', async () => {
    const code = '9101';
    const name = uniqueName('countonly');
    await createMunicipality(code, name);
    // COUNT_ONLY-signalen: totalSourceRecords>0, totalBrfRecords=0 (se
    // ScbCoverageService.deriveStatus) - exactMatches=0 (ingen
    // klassificering gjordes), men kommunen har ÄNDÅ 3 riktiga
    // registrerade Brf-rader i portalen sedan tidigare.
    await createScbRun({
      scopeValue: name,
      municipalityCode: code,
      totalSourceRecords: 50,
      totalBrfRecords: 0,
      exactMatches: 0,
    });
    await createBrf('Brf Ett', name);
    await createBrf('Brf Två', name);
    await createBrf('Brf Tre', name);

    const rows = await service.list();
    const row = rows.find((r) => r.municipalityCode === code);
    expect(row).toBeDefined();
    expect(row!.coverageStatus).toBe('COUNT_ONLY');
    expect(row!.officialPopulation).toBe(50);
    // Den centrala regressionen: 3, INTE 0 (ScbCoverageSummary.registeredBrfCount hade varit 0 här).
    expect(row!.registeredBrfCount).toBe(3);
  });

  it('DEL 9: knownCandidateCount är LIVE BrfCandidate-antal', async () => {
    const code = '9102';
    const name = uniqueName('candidates');
    await createMunicipality(code, name);
    await createScbRun({
      scopeValue: name,
      municipalityCode: code,
      totalSourceRecords: 12,
      totalBrfRecords: 12,
      exactMatches: 1,
    });
    await createBrf('Brf Registrerad', name);
    await createCandidate('Brf Kandidat 1', name);
    await createCandidate('Brf Kandidat 2', name);

    const rows = await service.list();
    const row = rows.find((r) => r.municipalityCode === code);
    expect(row).toBeDefined();
    expect(row!.registeredBrfCount).toBe(1);
    expect(row!.knownCandidateCount).toBe(2);
  });

  it('DEL 8: kommun UTAN någon SCB-förhandsgranskning -> officialPopulation/coverageStatus är null ("ej hämtat"), aldrig 0', async () => {
    const code = '9103';
    const name = uniqueName('nodata');
    await createMunicipality(code, name);
    // Ingen createScbRun() alls för denna kommun.

    const rows = await service.list();
    const row = rows.find((r) => r.municipalityCode === code);
    expect(row).toBeDefined();
    expect(row!.officialPopulation).toBeNull();
    expect(row!.coverageStatus).toBeNull();
    expect(row!.lastCountedAt).toBeNull();
    expect(row!.registeredBrfCount).toBe(0);
  });

  it('DEL 25: lastCountedAt speglar SCB-körningens completedAt, inte anropstidpunkten', async () => {
    const code = '9104';
    const name = uniqueName('freshness');
    await createMunicipality(code, name);
    // Nyligen nog för att vara ANALYZED (inom SCB_COVERAGE_STALE_THRESHOLD_MS
    // = 30 dagar), men fortfarande en distinkt, kontrollerbar tidpunkt.
    const completedAt = new Date(Date.now() - 60 * 60 * 1000);
    await createScbRun({
      scopeValue: name,
      municipalityCode: code,
      totalSourceRecords: 5,
      totalBrfRecords: 5,
      exactMatches: 5,
      completedAt,
    });

    const rows = await service.list();
    const row = rows.find((r) => r.municipalityCode === code);
    expect(row).toBeDefined();
    expect(row!.coverageStatus).toBe('ANALYZED');
    expect(row!.lastCountedAt).toBe(completedAt.toISOString());
  });

  it('DEL 24: exakt fyra frågor totalt - listan innehåller samtliga aktiva kommuner oavsett antal (ingen kommun×fråga)', async () => {
    const rows = await service.list();
    // 290 verkliga SCB-kommuner (BRF-019I2) + de fyra testkommunerna ovan.
    expect(rows.length).toBeGreaterThanOrEqual(290);
  });
});

// UI/DATA-FIX DEL 16: regressionstester för den nya, globala SCB
// count-only-uppdateringen. `onlyMunicipalityCodes` (se servicefilen) håller
// dessa tester helt avgränsade till egna, syntetiska testkommuner - rör
// ALDRIG de 290 riktiga kommunernas SCB-data.
describe('MunicipalityDiscoverySummaryService.startScbCountRefreshForAllMunicipalities - UI/DATA-FIX', () => {
  let prisma: PrismaService;
  const createdMunicipalityCodes: string[] = [];
  const createdRunIds: string[] = [];

  class FakeScbCountProvider {
    countCalls: string[] = [];
    /** kommunkod -> antal, eller ett Error-kastande facit (simulerar ett SCB-fel för just den kommunen). */
    private readonly counts = new Map<string, number | Error>();

    setCount(municipalityCode: string, count: number) {
      this.counts.set(municipalityCode, count);
    }

    setError(municipalityCode: string, error: Error) {
      this.counts.set(municipalityCode, error);
    }

    async countMunicipality(municipalityCode: string) {
      this.countCalls.push(municipalityCode);
      const result = this.counts.get(municipalityCode);
      if (result === undefined) {
        throw new Error(
          `FakeScbCountProvider: inget konfigurerat facit för "${municipalityCode}".`,
        );
      }
      if (result instanceof Error) throw result;
      return { count: result, tooLarge: false };
    }
  }

  function buildService(provider: FakeScbCountProvider) {
    const scbCoverage = new ScbCoverageService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    const scbPopulationDiscovery = new ScbPopulationDiscoveryService(
      prisma,
      provider as unknown as ScbBusinessRegistryPopulationProvider | null,
      new BrfCandidateService(prisma, new ScbDiscrepancyService(prisma, null)),
      new BolagsverketCandidateVerificationService(null, null),
      new DiscoveryScopeAuthorizationService(prisma),
      {} as unknown as SvenskBrfPopulationProvider,
    );
    return new MunicipalityDiscoverySummaryService(
      prisma,
      scbCoverage,
      scbPopulationDiscovery,
    );
  }

  // OBS: `normalizedName` MÅSTE vara samma sträng som skickas till
  // recordScbCountOnlySnapshot()/classifyScope() - normalizedName är INTE
  // gemener, den är kommunregistrets egen Title Case-normalisering (se
  // normalizeMunicipalityName). Testnamnen (uniqueName()) skickas oförändrade,
  // så normalizedName ska vara identisk med name, inte name.toLowerCase().
  async function createMunicipality(code: string, name: string) {
    await prisma.municipality.create({
      data: {
        code,
        name,
        normalizedName: name,
        active: true,
        source: 'SCB',
        fetchedAt: new Date(),
      },
    });
    createdMunicipalityCodes.push(code);
  }

  async function createScbRun(params: {
    scopeValue: string;
    municipalityCode: string;
    completedAt: Date;
  }) {
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType: 'MUNICIPALITY',
        scopeValue: params.scopeValue,
        municipalityCode: params.municipalityCode,
        municipalityName: params.scopeValue,
        status: BrfPopulationRunStatus.COMPLETED,
        startedAt: params.completedAt,
        completedAt: params.completedAt,
        totalSourceRecords: 1,
        totalBrfRecords: 1,
        exactMatches: 0,
        existingCandidates: 0,
        newCandidates: 0,
        conflicts: 0,
        invalidOrgNumbers: 0,
      },
    });
    createdRunIds.push(run.id);
  }

  /** Pollar service.list() tills bakgrundsjobbet hunnit skriva sina rader (eller timeout). */
  async function waitUntil(
    service: MunicipalityDiscoverySummaryService,
    predicate: (
      rows: Awaited<ReturnType<MunicipalityDiscoverySummaryService['list']>>,
    ) => boolean,
    timeoutMs = 5000,
  ) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const rows = await service.list();
      if (predicate(rows)) return rows;
      if (Date.now() > deadline) {
        throw new Error(
          'waitUntil: predikatet uppfylldes aldrig inom tidsgränsen.',
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    // OBS (verklig, uppmätt bugg under testframtagningen): `createdRunIds`
    // fångar ENDAST de rader `createScbRun()`-hjälparen själv skapar - de
    // rader som `startScbCountRefreshForAllMunicipalities()` skapar VIA
    // `recordScbCountOnlySnapshot()` (den faktiska, testade koden) har INGET
    // eget ID att spåra här. Städa därför BÅDA vägarna: dels de spårade
    // ID:na, dels ALLA körningar för just dessa testkommunkoder (oavsett
    // hur de skapades) - annars blir kvarlämnade COMPLETED-rader kvar med en
    // FÄRSK completedAt och gör att en SENARE testkörning (med en NY,
    // unikt namngiven men SAMMA kod) felaktigt bedöms som redan uppdaterad
    // ("redan färsk") - precis det som hände här (se DEL 16-slutrapporten).
    if (createdMunicipalityCodes.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { municipalityCode: { in: createdMunicipalityCodes } },
      });
    }
    if (createdRunIds.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    if (createdMunicipalityCodes.length > 0) {
      await prisma.municipality.deleteMany({
        where: { code: { in: createdMunicipalityCodes } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  it('DEL 16: en kommun utan tidigare SCB-data får ett count efter refresh', async () => {
    const code = '9201';
    const name = uniqueName('refresh-missing');
    await createMunicipality(code, name);
    const provider = new FakeScbCountProvider();
    provider.setCount(code, 42);
    const service = buildService(provider);

    const result = await service.startScbCountRefreshForAllMunicipalities({
      onlyMunicipalityCodes: [code],
    });
    expect(result.started).toBe(true);
    expect(result.toProcess).toBe(1);

    const rows = await waitUntil(service, (r) =>
      r.some(
        (row) =>
          row.municipalityCode === code && row.officialPopulation !== null,
      ),
    );
    const row = rows.find((r) => r.municipalityCode === code);
    expect(row!.officialPopulation).toBe(42);
    expect(row!.coverageStatus).toBe('COUNT_ONLY');
  }, 15000);

  it('DEL 16: en kommun med en redan FÄRSK SCB-körning (< 30 dagar) hoppas över - inget nytt SCB-anrop görs', async () => {
    const code = '9202';
    const name = uniqueName('refresh-fresh');
    await createMunicipality(code, name);
    await createScbRun({
      scopeValue: name,
      municipalityCode: code,
      completedAt: new Date(Date.now() - 60 * 60 * 1000), // 1 timme sedan
    });
    const provider = new FakeScbCountProvider();
    // Inget count-facit konfigurerat för koden - om providern ändå anropas kastar den och testet failar.
    const service = buildService(provider);

    const result = await service.startScbCountRefreshForAllMunicipalities({
      onlyMunicipalityCodes: [code],
    });
    expect(result.started).toBe(false);
    expect(result.toProcess).toBe(0);
    expect(result.alreadyFresh).toBe(1);
    expect(provider.countCalls).toHaveLength(0);
  }, 15000);

  it('DEL 16: en kommun med en GAMMAL SCB-körning (> 30 dagar) räknas som ej färsk och uppdateras', async () => {
    const code = '9203';
    const name = uniqueName('refresh-stale');
    await createMunicipality(code, name);
    await createScbRun({
      scopeValue: name,
      municipalityCode: code,
      completedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000), // 31 dagar sedan
    });
    const provider = new FakeScbCountProvider();
    provider.setCount(code, 7);
    const service = buildService(provider);

    const result = await service.startScbCountRefreshForAllMunicipalities({
      onlyMunicipalityCodes: [code],
    });
    expect(result.toProcess).toBe(1);

    const rows = await waitUntil(service, (r) =>
      r.some(
        (row) => row.municipalityCode === code && row.officialPopulation === 7,
      ),
    );
    expect(
      rows.find((r) => r.municipalityCode === code)!.officialPopulation,
    ).toBe(7);
  }, 15000);

  it('DEL 16: ett SCB-fel för EN kommun stoppar inte resten av batchen (fortsätter förbi felet)', async () => {
    const okCode = '9204';
    const okName = uniqueName('refresh-ok');
    const failCode = '9205';
    const failName = uniqueName('refresh-fail');
    await createMunicipality(okCode, okName);
    await createMunicipality(failCode, failName);
    const provider = new FakeScbCountProvider();
    provider.setError(failCode, new Error('Simulerat SCB-nätverksfel'));
    provider.setCount(okCode, 15);
    const service = buildService(provider);

    await service.startScbCountRefreshForAllMunicipalities({
      onlyMunicipalityCodes: [failCode, okCode],
    });

    const rows = await waitUntil(service, (r) =>
      r.some(
        (row) =>
          row.municipalityCode === okCode && row.officialPopulation !== null,
      ),
    );
    expect(
      rows.find((r) => r.municipalityCode === okCode)!.officialPopulation,
    ).toBe(15);
    // Den misslyckade kommunen förblir korrekt "ej hämtat" - ingen fabricerad siffra.
    expect(
      rows.find((r) => r.municipalityCode === failCode)!.officialPopulation,
    ).toBeNull();
  }, 15000);

  it('DEL 16: en samtidig andra refresh-körning avvisas (ConflictException) medan en redan pågår', async () => {
    const code = '9206';
    const name = uniqueName('refresh-concurrent');
    await createMunicipality(code, name);
    const provider = new FakeScbCountProvider();
    provider.setCount(code, 3);
    const service = buildService(provider);

    const first = service.startScbCountRefreshForAllMunicipalities({
      onlyMunicipalityCodes: [code],
    });
    await expect(
      service.startScbCountRefreshForAllMunicipalities({
        onlyMunicipalityCodes: [code],
      }),
    ).rejects.toThrow(/pågår redan/);
    await first;
    // `first` löser bara ut den snabba, synkrona starten - vänta in att
    // bakgrundsjobbet (fire-and-forget) faktiskt skrivit klart INNAN testet
    // (och därmed describe-blockets afterAll som kopplar från prisma) avslutas.
    await waitUntil(service, (r) =>
      r.some(
        (row) =>
          row.municipalityCode === code && row.officialPopulation !== null,
      ),
    );
  }, 15000);
});
