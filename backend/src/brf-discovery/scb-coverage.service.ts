import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import {
  BrfPopulationDiscoveryRun,
  BrfPopulationRunMode,
  BrfPopulationRunStatus,
  BrfPopulationSource,
} from '../../generated/prisma/client';

/**
 * BRF-023C: read-only populationsöversikt/täckningsgrad ovanpå BRF-023B:s
 * redan verifierade SCB-pipeline. Duplicerar MEDVETET INGEN SCB-logik
 * (DEL 3) - läser UTESLUTANDE redan persisterade `BrfPopulationDiscoveryRun`/
 * `BrfPopulationRunSample`-rader som `ScbPopulationDiscoveryService`s
 * `classifyAndPersistSamples()` redan skriver (samma klassificering,
 * samma matchning), plus en enkel omvänd jämförelse mot `Brf`/`BrfCandidate`
 * för PORTAL_ONLY/CANDIDATE_ONLY (DEL 8/9). Gör ALDRIG ett eget SCB-anrop -
 * "coverage" är en ren läsmodell.
 *
 * DEL 1: SCB officiell population ≠ antal `Brf` med municipality=X. En
 * täljare MÅSTE bygga på organisationsnummer som faktiskt finns i den
 * aktuella SCB-populationen (se Askersund-fyndet: 3 `Brf`-rader har
 * municipality="Askersund", men bara 2 av deras organisationsnummer finns
 * i SCB:s 17-post-population - den tredje, Timmerbyn 1, har SCB-säte i
 * Malung. Att räkna "3 Brf med municipality=Askersund" som täljare hade
 * gett en synbart högre men FAKTISKT FEL täckningsgrad.
 */

// DEL 19: STALE-tröskeln är ett MEDVETET, dokumenterat val - inte
// hårdkodad utan motivering. SCB uppdaterar Företagsregistret nattligen
// (BRF-023A:s dokumentation), så en körning äldre än detta kan ha missat
// verkliga förändringar (nya/avregistrerade föreningar). 30 dagar valt som
// en rimlig balans mellan "kräv inte omkörning för varje sidvisning" och
// "visa aldrig gammal data som om den vore färsk" - kan justeras i en
// framtida sprint utan schemaändring (ren kod-konstant).
export const SCB_COVERAGE_STALE_THRESHOLD_MS = 30 * 24 * 60 * 60 * 1000;

export type ScbCoverageStatus = 'COUNT_ONLY' | 'ANALYZED' | 'STALE' | 'ERROR';

export interface ScbCoverageSummary {
  municipalityCode: string;
  municipalityName: string;
  status: ScbCoverageStatus;
  populationTotal: number;
  registeredBrfCount: number;
  candidateCount: number;
  knownTotal: number;
  missingCount: number;
  identityConflictCount: number;
  invalidOrgNumberCount: number;
  registeredCoveragePercent: number | null;
  knownCoveragePercent: number | null;
  fetchedAt: string | null;
  runId: string;
}

export type ScbCoverageRecordStatus =
  | 'REGISTERED_BRF'
  | 'KNOWN_CANDIDATE'
  | 'MISSING'
  | 'IDENTITY_CONFLICT'
  | 'INVALID_ORG_NUMBER';

export interface ScbCoverageRecord {
  organisationNumber: string | null;
  officialName: string | null;
  status: ScbCoverageRecordStatus;
  brfId: string | null;
  candidateId: string | null;
  // BRF-024A DEL 8: samma rådata `classifyAndPersistSamples()` nu sparar
  // additivt (ingen ny SCB-hämtning) - null för äldre körningar från
  // innan dessa fält fanns, eller för icke-SCB-källor.
  address: string | null;
  postalCode: string | null;
  city: string | null;
  county: string | null;
  organisationForm: string | null;
  registrationDate: string | null;
  sourceStatus: string | null;
  municipalityAtSource: string | null;
  // BRF-024A DEL 17: satt ENDAST för status=KNOWN_CANDIDATE - flaggar
  // (visar, ÄNDRAR ALDRIG) en avvikelse mellan kandidatens egen lagrade
  // `municipality` och SCB:s SätesKommun för samma organisationsnummer.
  // Detta är datakvalitet, inte auto-correction (samma princip som
  // BRF-023C2:s Brf.municipality-vs-SätesKommun-lärdom).
  candidateMunicipality: string | null;
  municipalityMismatch: boolean;
}

