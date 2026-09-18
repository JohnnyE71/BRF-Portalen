import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  ScbCoverageService,
  ScbCoverageStatus,
  SCB_COVERAGE_STALE_THRESHOLD_MS,
} from '../brf-discovery/scb-coverage.service';
import { ScbPopulationDiscoveryService } from '../brf-discovery/scb-population-discovery.service';

/**
 * BRF-UI-DISCOVERY-SOURCE DEL 10/23/24: den batchade read-modellen bakom
 * kommun-dropdownen på "Leta upp & lägg till BRF:er". `officialPopulation`
 * kommer från `ScbCoverageService.listSummaries()` (redan persisterad SCB-
 * data, INGET nytt SCB-anrop) - men `registeredBrfCount`/`knownCandidateCount`
 * hämtas MEDVETET LIVE via `groupBy` istället för att återanvända
 * `ScbCoverageSummary`s egna, likbenämnda fält: ett genuint fynd under
 * denna sprint visade att `ScbCoverageSummary.registeredBrfCount` bara
 * speglar matchningar från den SENASTE SCB-förhandsgranskningen - en
 * kommun med status COUNT_ONLY (t.ex. Göteborg/Mölndal, aldrig fullt
 * klassificerad) visar där 0, trots att portalen i verkligheten redan har
 * 161 respektive 27 registrerade `Brf`-rader för dessa kommuner. Exakt 4
 * frågor totalt (Municipality/Brf.groupBy/BrfCandidate.groupBy/
 * listSummaries), oavsett antal kommuner - ingen kommun×fråga.
 */
export interface MunicipalityDiscoverySummary {
  municipalityCode: string;
  municipalityName: string;
  countyName: string | null;
  /** Senaste kända SCB-population - `null` om ingen SCB-förhandsgranskning någonsin körts för kommunen ("antal ej hämtat"). */
  officialPopulation: number | null;
  coverageStatus: ScbCoverageStatus | null;
  /** LIVE antal `Brf`-rader för kommunen (namnmatchning, se filkommentaren) - aldrig en gammal snapshot. */
  registeredBrfCount: number;
  /** LIVE antal `BrfCandidate`-rader för kommunen. */
  knownCandidateCount: number;
  /** `ScbCoverageSummary.fetchedAt` - när SCB-populationssiffran senast hämtades, INTE när denna respons beräknades. */
  lastCountedAt: string | null;
}

export interface ScbCountRefreshStartResult {
  /** Antal kommuner som saknar en färsk SCB-count och köades för hämtning. */
  toProcess: number;
  /** Antal kommuner som redan hade en färsk (< 30 dagar) SCB-count och hoppades över. */
  alreadyFresh: number;
  started: boolean;
}

export interface NationalPopulationTotal {
  /** SUM(officialPopulation) över SAMTLIGA kommuner med minst en känd count, oavsett analysdjup (COUNT_ONLY räknas). */
  totalOfficialPopulation: number;
  /** Antal av totalMunicipalities som har minst en känd SCB-count (officialPopulation !== null). */
  municipalitiesWithCount: number;
  /** Totalt antal aktiva kommuner (`Municipality.count({active:true})`) - alltid 290 i nuvarande data. */
  totalMunicipalities: number;
}

/**
 * BRF-075 DEL 8: DEN kanoniska definitionen av "Sveriges totala BRF-
 * population enligt SCB". Ren, synkron funktion över redan hämtade
 * `list()`-rader - INGET nytt SCB-anrop, INGEN egen databasfråga (samma
 * rader som anroparen redan hämtat för andra syften återanvänds). Ersätter
 * den tidigare, oberoende dupliceringen av samma `reduce()`-uttryck i
 * `DashboardService.getSummary()` (BRF-072C) OCH `DashboardService.
 * getOverview()` (BRF-074) - EN sanning istället för två separat
 * underhållna uttryck av samma begrepp (samma princip som BRF-072A:s
 * "kö-räknare och kö-lista måste dela urvalslogik"). Summerar ALDRIG
 * `ScbCoverageService.getAnalyzedCoverage()`s ANALYZED-only delmängd - se
 * CLAUDE.md/ARCHITECTURE.md för varför den metoden aldrig får återanvändas
 * för detta syfte.
 */
