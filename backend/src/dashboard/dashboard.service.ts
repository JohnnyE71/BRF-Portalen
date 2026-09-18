import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BrfCandidateStatus,
  DataQuality,
  DocumentCandidateStatus,
  DocumentStatus,
  Prisma,
} from '../../generated/prisma/client';
import {
  computeAgreementStatus,
  isExpiringWithinMonths,
} from '../agreement/agreement-status';
import { computeBoardMemberConflicts } from '../external-sources/board-conflict';
import {
  buildCompletenessFilters,
  resolveCompletenessPolicy,
} from '../brf/brf-completeness-filters';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import {
  classifyAnnualReportCurrency,
  CURRENT_PRIORITY_YEAR,
} from '../brf/annual-report-currency';
import { ScbCoverageService } from '../brf-discovery/scb-coverage.service';
import { BrfCandidateService } from '../brf-discovery/brf-candidate.service';
import {
  MunicipalityDiscoverySummaryService,
  computeNationalPopulationTotal,
} from '../municipality/municipality-discovery-summary.service';
import { WebsiteReviewService } from '../search-discovery/website-review.service';
import { BrfActivityMetricsService } from '../brf/brf-activity-metrics.service';
import { classifyBrfActivity } from '../brf/brf-activity-classification';
import { classifyDocumentsBatch } from '../documents/document-classification-batch';
import { resolveProvenanceForDocuments } from '../documents/document-provenance-batch';

const EXPIRY_WINDOWS_MONTHS = [3, 6, 12, 24] as const;

// BRF-072C DEL 10: SAMMA prioriterade år som document_discovery_settings
// (BRF-026A) - INTE `classifyAnnualReportCurrency()`s 2023-2025-fönster
// (en annan, redan etablerad definition med ett annat syfte - "produktens
// visningsprioritet", se annual-report-currency.ts). Startsidans nya
// "saknar samtliga 2022-2025"-mått MÅSTE matcha samma fönster som BRF-071/
// 072/073:s target population-definition, annars blir talen inbördes
// oförenliga mellan sprintrapport och startsida.
const DASHBOARD_PRIORITY_YEARS = [2022, 2023, 2024, 2025] as const;

const MUNICIPALITY_TOP_N = 10;

const DOCUMENT_STATUSES = [
  'UPLOADED',
  'TEXT_EXTRACTED',
  'OCR_REQUIRED',
  'EXTRACTION_FAILED',
  'INDEXED',
] as const satisfies readonly DocumentStatus[];

const CANDIDATE_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'IMPORTED',
  'FAILED',
] as const satisfies readonly DocumentCandidateStatus[];

const DATA_QUALITIES = [
  'VERIFIED',
  'CALCULATED',
  'INFERRED',
  'UNKNOWN',
] as const satisfies readonly DataQuality[];

const MANAGING_AGENT_TOP_N = 5;
const RECENT_ACTIVITY_LIMIT = 15;
const RECENT_DOCUMENTS_LIMIT = 10;
const RECENT_FEED_QUERY_LIMIT = 10;

/** Räknar om en Prisma groupBy-rad-lista (`{[keyField]: K, _count: {_all}}`) till en komplett Record med 0 för nycklar som saknar rader. */
function countMap<K extends string, T extends { _count: { _all: number } }>(
  keys: readonly K[],
  rows: readonly T[],
  keyOf: (row: T) => K,
): Record<K, number> {
  const map = Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  for (const row of rows) {
    map[keyOf(row)] = row._count._all;
  }
  return map;
}

/** BRF-072C DEL 4: en decimals avrundning, svensk visning sköts av frontend (Intl.NumberFormat). */
function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

function sumRecords<K extends string>(
  keys: readonly K[],
  ...records: Record<K, number>[]
): Record<K, number> {
  const result = Object.fromEntries(keys.map((k) => [k, 0])) as Record<
    K,
    number
  >;
  for (const record of records) {
    for (const key of keys) {
      result[key] += record[key];
    }
  }
  return result;
}

export interface ActivityEvent {
  type:
    | 'DOCUMENT_UPLOADED'
    | 'CANDIDATE_DISCOVERED'
    | 'CANDIDATE_APPROVED'
    | 'CANDIDATE_REJECTED'
    | 'CANDIDATE_IMPORTED'
    | 'DISCOVERY_RUN_COMPLETED'
    | 'DISCOVERY_RUN_FAILED';
  timestamp: Date;
  brfId: string;
  brfName: string;
  description: string;
  href: string;
}

const CANDIDATE_STATUS_KEYS = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'DUPLICATE',
  'IMPORTED',
  'IDENTITY_CONFLICT',
  'NOT_BRF',
] as const satisfies readonly BrfCandidateStatus[];

const RECENT_BRFS_LIMIT = 5;
const TOP_SUPPLIERS_LIMIT = 5;
const OVERVIEW_ACTIVITY_LIMIT = 12;
const OVERVIEW_ACTIVITY_QUERY_LIMIT = 10;
const COVERAGE_TREND_MIN_POINTS = 2;

// BRF-069 DEL E: årsfönstret för fördelningsgrafen - MEDVETET ankrat i den
// redan etablerade `CURRENT_PRIORITY_YEAR` (produktbeslut, inte
// väggklocka - se annual-report-currency.ts:s egen motivering mot
// `new Date().getFullYear()`), inte en separat, ny "aktuellt år"-definition.
// Ger exakt sprintuppdragets egna exempelbuckets (2026/2025/2024/2023/2022)
// vid dagens CURRENT_PRIORITY_YEAR=2025.
const ANNUAL_REPORT_YEAR_BUCKETS = [
  CURRENT_PRIORITY_YEAR + 1,
  CURRENT_PRIORITY_YEAR,
  CURRENT_PRIORITY_YEAR - 1,
  CURRENT_PRIORITY_YEAR - 2,
  CURRENT_PRIORITY_YEAR - 3,
] as const;

// BRF-069 DEL J: en RUNNING-rad äldre än detta räknas som ett sannolikt
// orphan/avbrutet run, inte en genuint pågående körning - realistiska
// körningar (enskild BRF-discovery, enrichment-item) tar sekunder till
// låga minuter, aldrig timmar. Samma "generös säkerhetsmarginal, men inte
// oändlig"-princip som redan etablerad (BRF-065A:s STALE_HEARTBEAT_MS,
// 10 min) - här satt något högre (1h) eftersom dessa run-modeller (till
// skillnad från BrfEnrichmentRun) saknar en egen heartbeat/orphan-recovery
// och detta ENDAST är en read-only visningströskel, ingen reap-logik.
const STALE_RUN_THRESHOLD_MS = 60 * 60 * 1000;