/**
 * BRF-023C2 DEL 9: strukturerad avvikelseinformation - UI:t visar
 * "Avvikelseorsak"/"Detalj"/"Källa"/"Kontrollerad" separat, aldrig som en
 * enda sammanslagen textrad, och presenterar ALDRIG en okontrollerad post
 * som om den vore fastställd (`reasonCode: null` = ingen kontroll gjord
 * ännu - UI visar "Orsak ej fastställd").
 */
export interface ScbCoverageDiscrepancyInfo {
  reasonCode: string | null;
  reason: string;
  detail: string | null;
  source: string | null;
  checkedAt: string | null;
}

export interface ScbCoveragePortalOnlyRecord {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  discrepancy: ScbCoverageDiscrepancyInfo;
}

export interface ScbCoverageCandidateOnlyRecord {
  candidateId: string;
  name: string;
  organisationNumber: string | null;
  discrepancy: ScbCoverageDiscrepancyInfo;
}

export interface ScbCoverageDetail extends ScbCoverageSummary {
  records: ScbCoverageRecord[];
  portalOnly: ScbCoveragePortalOnlyRecord[];
  candidateOnly: ScbCoverageCandidateOnlyRecord[];
  /** DEL 17: kompletterande katalogkälla - ALDRIG blandad med SCB-nämnaren. */
  svenskBrfObserved: number | null;
}

/**
 * DEL 1/9/10: samma ömsesidigt uteslutande klassificering som
 * `ScbPopulationDiscoveryService.classifyRecord()` skriver till
 * `BrfPopulationRunSample.matchResult` - bara omdöpt till
 * täckningsöversiktens egna, av sprintuppdraget definierade vokabulär.
 * En SCB-post utan känt organisationsnummer i portalen (`NEW_CANDIDATE_
 * POTENTIAL`) ÄR per definition "MISSING" ur täckningsperspektiv - samma
 * fakta, samma beräkning, bara två olika namn för samma sak (DEL 3: "kan
 * inte ge olika facit på grund av två separata implementationer").
 */
const MATCH_RESULT_TO_COVERAGE_STATUS: Record<string, ScbCoverageRecordStatus> =
  {
    EXISTING_BRF: 'REGISTERED_BRF',
    EXISTING_CANDIDATE: 'KNOWN_CANDIDATE',
    NEW_CANDIDATE_POTENTIAL: 'MISSING',
    IDENTITY_CONFLICT: 'IDENTITY_CONFLICT',
    INVALID_ORG_NUMBER: 'INVALID_ORG_NUMBER',
  };

function svenskSort(a: string, b: string): number {
  return a.localeCompare(b, 'sv-SE');
}

@Injectable()
export class ScbCoverageService {
  constructor(
    private readonly prisma: PrismaService,
    // BRF-023C2 DEL 5/6: ersätter den tidigare hårdkodade
    // `KNOWN_PORTAL_ONLY_REASONS`-tabellen. `ScbDiscrepancyService.
    // getLatestCheck()` är UTESLUTANDE en läsning av redan persisterade
    // `ScbPopulationDiscrepancyCheck`-rader - gör ALDRIG ett eget SCB-anrop
    // (DEL 6: `/brfs/population` får inte trigga SCB vid vanlig sidvisning).
    // Genererar orsaken generellt (`classifyPopulationDiscrepancy()`) för
    // VILKET organisationsnummer som helst - inget BRF-specifikt namn/
    // org.nr hårdkodat i denna klass.
    private readonly discrepancy: ScbDiscrepancyService,
  ) {}