export function computeNationalPopulationTotal(
  rows: MunicipalityDiscoverySummary[],
): NationalPopulationTotal {
  const withCount = rows.filter((m) => m.officialPopulation !== null);
  const totalOfficialPopulation = withCount.reduce(
    (sum, m) => sum + (m.officialPopulation as number),
    0,
  );
  return {
    totalOfficialPopulation,
    municipalitiesWithCount: withCount.length,
    totalMunicipalities: rows.length,
  };
}

@Injectable()
export class MunicipalityDiscoverySummaryService {
  private readonly logger = new Logger(
    MunicipalityDiscoverySummaryService.name,
  );
  /** UI/DATA-FIX DEL 6/7: enkel in-memory-spärr (samma princip som
   * WorkQueueExecutorService) - förhindrar två samtidiga heltäckande
   * SCB-uppdateringar. Ingen ny DB-modell krävs för detta: själva
   * hämtningsförloppet syns redan löpande via GET discovery-summary,
   * eftersom recordScbCountOnlySnapshot() skriver en färdig rad per
   * kommun DIREKT efter varje enskilt SCB-anrop. */
  private refreshing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scbCoverage: ScbCoverageService,
    private readonly scbPopulationDiscovery: ScbPopulationDiscoveryService,
  ) {}

  /**
   * UI/DATA-FIX DEL 3/6/7: manuell, engångstriggad uppdatering av SCB
   * BRF-antal för SAMTLIGA aktiva kommuner (290) - ALDRIG automatiskt vid
   * sidladdning. Återanvänder EXAKT `ScbPopulationDiscoveryService.
   * recordScbCountOnlySnapshot()` (redan byggd, redan använd för
   * Göteborg/Mölndal/Partille) - ingen ny SCB-provider, ingen ny
   * populationsdefinition. Kommuner med en redan färsk (< 30 dagar,
   * samma SCB_COVERAGE_STALE_THRESHOLD_MS som täckningsöversikten)
   * COUNT_ONLY/ANALYZED-rad hoppas över för att undvika onödiga SCB-anrop
   * vid en upprepad refresh. Körs som fire-and-forget i bakgrunden -
   * anroparen ser progressen genom att helt enkelt läsa om
   * GET /municipalities/discovery-summary, ingen separat run-modell.
   */
  async startScbCountRefreshForAllMunicipalities(
    // DEL 16 (tester): valfri avgränsning till specifika kommunkoder - ANVÄNDS
    // ALDRIG av UI:t/controllern (som alltid kör hela landet), men gör det
    // möjligt att testa skip/fortsätt-vid-fel-logiken riktat mot ett fåtal
    // testkommuner utan att röra de 290 riktiga kommunernas SCB-data.
    options?: { onlyMunicipalityCodes?: string[] },
  ): Promise<ScbCountRefreshStartResult> {
    // DEL 16: låset MÅSTE claimas SYNKRONT (ingen await emellan kontroll och
    // sättning) - annars kan två samtidiga anrop båda hinna passera
    // kontrollen innan någon av dem satt flaggan (en riktig, uppmätt
    // race-vinnare-vinner-inte-bugg under testframtagningen). Om det visar
    // sig att inget faktiskt behöver hämtas släpps claimen igen nedan.
    if (this.refreshing) {
      throw new ConflictException(
        'En SCB-uppdatering av samtliga kommuner pågår redan.',
      );
    }
    this.refreshing = true;
    try {
      const [allMunicipalities, coverageSummaries] = await Promise.all([
        this.prisma.municipality.findMany({
          where: { active: true },
          orderBy: { name: 'asc' },
        }),
        this.scbCoverage.listSummaries(),
      ]);
      const municipalities = options?.onlyMunicipalityCodes
        ? allMunicipalities.filter((m) =>
            options.onlyMunicipalityCodes!.includes(m.code),
          )
        : allMunicipalities;
      const freshCodes = new Set(
        coverageSummaries
          .filter((s) => s.fetchedAt !== null)
          .filter(
            (s) =>
              Date.now() - new Date(s.fetchedAt as string).getTime() <
              SCB_COVERAGE_STALE_THRESHOLD_MS,
          )
          .map((s) => s.municipalityCode),
      );
      const toProcess = municipalities.filter((m) => !freshCodes.has(m.code));
      if (toProcess.length === 0) {
        this.refreshing = false;
        return {
          toProcess: 0,
          alreadyFresh: municipalities.length,
          started: false,
        };
      }
      // Bakgrundsjobbet äger nu claimen och släpper den i sin egen `finally`
      // (se runRefreshInBackground) - släpp den INTE här också.
      void this.runRefreshInBackground(toProcess.map((m) => m.name));
      return {
        toProcess: toProcess.length,
        alreadyFresh: municipalities.length - toProcess.length,
        started: true,
      };
    } catch (err) {
      this.refreshing = false;
      throw err;
    }
  }

  /**
   * BRF-053/BRF-072-lärdomen (se CLAUDE.md "orphan recovery och per-item-
   * tidsgräns för fire-and-forget-jobbstatusmodeller"): en batch-loop som
   * upprepade gånger anropar SAMMA I/O-beroende tjänst MÅSTE ha en egen,
   * orkestreringsnivå-timeout per item - `ScbBusinessRegistryClient`s eget
   * `timeoutMs` (15s, socket-INAKTIVITET) skyddar INTE mot en begäran som
   * håller uppkopplingen "aktiv" utan att någonsin slutföras. Verifierad,
   * verklig incident: en live 290-kommuns-refresh fastnade permanent på
   * Malmö (283/290, 0 progress i över 3 minuter) innan denna vakt fanns -
   * se DOKUMENTATION.md/slutrapporten för UI/DATA-FIX-uppdraget. Samma
   * mönster (`Promise.race` + `finally`-clearTimeout) som redan används i
   * EnrichmentJobService.withItemTimeout()/DocumentDiscoveryService.
   * withItemTimeout() - ingen ny idiom uppfunnen.
   */
  private static ITEM_TIMEOUT_MS = 30_000;

  private static async withItemTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `Tidsgränsen (${MunicipalityDiscoverySummaryService.ITEM_TIMEOUT_MS} ms) överskreds för denna kommun.`,
            ),
          ),
        MunicipalityDiscoverySummaryService.ITEM_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  private async runRefreshInBackground(
    municipalityNames: string[],
  ): Promise<void> {
    let succeeded = 0;
    let failed = 0;
    try {
      for (const name of municipalityNames) {
        try {
          await MunicipalityDiscoverySummaryService.withItemTimeout(
            this.scbPopulationDiscovery.recordScbCountOnlySnapshot(name),
          );
          succeeded += 1;
        } catch (err) {
          failed += 1;
          this.logger.warn(
            `SCB count-only-hämtning misslyckades för kommunen "${name}": ${(err as Error).message}`,
          );
        }
      }
    } finally {
      this.refreshing = false;
      this.logger.log(
        `SCB-uppdatering av samtliga kommuner klar: ${succeeded} lyckades, ${failed} misslyckades (av ${municipalityNames.length}).`,
      );
    }
  }

  async list(): Promise<MunicipalityDiscoverySummary[]> {
    const [municipalities, brfGroups, candidateGroups, coverageSummaries] =
      await Promise.all([
        this.prisma.municipality.findMany({
          where: { active: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.brf.groupBy({
          by: ['municipality'],
          _count: { _all: true },
        }),
        this.prisma.brfCandidate.groupBy({
          by: ['municipality'],
          _count: { _all: true },
        }),
        this.scbCoverage.listSummaries(),
      ]);

    const registeredByName = new Map<string, number>(
      brfGroups
        .filter((g): g is typeof g & { municipality: string } =>
          Boolean(g.municipality),
        )
        .map((g) => [g.municipality, g._count._all]),
    );
    const candidatesByName = new Map<string, number>(
      candidateGroups
        .filter((g): g is typeof g & { municipality: string } =>
          Boolean(g.municipality),
        )
        .map((g) => [g.municipality, g._count._all]),
    );
    const coverageByCode = new Map(
      coverageSummaries.map((s) => [s.municipalityCode, s]),
    );

    return municipalities.map((m) => {
      const coverage = coverageByCode.get(m.code) ?? null;
      return {
        municipalityCode: m.code,
        municipalityName: m.name,
        countyName: m.countyName,
        officialPopulation: coverage ? coverage.populationTotal : null,
        coverageStatus: coverage ? coverage.status : null,
        registeredBrfCount: registeredByName.get(m.name) ?? 0,
        knownCandidateCount: candidatesByName.get(m.name) ?? 0,
        lastCountedAt: coverage ? coverage.fetchedAt : null,
      };
    });
  }
}