export interface DashboardOverviewActivityEvent {
  type: 'DOCUMENT_UPLOADED' | 'CANDIDATE_REVIEWED' | 'POPULATION_RUN_COMPLETED';
  timestamp: Date;
  brfId: string | null;
  brfName: string;
  description: string;
  href: string;
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly completeness: BrfCompletenessService,
    private readonly coverage: ScbCoverageService,
    private readonly municipalitySummary: MunicipalityDiscoverySummaryService,
    private readonly websiteReview: WebsiteReviewService,
    private readonly brfCandidates: BrfCandidateService,
    private readonly activityMetrics: BrfActivityMetricsService,
  ) {}

  /**
   * BRF-UI-DASHBOARD DEL 6/8/21/22: EN aggregerad, read-only overview för
   * den nya `/dashboard`-sidan - INTE en ersättning för `getSummary()`
   * (Översikt-sidans befintliga, oförändrade endpoint). Byggd av samma
   * "en batch-fråga per mätvärde"-princip som `getSummary()` redan
   * använder, plus återanvänder `ScbCoverageService` (BRF-023C/024A) och
   * `BrfCompletenessService` (BRF-021D) OFÖRÄNDRADE - ingen ny SCB-hämtning,
   * ingen parallell completeness-/recommendedAction-logik. `municipalityCode`
   * är valfritt - `undefined` = "Alla kommuner" (global vy).
   */
  async getOverview(municipalityCode?: string) {
    // BRF-075 DEL 15-17: ett tidigare, dokumenterat, PRE-EXISTING beteende
    // (BRF-069/BRF-074 "kända begränsningar") lät ett okänt/ogiltigt
    // municipalityCode tyst falla tillbaka till den GLOBALA vyn för alla
    // Brf-skopade mått (endast `scbPopulation.status` visade korrekt
    // NO_DATA) - motsägelsefullt och förvirrande. En tom sträng (`?
    // municipalityCode=`) behandlas MEDVETET som "ingen kommun vald" (samma
    // som att helt utelämna parametern) - ENDAST en icke-tom sträng som
    // inte matchar någon riktig, aktiv `Municipality`-rad avvisas. Detta
    // endpointet gör ALDRIG en mutation eller ett externt anrop oavsett
    // giltighet (read-only sedan tidigare) - valideringen behövs alltså
    // inte för att förhindra en oönskad skrivning, bara för att aldrig
    // tyst visa fel/motsägande data.
    const municipality = municipalityCode
      ? await this.prisma.municipality.findFirst({
          // BRF-075 DEL 17: `active: true` - samma filter som resten av
          // kodbasens kommunlistor (dropdown/municipalitySummary.list())
          // redan använder. I nuvarande data är samtliga 290 kommuner
          // aktiva (ingen observerad inaktiv rad att reproducera mot) -
          // detta är förebyggande konsistens, inte en fix för ett
          // observerat fel.
          where: { code: municipalityCode, active: true },
          select: { code: true, name: true },
        })
      : null;
    if (municipalityCode && !municipality) {
      throw new BadRequestException(
        `Okänd kommunkod: "${municipalityCode}". Ange en giltig, aktiv kommunkod eller utelämna parametern för "Alla kommuner".`,
      );
    }
    const municipalityName = municipality?.name ?? null;

    const brfWhere: Prisma.BrfWhereInput = municipalityName
      ? { municipality: municipalityName }
      : {};
    const candidateWhere: Prisma.BrfCandidateWhereInput = municipalityName
      ? { municipality: municipalityName }
      : {};
    const documentBrfFilter: Prisma.DocumentWhereInput = municipalityName
      ? { brf: { municipality: municipalityName } }
      : {};
    const boardMemberBrfFilter: Prisma.BoardMemberWhereInput = municipalityName
      ? { brf: { municipality: municipalityName } }
      : {};
    const brfContactBrfFilter: Prisma.BrfContactWhereInput = municipalityName
      ? { brf: { municipality: municipalityName } }
      : {};
    const agreementServiceBrfFilter: Prisma.AgreementServiceWhereInput =
      municipalityName
        ? { agreement: { brf: { municipality: municipalityName } } }
        : {};

    const [
      brfCount,
      candidateStatusGroups,
      candidateTotal,
      boardVerifiedGroups,
      tvCount,
      broadbandCount,
      bothCount,
      documentTotal,
      annualReportBrfGroups,
      documentStatusGroups,
      recentBrfs,
      topBroadbandSupplierGroups,
      recentDocuments,
      recentCandidatesReviewed,
      recentPopulationRuns,
    ] = await Promise.all([
      this.prisma.brf.count({ where: brfWhere }),
      this.prisma.brfCandidate.groupBy({
        by: ['candidateStatus'],
        where: candidateWhere,
        _count: { _all: true },
      }),
      this.prisma.brfCandidate.count({ where: candidateWhere }),
      this.prisma.boardMember.groupBy({
        by: ['brfId'],
        where: { verificationStatus: 'VERIFIED', ...boardMemberBrfFilter },
      }),
      this.prisma.brf.count({
        where: {
          ...brfWhere,
          agreements: { some: { services: { some: { serviceType: 'TV' } } } },
        },
      }),
      this.prisma.brf.count({
        where: {
          ...brfWhere,
          agreements: {
            some: { services: { some: { serviceType: 'BROADBAND' } } },
          },
        },
      }),
      this.prisma.brf.count({
        where: {
          ...brfWhere,
          AND: [
            {
              agreements: {
                some: { services: { some: { serviceType: 'TV' } } },
              },
            },
            {
              agreements: {
                some: { services: { some: { serviceType: 'BROADBAND' } } },
              },
            },
          ],
        },
      }),
      this.prisma.document.count({
        where: { documentType: 'ANNUAL_REPORT', ...documentBrfFilter },
      }),
      this.prisma.document.groupBy({
        by: ['brfId'],
        where: { documentType: 'ANNUAL_REPORT', ...documentBrfFilter },
        _count: { _all: true },
      }),
      this.prisma.document.groupBy({
        by: ['status'],
        where: documentBrfFilter,
        _count: { _all: true },
      }),
      this.prisma.brf.findMany({
        where: brfWhere,
        orderBy: { createdAt: 'desc' },
        take: RECENT_BRFS_LIMIT,
        select: {
          id: true,
          name: true,
          organisationNumber: true,
          municipality: true,
          registeredAt: true,
          createdAt: true,
        },
      }),
      this.prisma.agreementService.groupBy({
        by: ['supplierId'],
        where: {
          serviceType: 'BROADBAND',
          supplierId: { not: null },
          ...agreementServiceBrfFilter,
        },
        _count: { _all: true },
      }),
      this.prisma.document.findMany({
        where: documentBrfFilter,
        orderBy: { uploadedAt: 'desc' },
        take: OVERVIEW_ACTIVITY_QUERY_LIMIT,
        select: {
          id: true,
          title: true,
          uploadedAt: true,
          brf: { select: { id: true, name: true } },
        },
      }),
      this.prisma.brfCandidate.findMany({
        where: { ...candidateWhere, reviewedAt: { not: null } },
        orderBy: { reviewedAt: 'desc' },
        take: OVERVIEW_ACTIVITY_QUERY_LIMIT,
        select: {
          id: true,
          name: true,
          candidateStatus: true,
          reviewedAt: true,
          linkedBrfId: true,
        },
      }),
      this.prisma.brfPopulationDiscoveryRun.findMany({
        where: {
          status: 'COMPLETED',
          ...(municipalityCode ? { municipalityCode } : {}),
        },
        orderBy: { completedAt: 'desc' },
        take: OVERVIEW_ACTIVITY_QUERY_LIMIT,
        select: {
          id: true,
          mode: true,
          source: true,
          scopeValue: true,
          completedAt: true,
          totalBrfRecords: true,
        },
      }),
    ]);

    // -----------------------------------------------------------------
    // BRF-069 DEL E-M: en andra, separat Promise.all - lika billig som den
    // första (rena COUNT/GROUP BY, ingen radvis läsning till frontend, se
    // DEL P/Q). Municipality-skopning återanvänder EXAKT samma
    // brfWhere/documentBrfFilter-variabler som redan definierats ovan -
    // ingen parallell filtreringslogik.
    // -----------------------------------------------------------------
    const findingBrfFilter: Prisma.ExtractedFindingWhereInput = municipalityName
      ? { brf: { municipality: municipalityName } }
      : {};
    const documentCandidateBrfFilter: Prisma.DocumentCandidateWhereInput =
      municipalityName ? { brf: { municipality: municipalityName } } : {};
    const staleRunCutoff = new Date(Date.now() - STALE_RUN_THRESHOLD_MS);

    const [
      annualReportYearGroups,
      documentTypeGroups,
      annualReportProvenanceRows,
      // BRF-093 DEL 17: en BILLIG proveniens-täcknings-approximation (raka
      // count()-anrop, ingen batchad resolver körs över hela databasen) -
      // "klickbar länk"-kontrollen är en enkel `startsWith('http')` (fångar
      // BÅDE http/https, utesluter SCB-importens `scb://`-pseudo-URL, se
      // board-contact-provenance.ts:s isBrowsableUrl för den EXAKTA,
      // per-rad-korrekta kontrollen som UI:t faktiskt använder - detta är
      // MEDVETET en smalare, ungefärlig dashboard-sammanfattning, inte en
      // ny sanning). Dokumentbaserat räknas som täckt när det LÄNKADE
      // dokumentet har `sourceId` satt (samma canonical-only-mått som
      // BRF-092s `canonicalSourceCoveragePercent`, inte den fulla
      // resolverns fallback-inkluderande siffra).
      boardMemberTotal,
      boardMemberWithClickableSource,
      contactTotal,
      contactWithClickableSource,
      ocrRunningCount,
      documentCandidateConfidenceGroups,
      documentCandidateConflictCount,
      tvBroadbandFindingBrfGroups,
      tvBroadbandFindingTotal,
      brfWithoutWebsite,
      withWebsiteCount,
      managingAgentGroups,
      unidentifiedManagingAgentCount,
      brfMissingOrgNumber,
      brfMissingMunicipality,
      discoveryRunActive,
      discoveryRunOrphan,
      discoveryRunFailed,
      bulkDiscoveryRunActive,
      enrichmentRunActive,
      populationDiscoveryRunActive,
      latestDiscoveryRun,
    ] = await Promise.all([
      this.prisma.document.groupBy({
        by: ['brfId'],
        where: { documentType: 'ANNUAL_REPORT', ...documentBrfFilter },
        _max: { fiscalYear: true },
      }),
      this.prisma.document.groupBy({
        by: ['documentType'],
        where: documentBrfFilter,
        _count: { _all: true },
      }),
      // BRF-092 DEL 17/18: underlag för digital/skannad-klassificering +
      // proveniens-täckning - samma fältform som documents.service.ts:s
      // DOCUMENT_INCLUDE.source (behövs av resolveProvenanceForDocuments()),
      // ingen radvis text. Samma ANNUAL_REPORT+documentBrfFilter-avgränsning
      // som annualReportYearGroups ovan. Klassificering/proveniens beräknas
      // EFTER detta Promise.all (kräver documentIds, se
      // classifyDocumentsBatch/resolveProvenanceForDocuments).
      this.prisma.document.findMany({
        where: { documentType: 'ANNUAL_REPORT', ...documentBrfFilter },
        select: {
          id: true,
          brfId: true,
          uploadedAt: true,
          sourceId: true,
          // TILLÄGG (digital årsredovisningsstatistik): fiscalYear läggs
          // till här - samma redan hämtade rader som klassificeringen,
          // ingen ny fråga. Notera att detta är ett ANNAT
          // årsbegrepp än yearBucketCounts ovan (som räknar BRF:er efter
          // deras SENASTE årtal) - detta räknar DOKUMENT per exakt årtal,
          // matchande "23 årsredovisningar"-formuleringen i sprintuppdraget.
          fiscalYear: true,
          source: {
            select: {
              type: true,
              url: true,
              discoveryPageUrl: true,
              capturedAt: true,
            },
          },
        },
      }),
      this.prisma.boardMember.count({ where: boardMemberBrfFilter }),
      this.prisma.boardMember.count({
        where: {
          ...boardMemberBrfFilter,
          OR: [
            {
              documentId: null,
              sourceReference: { source: { url: { startsWith: 'http' } } },
            },
            {
              documentId: { not: null },
              document: { sourceId: { not: null } },
            },
          ],
        },
      }),
      this.prisma.brfContact.count({ where: brfContactBrfFilter }),
      this.prisma.brfContact.count({
        where: {
          ...brfContactBrfFilter,
          OR: [
            {
              documentId: null,
              sourceReference: { source: { url: { startsWith: 'http' } } },
            },
            {
              documentId: { not: null },
              document: { sourceId: { not: null } },
            },
          ],
        },
      }),
      this.prisma.document.count({
        where: { status: 'OCR_RUNNING', ...documentBrfFilter },
      }),
      this.prisma.documentCandidate.groupBy({
        by: ['identityConfidence'],
        where: documentCandidateBrfFilter,
        _count: { _all: true },
      }),
      this.prisma.documentCandidate.count({
        where: {
          identityConfidence: 'CONFLICT',
          ...documentCandidateBrfFilter,
        },
      }),
      this.prisma.extractedFinding.groupBy({
        by: ['brfId'],
        where: {
          findingType: {
            in: [
              'TV_MENTION',
              'BROADBAND_MENTION',
              'COMBINED_TV_BROADBAND_MENTION',
            ],
          },
          ...findingBrfFilter,
        },
      }),
      this.prisma.extractedFinding.count({
        where: {
          findingType: {
            in: [
              'TV_MENTION',
              'BROADBAND_MENTION',
              'COMBINED_TV_BROADBAND_MENTION',
            ],
          },
          ...findingBrfFilter,
        },
      }),
      this.prisma.brf.count({ where: { ...brfWhere, website: null } }),
      this.prisma.brf.count({ where: { ...brfWhere, website: { not: null } } }),
      this.prisma.brf.groupBy({
        by: ['managingAgentId'],
        where: { ...brfWhere, managingAgentId: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.brf.count({
        where: { ...brfWhere, managingAgentId: null },
      }),
      this.prisma.brf.count({
        where: { ...brfWhere, organisationNumber: null },
      }),
      // DEL M: "saknar kommun" är ENDAST meningsfullt i den globala vyn
      // (en kommun-skopad vy har per definition en kommun för samtliga
      // rader den visar) - `brfWhere` i sig filtrerar redan bort dessa när
      // en kommun är vald, så frågan är trivial (0) där men skadar inte.
      this.prisma.brf.count({
        where: { ...brfWhere, municipality: null },
      }),
      this.prisma.discoveryRun.count({
        where: {
          status: 'RUNNING',
          startedAt: { gte: staleRunCutoff },
          ...(municipalityName
            ? { brf: { municipality: municipalityName } }
            : {}),
        },
      }),
      this.prisma.discoveryRun.count({
        where: {
          status: 'RUNNING',
          startedAt: { lt: staleRunCutoff },
          ...(municipalityName
            ? { brf: { municipality: municipalityName } }
            : {}),
        },
      }),
      this.prisma.discoveryRun.count({
        where: {
          status: 'FAILED',
          ...(municipalityName
            ? { brf: { municipality: municipalityName } }
            : {}),
        },
      }),
      municipalityName
        ? Promise.resolve(0)
        : this.prisma.bulkDiscoveryRun.count({ where: { status: 'RUNNING' } }),
      municipalityName
        ? Promise.resolve(0)
        : this.prisma.brfEnrichmentRun.count({ where: { status: 'RUNNING' } }),
      this.prisma.brfPopulationDiscoveryRun.count({
        where: {
          status: { in: ['PENDING', 'RUNNING'] },
          ...(municipalityCode ? { municipalityCode } : {}),
        },
      }),
      this.prisma.discoveryRun.findFirst({
        where: municipalityName
          ? { brf: { municipality: municipalityName } }
          : {},
        orderBy: { startedAt: 'desc' },
        include: { brf: { select: { id: true, name: true } } },
      }),
    ]);

    // BRF-075 DEL 11-13: den kanoniska, org.nr-baserade dedup-metriken -
    // ersätter BRF-069/BRF-074:s `linkedBrfId: null`-räkning (som RÅKADE
    // stämma i just denna datamängd men INTE är en allmängiltigt korrekt
    // dedup, se BrfCandidateService.getCandidateMetrics()s egen kommentar).
    // Medvetet GLOBAL (aldrig kommun-filtrerad) - ett nationellt
    // dedup-mått, samma "global-only"-mönster som websiteQueueCounts/
    // municipalities nedan. Två små, billiga frågor - körs alltid, oavsett
    // vald kommun.
    const candidateMetrics = await this.brfCandidates.getCandidateMetrics();

    // DEL H: read-only, redan byggd klassificering (BRF-072A/B) -
    // MEDVETET global (inte kommun-skopad) - se filkommentaren i
    // WebsiteReviewService.getQueueCounts() för varför en ny, parallell
    // kommun-filtrerad variant inte byggs i denna sprint (scope-disciplin,
    // DEL U).
    const websiteQueueCounts = municipalityName
      ? null
      : await this.websiteReview.getQueueCounts();

    // DEL L: samma "senaste SCB-count/live Brf-antal per kommun"-källa som
    // BRF-072C:s Översikt-sektion (`MunicipalityDiscoverySummaryService.
    // list()`) - global (kommunlistan i sig kan inte skopas till EN kommun).
    const municipalityRows = municipalityName
      ? []
      : await this.municipalitySummary.list();

    // BRF-088 DEL 1/3: aktivitetsstatus (Bolagsverket-verifierad) - ETT
    // HELT SEPARAT begrepp från `scbPopulation` ovan (SCB-täckning). Läser
    // `classifyBrfActivity()` (BRF-085/087B, oförändrad) via en delad,
    // testad service - blandas ALDRIG in i coverage-formeln.
    const brfActivityMetrics = municipalityName
      ? await this.activityMetrics.getMetricsForMunicipality(municipalityName)
      : await this.activityMetrics.getGlobalMetrics();

    const candidatesByStatus = countMap(
      CANDIDATE_STATUS_KEYS,
      candidateStatusGroups,
      (r) => r.candidateStatus,
    );
    const documentsByStatus = countMap(
      DOCUMENT_STATUSES,
      documentStatusGroups,
      (r) => r.status,
    );
    const brfWithAnnualReport = annualReportBrfGroups.length;
    const avgAnnualReportsPerBrf =
      brfWithAnnualReport > 0
        ? Math.round((documentTotal / brfWithAnnualReport) * 10) / 10
        : null;

    // DEL E: aktualitet - ÅTERANVÄNDER classifyAnnualReportCurrency()
    // OFÖRÄNDRAD (samma definition som redan styr /brfs-filtret
    // "missingAnnualReport" m.fl., se brf-completeness.ts) - CURRENT_PRIORITY
    // eller RECENT räknas som "aktuell", HISTORICAL som "stale".
    let brfWithCurrentAnnualReport = 0;
    let brfWithStaleAnnualReport = 0;
    let brfWithUnknownYearAnnualReport = 0;
    const yearBucketCounts = new Map<number, number>(
      ANNUAL_REPORT_YEAR_BUCKETS.map((y) => [y, 0]),
    );
    let olderThanBucketsCount = 0;
    let unknownYearCount = 0;
    for (const g of annualReportYearGroups) {
      const year = g._max.fiscalYear;
      const currency = classifyAnnualReportCurrency(year);
      if (currency === 'CURRENT_PRIORITY' || currency === 'RECENT') {
        brfWithCurrentAnnualReport += 1;
      } else if (currency === 'HISTORICAL') {
        brfWithStaleAnnualReport += 1;
      } else {
        brfWithUnknownYearAnnualReport += 1;
      }
      if (year === null) {
        unknownYearCount += 1;
      } else if (yearBucketCounts.has(year)) {
        yearBucketCounts.set(year, (yearBucketCounts.get(year) as number) + 1);
      } else if (
        year < ANNUAL_REPORT_YEAR_BUCKETS[ANNUAL_REPORT_YEAR_BUCKETS.length - 1]
      ) {
        olderThanBucketsCount += 1;
      }
      // OBS: ett fiscalYear NYARE än den högsta bucketen (sällsynt, skulle
      // kräva ett dokument längre fram i tiden än CURRENT_PRIORITY_YEAR+1)
      // räknas medvetet varken i en bucket eller i "äldre" - ett sådant
      // datapunkt vore i sig en dataanomali värd egen granskning, inte att
      // tyst tvinga in i en bucket den inte hör hemma i.
    }

    const documentsByType = countMap(
      ['ANNUAL_REPORT', 'OTHER'] as const,
      documentTypeGroups.filter(
        (g): g is typeof g & { documentType: 'ANNUAL_REPORT' | 'OTHER' } =>
          g.documentType === 'ANNUAL_REPORT' || g.documentType === 'OTHER',
      ),
      (r) => r.documentType,
    );

    // BRF-092 DEL 17: digital/skannad-klassificering + proveniens-täckning.
    // Klassificering: samma classifyDocumentsBatch() som dokumentlistans
    // API (DEL 4) - EN fråga mot redan lagrad DocumentText.extractionMethod,
    // ingen PDF-fil öppnas. Täckning: samma resolveProvenanceForDocuments()
    // som DEL 1/2 (CANONICAL→LEGACY_FALLBACK→UNKNOWN) - "direct URL"/
    // "discovery URL"-täckning ska spegla vad en användare FAKTISKT kan se
    // ("Visa original"/"Visa källsida"), inte bara den nya, smalare
    // canonical-vägen - de två är medvetet SKILDA mått (se
    // canonicalSourceCoveragePercent nedan för den smalare siffran). EN
    // sanning per begrepp, aldrig två separata beräkningar (BRF-072A).
    const [digitalClassificationByDocId, provenanceByDocId] = await Promise.all(
      [
        classifyDocumentsBatch(
          this.prisma,
          annualReportProvenanceRows.map((d) => d.id),
        ),
        resolveProvenanceForDocuments(this.prisma, annualReportProvenanceRows),
      ],
    );
    const digitalClassificationCounts = {
      DIGITAL_ORIGINAL: 0,
      SCANNED: 0,
      MIXED: 0,
      UNKNOWN: 0,
    };
    let annualReportWithCanonicalSource = 0;
    let annualReportWithDirectUrl = 0;
    let annualReportWithDiscoveryPageUrl = 0;
    for (const row of annualReportProvenanceRows) {
      const classification = digitalClassificationByDocId.get(row.id);
      if (classification) {
        digitalClassificationCounts[classification.classification] += 1;
      }
      if (row.sourceId !== null) annualReportWithCanonicalSource += 1;
      const provenance = provenanceByDocId.get(row.id);
      if (provenance?.directDocumentUrl) annualReportWithDirectUrl += 1;
      if (provenance?.discoveryPageUrl) annualReportWithDiscoveryPageUrl += 1;
    }
    const annualReportProvenanceTotal = annualReportProvenanceRows.length;
    const coveragePercent = (count: number) =>
      annualReportProvenanceTotal > 0
        ? roundTo1((count / annualReportProvenanceTotal) * 100)
        : null;

    // TILLÄGG (digital årsredovisningsstatistik): digital andel PER EXAKT
    // ÅRTAL - ett ANNAT årsbegrepp än yearBucketCounts ovan (som räknar
    // BRF:er efter deras senaste årtal, inte dokument per exakt år). Byggd
    // helt på redan hämtad/klassificerad data (annualReportProvenanceRows +
    // digitalClassificationByDocId) - ingen ny fråga. Endast år som FAKTISKT
    // har minst ett dokument tas med (undviker 0-denominator/NaN per
    // konstruktion, ingen särskild "tom år"-gren behövs).
    const digitalByYearMap = new Map<
      number | null,
      {
        total: number;
        digitalOriginal: number;
        scanned: number;
        mixed: number;
        unknown: number;
      }
    >();
    for (const row of annualReportProvenanceRows) {
      const bucket = digitalByYearMap.get(row.fiscalYear) ?? {
        total: 0,
        digitalOriginal: 0,
        scanned: 0,
        mixed: 0,
        unknown: 0,
      };
      bucket.total += 1;
      const classification = digitalClassificationByDocId.get(row.id);
      if (classification?.classification === 'DIGITAL_ORIGINAL')
        bucket.digitalOriginal += 1;
      else if (classification?.classification === 'SCANNED')
        bucket.scanned += 1;
      else if (classification?.classification === 'MIXED') bucket.mixed += 1;
      else bucket.unknown += 1;
      digitalByYearMap.set(row.fiscalYear, bucket);
    }
    const digitalByYear = [...digitalByYearMap.entries()]
      .map(([year, b]) => ({
        year,
        total: b.total,
        digitalOriginal: b.digitalOriginal,
        scanned: b.scanned,
        mixed: b.mixed,
        unknownClassification: b.unknown,
        digitalOriginalPercent: roundTo1((b.digitalOriginal / b.total) * 100),
      }))
      .sort((a, b) => (b.year ?? 0) - (a.year ?? 0));

    const documentProvenanceMetrics = {
      totalAnnualReports: annualReportProvenanceTotal,
      uniqueBrfWithAnnualReport: brfWithAnnualReport,
      digitalOriginal: digitalClassificationCounts.DIGITAL_ORIGINAL,
      scanned: digitalClassificationCounts.SCANNED,
      mixed: digitalClassificationCounts.MIXED,
      unknownClassification: digitalClassificationCounts.UNKNOWN,
      directUrlCoveragePercent: coveragePercent(annualReportWithDirectUrl),
      discoveryUrlCoveragePercent: coveragePercent(
        annualReportWithDiscoveryPageUrl,
      ),
      // Smalare mått än de två ovan (medvetet) - andelen som redan ligger
      // på BRF-091s nya canonical Document.sourceId-väg, utan
      // LEGACY_FALLBACK. Se ARCHITECTURE.md/BRF-092 för varför de tre inte
      // slås ihop till ett enda tal.
      canonicalSourceCoveragePercent: coveragePercent(
        annualReportWithCanonicalSource,
      ),
      digitalByYear,
    };
    // BRF-093 DEL 17: se kommentaren vid boardMemberTotal-frågorna ovan för
    // vad "klickbar källa" faktiskt mäter här (en billig approximation,
    // inte den fulla per-rad-resolvern).
    const boardContactProvenanceMetrics = {
      totalBoardMembers: boardMemberTotal,
      boardMembersWithClickableSource: boardMemberWithClickableSource,
      boardCoveragePercent:
        boardMemberTotal > 0
          ? roundTo1((boardMemberWithClickableSource / boardMemberTotal) * 100)
          : null,
      totalContacts: contactTotal,
      contactsWithClickableSource: contactWithClickableSource,
      contactCoveragePercent:
        contactTotal > 0
          ? roundTo1((contactWithClickableSource / contactTotal) * 100)
          : null,
    };
    const documentIdentityConfidenceByLevel = countMap(
      ['VERY_HIGH', 'HIGH', 'MEDIUM', 'LOW', 'CONFLICT'] as const,
      documentCandidateConfidenceGroups,
      (r) => r.identityConfidence,
    );

    const brfWithTvOrBroadbandFinding = tvBroadbandFindingBrfGroups.length;

    const managingAgentIds = managingAgentGroups
      .map((g) => g.managingAgentId)
      .filter((id): id is string => !!id);
    const managingAgentRows =
      managingAgentIds.length > 0
        ? await this.prisma.managingAgent.findMany({
            where: { id: { in: managingAgentIds } },
            select: { id: true, name: true },
          })
        : [];
    const managingAgentNameById = new Map(
      managingAgentRows.map((a) => [a.id, a.name]),
    );
    const topManagingAgents = [...managingAgentGroups]
      .sort((a, b) => b._count._all - a._count._all)
      .slice(0, TOP_SUPPLIERS_LIMIT)
      .map((g) => ({
        name: managingAgentNameById.get(g.managingAgentId as string) ?? 'Okänd',
        count: g._count._all,
      }));

    // BRF-069 DEL L: kommunöversikt - MEDVETET global (samma skäl som DEL H/
    // websiteQueueCounts: en enskild-kommun-vy har per definition bara EN
    // rad här, en lista är då meningslös). Återanvänder `municipalityRows`
    // (redan hämtat ovan) - samma källa/mönster som BRF-072C.
    const municipalitiesWithBrf = municipalityRows.filter(
      (m) => m.registeredBrfCount > 0,
    ).length;
    const topMunicipalitiesByPortal = [...municipalityRows]
      .filter((m) => m.registeredBrfCount > 0)
      .sort((a, b) => b.registeredBrfCount - a.registeredBrfCount)
      .slice(0, MUNICIPALITY_TOP_N)
      .map((m) => ({
        municipalityName: m.municipalityName,
        registeredBrfCount: m.registeredBrfCount,
        officialPopulation: m.officialPopulation,
      }));

    // BRF-023C/024A: läser UTESLUTANDE redan persisterade coverage-summeringar
    // (ScbCoverageService gör aldrig ett eget SCB-anrop) - EN kommun om
    // scopad, annars den globala SUM(kända)/SUM(population)-aggregeringen.
    let scbPopulation: {
      status: 'NO_DATA' | 'COUNT_ONLY' | 'ANALYZED' | 'STALE' | 'ERROR';
      officialPopulation: number | null;
      registeredBrf: number | null;
      /** officialPopulation - registeredBrf. KAN vara negativt (DEL 14) - ett genuint över-100%-utfall är en källavvikelse, inte ett fel som ska döljas. */
      missing: number | null;
      identityConflict: number | null;
      invalidOrgNumber: number | null;
      /** registeredBrf / officialPopulation. ALDRIG begränsad vid 100 (DEL 14: "cappa inte ett matematiskt fel"). Kandidater ingår ALDRIG i denna formel - se `candidateMetrics` för dem separat. */
      registeredCoveragePercent: number | null;
      fetchedAt: string | null;
    };
    if (municipalityCode) {
      const summaries = await this.coverage.listSummaries();
      const match = summaries.find(
        (s) => s.municipalityCode === municipalityCode,
      );
      scbPopulation = match
        ? {
            status: match.status === 'ERROR' ? 'ERROR' : match.status,
            officialPopulation: match.populationTotal,
            // BRF-069 DEL A/S (bugfix): `match.registeredBrfCount` är ett
            // ÖGONBLICKSKORT från den senast körda SCB-analysen för
            // kommunen (t.ex. 159 för Göteborg, en gång registrerat) - inte
            // samma sak som det LIVE, verkliga antalet (1572 idag, efter
            // flera senare promotions/importer). Utan denna fix visade
            // sidan tydligt MOTSÄGANDE tal (KPI-raden 1572, denna sektion
            // 159) för exakt samma begrepp - `brfCount` (redan hämtat, live,
            // ovan) används här i stället.
            registeredBrf: brfCount,
            // BRF-075 DEL 14: kanonisk coverage = registeredBrf/officialPopulation
            // ENDAST - kandidater blandas ALDRIG in här längre (se
            // candidateMetrics). `missing` är RÅ (officialPopulation -
            // registeredBrf) - INTE clampad vid 0 - ett negativt värde
            // (portalen har fler registrerade än SCB:s senaste count, t.ex.
            // historiskt observerat för Mölndal) är en äkta
            // källavvikelsesignal, inte ett fel att gömma.
            missing:
              match.populationTotal > 0
                ? match.populationTotal - brfCount
                : null,
            identityConflict: match.identityConflictCount,
            invalidOrgNumber: match.invalidOrgNumberCount,
            registeredCoveragePercent:
              match.populationTotal > 0
                ? roundTo1((brfCount / match.populationTotal) * 100)
                : null,
            fetchedAt: match.fetchedAt,
          }
        : {
            status: 'NO_DATA',
            officialPopulation: null,
            registeredBrf: null,
            missing: null,
            identityConflict: null,
            invalidOrgNumber: null,
            registeredCoveragePercent: null,
            fetchedAt: null,
          };
    } else {
      // BRF-069/BRF-075 (bugfix, bekräftad två gånger - se CLAUDE.md/
      // ARCHITECTURE.md): `ScbCoverageService.getAnalyzedCoverage()`
      // (tidigare `getGlobalCoverage()`) filtrerar MEDVETET till
      // status===ANALYZED (rätt för SITT syfte) - men gav här en kraftigt
      // undervärderad nationell summa. DEN kanoniska nationella summan
      // (DEL 8) kommer nu från EN delad, testad funktion -
      // `computeNationalPopulationTotal()` - istället för ett eget,
      // dupliceradeuttryck (samma funktion som `getSummary()` nu också
      // använder, se dess anrop nedan).
      const national = computeNationalPopulationTotal(municipalityRows);
      scbPopulation = {
        status: national.municipalitiesWithCount > 0 ? 'COUNT_ONLY' : 'NO_DATA',
        officialPopulation: national.totalOfficialPopulation,
        registeredBrf: brfCount,
        // BRF-075 DEL 14: se motsvarande kommentar i kommun-grenen ovan -
        // RÅ differens, ALDRIG clampad; kanonisk coverage utesluter
        // kandidater helt.
        missing:
          national.totalOfficialPopulation > 0
            ? national.totalOfficialPopulation - brfCount
            : null,
        identityConflict: null,
        invalidOrgNumber: null,
        registeredCoveragePercent:
          national.totalOfficialPopulation > 0
            ? roundTo1((brfCount / national.totalOfficialPopulation) * 100)
            : null,
        fetchedAt: null,
      };
    }

    // DEL 7: äkta historik - ALDRIG en påhittad tidsserie. Kräver minst 2
    // COMPLETED PREVIEW-körningar för DEN valda kommunen; annars ett
    // explicit "Historik saknas ännu"-state (ingen kommun vald, eller
    // bara en körning hittills).
    let coverageTrend: {
      available: boolean;
      series: Array<{
        period: string;
        registeredBrf: number;
        knownTotal: number;
      }>;
    } = { available: false, series: [] };
    if (municipalityCode) {
      const trendRuns = await this.prisma.brfPopulationDiscoveryRun.findMany({
        where: {
          source: 'SCB_BUSINESS_REGISTRY',
          mode: 'PREVIEW',
          status: 'COMPLETED',
          municipalityCode,
        },
        orderBy: { completedAt: 'asc' },
        select: {
          completedAt: true,
          exactMatches: true,
          existingCandidates: true,
        },
      });
      if (trendRuns.length >= COVERAGE_TREND_MIN_POINTS) {
        coverageTrend = {
          available: true,
          series: trendRuns
            .filter((r) => r.completedAt)
            .map((r) => ({
              period: r.completedAt!.toISOString().slice(0, 16),
              registeredBrf: r.exactMatches,
              knownTotal: r.exactMatches + r.existingCandidates,
            })),
        };
      }
    }

    const sortedBroadbandSupplierGroups = [...topBroadbandSupplierGroups].sort(
      (a, b) => b._count._all - a._count._all,
    );
    const topSupplierIds = sortedBroadbandSupplierGroups
      .slice(0, TOP_SUPPLIERS_LIMIT)
      .map((g) => g.supplierId)
      .filter((id): id is string => !!id);
    const supplierRows =
      topSupplierIds.length > 0
        ? await this.prisma.supplier.findMany({
            where: { id: { in: topSupplierIds } },
            select: { id: true, name: true },
          })
        : [];
    const supplierNameById = new Map(supplierRows.map((s) => [s.id, s.name]));
    const topBroadbandSuppliers = sortedBroadbandSupplierGroups
      .slice(0, TOP_SUPPLIERS_LIMIT)
      .map((g) => ({
        name: supplierNameById.get(g.supplierId as string) ?? 'Okänd',
        count: g._count._all,
      }));
    const hasAnyAgreementServiceData =
      (await this.prisma.agreementService.count({
        where: agreementServiceBrfFilter,
      })) > 0;

    const recentBrfIds = recentBrfs.map((b) => b.id);
    const completenessById =
      await this.completeness.computeForBrfIds(recentBrfIds);

    const activity: DashboardOverviewActivityEvent[] = [
      ...recentDocuments.map((d): DashboardOverviewActivityEvent => ({
        type: 'DOCUMENT_UPLOADED',
        timestamp: d.uploadedAt,
        brfId: d.brf.id,
        brfName: d.brf.name,
        description: `Dokument uppladdat: ${d.title}`,
        href: `/documents/${d.id}`,
      })),
      ...recentCandidatesReviewed.map((c): DashboardOverviewActivityEvent => ({
        type: 'CANDIDATE_REVIEWED',
        timestamp: c.reviewedAt as Date,
        brfId: c.linkedBrfId,
        brfName: c.name,
        description:
          c.candidateStatus === 'IMPORTED'
            ? `Kandidat godkänd och tillagd som BRF: ${c.name}`
            : c.candidateStatus === 'APPROVED'
              ? `Kandidat godkänd: ${c.name}`
              : c.candidateStatus === 'REJECTED'
                ? `Kandidat avvisad: ${c.name}`
                : `Kandidat granskad (${c.candidateStatus}): ${c.name}`,
        href: '/brfs/candidates',
      })),
      ...recentPopulationRuns.map((r): DashboardOverviewActivityEvent => ({
        type: 'POPULATION_RUN_COMPLETED',
        timestamp: r.completedAt as Date,
        brfId: null,
        brfName: r.scopeValue,
        description: `${r.mode === 'PREVIEW' ? 'Förhandsgranskning' : 'Kandidatgenerering'} klar (${r.source === 'SCB_BUSINESS_REGISTRY' ? 'SCB' : 'SvenskBRF'}) - ${r.scopeValue}: ${r.totalBrfRecords} poster`,
        href:
          r.source === 'SCB_BUSINESS_REGISTRY'
            ? '/brfs/population'
            : '/brfs/discovery',
      })),
    ]
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, OVERVIEW_ACTIVITY_LIMIT);

    return {
      scope: {
        municipalityCode: municipality?.code ?? null,
        municipalityName,
      },
      kpi: {
        scbOfficialPopulation: scbPopulation.officialPopulation,
        registeredBrf: brfCount,
        knownCandidates: candidateTotal,
        registeredCoveragePercent: scbPopulation.registeredCoveragePercent,
        brfWithBoard: boardVerifiedGroups.length,
        brfWithTvOrBroadband: tvCount + broadbandCount - bothCount,
      },
      candidates: {
        total: candidateTotal,
        byStatus: candidatesByStatus,
      },
      // BRF-075 DEL 11-13: kanonisk, org.nr-baserad dedup - se
      // BrfCandidateService.getCandidateMetrics(). Medvetet GLOBAL (denna
      // dashboards `candidates`-fält ovan är kommun-skopat, detta är det
      // INTE) - syftet är just att aldrig kunna dubbelräknas mot
      // `scbPopulation.registeredBrf`.
      candidateMetrics,
      scbPopulation,
      // BRF-088 DEL 1/3: aktivitetsstatus mot Bolagsverket - SKILT begrepp
      // från `scbPopulation` (SCB-täckning) ovan. `totalRecords` här är
      // ALLTID samma `Brf`-registerpopulation som `kpi.registeredBrf`.
      activity: brfActivityMetrics,
      coverageTrend,
      tvBroadband: {
        brfWithTv: tvCount,
        brfWithBroadband: broadbandCount,
        brfWithBoth: bothCount,
        hasAnyData: hasAnyAgreementServiceData,
        topBroadbandSuppliers,
      },
      annualReports: {
        total: documentTotal,
        brfWithAtLeastOne: brfWithAnnualReport,
        avgAnnualReportsPerBrf,
        byStatus: documentsByStatus,
        // BRF-069 DEL E: aktualitet + årsfördelning - se beräkningen ovan
        // (återanvänder classifyAnnualReportCurrency() oförändrad).
        brfWithCurrentReport: brfWithCurrentAnnualReport,
        brfWithCurrentReportPercent:
          brfCount > 0
            ? roundTo1((brfWithCurrentAnnualReport / brfCount) * 100)
            : null,
        brfWithStaleReport: brfWithStaleAnnualReport,
        brfWithUnknownYearReport: brfWithUnknownYearAnnualReport,
        currentPriorityYear: CURRENT_PRIORITY_YEAR,
        yearDistribution: [
          ...ANNUAL_REPORT_YEAR_BUCKETS.map((year) => ({
            year,
            count: yearBucketCounts.get(year) ?? 0,
          })),
          { year: null, olderThanBuckets: true, count: olderThanBucketsCount },
          { year: null, olderThanBuckets: false, count: unknownYearCount },
        ],
      },
      // BRF-069 DEL F: dokument + dokumentkvalitet.
      documents: {
        total: documentTotal,
        annualReportCount: documentsByType.ANNUAL_REPORT,
        otherCount: documentsByType.OTHER,
        textExtracted: documentsByStatus.TEXT_EXTRACTED,
        ocrRequired: documentsByStatus.OCR_REQUIRED,
        ocrRunning: ocrRunningCount,
        extractionFailed: documentsByStatus.EXTRACTION_FAILED,
        indexed: documentsByStatus.INDEXED,
        candidateIdentityConfidence: documentIdentityConfidenceByLevel,
        candidateConflicts: documentCandidateConflictCount,
      },
      // BRF-092 DEL 17: digital/skannad-klassificering + canonical
      // proveniens-täckning - separat sektion (inte inbakad i `documents`
      // ovan) eftersom den ENDAST gäller ANNUAL_REPORT-dokument, medan
      // `documents.total`/`otherCount` ovan täcker samtliga dokumenttyper.
      documentProvenance: documentProvenanceMetrics,
      // BRF-093 DEL 17: se documentProvenance-kommentaren ovan om varför
      // detta är en egen sektion, inte inbakad i `documents`.
      boardContactProvenance: boardContactProvenanceMetrics,
      // BRF-069 DEL G: strukturerad (Agreement/AgreementService, redan
      // etablerad KPI) OCH fynd-baserad (ExtractedFinding, DEL G:s ord
      // "fynd") räknas separat - de mäter olika saker (applicerat avtal
      // kontra en text-observation i en årsredovisning) och ska aldrig
      // blandas ihop, se filkommentaren för respektive fält.
      tvBroadbandFindings: {
        brfWithAnyFinding: brfWithTvOrBroadbandFinding,
        brfWithAnyFindingPercent:
          brfCount > 0
            ? roundTo1((brfWithTvOrBroadbandFinding / brfCount) * 100)
            : null,
        brfWithoutFinding: brfCount - brfWithTvOrBroadbandFinding,
        findingsTotal: tvBroadbandFindingTotal,
      },
      // BRF-069 DEL H: MEDVETET global (se websiteQueueCounts-kommentaren ovan).
      websites: {
        verified: withWebsiteCount,
        withoutWebsite: brfWithoutWebsite,
        coveragePercent:
          brfCount > 0 ? roundTo1((withWebsiteCount / brfCount) * 100) : null,
        pendingReview: websiteQueueCounts?.pending ?? null,
        directoryOrRejected: websiteQueueCounts
          ? websiteQueueCounts.rejected + websiteQueueCounts.directory
          : null,
      },
      // BRF-069 DEL I.
      managingAgent: {
        brfWithManagingAgent: brfCount - unidentifiedManagingAgentCount,
        brfWithoutManagingAgent: unidentifiedManagingAgentCount,
        top: topManagingAgents,
      },
      board: {
        brfWithVerifiedBoard: boardVerifiedGroups.length,
        brfWithoutVerifiedBoard: brfCount - boardVerifiedGroups.length,
      },
      // BRF-069 DEL J: driftöversikt - rena COUNT-frågor mot redan
      // existerande run-modeller, ingen ny instrumentering (DEL U).
      pipeline: {
        latestRun: latestDiscoveryRun
          ? {
              id: latestDiscoveryRun.id,
              brfId: latestDiscoveryRun.brf.id,
              brfName: latestDiscoveryRun.brf.name,
              startedAt: latestDiscoveryRun.startedAt,
              completedAt: latestDiscoveryRun.completedAt,
              status: latestDiscoveryRun.status,
              candidatesFound: latestDiscoveryRun.candidatesFound,
            }
          : null,
        activeRuns: {
          discoveryRun: discoveryRunActive,
          bulkDiscoveryRun: bulkDiscoveryRunActive,
          enrichmentRun: enrichmentRunActive,
          populationDiscoveryRun: populationDiscoveryRunActive,
        },
        problems: {
          failedRuns: discoveryRunFailed,
          // BRF-069 DEL J (verkligt, upptäckt fynd - se DEL A/rapporten):
          // `discoveryRun` saknar en egen orphan-recovery-mekanism (till
          // skillnad från BrfEnrichmentRun/DocumentImportBatchRun m.fl., se
          // CLAUDE.md). En RUNNING-rad äldre än STALE_RUN_THRESHOLD_MS är
          // med mycket hög sannolikhet ett avbrutet, aldrig städat körning -
          // ren visning, ingen reap-logik körs härifrån.
          orphanRuns: discoveryRunOrphan,
          ocrRunning: ocrRunningCount,
          extractionFailed: documentsByStatus.EXTRACTION_FAILED,
          documentCandidateConflicts: documentCandidateConflictCount,
        },
      },
      // BRF-069 DEL L: MEDVETET global - se kommentaren vid beräkningen ovan.
      municipalities: municipalityName
        ? null
        : {
            total: municipalityRows.length,
            withBrf: municipalitiesWithBrf,
            withoutBrf: municipalityRows.length - municipalitiesWithBrf,
            topByPortal: topMunicipalitiesByPortal,
          },
      // BRF-069 DEL M: en prioriteringslista för framtida enrichment - varje
      // fält återanvänder EXAKT samma, redan beräknade tal som visas i sina
      // respektive sektioner ovan (DEL F/G/H/I) - ingen duplicerad räkning.
      dataQuality: {
        missingOrgNumber: brfMissingOrgNumber,
        missingMunicipality: brfMissingMunicipality,
        missingWebsite: brfWithoutWebsite,
        missingAnnualReport: brfCount - brfWithAnnualReport,
        staleAnnualReport: brfWithStaleAnnualReport,
        missingTvBroadbandFinding: brfCount - brfWithTvOrBroadbandFinding,
        missingManagingAgent: unidentifiedManagingAgentCount,
        documentCandidateConflicts: documentCandidateConflictCount,
      },
      recentBrfs: recentBrfs.map((b) => ({
        id: b.id,
        name: b.name,
        organisationNumber: b.organisationNumber,
        municipality: b.municipality,
        registeredAt: b.registeredAt,
        createdAt: b.createdAt,
        completeness: completenessById.get(b.id) ?? null,
      })),
      featuredBrf: recentBrfs[0]
        ? {
            id: recentBrfs[0].id,
            name: recentBrfs[0].name,
            organisationNumber: recentBrfs[0].organisationNumber,
            municipality: recentBrfs[0].municipality,
            registeredAt: recentBrfs[0].registeredAt,
            createdAt: recentBrfs[0].createdAt,
            completeness: completenessById.get(recentBrfs[0].id) ?? null,
          }
        : null,
      recentActivity: activity,
    };
  }

  /**
   * BRF-088 DEL 8: read-only granskningslista över samtliga `Brf` som
   * `classifyBrfActivity()` klassificerar VERIFIED_INACTIVE. Läser
   * UTESLUTANDE redan lagrad evidens (0 externa anrop) - EN batch-fråga för
   * kandidaterna (samtliga `Brf` med en icke-null `BolagsverketOrganisation.
   * status`, den enda vägen till VERIFIED_INACTIVE per klassificeraren) +
   * fyra batchade räknefrågor för dokument-/avtals-/styrelse-/kontaktantal
   * (DEL 21: 0 N+1). DEL 10: denna metod raderar/ändrar ALDRIG något - ren
   * läsning.
   */
  async getInactiveBrfs() {
    const candidateSnapshots =
      await this.prisma.bolagsverketOrganisation.findMany({
        where: { status: { not: null } },
        select: {
          status: true,
          fetchedAt: true,
          brf: {
            select: {
              id: true,
              organisationNumber: true,
              name: true,
              municipality: true,
            },
          },
        },
      });
    // Klassificeraren är den enda sanningen om VERIFIED_INACTIVE (BRF-085) -
    // `status !== null` räcker i praktiken (samma regel), men vi kör ändå
    // via `classifyBrfActivity()` explicit för att aldrig tyst driva isär
    // från den kanoniska definitionen om den någonsin ändras.
    const inactive = candidateSnapshots.filter(
      (s) =>
        classifyBrfActivity({ snapshot: { status: s.status } }).status ===
        'VERIFIED_INACTIVE',
    );
    const brfIds = inactive.map((s) => s.brf.id);
    const [documentGroups, agreementGroups, boardMemberGroups, contactGroups] =
      brfIds.length > 0
        ? await Promise.all([
            this.prisma.document.groupBy({
              by: ['brfId'],
              where: { brfId: { in: brfIds } },
              _count: { _all: true },
            }),
            this.prisma.agreement.groupBy({
              by: ['brfId'],
              where: { brfId: { in: brfIds } },
              _count: { _all: true },
            }),
            this.prisma.boardMember.groupBy({
              by: ['brfId'],
              where: { brfId: { in: brfIds } },
              _count: { _all: true },
            }),
            this.prisma.brfContact.groupBy({
              by: ['brfId'],
              where: { brfId: { in: brfIds } },
              _count: { _all: true },
            }),
          ])
        : [[], [], [], []];
    const countByBrfId = (
      groups: { brfId: string; _count: { _all: number } }[],
    ) => new Map(groups.map((g) => [g.brfId, g._count._all]));
    const documentCountById = countByBrfId(documentGroups);
    const agreementCountById = countByBrfId(agreementGroups);
    const boardMemberCountById = countByBrfId(boardMemberGroups);
    const contactCountById = countByBrfId(contactGroups);

    return inactive
      .map((s) => ({
        id: s.brf.id,
        organisationNumber: s.brf.organisationNumber,
        name: s.brf.name,
        municipality: s.brf.municipality,
        rawStatus: s.status,
        activityClassification: 'VERIFIED_INACTIVE' as const,
        evidenceDate: s.fetchedAt,
        documentCount: documentCountById.get(s.brf.id) ?? 0,
        agreementCount: agreementCountById.get(s.brf.id) ?? 0,
        boardMemberCount: boardMemberCountById.get(s.brf.id) ?? 0,
        contactCount: contactCountById.get(s.brf.id) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  }

  async getSummary() {
    // BRF-024F DEL 3/26: ersätter den tidigare, egna
    // `new Date().getFullYear() - 1`-tröskeln med den delade
    // produktregeln (annual-report-currency.ts) - EN definition av
    // "aktuell årsredovisning" i hela systemet, inte en till parallell.
    const currentYear = CURRENT_PRIORITY_YEAR;

    // BRF-072C DEL 1/15/16: körs parallellt med den stora frågan nedan.
    // `municipalitySummary.list()` gör 0 SCB-anrop (ren, redan persisterad
    // läsning, exakt samma "senaste count per kommun"-källa som
    // /brfs/discovery redan använder - se MunicipalityDiscoverySummaryService.
    // list()s egen filkommentar om varför `officialPopulation` läses via
    // `ScbCoverageService.listSummaries()` och inte en ANALYZED-filtrerad
    // täckningssummering). `priorityYearDocs` hämtar ENDAST (brfId,fiscalYear)
    // för de fyra prioriterade åren - ett litet resultat (ca hundratal rader
    // i dagsläget), aggregeras i minnet nedan.
    const [municipalityRows, priorityYearDocs] = await Promise.all([
      this.municipalitySummary.list(),
      this.prisma.document.findMany({
        where: {
          documentType: 'ANNUAL_REPORT',
          fiscalYear: { in: [...DASHBOARD_PRIORITY_YEARS] },
        },
        select: { brfId: true, fiscalYear: true },
        distinct: ['brfId', 'fiscalYear'],
      }),
    ]);

    // BRF-113B (datacompletion sync): filtren beror på den centrala årspolicyn.
    const COMPLETENESS_FILTERS = buildCompletenessFilters(
      await resolveCompletenessPolicy(this.prisma),
    );
    const [
      totalBrf,
      municipalityGroups,
      withWebsite,
      withEmail,
      withManagingAgent,
      totalDocuments,
      documentStatusGroups,
      brfWithDocumentGroups,
      totalAnnualReports,
      annualReportBrfGroups,
      totalCandidates,
      candidateStatusGroups,
      checkedBrfGroups,
      runsCompleted,
      runsFailed,
      runsRunning,
      latestRun,
      latestBulkDiscoveryRun,
      brfWithTv,
      brfWithBroadband,
      brfWithBoth,
      brfWithVerifiedPrice,
      brfWithIdentifiedSupplier,
      brfWithContractEnd,
      brfWithAnyPrice,
      agreementFieldQualityGroups,
      agreementServiceFieldQualityGroups,
      priceRecordQualityGroups,
      managingAgents,
      unidentifiedManagingAgentCount,
      recentDocuments,
      recentCandidatesDiscovered,
      recentCandidatesReviewed,
      recentRunsCompleted,
      identityConflictsPending,
      agreementsWithEndDate,
      boardMembersForConflictCheck,
      brfWithVerifiedBoardGroups,
      brfWithVerifiedContactEmailGroups,
      boardMemberPendingCount,
      brfContactPendingCount,
      externalSourceCandidatesPendingCount,
      missingAnnualReportCount,
      needsOcrCount,
      missingBoardCount,
      boardNeedsReviewCount,
      missingContactCount,
      contactNeedsReviewCount,
      missingTvBroadbandCount,
    ] = await Promise.all([
      this.prisma.brf.count(),
      this.prisma.brf.groupBy({
        by: ['municipality'],
        _count: { _all: true },
      }),
      this.prisma.brf.count({ where: { website: { not: null } } }),
      this.prisma.brf.count({ where: { email: { not: null } } }),
      this.prisma.brf.count({ where: { managingAgentId: { not: null } } }),
      this.prisma.document.count(),
      this.prisma.document.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.document.groupBy({ by: ['brfId'] }),
      this.prisma.document.count({ where: { documentType: 'ANNUAL_REPORT' } }),
      this.prisma.document.groupBy({
        by: ['brfId'],
        where: { documentType: 'ANNUAL_REPORT' },
        _max: { fiscalYear: true },
      }),
      this.prisma.documentCandidate.count(),
      this.prisma.documentCandidate.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.discoveryRun.groupBy({ by: ['brfId'] }),
      this.prisma.discoveryRun.count({ where: { status: 'COMPLETED' } }),
      this.prisma.discoveryRun.count({ where: { status: 'FAILED' } }),
      this.prisma.discoveryRun.count({ where: { status: 'RUNNING' } }),
      this.prisma.discoveryRun.findFirst({
        orderBy: { startedAt: 'desc' },
        include: { brf: { select: { id: true, name: true } } },
      }),
      // BRF-017: senaste massdiscovery-körningen, oavsett typ/status - ren
      // överblick, inte ett filter. Full detalj finns på /discovery/bulk.
      this.prisma.bulkDiscoveryRun.findFirst({
        orderBy: { startedAt: 'desc' },
      }),
      this.prisma.brf.count({
        where: {
          agreements: { some: { services: { some: { serviceType: 'TV' } } } },
        },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: { services: { some: { serviceType: 'BROADBAND' } } },
          },
        },
      }),
      this.prisma.brf.count({
        where: {
          AND: [
            {
              agreements: {
                some: { services: { some: { serviceType: 'TV' } } },
              },
            },
            {
              agreements: {
                some: { services: { some: { serviceType: 'BROADBAND' } } },
              },
            },
          ],
        },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: {
              OR: [
                { priceRecords: { some: { dataQuality: 'VERIFIED' } } },
                {
                  services: {
                    some: {
                      priceRecords: { some: { dataQuality: 'VERIFIED' } },
                    },
                  },
                },
              ],
            },
          },
        },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: { services: { some: { supplierId: { not: null } } } },
          },
        },
      }),
      this.prisma.brf.count({
        where: { agreements: { some: { endDate: { not: null } } } },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: {
              OR: [
                { priceRecords: { some: {} } },
                { services: { some: { priceRecords: { some: {} } } } },
              ],
            },
          },
        },
      }),
      this.prisma.agreementFieldEvidence.groupBy({
        by: ['dataQuality'],
        where: { retractedAt: null },
        _count: { _all: true },
      }),
      this.prisma.agreementServiceFieldEvidence.groupBy({
        by: ['dataQuality'],
        where: { retractedAt: null },
        _count: { _all: true },
      }),
      this.prisma.priceRecord.groupBy({
        by: ['dataQuality'],
        _count: { _all: true },
      }),
      this.prisma.managingAgent.findMany({
        include: { _count: { select: { brfs: true } } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.brf.count({ where: { managingAgentId: null } }),
      this.prisma.document.findMany({
        orderBy: { uploadedAt: 'desc' },
        take: RECENT_DOCUMENTS_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.documentCandidate.findMany({
        orderBy: { discoveredAt: 'desc' },
        take: RECENT_FEED_QUERY_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.documentCandidate.findMany({
        where: { reviewedAt: { not: null } },
        orderBy: { reviewedAt: 'desc' },
        take: RECENT_FEED_QUERY_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.discoveryRun.findMany({
        where: { completedAt: { not: null } },
        orderBy: { completedAt: 'desc' },
        take: RECENT_FEED_QUERY_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.documentCandidate.count({
        where: { status: 'PENDING', identityConfidence: 'CONFLICT' },
      }),
      this.prisma.agreement.findMany({
        where: { endDate: { not: null } },
        select: { brfId: true, startDate: true, endDate: true, status: true },
      }),
      // BRF-016: minimal projektion för att räkna konflikter i minnet med
      // samma delade, deterministiska modell som granskningskön använder
      // (se board-conflict.ts) - inget dubblerat konfliktbegrepp.
      this.prisma.boardMember.findMany({
        select: {
          id: true,
          brfId: true,
          role: true,
          lastObservedAt: true,
          verificationStatus: true,
        },
      }),
      this.prisma.boardMember.groupBy({
        by: ['brfId'],
        where: { verificationStatus: 'VERIFIED' },
      }),
      this.prisma.brfContact.groupBy({
        by: ['brfId'],
        where: { verificationStatus: 'VERIFIED', email: { not: null } },
      }),
      this.prisma.boardMember.count({
        where: { verificationStatus: 'UNVERIFIED' },
      }),
      this.prisma.brfContact.count({
        where: { verificationStatus: 'UNVERIFIED' },
      }),
      // BRF-018: underlag för den centrala externa-käll-granskningskön.
      this.prisma.externalSourceCandidate.count({
        where: { status: 'PENDING' },
      }),
      // BRF-021D DEL 12: "Datakomplettering" - EXAKT samma where-villkor som
      // /brfs-filtren (brf-completeness-filters.ts, DEL 17) - en enda
      // COUNT-fråga per mätvärde, oavsett hur många BRF:er som finns.
      this.prisma.brf.count({
        where: COMPLETENESS_FILTERS.missingAnnualReport,
      }),
      this.prisma.brf.count({ where: COMPLETENESS_FILTERS.needsOcr }),
      this.prisma.brf.count({ where: COMPLETENESS_FILTERS.missingBoard }),
      this.prisma.brf.count({
        where: COMPLETENESS_FILTERS.boardNeedsReview,
      }),
      this.prisma.brf.count({ where: COMPLETENESS_FILTERS.missingContact }),
      this.prisma.brf.count({
        where: COMPLETENESS_FILTERS.contactNeedsReview,
      }),
      this.prisma.brf.count({
        where: COMPLETENESS_FILTERS.missingTvBroadband,
      }),
    ]);

    const documentsByStatus = countMap(
      DOCUMENT_STATUSES,
      documentStatusGroups,
      (r) => r.status,
    );
    const candidatesByStatus = countMap(
      CANDIDATE_STATUSES,
      candidateStatusGroups,
      (r) => r.status,
    );
    const dataQuality = sumRecords(
      DATA_QUALITIES,
      countMap(
        DATA_QUALITIES,
        agreementFieldQualityGroups,
        (r) => r.dataQuality,
      ),
      countMap(
        DATA_QUALITIES,
        agreementServiceFieldQualityGroups,
        (r) => r.dataQuality,
      ),
      countMap(DATA_QUALITIES, priceRecordQualityGroups, (r) => r.dataQuality),
    );
    const dataQualityTotal = DATA_QUALITIES.reduce(
      (sum, k) => sum + dataQuality[k],
      0,
    );

    const brfWithAtLeastOneDocument = brfWithDocumentGroups.length;
    const brfWithAnnualReport = annualReportBrfGroups.length;
    const brfWithCurrentAnnualReport = annualReportBrfGroups.filter((g) =>
      ['CURRENT_PRIORITY', 'RECENT'].includes(
        classifyAnnualReportCurrency(g._max.fiscalYear),
      ),
    ).length;

    const brfChecked = checkedBrfGroups.length;

    // Avtal som löper ut inom N månader (krav: "mycket viktigt för portalens
    // framtida affärsvärde") - räknar DISTINKTA BRF:er, inte avtalsrader, och
    // räknar bara avtal vars beräknade status faktiskt är ACTIVE/UPCOMING
    // (ett redan EXPIRED eller manuellt TERMINATED avtal "löper inte ut").
    const relevantForExpiry = agreementsWithEndDate.filter((a) => {
      const status = computeAgreementStatus({
        startDate: a.startDate,
        endDate: a.endDate,
        storedStatus: a.status,
      });
      return status === 'ACTIVE' || status === 'UPCOMING';
    });
    const contractsExpiring = Object.fromEntries(
      EXPIRY_WINDOWS_MONTHS.map((months) => [
        `within${months}Months`,
        new Set(
          relevantForExpiry
            .filter((a) => isExpiringWithinMonths(a.endDate, months))
            .map((a) => a.brfId),
        ).size,
      ]),
    ) as Record<
      `within${(typeof EXPIRY_WINDOWS_MONTHS)[number]}Months`,
      number
    >;

    const boardConflictedIds = computeBoardMemberConflicts(
      boardMembersForConflictCheck,
    );
    const brfWithBoardConflict = new Set(
      boardMembersForConflictCheck
        .filter((m) => boardConflictedIds.has(m.id))
        .map((m) => m.brfId),
    ).size;

    const sortedAgents = [...managingAgents].sort(
      (a, b) => b._count.brfs - a._count.brfs,
    );
    const topAgents = sortedAgents.slice(0, MANAGING_AGENT_TOP_N);
    const otherAgentsCount = sortedAgents
      .slice(MANAGING_AGENT_TOP_N)
      .reduce((sum, a) => sum + a._count.brfs, 0);

    const municipalities = municipalityGroups
      .map((g) => ({
        municipality: g.municipality,
        count: g._count._all,
      }))
      .sort((a, b) => b.count - a.count);

    const activity: ActivityEvent[] = [
      ...recentDocuments.map((d): ActivityEvent => ({
        type: 'DOCUMENT_UPLOADED',
        timestamp: d.uploadedAt,
        brfId: d.brf.id,
        brfName: d.brf.name,
        description: `Dokument uppladdat: ${d.title}`,
        href: `/documents/${d.id}`,
      })),
      ...recentCandidatesDiscovered.map((c): ActivityEvent => ({
        type: 'CANDIDATE_DISCOVERED',
        timestamp: c.discoveredAt,
        brfId: c.brf.id,
        brfName: c.brf.name,
        description: `Dokumentkandidat hittad: ${c.title ?? c.discoveredFileName ?? c.sourceDomain}`,
        href: `/documents/candidates?brfId=${c.brf.id}`,
      })),
      ...recentCandidatesReviewed
        .filter((c) => c.status !== 'FAILED')
        .map((c): ActivityEvent => {
          const type =
            c.status === 'IMPORTED'
              ? 'CANDIDATE_IMPORTED'
              : c.status === 'REJECTED'
                ? 'CANDIDATE_REJECTED'
                : 'CANDIDATE_APPROVED';
          const label =
            type === 'CANDIDATE_IMPORTED'
              ? 'Kandidat godkänd och importerad'
              : type === 'CANDIDATE_REJECTED'
                ? 'Kandidat avvisad'
                : 'Kandidat godkänd';
          return {
            type,
            timestamp: c.reviewedAt as Date,
            brfId: c.brf.id,
            brfName: c.brf.name,
            description: `${label}: ${c.title ?? c.discoveredFileName ?? c.sourceDomain}`,
            href: `/documents/candidates?brfId=${c.brf.id}`,
          };
        }),
      ...recentRunsCompleted.map((r): ActivityEvent => ({
        type:
          r.status === 'FAILED'
            ? 'DISCOVERY_RUN_FAILED'
            : 'DISCOVERY_RUN_COMPLETED',
        timestamp: r.completedAt as Date,
        brfId: r.brf.id,
        brfName: r.brf.name,
        description:
          r.status === 'FAILED'
            ? `Discovery-körning misslyckades`
            : `Discovery-körning klar (${r.candidatesFound} kandidater hittade)`,
        href: `/brf/${r.brf.id}`,
      })),
    ]
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, RECENT_ACTIVITY_LIMIT);

    // BRF-072C DEL 2-9: nationell SCB-jämförelse - EN sammanslagning av
    // `municipalityRows` (redan hämtat, 0 SCB-anrop). `officialPopulation`
    // är `null` ENDAST om kommunen aldrig fått en SCB-count alls (DEL 18:
    // detta skiljs strikt från ett verkligt 0 - se `municipalitiesWithCount`
    // kontra `municipalitiesTotal` nedan).
    const municipalitiesWithCount = municipalityRows.filter(
      (m) => m.officialPopulation !== null,
    );
    // BRF-075 DEL 8: kanonisk nationell summa - se
    // computeNationalPopulationTotal()s egen kommentar (delad med
    // getOverview()s motsvarande beräkning, EN sanning istället för två
    // separat underhållna reduce()-uttryck).
    const { totalOfficialPopulation: totalScbBrf } =
      computeNationalPopulationTotal(municipalityRows);
    const portalCoveragePercent =
      totalScbBrf > 0 ? roundTo1((totalBrf / totalScbBrf) * 100) : null;
    const municipalitiesWithBrf = municipalityRows.filter(
      (m) => m.registeredBrfCount > 0,
    ).length;
    const municipalitiesWithoutBrf =
      municipalityRows.length - municipalitiesWithBrf;
    const municipalitiesAtOrAboveScb = municipalitiesWithCount.filter(
      (m) => m.registeredBrfCount >= (m.officialPopulation as number),
    ).length;
    const municipalitiesBelowScb =
      municipalitiesWithCount.length - municipalitiesAtOrAboveScb;

    const topByScb = [...municipalitiesWithCount]
      .sort(
        (a, b) =>
          (b.officialPopulation as number) - (a.officialPopulation as number),
      )
      .slice(0, MUNICIPALITY_TOP_N)
      .map((m) => ({
        municipalityName: m.municipalityName,
        scbCount: m.officialPopulation as number,
        portalCount: m.registeredBrfCount,
        coveragePercent: roundTo1(
          (m.registeredBrfCount / (m.officialPopulation as number)) * 100,
        ),
      }));
    const topByPortal = [...municipalityRows]
      .filter((m) => m.registeredBrfCount > 0)
      .sort((a, b) => b.registeredBrfCount - a.registeredBrfCount)
      .slice(0, MUNICIPALITY_TOP_N)
      .map((m) => ({
        municipalityName: m.municipalityName,
        scbCount: m.officialPopulation,
        portalCount: m.registeredBrfCount,
        coveragePercent:
          m.officialPopulation && m.officialPopulation > 0
            ? roundTo1((m.registeredBrfCount / m.officialPopulation) * 100)
            : null,
      }));

    // DEL 10: årsvis + "minst ett prioriterat år"/"saknar samtliga" -
    // samma DASHBOARD_PRIORITY_YEARS-fönster som document_discovery_settings
    // (se konstantens kommentar ovan), aggregerat i minnet från den redan
    // hämtade, avsiktligt smala `priorityYearDocs`-listan.
    const brfIdsByYear: Record<
      (typeof DASHBOARD_PRIORITY_YEARS)[number],
      Set<string>
    > = {
      2022: new Set(),
      2023: new Set(),
      2024: new Set(),
      2025: new Set(),
    };
    const brfIdsWithAnyPriorityYear = new Set<string>();
    for (const row of priorityYearDocs) {
      const year = row.fiscalYear as (typeof DASHBOARD_PRIORITY_YEARS)[number];
      brfIdsByYear[year].add(row.brfId);
      brfIdsWithAnyPriorityYear.add(row.brfId);
    }

    return {
      brf: {
        total: totalBrf,
        byMunicipality: municipalities,
      },
      contact: {
        total: totalBrf,
        withWebsite,
        withEmail,
        withManagingAgent,
      },
      documents: {
        total: totalDocuments,
        brfWithAtLeastOneDocument,
        byStatus: documentsByStatus,
        importedViaDiscovery: candidatesByStatus.IMPORTED,
        annualReports: {
          total: totalAnnualReports,
          brfWithAtLeastOne: brfWithAnnualReport,
          brfWithCurrentOrPriorYear: brfWithCurrentAnnualReport,
          currentYear,
        },
      },
      discovery: {
        totalCandidates,
        byStatus: candidatesByStatus,
        brfChecked,
        brfNeverChecked: totalBrf - brfChecked,
        runs: {
          completed: runsCompleted,
          failed: runsFailed,
          running: runsRunning,
        },
        latestRun: latestRun
          ? {
              id: latestRun.id,
              brfId: latestRun.brf.id,
              brfName: latestRun.brf.name,
              startedAt: latestRun.startedAt,
              completedAt: latestRun.completedAt,
              status: latestRun.status,
              candidatesFound: latestRun.candidatesFound,
            }
          : null,
      },
      bulkDiscovery: {
        latestRun: latestBulkDiscoveryRun
          ? {
              id: latestBulkDiscoveryRun.id,
              type: latestBulkDiscoveryRun.type,
              status: latestBulkDiscoveryRun.status,
              startedAt: latestBulkDiscoveryRun.startedAt,
              completedAt: latestBulkDiscoveryRun.completedAt,
              totalCount: latestBulkDiscoveryRun.totalCount,
              completedCount: latestBulkDiscoveryRun.completedCount,
              failedCount: latestBulkDiscoveryRun.failedCount,
              skippedCount: latestBulkDiscoveryRun.skippedCount,
            }
          : null,
      },
      tvBroadband: {
        brfWithTv,
        brfWithBroadband,
        brfWithBoth,
        brfWithVerifiedPrice,
        brfWithIdentifiedSupplier,
        brfWithKnownContractEnd: brfWithContractEnd,
      },
      contractsExpiring,
      dataQuality: {
        ...dataQuality,
        total: dataQualityTotal,
      },
      coverage: {
        total: totalBrf,
        website: withWebsite,
        email: withEmail,
        managingAgent: withManagingAgent,
        atLeastOneDocument: brfWithAtLeastOneDocument,
        atLeastOneAnnualReport: brfWithAnnualReport,
        tvData: brfWithTv,
        broadbandData: brfWithBroadband,
        priceData: brfWithAnyPrice,
        contractEnd: brfWithContractEnd,
      },
      managingAgents: {
        total: totalBrf,
        top: topAgents.map((a) => ({
          id: a.id,
          name: a.name,
          count: a._count.brfs,
        })),
        other: otherAgentsCount,
        unidentified: unidentifiedManagingAgentCount,
      },
      needsReview: {
        pendingCandidates: candidatesByStatus.PENDING,
        ocrRequired: documentsByStatus.OCR_REQUIRED,
        extractionFailed: documentsByStatus.EXTRACTION_FAILED,
        identityConflicts: identityConflictsPending,
        boardContactPending: boardMemberPendingCount + brfContactPendingCount,
        boardContactConflicts: brfWithBoardConflict,
        externalSourceCandidatesPending: externalSourceCandidatesPendingCount,
      },
      boardContact: {
        brfWithVerifiedBoard: brfWithVerifiedBoardGroups.length,
        brfWithVerifiedContactEmail: brfWithVerifiedContactEmailGroups.length,
      },
      // BRF-021D DEL 12: intern arbetsindikator - medvetet INTE kallad
      // "coverage" och antyder ingen officiell populations-/datatäckning
      // (CLAUDE.md/sprintuppdraget DEL 4). Räknat med EXAKT samma
      // where-villkor som /brfs-filtren (brf-completeness-filters.ts).
      completeness: {
        total: totalBrf,
        missingAnnualReport: missingAnnualReportCount,
        needsOcr: needsOcrCount,
        missingBoard: missingBoardCount,
        boardNeedsReview: boardNeedsReviewCount,
        missingContact: missingContactCount,
        contactNeedsReview: contactNeedsReviewCount,
        missingTvBroadband: missingTvBroadbandCount,
      },
      // BRF-072C: nationell SCB-population vs BRF-Portalens täckning -
      // startsidans nya toppsektion. Läser UTESLUTANDE redan persisterad
      // data (`MunicipalityDiscoverySummaryService.list()`, samma källa som
      // /brfs/discovery) - 0 SCB-anrop vid dashboard-load (DEL 16/17).
      scbNational: {
        municipalitiesTotal: municipalityRows.length,
        municipalitiesWithCount: municipalitiesWithCount.length,
        totalScbBrf,
        totalPortalBrf: totalBrf,
        coveragePercent: portalCoveragePercent,
        municipalitiesWithBrf,
        municipalitiesWithoutBrf,
        municipalitiesAtOrAboveScb,
        municipalitiesBelowScb,
        topByScb,
        topByPortal,
      },
      documentCoverage: {
        annualReportAnyYear: brfWithAnnualReport,
        annualReport2025: brfIdsByYear[2025].size,
        annualReport2024: brfIdsByYear[2024].size,
        annualReport2023: brfIdsByYear[2023].size,
        annualReport2022: brfIdsByYear[2022].size,
        atLeastOnePriorityYear: brfIdsWithAnyPriorityYear.size,
        missingAllPriorityYears: totalBrf - brfIdsWithAnyPriorityYear.size,
        priorityYears: [...DASHBOARD_PRIORITY_YEARS],
      },
      recentDocuments: recentDocuments.map((d) => ({
        id: d.id,
        brfId: d.brf.id,
        brfName: d.brf.name,
        documentType: d.documentType,
        fiscalYear: d.fiscalYear,
        status: d.status,
        uploadedAt: d.uploadedAt,
      })),
      recentActivity: activity,
    };
  }
}

export type DashboardSummary = Awaited<
  ReturnType<DashboardService['getSummary']>
>;