  /**
   * DEL 6/26: EN batch-fråga över samtliga SCB PREVIEW-körningar (litet
   * dataset - en rad per kommun som någonsin fått en SCB-förhandsgranskning,
   * inte per SCB-post) - grupperas i minnet till "senaste COMPLETED"/
   * "senaste överhuvudtaget" per kommun. Läser ALDRIG `BrfPopulationRunSample`
   * eller `Brf`/`BrfCandidate` här - summeringen använder uteslutande de
   * aggregerade räknarna som redan finns på själva run-raden. Detta gör
   * översikten O(1) frågor oavsett hur många kommuner som analyserats.
   */
  async listSummaries(): Promise<ScbCoverageSummary[]> {
    const runs = await this.prisma.brfPopulationDiscoveryRun.findMany({
      where: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
      },
      orderBy: { startedAt: 'desc' },
    });

    const byScope = new Map<string, BrfPopulationDiscoveryRun[]>();
    for (const run of runs) {
      const list = byScope.get(run.scopeValue) ?? [];
      list.push(run);
      byScope.set(run.scopeValue, list);
    }

    const summaries: ScbCoverageSummary[] = [];
    for (const [, runsForScope] of byScope) {
      // runsForScope är redan startedAt DESC (bevarad ordning från findMany).
      const latestOverall = runsForScope[0];
      const latestCompleted = runsForScope.find(
        (r) => r.status === BrfPopulationRunStatus.COMPLETED,
      );
      if (!latestCompleted || !latestCompleted.municipalityCode) continue; // DEL 6: visa bara kommuner där SCB-data faktiskt finns.
      summaries.push(
        this.toSummary(
          latestCompleted,
          latestOverall.id !== latestCompleted.id ? latestOverall : null,
        ),
      );
    }

    return summaries.sort((a, b) =>
      svenskSort(a.municipalityName, b.municipalityName),
    );
  }

  private deriveStatus(
    run: BrfPopulationDiscoveryRun,
    newerRun: BrfPopulationDiscoveryRun | null,
  ): ScbCoverageStatus {
    // DEL 18/19: totalBrfRecords=0 med totalSourceRecords>0 är den
    // avsiktliga, schemafria COUNT_ONLY-signalen (se
    // ScbPopulationDiscoveryService.recordScbCountOnlySnapshot) - en
    // genuint ANALYZED COMPLETED-körning har ALLTID totalBrfRecords ===
    // totalSourceRecords (garanterat av count/fetch-mismatch-gaten, DEL 30
    // i BRF-023B - annars blir statusen FAILED, aldrig COMPLETED).
    if (run.totalSourceRecords > 0 && run.totalBrfRecords === 0) {
      return 'COUNT_ONLY';
    }
    if (
      newerRun &&
      newerRun.status === BrfPopulationRunStatus.FAILED &&
      newerRun.startedAt > run.startedAt
    ) {
      return 'ERROR';
    }
    const completedAt = run.completedAt ?? run.startedAt;
    if (Date.now() - completedAt.getTime() > SCB_COVERAGE_STALE_THRESHOLD_MS) {
      return 'STALE';
    }
    return 'ANALYZED';
  }

  private toSummary(
    run: BrfPopulationDiscoveryRun,
    newerRun: BrfPopulationDiscoveryRun | null,
  ): ScbCoverageSummary {
    const status = this.deriveStatus(run, newerRun);
    const registeredBrfCount = run.exactMatches;
    const candidateCount = run.existingCandidates;
    const knownTotal = registeredBrfCount + candidateCount;
    const analyzed =
      status === 'ANALYZED' || status === 'STALE' || status === 'ERROR';
    return {
      municipalityCode: run.municipalityCode ?? '',
      municipalityName: run.municipalityName ?? run.scopeValue,
      status,
      populationTotal: run.totalSourceRecords,
      registeredBrfCount,
      candidateCount,
      knownTotal,
      missingCount: run.newCandidates,
      identityConflictCount: run.conflicts,
      invalidOrgNumberCount: run.invalidOrgNumbers,
      // DEL 18: COUNT_ONLY visar ALDRIG en fabricerad täljare - null, inte 0 %.
      registeredCoveragePercent:
        analyzed && run.totalSourceRecords > 0
          ? round1((registeredBrfCount / run.totalSourceRecords) * 100)
          : null,
      knownCoveragePercent:
        analyzed && run.totalSourceRecords > 0
          ? round1((knownTotal / run.totalSourceRecords) * 100)
          : null,
      fetchedAt: run.completedAt ? run.completedAt.toISOString() : null,
      runId: run.id,
    };
  }

  /**
   * DEL 7/8/9/26: kommundetalj. 4 batch-frågor totalt (run-rad, samples,
   * Brf-rader för kommunen, BrfCandidate-rader för kommunen) - INGEN fråga
   * per post/organisationsnummer.
   */
  async getDetail(municipalityCode: string): Promise<ScbCoverageDetail> {
    const runs = await this.prisma.brfPopulationDiscoveryRun.findMany({
      where: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        municipalityCode,
      },
      orderBy: { startedAt: 'desc' },
    });
    const latestOverall = runs[0];
    const latestCompleted = runs.find(
      (r) => r.status === BrfPopulationRunStatus.COMPLETED,
    );
    if (!latestCompleted) {
      throw new NotFoundException(
        `Ingen SCB-täckningsdata finns för kommunkod ${municipalityCode}.`,
      );
    }
    const summary = this.toSummary(
      latestCompleted,
      latestOverall.id !== latestCompleted.id ? latestOverall : null,
    );
    const municipalityName =
      latestCompleted.municipalityName ?? latestCompleted.scopeValue;

    if (summary.status === 'COUNT_ONLY') {
      // DEL 18: ingen fetch gjordes - inget att klassificera per post.
      return {
        ...summary,
        records: [],
        portalOnly: [],
        candidateOnly: [],
        svenskBrfObserved: null,
      };
    }

    const samples = await this.prisma.brfPopulationRunSample.findMany({
      where: { runId: latestCompleted.id, kind: 'MATCH' },
      orderBy: { createdAt: 'asc' },
    });

    const registeredOrgNumbers = samples
      .filter((s) => s.matchResult === 'EXISTING_BRF' && s.organisationNumber)
      .map((s) => s.organisationNumber as string);
    const candidateOrgNumbers = samples
      .filter(
        (s) => s.matchResult === 'EXISTING_CANDIDATE' && s.organisationNumber,
      )
      .map((s) => s.organisationNumber as string);

    type OrgNumberIdRow = { id: string; organisationNumber: string | null };
    type OrgNumberIdMunicipalityRow = {
      id: string;
      organisationNumber: string | null;
      municipality: string | null;
    };
    const [brfMatches, candidateMatches, portalBrfRows, portalCandidateRows] =
      await Promise.all([
        registeredOrgNumbers.length > 0
          ? this.prisma.brf.findMany({
              where: { organisationNumber: { in: registeredOrgNumbers } },
              select: { id: true, organisationNumber: true },
            })
          : Promise.resolve<OrgNumberIdRow[]>([]),
        candidateOrgNumbers.length > 0
          ? this.prisma.brfCandidate.findMany({
              where: { organisationNumber: { in: candidateOrgNumbers } },
              select: {
                id: true,
                organisationNumber: true,
                municipality: true,
              },
            })
          : Promise.resolve<OrgNumberIdMunicipalityRow[]>([]),
        this.prisma.brf.findMany({
          where: { municipality: municipalityName },
          select: { id: true, name: true, organisationNumber: true },
        }),
        this.prisma.brfCandidate.findMany({
          where: { municipality: municipalityName },
          select: { id: true, name: true, organisationNumber: true },
        }),
      ]);

    const brfIdByOrgNumber = new Map<string, string>(
      brfMatches.map((b): [string, string] => [
        b.organisationNumber as string,
        b.id,
      ]),
    );
    const candidateIdByOrgNumber = new Map<string, string>(
      candidateMatches.map((c): [string, string] => [
        c.organisationNumber as string,
        c.id,
      ]),
    );
    // BRF-024A DEL 17: kandidatens EGEN lagrade kommun (kan skilja sig från
    // SCB:s SätesKommun för samma organisationsnummer).
    const candidateMunicipalityByOrgNumber = new Map<string, string | null>(
      candidateMatches.map((c): [string, string | null] => [
        c.organisationNumber as string,
        c.municipality,
      ]),
    );

    const records: ScbCoverageRecord[] = samples.map((s) => {
      const status =
        MATCH_RESULT_TO_COVERAGE_STATUS[s.matchResult ?? ''] ?? 'MISSING';
      const candidateMunicipality = s.organisationNumber
        ? (candidateMunicipalityByOrgNumber.get(s.organisationNumber) ?? null)
        : null;
      // DEL 17: jämförs ENDAST för KNOWN_CANDIDATE - en textjämförelse,
      // aldrig normaliserad/gissad. Kräver att BÅDA sidor faktiskt har ett
      // värde (annars vore "saknas" felaktigt en "mismatch").
      const municipalityMismatch =
        status === 'KNOWN_CANDIDATE' &&
        !!candidateMunicipality &&
        !!s.municipalityAtSource &&
        candidateMunicipality !== s.municipalityAtSource;
      return {
        organisationNumber: s.organisationNumber,
        officialName: s.name,
        status,
        brfId: s.organisationNumber
          ? (brfIdByOrgNumber.get(s.organisationNumber) ?? null)
          : null,
        candidateId: s.organisationNumber
          ? (candidateIdByOrgNumber.get(s.organisationNumber) ?? null)
          : null,
        address: s.address,
        postalCode: s.postalCode,
        city: s.city,
        county: s.county,
        organisationForm: s.organisationForm,
        registrationDate: s.registrationDate
          ? s.registrationDate.toISOString()
          : null,
        sourceStatus: s.sourceStatus,
        municipalityAtSource: s.municipalityAtSource,
        candidateMunicipality,
        municipalityMismatch,
      };
    });

    // DEL 1/8: den FULLSTÄNDIGA mängden organisationsnummer SCB faktiskt
    // kände till för denna kommun i den analyserade körningen - grunden
    // för att avgöra PORTAL_ONLY/CANDIDATE_ONLY (org.nr INTE i denna mängd).
    const scbOrgNumberSet = new Set(
      samples.map((s) => s.organisationNumber).filter((v): v is string => !!v),
    );

    // DEL 22: dubbelräkningsskydd - Brf prioriteras. Ett candidate-org.nr
    // som redan räknas som PORTAL_ONLY (finns som Brf) räknas ALDRIG även
    // som CANDIDATE_ONLY.
    const portalOnlyOrgNumbers = new Set<string>();
    const portalOnlyCandidates: Array<{
      brfId: string;
      name: string;
      organisationNumber: string;
      normalized: string;
    }> = [];
    for (const brf of portalBrfRows) {
      const normalized = brf.organisationNumber
        ? normalizeOrgNumberDigits(brf.organisationNumber)
        : null;
      if (
        normalized &&
        normalized.length === 10 &&
        !scbOrgNumberSet.has(normalized)
      ) {
        portalOnlyOrgNumbers.add(normalized);
        portalOnlyCandidates.push({
          brfId: brf.id,
          name: brf.name,
          organisationNumber: brf.organisationNumber as string,
          normalized,
        });
      }
    }

    const candidateOnlyCandidates: Array<{
      candidateId: string;
      name: string;
      organisationNumber: string;
      normalized: string;
    }> = [];
    for (const candidate of portalCandidateRows) {
      const normalized = candidate.organisationNumber
        ? normalizeOrgNumberDigits(candidate.organisationNumber)
        : null;
      if (
        normalized &&
        normalized.length === 10 &&
        !scbOrgNumberSet.has(normalized) &&
        !portalOnlyOrgNumbers.has(normalized)
      ) {
        candidateOnlyCandidates.push({
          candidateId: candidate.id,
          name: candidate.name,
          organisationNumber: candidate.organisationNumber as string,
          normalized,
        });
      }
    }

    // BRF-023C2 DEL 5/6/26: EN batch-läsning av redan PERSISTERADE
    // avvikelsekontroller (aldrig ett SCB-anrop härifrån) för samtliga
    // PORTAL_ONLY/CANDIDATE_ONLY-organisationsnummer i denna kommun.
    const allDiscrepancyOrgNumbers = [
      ...portalOnlyCandidates.map((p) => p.normalized),
      ...candidateOnlyCandidates.map((c) => c.normalized),
    ];
    const checksByOrgNumber = await this.discrepancy.getLatestChecksBatch(
      allDiscrepancyOrgNumbers,
      municipalityCode,
    );

    function toDiscrepancyInfo(normalized: string): ScbCoverageDiscrepancyInfo {
      const check = checksByOrgNumber.get(normalized);
      if (!check) {
        return {
          reasonCode: null,
          reason: 'Orsak ej fastställd',
          detail: null,
          source: null,
          checkedAt: null,
        };
      }
      return {
        reasonCode: check.reasonCode,
        reason: check.reason,
        detail: check.detail,
        source: 'SCB Företagsregister',
        checkedAt: check.checkedAt.toISOString(),
      };
    }

    const portalOnly: ScbCoveragePortalOnlyRecord[] = portalOnlyCandidates.map(
      (p) => ({
        brfId: p.brfId,
        name: p.name,
        organisationNumber: p.organisationNumber,
        discrepancy: toDiscrepancyInfo(p.normalized),
      }),
    );
    const candidateOnly: ScbCoverageCandidateOnlyRecord[] =
      candidateOnlyCandidates.map((c) => ({
        candidateId: c.candidateId,
        name: c.name,
        organisationNumber: c.organisationNumber,
        discrepancy: toDiscrepancyInfo(c.normalized),
      }));

    // DEL 17: SvenskBRF som ren informationsrad - ALDRIG i SCB-nämnaren.
    const svenskBrfRun = await this.prisma.brfPopulationDiscoveryRun.findFirst({
      where: {
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeValue: latestCompleted.scopeValue,
        status: BrfPopulationRunStatus.COMPLETED,
      },
      orderBy: { startedAt: 'desc' },
    });

    return {
      ...summary,
      records,
      portalOnly,
      candidateOnly,
      svenskBrfObserved: svenskBrfRun ? svenskBrfRun.totalBrfRecords : null,
    };
  }

  /**
   * DEL 20/21: täckning bland ENDAST status=ANALYZED kommuner =
   * SUM(knownTotal)/SUM(populationTotal) - INTE medelvärdet av
   * procenttalen (ett litet kommun-facit ska inte väga lika tungt som ett
   * stort). COUNT_ONLY/STALE/ERROR exkluderas helt från både täljare och
   * nämnare - blandas ALDRIG in (DEL 20: "Blanda inte COUNT_ONLY med
   * coverage denominator").
   *
   * BRF-075 DEL 6/7 (namnbyte, INGEN beteendeändring): hette tidigare
   * `getGlobalCoverage()` - ett namn som två oberoende gånger (BRF-072C,
   * BRF-074) fick konsumenter att av misstag tro att detta var "Sveriges
   * totala BRF-population enligt SCB" (endast ett fåtal av 290 kommuner är
   * någonsin fullt ANALYZED, vilket gav en kraftigt undervärderad summa,
   * t.ex. 2 732 i stället för ~24 911). Namnet beskriver nu korrekt VAD
   * metoden faktiskt mäter: täckning bland redan analyserade kommuner. Den
   * kanoniska, fullständiga nationella summan finns i STÄLLET i
   * `MunicipalityDiscoverySummaryService.computeNationalPopulationTotal()`
   * (DEL 8) - se CLAUDE.md/ARCHITECTURE.md för den permanenta regeln.
   */
  async getAnalyzedCoverage(): Promise<{
    analyzedMunicipalities: number;
    officialPopulationSum: number;
    knownTotalSum: number;
    coveragePercent: number | null;
  }> {
    const summaries = await this.listSummaries();
    const analyzed = summaries.filter((s) => s.status === 'ANALYZED');
    const officialPopulationSum = analyzed.reduce(
      (sum, s) => sum + s.populationTotal,
      0,
    );
    const knownTotalSum = analyzed.reduce((sum, s) => sum + s.knownTotal, 0);
    return {
      analyzedMunicipalities: analyzed.length,
      officialPopulationSum,
      knownTotalSum,
      coveragePercent:
        officialPopulationSum > 0
          ? round1((knownTotalSum / officialPopulationSum) * 100)
          : null,
    };
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
