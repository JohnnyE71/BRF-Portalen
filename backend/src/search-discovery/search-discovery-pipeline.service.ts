import { Injectable, Inject, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  SEARCH_PROVIDER,
  SearchProviderError,
} from './search-provider.interface';
import type {
  SearchIntent,
  SearchProvider,
  SearchResultItem,
} from './search-provider.interface';
import { buildSearchContext } from './search-context';
import type { SearchContext } from './search-context';
import {
  buildBrokerSiteQuerySet,
  buildDocumentTargetQueries,
  buildManagerPageQuerySet,
  buildWebsiteOnlyQuery,
} from './search-query-builder';
import {
  computeCoverageMatrix,
  selectActiveSearchTargets,
} from './document-coverage';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';
import { clampQueriesPerBrfForSettings } from './document-discovery-settings-validation';
import { SEARCH_BUDGET } from './search-budget';
import {
  dedupeSearchResults,
  isKnownDirectoryHost,
} from './result-classification';
import type { SearchResultClassification } from './result-classification';
import { SearchIdentityChecker } from './search-identity';
import type { WebsiteIdentityCheckInput } from './search-identity';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { DISCOVERY_PROVIDERS } from '../document-discovery/providers/providers.module';
import type {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from '../document-discovery/providers/discovery-provider.interface';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { detectDocumentType } from '../document-discovery/providers/candidate-scoring';
import { verifyDocumentResource } from './document-resource-verification';
import type {
  DocumentResourceVerification,
  DocumentVerificationStatus,
} from './document-resource-verification';
import {
  explainAnnualReportObservation,
  rankAnnualReportCandidate,
} from './annual-report-source-classification';
import type { AnnualReportResultExplanation } from './annual-report-source-classification';
import { RateLimiter } from '../bolagsverket/http/rate-limiter';
import { SearchUsageService } from './search-usage.service';
import { SearchExecutionCacheService } from './search-execution-cache.service';
import { BraveCircuitBreaker } from './brave-circuit-breaker';
import {
  attemptedFiscalYears,
  emptyYearTelemetry,
  planYearCoverage,
  shouldSkipTarget,
  targetKey,
} from './document-year-coverage';
import type { CoverageTarget, YearTelemetry } from './document-year-coverage';
import { decidePreFetch } from './document-source-domain-policy';
import type { PreFetchRejectionReason } from './document-source-domain-policy';
import { loadSearchCostConfig } from './search-cost-config';
import { normalizeMunicipalityName } from '../brf-discovery/municipality-normalize';
import {
  clampQueriesPerBrf,
  computeSearchCostEstimate,
  SearchCostEstimate,
} from './search-cost-estimate';
import {
  DiscoveryMethod,
  DocumentType,
  ExternalSourceKind,
  IdentityConfidence,
} from '../../generated/prisma/client';

/**
 * BRF-024E1: den officiella, källprioriterade SearchProvider-pipelinen -
 * SCB → Steg 2 (Brave, HÖGST 1 webbplatsquery/BRF) → Steg 3 (lokal
 * dokumentcrawl, 0 Brave-anrop) → Steg 4 (Brave, ENDAST för BRF:er utan
 * lokalt fynd). Ersätter INTE `SearchDiscoveryService` (BRF-024D/E/E0,
 * fortsatt oförändrad för "sök båda intents direkt"-flödet på
 * `/brfs/discovery/search`) - detta är ett HELT NYTT, separat
 * orkestreringslager som återanvänder samma lågnivåbyggstenar
 * (query-builder/klassificering/identitetskontroll/kandidatvägar) i en
 * annan, billigare ordning. Se ARCHITECTURE.md.
 */

export type WebsiteStageStatus =
  | 'ALREADY_KNOWN'
  | 'FOUND_VIA_BRAVE'
  | 'NOT_FOUND'
  | 'PROVIDER_NOT_CONFIGURED'
  // BRF-064 DEL 5/I: BraveCircuitBreaker är öppen (upprepade HTTP 402
  // tidigare i SAMMA körning) - inget riktigt Brave-anrop gjordes alls
  // för denna BRF. Skild från PROVIDER_NOT_CONFIGURED (som betyder att
  // ingen provider ens är konfigurerad) för tydlig rapportering.
  | 'BRAVE_CIRCUIT_OPEN'
  | 'TECHNICAL_ERROR';

export type LocalReportStatus =
  'NOT_ATTEMPTED' | 'ALREADY_KNOWN' | 'FOUND_LOCALLY' | 'NOT_FOUND_LOCALLY';

export interface PipelineStageOneResult {
  brfId: string;
  brfName: string;
  websiteStatus: WebsiteStageStatus;
  websiteUrl: string | null;
  websiteSource: 'BRF_WEBSITE_FIELD' | 'EXISTING_CANDIDATE' | 'BRAVE' | null;
  websiteRequestsUsed: number;
  // BRF-060 DEL 5: antal gånger ett redan cachat (färskt) sökresultat
  // återanvändes istället för ett nytt Brave-anrop - se
  // search-execution-cache.service.ts.
  websiteRequestsReused: number;
  identityConfidence: IdentityConfidence | null;
  directoryHitsIgnored: number;
  localReportStatus: LocalReportStatus;
  localReportCandidateUrls: string[];
  /** DEL 7: Steg 4 är berättigat både när lokal crawl inte hittade något OCH när ingen webbplats alls kunde fastställas - dokumentqueries är namn/org.nr-baserade, inte sidbundna. */
  needsExternalDocumentSearch: boolean;
  technicalError?: string;
}

/**
 * BRF-024E2 DEL 8: `NO_VERIFIED_DOCUMENT` (bytt namn från `NOT_FOUND_
 * EXTERNALLY`) betyder uttryckligen "sökt, men ingen dokumentresurs kunde
 * VERIFIERAS" - inte "letade inte" och inte "hittade en HTML-sida som
 * nämner ordet". Se document-resource-verification.ts för per-URL-
 * detaljerna (`DocumentVerificationStatus`) som ligger bakom denna
 * sammanfattning.
 */
export type ExternalDocumentSearchStatus =
  | 'VERIFIED_DOCUMENT_FOUND'
  | 'NO_VERIFIED_DOCUMENT'
  | 'PROVIDER_NOT_CONFIGURED'
  // BRF-064 DEL 5/I: se WebsiteStageStatus.BRAVE_CIRCUIT_OPEN ovan - samma
  // innebörd för Steg 4 (externt dokumentsökning).
  | 'BRAVE_CIRCUIT_OPEN'
  | 'TECHNICAL_ERROR';

/** Per-URL-observation för granskning/rapportering (DEL 12: "rapportera per BRF ... källa/domän/årtal/identity confidence"). */
export interface PipelineStageFourObservation {
  url: string;
  verificationStatus: DocumentVerificationStatus;
  documentUrl: string | null;
  sourcePageUrl: string | null;
  identityConfidence: IdentityConfidence | null;
  suggestedFiscalYear: number | null;
  /** BRF-024E3 DEL 17/18: förklarbar källtypsklassificering + kort, icke-teknisk motivering för granskaren (t.ex. "Företagskatalog — ingen verifierad årsredovisning"). Additiva fält - ersätter INTE `verificationStatus`. */
  sourceClassification: AnnualReportResultExplanation;
  explanation: string;
}

/**
 * BRF-026A DEL 9/10/20: resultatet för ETT enskilt sökmål (dokumenttyp+år)
 * inom en BRF:s Steg 4-körning - flera mål kan köras för samma BRF inom
 * samma `queriesPerBrf`-budget (DEL 9), och early-stop (DEL 10) avgörs
 * PER MÅLTYP, inte för hela BRF:en.
 */
export interface PipelineStageFourTargetResult {
  documentType: DocumentType;
  fiscalYear: number;
  queriesExecuted: string[];
  requestsUsed: number;
  // BRF-060 DEL 5: antal frågor för DETTA mål som återanvände ett redan
  // cachat, färskt resultat istället för ett nytt Brave-anrop.
  requestsReused: number;
  earlyStopped: boolean;
  verifiedUrl: string | null;
  observations: PipelineStageFourObservation[];
  /** BRF-108: sökträffar som avvisades av domänpolicyn FÖRE hämtning. */
  resultsFilteredPreFetch: number;
  /** BRF-108: avvisade träffar per orsak - underlag för yield-analysen. */
  preFetchRejections: { url: string; reason: PreFetchRejectionReason }[];
}

export interface PipelineStageFourResult {
  /** BRF-108: per-år-telemetri. `coverageAttempted` avgör om ett år FAKTISKT kontrollerades. */
  yearTelemetry?: YearTelemetry[];
  /** BRF-108: de år som faktiskt fick ett försök - aldrig bara "saknade år". */
  coverageAttemptedYears?: number[];
  /** BRF-108: totalt antal träffar avvisade av domänpolicyn före hämtning. */
  resultsFilteredPreFetch?: number;
  brfId: string;
  brfName: string;
  status: ExternalDocumentSearchStatus;
  /** DEL 9: samtliga mål (dokumenttyp × år) som TEORETISKT kunde sökas denna körning, i prioritetsordning - `targets` nedan innehåller bara de som FAKTISKT konsumerade budget innan taket nåddes. */
  plannedTargets: Array<{ documentType: DocumentType; fiscalYear: number }>;
  /** DEL 20: per-mål-detaljer - queries/early-stop/observationer separat per (typ, år). */
  targets: PipelineStageFourTargetResult[];
  queriesExecuted: string[];
  requestsUsed: number;
  requestsReused: number;
  earlyStopped: boolean;
  candidateUrls: string[];
  /** DEL 8: antal POSSIBLE_DOCUMENT_REFERENCE - en giltig discovery-signal, ALDRIG en kandidat. */
  possibleDocumentReferences: number;
  identityConflicts: number;
  observations: PipelineStageFourObservation[];
  technicalError?: string;
}

/** DEL 19: sammanställning för rapportering/UI efter en Steg 4-körning - ren funktion, ingen sidoeffekt. */
export interface ExternalDocumentSearchSummary {
  brfsSearched: number;
  braveRequests: number;
  // BRF-060 DEL 5/17: antal frågor som återanvände ett redan cachat, färskt
  // resultat istället för ett nytt Brave-anrop - rapporteras separat från
  // `braveRequests` (som nu ENDAST räknar faktiskt utförda anrop).
  braveRequestsReused: number;
  directPdfHits: number;
  landingPagesWithPdf: number;
  directoryOrListingHits: number;
  verifiedAnnualReports: number;
  documentCandidatesCreated: number;
  noVerifiedDocument: number;
  earlyStopSavedRequests: number;
  estimatedCostSek: number;
}

/**
 * DEL 19/29/30: ren, testbar sammanställningsfunktion - tar redan
 * producerade `PipelineStageFourResult[]` (ingen ny DB-fråga, inget
 * nätverksanrop) och räknar ihop de mätetal sprintuppdraget efterfrågar.
 * `plannedQueriesPerBrf` är den budget som FAKTISKT begärdes för körningen
 * (samma värde som skickades till `runExternalDocumentSearchStage`) -
 * behövs för att räkna ut hur många requests early-stop faktiskt sparade.
 */
export function summarizeExternalDocumentSearchResults(
  results: PipelineStageFourResult[],
  plannedQueriesPerBrf: number,
  costPerRequestSek: number,
): ExternalDocumentSearchSummary {
  let directPdfHits = 0;
  let landingPagesWithPdf = 0;
  let directoryOrListingHits = 0;
  let earlyStopSavedRequests = 0;
  let braveRequests = 0;
  let braveRequestsReused = 0;
  let documentCandidatesCreated = 0;
  let verifiedAnnualReports = 0;
  let noVerifiedDocument = 0;

  for (const result of results) {
    braveRequests += result.requestsUsed;
    braveRequestsReused += result.requestsReused;
    documentCandidatesCreated += result.candidateUrls.length;
    if (result.status === 'VERIFIED_DOCUMENT_FOUND') verifiedAnnualReports += 1;
    if (result.status === 'NO_VERIFIED_DOCUMENT') noVerifiedDocument += 1;
    if (result.earlyStopped) {
      earlyStopSavedRequests += Math.max(
        0,
        plannedQueriesPerBrf - result.requestsUsed,
      );
    }
    for (const obs of result.observations) {
      if (obs.sourceClassification === 'DIRECT_PDF') directPdfHits += 1;
      else if (obs.sourceClassification === 'DOCUMENT_LANDING_PAGE')
        landingPagesWithPdf += 1;
      else if (
        obs.sourceClassification === 'PROPERTY_LISTING' ||
        obs.sourceClassification === 'COMPANY_DIRECTORY' ||
        obs.sourceClassification === 'DIRECTORY_REFERENCE'
      )
        directoryOrListingHits += 1;
    }
  }

  return {
    brfsSearched: results.length,
    braveRequests,
    braveRequestsReused,
    directPdfHits,
    landingPagesWithPdf,
    directoryOrListingHits,
    verifiedAnnualReports,
    documentCandidatesCreated,
    noVerifiedDocument,
    earlyStopSavedRequests,
    estimatedCostSek: Math.round(braveRequests * costPerRequestSek * 100) / 100,
  };
}

/**
 * BRF-026B: "Kompletterande källor" - ett EGET, separat budgeterat steg
 * (körs efter Steg 3, oberoende av Steg 4) för riktade `site:`-sökningar
 * mot HSB/Riksbyggens regionala webbplatser och mäklarsajter (Hemnet
 * m.fl.). Skiljs MEDVETET från Steg 3:s `DISCOVERY_PROVIDERS`-lista
 * (HsbProvider/RiksbyggenProvider, providers.module.ts) - de körs där
 * kostnadsfritt (0 Brave-anrop) mot en REDAN känd webbplats-URL, medan
 * detta steg gör EGNA, budgeterade SearchProvider-anrop och därför
 * MÅSTE ha en egen kostnadsgate (precis som Steg 2/4), inte återanvända
 * den kostnadsfria loopen.
 */
export type SupplementarySourceStatus =
  | 'NOT_SOUGHT'
  | 'ALREADY_KNOWN'
  | 'FOUND_VIA_BRAVE'
  | 'NOT_FOUND'
  | 'TECHNICAL_ERROR';

export interface PipelineSupplementarySourceResult {
  brfId: string;
  brfName: string;
  managerPageStatus: SupplementarySourceStatus;
  managerPageUrl: string | null;
  managerPageRequestsUsed: number;
  brokerSiteStatus: SupplementarySourceStatus;
  brokerSiteUrl: string | null;
  brokerSiteRequestsUsed: number;
}

const MAX_WEBSITE_IDENTITY_CHECKS = 3;
const MAX_LOCAL_REPORT_CANDIDATES_CREATED = 3;

@Injectable()
export class SearchDiscoveryPipelineService {
  private readonly logger = new Logger(SearchDiscoveryPipelineService.name);
  private readonly rateLimiter: RateLimiter;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SEARCH_PROVIDER) private readonly searchProvider: SearchProvider,
    private readonly identityChecker: SearchIdentityChecker,
    private readonly externalSourcesService: ExternalSourcesService,
    private readonly documentDiscoveryService: DocumentDiscoveryService,
    @Inject(DISCOVERY_PROVIDERS)
    private readonly discoveryProviders: DiscoveryProvider[],
    private readonly searchUsageService: SearchUsageService,
    // BRF-024E2: den nya DocumentCandidate-gaten (document-resource-
    // verification.ts) behöver PdfIdentityInspector/SafeHttpClient direkt
    // (inte via SearchIdentityChecker, som inte exponerar
    // WRONG_CONTENT_TYPE-särskiljningen den nya gaten kräver).
    private readonly pdfIdentityInspector: PdfIdentityInspector,
    private readonly safeHttp: SafeHttpClient,
    private readonly documentDiscoverySettingsService: DocumentDiscoverySettingsService,
    // BRF-060 DEL 2/4: kostnads-idempotens - se search-execution-cache.service.ts.
    private readonly searchExecutionCache: SearchExecutionCacheService,
    @Optional() rateLimiter?: RateLimiter,
  ) {
    this.rateLimiter =
      rateLimiter ??
      new RateLimiter(SEARCH_BUDGET.MAX_PROVIDER_REQUESTS_PER_MINUTE);
  }

  // -------------------------------------------------------------------
  // Kostnadsestimat
  // -------------------------------------------------------------------

  /**
   * DEL 10: Steg 1-kostnadsgaten. `targetBrfCount` exkluderar BRF:er som
   * redan har NÅGON känd webbkälla (Brf.website ELLER en
   * ExternalSourceCandidate(BRF_WEBSITE) oavsett status) - strängare än
   * BRF-024E0:s `countBrfsNeedingExternalSearch()` (som bara exkluderar
   * APPROVED/CRAWLED), eftersom även ett tidigare PENDING-fynd redan
   * KOSTADE en Brave-sökning en gång (DEL 12/13: "no double billing").
   */
  async estimateWebsiteSearchCost(
    brfIds: string[],
  ): Promise<SearchCostEstimate> {
    const targetBrfCount = await this.countBrfsNeedingWebsiteSearch(brfIds);
    const costConfig = loadSearchCostConfig();
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount,
      totalBrfCount: brfIds.length,
      queriesPerBrf: 1,
      costConfig,
    });
    const thisMonthSoFar = await this.searchUsageService.getThisMonthCostSek();
    return {
      ...estimate,
      exceedsMonthlyWarning:
        thisMonthSoFar + estimate.estimatedMaxCostSek >
        costConfig.monthlyCostWarningSek,
    };
  }

  /**
   * DEL 11: Steg 4-kostnadsgaten - `brfIds` här är REDAN den exakta,
   * faktiska listan (från Steg 1+3:s resultat, `needsExternalDocumentSearch
   * === true`) - ingen ny DB-uppslagning av "vilka behöver det", eftersom
   * det redan är känt med säkerhet från en genomförd körning.
   */
  async estimateExternalDocumentSearchCost(
    brfIds: string[],
    queriesPerBrfInput: number | undefined,
  ): Promise<SearchCostEstimate> {
    const queriesPerBrf =
      await this.resolveExternalDocumentQueriesPerBrf(queriesPerBrfInput);
    const costConfig = loadSearchCostConfig();
    return computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: brfIds.length,
      totalBrfCount: brfIds.length,
      queriesPerBrf,
      costConfig,
    });
  }

  /**
   * BRF-026A DEL 4: ett EXPLICIT `queriesPerBrfInput` (den äldre, manuella
   * 1-3-väljaren i UI:t, DEL 16) behåller sitt gamla, snävare tak
   * (`clampQueriesPerBrf`, max 3) - oförändrat beteende för den vägen.
   * `undefined` (ingen explicit budget angiven) betyder istället "använd
   * administratörens sparade querybudget" (document-discovery-settings,
   * DEL 4) - klampad till det TEKNISKA hårda taket
   * (`SEARCH_BUDGET.MAX_QUERIES_PER_BRF`, 6), inte den snävare UI-
   * bekvämlighetsgränsen.
   */
  private async resolveExternalDocumentQueriesPerBrf(
    queriesPerBrfInput: number | undefined,
  ): Promise<number> {
    if (queriesPerBrfInput !== undefined) {
      return clampQueriesPerBrf(queriesPerBrfInput);
    }
    const settings = await this.documentDiscoverySettingsService.getSettings();
    return clampQueriesPerBrfForSettings(settings.queriesPerBrf);
  }

  // -------------------------------------------------------------------
  // BRF-026B: "Kompletterande källor" - eget, separat budgeterat steg
  // (körs typiskt efter Steg 3, oberoende av Steg 4). Se typkommentaren
  // ovanför `PipelineSupplementarySourceResult`.
  // -------------------------------------------------------------------

  /**
   * BRF-026B/026D: budgeten är FAST och känd i förväg (ingen
   * `queriesPerBrf`-väljare som Steg 4). HSB/Riksbyggen: högst 4 queries/BRF
   * i VÄRSTA fall (normaliserat namn+kommun PÅ VARDERA domänen, sedan org.nr
   * som fallback PÅ VARDERA domänen - bara om primärfrågan gav 0 träffar,
   * se `buildManagerPageQueries()`) - det NORMALA/lyckade fallet är oftast
   * 1-2 queries tack vare early-stop vid första träffen
   * (`searchOneSupplementarySource`). Denna siffra är en kostnadsGATENS
   * övre TAK (samma "visa max, verklig användning oftast lägre"-princip
   * som Steg 4), inte en prognos för det typiska fallet. Mäklarsajter: 1
   * query/BRF (site:hemnet.se). `targetBrfCount` exkluderar en BRF endast
   * om den REDAN har kandidater av SAMTLIGA aktiverade källtyper (kind) -
   * saknas t.ex. bara en mäklarsajt-kandidat söks den fortfarande, men
   * bara den delen (se `runOneBrfSupplementarySourceSearch`).
   */
  async estimateSupplementarySourceCost(
    brfIds: string[],
  ): Promise<SearchCostEstimate> {
    const settings = await this.documentDiscoverySettingsService.getSettings();
    const queriesPerBrf =
      (settings.hsbRiksbyggenEnabled ? 4 : 0) +
      (settings.brokerSiteEnabled ? 1 : 0);
    const costConfig = loadSearchCostConfig();
    if (queriesPerBrf === 0) {
      return computeSearchCostEstimate({
        searchMethod: 'BRAVE_API',
        targetBrfCount: 0,
        totalBrfCount: brfIds.length,
        queriesPerBrf: 0,
        costConfig,
      });
    }
    const targetBrfCount = await this.countBrfsNeedingSupplementarySearch(
      brfIds,
      settings,
    );
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount,
      totalBrfCount: brfIds.length,
      queriesPerBrf,
      costConfig,
    });
    const thisMonthSoFar = await this.searchUsageService.getThisMonthCostSek();
    return {
      ...estimate,
      exceedsMonthlyWarning:
        thisMonthSoFar + estimate.estimatedMaxCostSek >
        costConfig.monthlyCostWarningSek,
    };
  }

  /**
   * BRF-030 DEL 1: kombinerad preflight för en HEL planerad batchkörning -
   * summerar Steg 2 (webbplats), Steg 4 (extern dokumentsökning, ANTAR
   * VÄRSTA FALL att samtliga `brfIds` behöver det, eftersom Steg 3:s
   * faktiska utfall ännu inte är känt före körning) och BRF-026B
   * (kompletterande källor) mot en satt budget. Returnerar `withinBudget:
   * false` om summan av samtliga stegs `estimatedMaxCostSek` överskrider
   * `budgetSek` - anroparen (operatör/framtida UI) ska då INTE starta
   * körningen. Ren summering av redan existerande, individuellt testade
   * estimat - ingen ny kostnadsberäkningslogik.
   */
  async estimateCombinedBatchCost(
    brfIds: string[],
    budgetSek: number,
  ): Promise<{
    website: SearchCostEstimate;
    externalDocument: SearchCostEstimate;
    supplementary: SearchCostEstimate;
    combinedMaxCostSek: number;
    budgetSek: number;
    withinBudget: boolean;
  }> {
    const [website, externalDocument, supplementary] = await Promise.all([
      this.estimateWebsiteSearchCost(brfIds),
      // Värsta fall före Steg 3 är körd: samtliga BRF:er kan behöva Steg 4.
      this.estimateExternalDocumentSearchCost(brfIds, undefined),
      this.estimateSupplementarySourceCost(brfIds),
    ]);
    const combinedMaxCostSek =
      website.estimatedMaxCostSek +
      externalDocument.estimatedMaxCostSek +
      supplementary.estimatedMaxCostSek;
    return {
      website,
      externalDocument,
      supplementary,
      combinedMaxCostSek,
      budgetSek,
      withinBudget: combinedMaxCostSek <= budgetSek,
    };
  }

  private async countBrfsNeedingSupplementarySearch(
    brfIds: string[],
    settings: { hsbRiksbyggenEnabled: boolean; brokerSiteEnabled: boolean },
  ): Promise<number> {
    const missingAnyEnabledKind: Array<{
      externalSourceCandidates: { none: { kind: ExternalSourceKind } };
    }> = [];
    if (settings.hsbRiksbyggenEnabled) {
      missingAnyEnabledKind.push({
        externalSourceCandidates: {
          none: { kind: ExternalSourceKind.MANAGER_PAGE },
        },
      });
    }
    if (settings.brokerSiteEnabled) {
      missingAnyEnabledKind.push({
        externalSourceCandidates: {
          none: { kind: ExternalSourceKind.BROKER_SITE },
        },
      });
    }
    if (missingAnyEnabledKind.length === 0) return 0;
    return this.prisma.brf.count({
      where: { id: { in: brfIds }, OR: missingAnyEnabledKind },
    });
  }

  async runSupplementarySourceSearch(
    brfIds: string[],
  ): Promise<PipelineSupplementarySourceResult[]> {
    const settings = await this.documentDiscoverySettingsService.getSettings();
    const results: PipelineSupplementarySourceResult[] = [];
    for (const brfId of brfIds) {
      results.push(
        await this.runOneBrfSupplementarySourceSearch(brfId, settings),
      );
    }
    // DEL: separat usage-/kostnadsredovisning per underkälla (HSB/Riksbyggen
    // vs. mäklarsajter), synligt var för sig under Inställningar ->
    // SearchProvider & API -> Per steg.
    await this.recordUsage(
      brfIds,
      results.map((r) => ({
        requestsUsed: r.managerPageRequestsUsed,
        failed: r.managerPageStatus === 'TECHNICAL_ERROR',
      })),
      'MANAGER_PAGE',
    );
    await this.recordUsage(
      brfIds,
      results.map((r) => ({
        requestsUsed: r.brokerSiteRequestsUsed,
        failed: r.brokerSiteStatus === 'TECHNICAL_ERROR',
      })),
      'BROKER_SITE',
    );
    return results;
  }

  private async runOneBrfSupplementarySourceSearch(
    brfId: string,
    settings: { hsbRiksbyggenEnabled: boolean; brokerSiteEnabled: boolean },
  ): Promise<PipelineSupplementarySourceResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
        correspondenceStreet: true,
        correspondencePostalCity: true,
        externalSourceCandidates: {
          where: {
            kind: {
              in: [
                ExternalSourceKind.MANAGER_PAGE,
                ExternalSourceKind.BROKER_SITE,
              ],
            },
          },
          select: { kind: true, url: true },
          orderBy: { discoveredAt: 'desc' },
        },
      },
    });
    if (!brf) {
      return {
        brfId,
        brfName: '(okänd BRF)',
        managerPageStatus: 'TECHNICAL_ERROR',
        managerPageUrl: null,
        managerPageRequestsUsed: 0,
        brokerSiteStatus: 'TECHNICAL_ERROR',
        brokerSiteUrl: null,
        brokerSiteRequestsUsed: 0,
      };
    }

    const context = buildSearchContext(brf);
    const identityInput: WebsiteIdentityCheckInput = {
      brfName: brf.name,
      organisationNumber: brf.organisationNumber,
      correspondenceStreet: brf.correspondenceStreet,
      municipality: brf.municipality,
    };
    const existingManagerPage = brf.externalSourceCandidates.find(
      (c) => c.kind === ExternalSourceKind.MANAGER_PAGE,
    );
    const existingBrokerSite = brf.externalSourceCandidates.find(
      (c) => c.kind === ExternalSourceKind.BROKER_SITE,
    );

    const managerPageOutcome = await this.searchOneSupplementarySource({
      brfId: brf.id,
      enabled: settings.hsbRiksbyggenEnabled,
      alreadyKnownUrl: existingManagerPage?.url ?? null,
      queries: buildManagerPageQuerySet(context),
      kind: ExternalSourceKind.MANAGER_PAGE,
      identityInput,
      resolveDiscoveryMethod: (url) => {
        try {
          const host = new URL(url).hostname.toLowerCase();
          if (host === 'hsb.se' || host.endsWith('.hsb.se'))
            return DiscoveryMethod.HSB;
          if (host === 'riksbyggen.se' || host.endsWith('.riksbyggen.se'))
            return DiscoveryMethod.RIKSBYGGEN;
        } catch {
          // faller igenom till SEARCH nedan
        }
        return DiscoveryMethod.SEARCH;
      },
      noteLabel: 'HSB/Riksbyggen',
    });

    const brokerSiteOutcome = await this.searchOneSupplementarySource({
      brfId: brf.id,
      enabled: settings.brokerSiteEnabled,
      alreadyKnownUrl: existingBrokerSite?.url ?? null,
      queries: buildBrokerSiteQuerySet(context),
      kind: ExternalSourceKind.BROKER_SITE,
      identityInput,
      resolveDiscoveryMethod: () => DiscoveryMethod.SEARCH,
      noteLabel: 'Mäklarsajt',
    });

    return {
      brfId: brf.id,
      brfName: brf.name,
      managerPageStatus: managerPageOutcome.status,
      managerPageUrl: managerPageOutcome.url,
      managerPageRequestsUsed: managerPageOutcome.requestsUsed,
      brokerSiteStatus: brokerSiteOutcome.status,
      brokerSiteUrl: brokerSiteOutcome.url,
      brokerSiteRequestsUsed: brokerSiteOutcome.requestsUsed,
    };
  }

  /**
   * BRF-026B: delad kärnlogik för BÅDA underkällorna (HSB/Riksbyggen och
   * mäklarsajter) - varje `query` är redan `site:`-avgränsad (byggd av
   * `buildManagerPageQuerySet()`/`buildBrokerSiteQuerySet()`), så INGEN
   * DIRECTORY-klassificering behövs (till skillnad från Steg 2:s
   * frisökning). Samma evidensbaserade identitetskontroll som Steg 2
   * (`SearchIdentityChecker.checkWebsiteIdentity`) - en träff blir ALDRIG
   * en kandidat utan HIGH/VERY_HIGH identitet. Stoppar vid FÖRSTA
   * godkända träffen (samma early-stop-princip som Steg 2).
   */
  /**
   * BRF-060 DEL 2: MEDVETET INTE kopplad till `SearchExecutionCacheService` -
   * "Kompletterande källor" (BRF-026B, HSB/Riksbyggen-sökning) är PAUSAD
   * (0/9 träffar, se CLAUDE.md) och körs inte som en del av den aktiva
   * enrichment-jobmotorn/50-BRF-piloten. Kostnads-idempotens är löst för de
   * två faktiskt använda stegen (Steg 2 webbplatssökning, Steg 4 extern
   * dokumentsökning) - att även koppla in denna pausade väg hade riskerat
   * dess egna, redan gröna tester utan att lösa något verkligt, aktivt
   * kostnadsproblem. Om/när BRF-026B återupptas bör samma mönster
   * appliceras här då.
   */
  private async searchOneSupplementarySource(input: {
    brfId: string;
    enabled: boolean;
    alreadyKnownUrl: string | null;
    queries: Array<{ query: string; intent: SearchIntent; maxResults: number }>;
    kind: ExternalSourceKind;
    identityInput: WebsiteIdentityCheckInput;
    resolveDiscoveryMethod: (url: string) => DiscoveryMethod;
    noteLabel: string;
  }): Promise<{
    status: SupplementarySourceStatus;
    url: string | null;
    requestsUsed: number;
  }> {
    if (!input.enabled) {
      return { status: 'NOT_SOUGHT', url: null, requestsUsed: 0 };
    }
    if (input.alreadyKnownUrl) {
      return {
        status: 'ALREADY_KNOWN',
        url: input.alreadyKnownUrl,
        requestsUsed: 0,
      };
    }

    let requestsUsed = 0;
    for (const searchQuery of input.queries) {
      let rawItems: SearchResultItem[];
      try {
        await this.rateLimiter.waitForSlot();
        const response = await this.searchProvider.search(searchQuery);
        rawItems = response.results;
        requestsUsed += 1;
      } catch (err) {
        requestsUsed += 1;
        const message =
          err instanceof SearchProviderError
            ? `${err.code}: ${err.message}`
            : (err as Error).message;
        this.logger.warn(
          `Kompletterande källor (${input.noteLabel}) misslyckades för BRF ${input.brfId}: ${message}`,
        );
        return { status: 'TECHNICAL_ERROR', url: null, requestsUsed };
      }

      const deduped = dedupeSearchResults(
        rawItems
          .filter((item) => item.url) // UNSAFE_URL filtreras av classifySearchResult nedan
          .map((item) => ({
            item,
            query: searchQuery.query,
            intent: searchQuery.intent,
          })),
      ).sort((a, b) => a.bestRank - b.bestRank);

      for (const candidate of deduped) {
        if (
          candidate.classification !== 'POTENTIAL_MANAGER_PAGE' &&
          candidate.classification !== 'POTENTIAL_BROKER_PAGE'
        ) {
          continue;
        }
        const check = await this.identityChecker.checkWebsiteIdentity(
          candidate.normalizedUrl,
          input.identityInput,
        );
        if (check.status !== 'OK') continue;
        if (
          check.identityConfidence === IdentityConfidence.HIGH ||
          check.identityConfidence === IdentityConfidence.VERY_HIGH
        ) {
          await this.externalSourcesService.addManualCandidate(input.brfId, {
            url: candidate.normalizedUrl,
            kind: input.kind,
            title: check.title ?? candidate.title,
            discoveryMethod: input.resolveDiscoveryMethod(
              candidate.normalizedUrl,
            ),
            notes: `Hittad via SearchProvider "${this.searchProvider.name}" (BRF-026B, kompletterande källor - ${input.noteLabel}): "${searchQuery.query}" (rank ${candidate.bestRank}).`,
          });
          return {
            status: 'FOUND_VIA_BRAVE',
            url: candidate.normalizedUrl,
            requestsUsed,
          };
        }
      }
    }

    return { status: 'NOT_FOUND', url: null, requestsUsed };
  }

  private async countBrfsNeedingWebsiteSearch(
    brfIds: string[],
  ): Promise<number> {
    return this.prisma.brf.count({
      where: {
        id: { in: brfIds },
        website: null,
        externalSourceCandidates: { none: { kind: 'BRF_WEBSITE' } },
      },
    });
  }

  // -------------------------------------------------------------------
  // Steg 1 (SCB - läses redan av anroparen, inget att göra här) + Steg 2
  // (Brave webbplatssökning) + Steg 3 (lokal dokumentcrawl)
  // -------------------------------------------------------------------

  /** BRF-026A DEL 4: laddar dokumentdiscovery-inställningarna EN gång per batchkörning (inte per BRF) och löser dem till redan användbara listor - aktiverade typer i DEL 1s fasta prioritetsordning + de administrerade prioriterade åren. */
  private async loadActiveDiscoverySettings(): Promise<{
    documentTypesInOrder: DocumentType[];
    priorityYears: number[];
    localCrawlEnabled: boolean;
    externalSearchEnabled: boolean;
    earlyStopEnabled: boolean;
  }> {
    const settings = await this.documentDiscoverySettingsService.getSettings();
    return {
      documentTypesInOrder:
        DocumentDiscoverySettingsService.enabledDocumentTypesInPriorityOrder(
          settings,
        ),
      priorityYears: settings.priorityYears,
      localCrawlEnabled: settings.localCrawlEnabled,
      externalSearchEnabled: settings.externalSearchEnabled,
      earlyStopEnabled: settings.earlyStopEnabled,
    };
  }

  /** DEL 7/15: BRF:ens aktiva sökmål just nu - läser Document+DocumentCandidate EN gång och kör dem genom den delade täckningsmatrisen (document-coverage.ts), samma read-model som BRF-sidan (DEL 16) och discovery-UI:t (DEL 17) använder. */
  private async computeBrfActiveTargets(
    brfId: string,
    documentTypesInOrder: DocumentType[],
    priorityYears: number[],
  ): Promise<Array<{ documentType: DocumentType; fiscalYear: number }>> {
    if (documentTypesInOrder.length === 0) return [];
    const [documents, candidates] = await Promise.all([
      this.prisma.document.findMany({
        where: { brfId, documentType: { in: documentTypesInOrder } },
        select: { documentType: true, fiscalYear: true },
      }),
      this.prisma.documentCandidate.findMany({
        where: {
          brfId,
          suggestedDocumentType: { in: documentTypesInOrder },
        },
        select: {
          suggestedDocumentType: true,
          suggestedFiscalYear: true,
          status: true,
        },
      }),
    ]);
    const matrix = computeCoverageMatrix({
      documentTypes: documentTypesInOrder,
      priorityYears,
      documents,
      candidates,
    });
    return selectActiveSearchTargets(
      matrix,
      documentTypesInOrder,
      priorityYears,
    );
  }

  /**
   * BRF-066 DEL B/C: batchad, PUBLIK motsvarighet till `computeBrfActiveTargets()`
   * ovan - används av `EnrichmentJobService.filterBrfsNeedingAnnualReport()`
   * för att avgöra vilka BRF:er som fortfarande ska gå vidare till nästa
   * discovery-steg. Ersätter en tidigare, ÅRS-BLIND kontroll ("finns NÅGON
   * ANNUAL_REPORT-rad alls?") som var den bekräftade rotorsaken till att en
   * BRF med bara en gammal (t.ex. 2015) årsredovisning från SvenskBRF aldrig
   * nådde WEBSITE_DISCOVERY - ett SvenskBRF-fynd fick då kortsluta all
   * vidare sökning, oavsett hur gammalt fyndet var eller om föreningens
   * egen webbplats hade betydligt nyare dokument (se BRF-066, Brf
   * 2-Rumsstandard/757200-9715-regressionsfallet).
   *
   * Återanvänder EXAKT samma täckningsmatris (`computeCoverageMatrix`/
   * `selectActiveSearchTargets`, document-coverage.ts) som redan styr
   * `runOneBrfWebsiteAndCrawl()`s egen "finns det aktiva mål kvar?"-kontroll
   * (`hasNoActiveTargets`) - samma regel gäller nu konsekvent i BÅDA lagren,
   * istället för att den yttre (enrichment-job.service.ts) hade sin egen,
   * enklare, år-blinda logik som kunde kortsluta den inre, redan korrekta
   * logiken innan den ens tillfrågades. Batchad (två frågor totalt, inte en
   * loop av N frågor) - grupperas i minnet, ingen databasåtkomst per BRF.
   */
  async computeBrfIdsStillNeedingAnnualReport(
    brfIds: string[],
  ): Promise<string[]> {
    if (brfIds.length === 0) return [];
    const settings = await this.loadActiveDiscoverySettings();
    const documentTypesInOrder = settings.documentTypesInOrder;
    if (documentTypesInOrder.length === 0) return brfIds;

    const [documents, candidates] = await Promise.all([
      this.prisma.document.findMany({
        where: {
          brfId: { in: brfIds },
          documentType: { in: documentTypesInOrder },
        },
        select: { brfId: true, documentType: true, fiscalYear: true },
      }),
      this.prisma.documentCandidate.findMany({
        where: {
          brfId: { in: brfIds },
          suggestedDocumentType: { in: documentTypesInOrder },
        },
        select: {
          brfId: true,
          suggestedDocumentType: true,
          suggestedFiscalYear: true,
          status: true,
        },
      }),
    ]);

    const documentsByBrf = new Map<string, typeof documents>();
    for (const d of documents) {
      const list = documentsByBrf.get(d.brfId) ?? [];
      list.push(d);
      documentsByBrf.set(d.brfId, list);
    }
    const candidatesByBrf = new Map<string, typeof candidates>();
    for (const c of candidates) {
      const list = candidatesByBrf.get(c.brfId) ?? [];
      list.push(c);
      candidatesByBrf.set(c.brfId, list);
    }

    return brfIds.filter((brfId) => {
      const matrix = computeCoverageMatrix({
        documentTypes: documentTypesInOrder,
        priorityYears: settings.priorityYears,
        documents: documentsByBrf.get(brfId) ?? [],
        candidates: candidatesByBrf.get(brfId) ?? [],
      });
      const targets = selectActiveSearchTargets(
        matrix,
        documentTypesInOrder,
        settings.priorityYears,
      );
      return targets.length > 0;
    });
  }

  async runWebsiteAndLocalCrawlStage(
    brfIds: string[],
    braveBreaker?: BraveCircuitBreaker,
  ): Promise<PipelineStageOneResult[]> {
    const settings = await this.loadActiveDiscoverySettings();
    const results: PipelineStageOneResult[] = [];
    for (const brfId of brfIds) {
      results.push(
        await this.runOneBrfWebsiteAndCrawl(brfId, settings, braveBreaker),
      );
    }
    await this.recordUsage(
      brfIds,
      results.map((r) => ({
        websiteRequestsUsed: r.websiteRequestsUsed,
        failed: r.websiteStatus === 'TECHNICAL_ERROR',
      })),
      'OFFICIAL_WEBSITE',
    );
    return results;
  }

  private async runOneBrfWebsiteAndCrawl(
    brfId: string,
    settings: {
      documentTypesInOrder: DocumentType[];
      priorityYears: number[];
      localCrawlEnabled: boolean;
    },
    braveBreaker?: BraveCircuitBreaker,
  ): Promise<PipelineStageOneResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        website: true,
        municipality: true,
        correspondenceStreet: true,
        correspondencePostalCity: true,
      },
    });
    if (!brf) {
      return {
        brfId,
        brfName: '(okänd BRF)',
        websiteStatus: 'TECHNICAL_ERROR',
        websiteUrl: null,
        websiteSource: null,
        websiteRequestsUsed: 0,
        websiteRequestsReused: 0,
        identityConfidence: null,
        directoryHitsIgnored: 0,
        localReportStatus: 'NOT_ATTEMPTED',
        localReportCandidateUrls: [],
        needsExternalDocumentSearch: false,
        technicalError: `BRF med id ${brfId} hittades inte.`,
      };
    }

    // BRF-026A DEL 7/8: generaliserat från "en redan känd årsredovisning"
    // till "finns det NÅGOT aktivt sökmål kvar, över samtliga aktiverade
    // dokumenttyper och prioriterade år?" - en BRF utan några aktiva mål
    // (allt redan täckt) gör HELA steget onödigt, precis som tidigare.
    const activeTargets = await this.computeBrfActiveTargets(
      brfId,
      settings.documentTypesInOrder,
      settings.priorityYears,
    );
    const hasNoActiveTargets = activeTargets.length === 0;

    let websiteStatus: WebsiteStageStatus;
    let websiteUrl: string | null = null;
    let websiteSource: PipelineStageOneResult['websiteSource'] = null;
    let websiteRequestsUsed = 0;
    let websiteRequestsReused = 0;
    let identityConfidence: IdentityConfidence | null = null;
    let directoryHitsIgnored = 0;

    if (brf.website) {
      websiteStatus = 'ALREADY_KNOWN';
      websiteUrl = brf.website;
      websiteSource = 'BRF_WEBSITE_FIELD';
    } else {
      // BRF-066: en känd ExternalSourceCandidate(kind=BRF_WEBSITE) ska ALDRIG
      // återanvändas om dess värdnamn är en känd katalog-/registersida
      // (samma denylist som redan gäller för AUTOMATISK klassificering, se
      // result-classification.ts) - en verklig, bekräftad incident visade
      // att en tidigare, MANUELLT godkänd kandidat kunde peka på en
      // katalogsida (hittabrf.se) istället för föreningens egen domän,
      // vilket annars skulle fått crawlen att leta på fel webbplats.
      const existingCandidates =
        await this.prisma.externalSourceCandidate.findMany({
          where: { brfId, kind: 'BRF_WEBSITE' },
          orderBy: { discoveredAt: 'desc' },
          select: { url: true },
        });
      const existingCandidate = existingCandidates.find((c) => {
        try {
          return !isKnownDirectoryHost(new URL(c.url).hostname);
        } catch {
          return false;
        }
      });
      if (existingCandidate) {
        websiteStatus = 'ALREADY_KNOWN';
        websiteUrl = existingCandidate.url;
        websiteSource = 'EXISTING_CANDIDATE';
      } else if (!this.searchProvider.isConfigured()) {
        websiteStatus = 'PROVIDER_NOT_CONFIGURED';
      } else if (braveBreaker?.isOpen()) {
        // BRF-064 DEL 5/I: brytaren är redan öppen (upprepade HTTP 402
        // tidigare i DENNA körning) - inget riktigt anrop görs alls.
        websiteStatus = 'BRAVE_CIRCUIT_OPEN';
      } else {
        const outcome = await this.searchWebsiteViaBrave(brf, braveBreaker);
        websiteStatus = outcome.status;
        websiteUrl = outcome.url;
        websiteSource = outcome.url ? 'BRAVE' : null;
        websiteRequestsUsed = outcome.requestsUsed;
        websiteRequestsReused = outcome.requestsReused;
        identityConfidence = outcome.identityConfidence;
        directoryHitsIgnored = outcome.directoryHitsIgnored;
      }
    }

    if (hasNoActiveTargets) {
      return {
        brfId,
        brfName: brf.name,
        websiteStatus,
        websiteUrl,
        websiteSource,
        websiteRequestsUsed,
        websiteRequestsReused,
        identityConfidence,
        directoryHitsIgnored,
        localReportStatus: 'ALREADY_KNOWN',
        localReportCandidateUrls: [],
        needsExternalDocumentSearch: false,
      };
    }

    if (!websiteUrl || !settings.localCrawlEnabled) {
      return {
        brfId,
        brfName: brf.name,
        websiteStatus,
        websiteUrl,
        websiteSource,
        websiteRequestsUsed,
        websiteRequestsReused,
        identityConfidence,
        directoryHitsIgnored,
        localReportStatus: 'NOT_ATTEMPTED',
        localReportCandidateUrls: [],
        // DEL 7: ingen webbplats hittad (eller lokal crawl avstängd i
        // inställningarna) => dokumentqueryn (namn/org.nr-baserad) är
        // ändå berättigad - den kräver ingen känd sida.
        needsExternalDocumentSearch: true,
      };
    }

    const localReport = await this.crawlOwnWebsiteForAnnualReport(
      brf,
      websiteUrl,
      settings.documentTypesInOrder,
    );

    return {
      brfId,
      brfName: brf.name,
      websiteStatus,
      websiteUrl,
      websiteSource,
      websiteRequestsUsed,
      websiteRequestsReused,
      identityConfidence,
      directoryHitsIgnored,
      localReportStatus: localReport.found
        ? 'FOUND_LOCALLY'
        : 'NOT_FOUND_LOCALLY',
      localReportCandidateUrls: localReport.urls,
      needsExternalDocumentSearch: !localReport.found,
    };
  }

  private async hasKnownAnnualReport(brfId: string): Promise<boolean> {
    const [document, candidate] = await Promise.all([
      this.prisma.document.findFirst({
        where: { brfId, documentType: 'ANNUAL_REPORT' },
        select: { id: true },
      }),
      this.prisma.documentCandidate.findFirst({
        where: { brfId, suggestedDocumentType: 'ANNUAL_REPORT' },
        select: { id: true },
      }),
    ]);
    return !!document || !!candidate;
  }

  /** DEL 3/4: HÖGST 1 Brave-anrop, identitetskontroll innan något sparas, DIRECTORY-träffar blir aldrig ett urvalsbart resultat. */
  private async searchWebsiteViaBrave(
    brf: {
      id: string;
      name: string;
      organisationNumber: string | null;
      municipality: string | null;
      correspondenceStreet: string | null;
      correspondencePostalCity: string | null;
    },
    braveBreaker?: BraveCircuitBreaker,
  ): Promise<{
    status: WebsiteStageStatus;
    url: string | null;
    requestsUsed: number;
    requestsReused: number;
    identityConfidence: IdentityConfidence | null;
    directoryHitsIgnored: number;
  }> {
    const context = buildSearchContext(brf);
    const query = buildWebsiteOnlyQuery(context);
    if (!query) {
      return {
        status: 'NOT_FOUND',
        url: null,
        requestsUsed: 0,
        requestsReused: 0,
        identityConfidence: null,
        directoryHitsIgnored: 0,
      };
    }

    // BRF-060 DEL 2/4: kostnads-idempotent - ett fortfarande FÄRSKT resultat
    // (samma provider+BRF+avsikt+fråga, se search-execution-cache.service.ts)
    // återanvänds utan ett nytt Brave-anrop.
    const fingerprint = SearchExecutionCacheService.buildFingerprint(
      this.searchProvider.name,
      brf.id,
      query.intent,
      query.query,
    );

    let rawItems: SearchResultItem[];
    let requestsUsed = 0;
    let requestsReused = 0;
    try {
      const { response, reused } = await this.searchExecutionCache.execute(
        fingerprint,
        this.searchProvider.name,
        brf.id,
        query.intent,
        async () => {
          await this.rateLimiter.waitForSlot();
          return this.searchProvider.search(query);
        },
      );
      rawItems = response.results;
      if (reused) requestsReused = 1;
      else requestsUsed = 1;
      // BRF-064 DEL 5/I: ett svar (cachat eller nytt) betyder anropet
      // FUNGERADE logiskt - återställer en ev. pågående 402-svit.
      braveBreaker?.recordOutcome(
        rawItems.length > 0 ? 'SUCCESS' : 'NO_RESULT',
      );
    } catch (err) {
      const message =
        err instanceof SearchProviderError
          ? `${err.code}: ${err.message}`
          : (err as Error).message;
      this.logger.warn(
        `Steg 2 (webbplatssökning) misslyckades för BRF ${brf.id}: ${message}`,
      );
      braveBreaker?.recordOutcome(
        err instanceof SearchProviderError &&
          err.code === 'PROVIDER_PAYMENT_REQUIRED'
          ? 'HTTP_402'
          : 'OTHER_FAILURE',
      );
      return {
        status: 'TECHNICAL_ERROR',
        url: null,
        requestsUsed: 1,
        requestsReused: 0,
        identityConfidence: null,
        directoryHitsIgnored: 0,
      };
    }

    const deduped = dedupeSearchResults(
      rawItems.map((item) => ({
        item,
        query: query.query,
        intent: query.intent,
      })),
    ).sort((a, b) => a.bestRank - b.bestRank);

    const directoryHitsIgnored = deduped.filter(
      (d) => d.classification === 'DIRECTORY',
    ).length;
    const candidates = deduped
      .filter((d) => d.classification === 'POTENTIAL_WEBSITE')
      .slice(0, MAX_WEBSITE_IDENTITY_CHECKS);

    const identityInput: WebsiteIdentityCheckInput = {
      brfName: brf.name,
      organisationNumber: brf.organisationNumber,
      correspondenceStreet: brf.correspondenceStreet,
      municipality: brf.municipality,
    };

    for (const candidate of candidates) {
      const check = await this.identityChecker.checkWebsiteIdentity(
        candidate.normalizedUrl,
        identityInput,
      );
      if (check.status !== 'OK') continue;
      if (
        check.identityConfidence === IdentityConfidence.HIGH ||
        check.identityConfidence === IdentityConfidence.VERY_HIGH
      ) {
        // DEL 4: identitetskontrollen har passerat - skapa en PENDING
        // ExternalSourceCandidate (ALDRIG Brf.website direkt) via samma
        // redan granskade upsertväg som allt annat sökfynd.
        await this.externalSourcesService.addManualCandidate(brf.id, {
          url: candidate.normalizedUrl,
          kind: ExternalSourceKind.BRF_WEBSITE,
          title: check.title ?? candidate.title,
          discoveryMethod: DiscoveryMethod.SEARCH,
          notes: `Hittad via SearchProvider "${this.searchProvider.name}" (BRF-024E1 Steg 2): "${query.query}" (rank ${candidate.bestRank}).`,
        });
        return {
          status: 'FOUND_VIA_BRAVE',
          url: candidate.normalizedUrl,
          requestsUsed,
          requestsReused,
          identityConfidence: check.identityConfidence,
          directoryHitsIgnored,
        };
      }
    }

    return {
      status: 'NOT_FOUND',
      url: null,
      requestsUsed,
      requestsReused,
      identityConfidence: null,
      directoryHitsIgnored,
    };
  }

  /**
   * DEL 5/6: 0 Brave-anrop - kör de redan befintliga
   * `DISCOVERY_PROVIDERS` (samma providers `DocumentDiscoveryService`
   * själv använder, se providers.module.ts) direkt mot den redan
   * upplösta webbplats-URL:en. Skapar `DocumentCandidate` (ALDRIG
   * `Document`) för högst `MAX_LOCAL_REPORT_CANDIDATES_CREATED` fynd -
   * `DocumentDiscoveryService.addManualCandidate()` gör den fulla
   * identitetskontrollen (inkl. PDF-inspektion) innan raden skapas.
   */
  private async crawlOwnWebsiteForAnnualReport(
    brf: {
      id: string;
      name: string;
      organisationNumber: string | null;
      municipality: string | null;
    },
    websiteUrl: string,
    documentTypesInOrder: DocumentType[],
  ): Promise<{ found: boolean; urls: string[] }> {
    const brfForDiscovery = { ...brf, website: websiteUrl };
    const allInputs: DiscoveryCandidateInput[] = [];
    for (const provider of this.discoveryProviders) {
      try {
        allInputs.push(...(await provider.discover(brfForDiscovery)));
      } catch (err) {
        this.logger.warn(
          `Steg 3 (lokal crawl): provider ${provider.method} misslyckades för BRF ${brf.id}: ${(err as Error).message}`,
        );
      }
    }
    // BRF-026A DEL 1/9: matchar mot SAMTLIGA aktiverade dokumenttyper (inte
    // bara ANNUAL_REPORT) - `detectDocumentType()` (candidate-scoring.ts)
    // kan sedan denna sprint även föreslå MANAGEMENT_REPORT, med samma
    // säkra ANNUAL_REPORT-vinner-alltid-ordning. Sorteras FÖRST på
    // dokumenttypens prioritetsordning (DEL 1: årsredovisning före
    // förvaltningsberättelse), sedan på relevanceScore inom samma typ.
    const typeRank = new Map(
      documentTypesInOrder.map((t, i) => [t, i] as const),
    );
    const relevantInputs = allInputs
      .filter(
        (i) => i.suggestedDocumentType && typeRank.has(i.suggestedDocumentType),
      )
      .sort((a, b) => {
        const rankDiff =
          typeRank.get(a.suggestedDocumentType!)! -
          typeRank.get(b.suggestedDocumentType!)!;
        if (rankDiff !== 0) return rankDiff;
        return b.relevanceScore - a.relevanceScore;
      })
      .slice(0, MAX_LOCAL_REPORT_CANDIDATES_CREATED);

    const urls: string[] = [];
    for (const input of relevantInputs) {
      await this.documentDiscoveryService.addManualCandidate(brf.id, {
        url: input.url,
        suggestedDocumentType: input.suggestedDocumentType,
        suggestedFiscalYear: input.suggestedFiscalYear,
        title: input.title,
        discoveryMethod: input.discoveryMethod,
        notes: input.notes,
      });
      urls.push(input.url);
    }
    return { found: urls.length > 0, urls };
  }

  // -------------------------------------------------------------------
  // Steg 4 (extern dokumentsökning, endast vid behov)
  // -------------------------------------------------------------------

  /**
   * DEL 7/8/11: körs ENDAST för det explicita, redan kostnadsbekräftade
   * `brfIds`-urvalet (aldrig en ny DB-baserad "vilka behöver det"-fråga -
   * den avgörs av Steg 1+3:s resultat och en mänsklig bekräftelse, se
   * estimateExternalDocumentSearchCost). Kör queries SEKVENTIELLT per BRF
   * med genuin early-stop (DEL 8, exempel 3) - INTE en retrofit av
   * SearchDiscoveryService.previewOneBrf() (som redan kör hela
   * querybudgeten som en batch innan identitetskontroll) utan ny,
   * dedikerad kod skriven med interfoliering från början.
   */
  async runExternalDocumentSearchStage(
    brfIds: string[],
    queriesPerBrfInput: number | undefined,
    braveBreaker?: BraveCircuitBreaker,
  ): Promise<PipelineStageFourResult[]> {
    const queriesPerBrf =
      await this.resolveExternalDocumentQueriesPerBrf(queriesPerBrfInput);
    const settings = await this.loadActiveDiscoverySettings();
    const results: PipelineStageFourResult[] = [];
    for (const brfId of brfIds) {
      results.push(
        await this.runOneBrfExternalDocumentSearch(
          brfId,
          queriesPerBrf,
          settings,
          braveBreaker,
        ),
      );
    }
    await this.recordUsage(
      brfIds,
      results.map((r) => ({
        requestsUsed: r.requestsUsed,
        failed: r.status === 'TECHNICAL_ERROR',
      })),
      'ANNUAL_REPORT_EXTERNAL',
    );
    return results;
  }

  private async runOneBrfExternalDocumentSearch(
    brfId: string,
    queriesPerBrf: number,
    settings: {
      documentTypesInOrder: DocumentType[];
      priorityYears: number[];
      earlyStopEnabled: boolean;
    },
    braveBreaker?: BraveCircuitBreaker,
  ): Promise<PipelineStageFourResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
        correspondencePostalCity: true,
        correspondenceStreet: true,
      },
    });
    if (!brf) {
      return {
        brfId,
        brfName: '(okänd BRF)',
        status: 'TECHNICAL_ERROR',
        plannedTargets: [],
        targets: [],
        queriesExecuted: [],
        requestsUsed: 0,
        requestsReused: 0,
        earlyStopped: false,
        candidateUrls: [],
        possibleDocumentReferences: 0,
        identityConflicts: 0,
        observations: [],
        technicalError: `BRF med id ${brfId} hittades inte.`,
      };
    }
    if (!this.searchProvider.isConfigured()) {
      return {
        brfId,
        brfName: brf.name,
        status: 'PROVIDER_NOT_CONFIGURED',
        plannedTargets: [],
        targets: [],
        queriesExecuted: [],
        requestsUsed: 0,
        requestsReused: 0,
        earlyStopped: false,
        candidateUrls: [],
        possibleDocumentReferences: 0,
        identityConflicts: 0,
        observations: [],
      };
    }
    if (braveBreaker?.isOpen()) {
      // BRF-064 DEL 5/I: brytaren är redan öppen (upprepade HTTP 402
      // tidigare i DENNA körning) - hoppar över HELA denna BRF, inget
      // riktigt anrop görs.
      return {
        brfId,
        brfName: brf.name,
        status: 'BRAVE_CIRCUIT_OPEN',
        plannedTargets: [],
        targets: [],
        queriesExecuted: [],
        requestsUsed: 0,
        requestsReused: 0,
        earlyStopped: false,
        candidateUrls: [],
        possibleDocumentReferences: 0,
        identityConflicts: 0,
        observations: [],
      };
    }

    // BRF-026A DEL 7/8: exakt vilka (typ, år)-mål som fortfarande är
    // aktiva för DENNA BRF - samma täckningsmatris som Steg 1 (DEL 7:
    // "identifiera exakt vilka dokument/år som fortfarande saknas").
    // Räknas om HÄR (inte återanvänt från Steg 1:s resultat) eftersom Steg
    // 3:s lokala crawl kan ha skapat nya kandidater sedan dess.
    const plannedTargets = await this.computeBrfActiveTargets(
      brfId,
      settings.documentTypesInOrder,
      settings.priorityYears,
    );

    const context = buildSearchContext(brf);
    const targetResults: PipelineStageFourTargetResult[] = [];
    const satisfiedTargets = new Set<string>();

    // BRF-108: två pass i stället för "först till kvarn tar allt".
    //
    // Tidigare fick varje mål hela den kvarvarande budgeten, vilket mätbart
    // svälte ut de äldre åren: i BRF-107 fick 2023 och 2022 noll försök hos
    // samtliga 20 föreningar. Nu får varje saknat prioriterat år ETT
    // grundförsök först (COVERAGE), och först därefter fördelas resten som
    // djup (DEPTH) - i samma prioritetsordning som förut.
    const plan = planYearCoverage({
      targets: plannedTargets,
      totalBudget: queriesPerBrf,
    });

    const telemetryByTarget = new Map<string, YearTelemetry>();
    for (const target of plannedTargets) {
      telemetryByTarget.set(targetKey(target), emptyYearTelemetry(target));
    }

    // Faktiskt förbrukade externa sökanrop. Budgeten är ett KOSTNADSTAK,
    // och en cache-besvarad fråga kostar varken pengar eller anrop
    // (BRF-060). Den får därför inte stjäla täckningschansen från ett
    // äldre år - vilket 4-BRF-piloten mätte konkret: av tre planerade
    // frågor var två cache-träffar, och 2022 fick ändå aldrig ett försök.
    let executedRequests = 0;

    const runTarget = async (
      target: CoverageTarget,
      queryBudget: number,
    ): Promise<boolean> => {
      // Early-stop PER MÅL (typ+år): ett verifierat dokument för 2024
      // stoppar bara 2024, aldrig ett fortfarande obesvarat 2023.
      if (
        settings.earlyStopEnabled &&
        shouldSkipTarget(target, satisfiedTargets)
      ) {
        return true;
      }

      const targetResult = await this.runOneTargetSearch(
        brf,
        context,
        target,
        queryBudget,
        braveBreaker,
      );
      targetResults.push(targetResult);
      executedRequests += targetResult.requestsUsed;

      const tel = telemetryByTarget.get(targetKey(target));
      if (tel) {
        // Ett försök räknas som gjort så snart minst en fråga skickades -
        // det är detta UI får grunda "kontrollerat år" på.
        if (targetResult.queriesExecuted.length > 0) {
          tel.coverageAttempted = true;
        }
        tel.searchRequests += targetResult.requestsUsed;
        tel.resultsReceived +=
          targetResult.observations.length +
          (targetResult.resultsFilteredPreFetch ?? 0);
        tel.resultsFilteredPreFetch +=
          targetResult.resultsFilteredPreFetch ?? 0;
        tel.resultsFetched += targetResult.observations.length;
        tel.verifiedDocuments += targetResult.verifiedUrl ? 1 : 0;
        tel.blockedDocuments += targetResult.observations.filter(
          (o) => o.verificationStatus === 'FETCH_BLOCKED',
        ).length;
      }

      if (targetResult.verifiedUrl && settings.earlyStopEnabled) {
        satisfiedTargets.add(targetKey(target));
      }

      // Öppnades brytaren UNDER denna BRF:s egna frågor ska inga fler mål
      // köras för föreningen.
      return !braveBreaker?.isOpen();
    };

    for (const budget of plan.budgets) {
      if (!(await runTarget(budget.target, budget.queryBudget))) break;
    }

    // Mål som inte fick plats i den FÖRPLANERADE budgeten får ändå en
    // chans om de tidigare målen visade sig vara cache-besvarade. Taket
    // för verkliga anrop är oförändrat - det som frigörs är bara budget
    // som aldrig kostade något.
    for (const target of plan.unreachedTargets) {
      if (executedRequests >= queriesPerBrf) break;
      if (!(await runTarget(target, 1))) break;
    }

    const yearTelemetry = [...telemetryByTarget.values()];

    // BRF-108: samma dokument kan nu verifieras av mer än ett mål, eftersom
    // early-stop gäller per år i stället för per dokumenttyp. En PDF som
    // svarar mot både årsredovisning och förvaltningsberättelse för samma
    // år ska räknas EN gång - annars ser en enda träff ut som två.
    const candidateUrls = [
      ...new Set(
        targetResults
          .filter((t) => t.verifiedUrl)
          .map((t) => t.verifiedUrl as string),
      ),
    ];
    const queriesExecuted = targetResults.flatMap((t) => t.queriesExecuted);
    const observations = targetResults.flatMap((t) => t.observations);

    return {
      brfId,
      brfName: brf.name,
      status:
        candidateUrls.length > 0
          ? 'VERIFIED_DOCUMENT_FOUND'
          : 'NO_VERIFIED_DOCUMENT',
      plannedTargets,
      targets: targetResults,
      queriesExecuted,
      // BRF-060 DEL 5: FAKTISKA anrop/återanvändningar - INTE längre
      // `queriesExecuted.length` (som räknade varje FÖRSÖKT fråga, oavsett
      // om den var ett riktigt Brave-anrop eller ett cache-hit).
      requestsUsed: targetResults.reduce((sum, t) => sum + t.requestsUsed, 0),
      requestsReused: targetResults.reduce(
        (sum, t) => sum + t.requestsReused,
        0,
      ),
      earlyStopped: targetResults.some((t) => t.earlyStopped),
      candidateUrls,
      possibleDocumentReferences: observations.filter(
        (o) => o.verificationStatus === 'POSSIBLE_DOCUMENT_REFERENCE',
      ).length,
      identityConflicts: observations.filter(
        (o) => o.verificationStatus === 'IDENTITY_CONFLICT',
      ).length,
      observations,
      // BRF-108: per-år-telemetri. `coverageAttempted` är det ENDA som får
      // ligga till grund för ett påstående om att ett år kontrollerats.
      yearTelemetry,
      coverageAttemptedYears: attemptedFiscalYears(yearTelemetry),
      resultsFilteredPreFetch: targetResults.reduce(
        (sum, t) => sum + (t.resultsFilteredPreFetch ?? 0),
        0,
      ),
    };
  }

  /**
   * BRF-026A DEL 9/10/11/12/13: söker EXAKT ETT dokumentmål (t.ex.
   * "årsredovisning 2025") med upp till `remainingBudget` queries
   * (`buildDocumentTargetQueries()`s namn+org.nr-par, DEL 9) - samma
   * early-stop-inom-målet-logik som BRF-024E3 hade för hela BRF:en,
   * flyttad hit så den nu gäller PER MÅL istället (DEL 10). Skapar en
   * DocumentCandidate med MÅLETS dokumenttyp OM PDF-innehållet självt inte
   * gav ett säkrare svar (DEL 13: `verification.suggestedDocumentType`
   * vinner alltid när det finns).
   */
  private async runOneTargetSearch(
    brf: {
      id: string;
      name: string;
      organisationNumber: string | null;
      municipality: string | null;
      correspondenceStreet: string | null;
      correspondencePostalCity: string | null;
    },
    context: SearchContext,
    target: { documentType: DocumentType; fiscalYear: number },
    remainingBudget: number,
    braveBreaker?: BraveCircuitBreaker,
  ): Promise<PipelineStageFourTargetResult> {
    const queries = buildDocumentTargetQueries(
      context,
      target.documentType,
      target.fiscalYear,
    ).slice(0, remainingBudget);

    const queriesExecuted: string[] = [];
    let resultsFilteredPreFetch = 0;
    const preFetchRejections: {
      url: string;
      reason: PreFetchRejectionReason;
    }[] = [];
    const rawItemsSoFar: Array<{
      item: SearchResultItem;
      query: string;
      intent: SearchIntent;
    }> = [];
    const checkedUrls = new Set<string>();
    const observations: PipelineStageFourObservation[] = [];
    let earlyStopped = false;
    let verifiedCandidateUrl: string | null = null;
    let verifiedResult: DocumentResourceVerification | null = null;
    let requestsUsed = 0;
    let requestsReused = 0;

    const expectedClassification: SearchResultClassification =
      target.documentType === DocumentType.MANAGEMENT_REPORT
        ? 'POTENTIAL_MANAGEMENT_REPORT'
        : 'POTENTIAL_ANNUAL_REPORT';

    for (const query of queries) {
      if (braveBreaker?.isOpen()) break; // BRF-064 DEL 5/I: brytaren öppnades av en TIDIGARE fråga för SAMMA BRF.
      queriesExecuted.push(query.query);
      let verificationFoundThisQuery = false;
      try {
        // BRF-060 DEL 2/4: kostnads-idempotent - se
        // search-execution-cache.service.ts. `intent` ingår i fingerprinten
        // så ANNUAL_REPORT/MANAGEMENT_REPORT eller olika år ALDRIG kolliderar.
        const fingerprint = SearchExecutionCacheService.buildFingerprint(
          this.searchProvider.name,
          brf.id,
          query.intent,
          query.query,
        );
        const { response, reused } = await this.searchExecutionCache.execute(
          fingerprint,
          this.searchProvider.name,
          brf.id,
          query.intent,
          async () => {
            await this.rateLimiter.waitForSlot();
            return this.searchProvider.search(query);
          },
        );
        if (reused) requestsReused += 1;
        else requestsUsed += 1;
        // BRF-064 DEL 5/I: ett svar (cachat eller nytt) betyder anropet
        // FUNGERADE logiskt - återställer en ev. pågående 402-svit.
        braveBreaker?.recordOutcome(
          response.results.length > 0 ? 'SUCCESS' : 'NO_RESULT',
        );
        for (const item of response.results) {
          rawItemsSoFar.push({
            item,
            query: query.query,
            intent: query.intent,
          });
        }
      } catch (err) {
        // Ett kastat fel härifrån betyder alltid att ett RIKTIGT sökanrop
        // gjordes och misslyckades (ett cache-hit kan aldrig kasta - se
        // SearchExecutionCacheService.execute()) - räknas därför som ett
        // förbrukat (inte återanvänt) anrop, samma princip som tidigare.
        requestsUsed += 1;
        braveBreaker?.recordOutcome(
          err instanceof SearchProviderError &&
            err.code === 'PROVIDER_PAYMENT_REQUIRED'
            ? 'HTTP_402'
            : 'OTHER_FAILURE',
        );
        const message =
          err instanceof SearchProviderError
            ? `${err.code}: ${err.message}`
            : (err as Error).message;
        this.logger.warn(
          `Steg 4 (extern dokumentsökning, ${target.documentType} ${target.fiscalYear}): fråga "${query.query}" misslyckades för BRF ${brf.id}: ${message}`,
        );
        continue;
      }

      // BRF-024E3 DEL 8: verifiera de mest LOVANDE kandidaterna FÖRST -
      // ändrar ENDAST ordningen `verifyDocumentResource()` provas i.
      const deduped = dedupeSearchResults(rawItemsSoFar)
        .filter(
          (d) =>
            d.classification === expectedClassification &&
            !checkedUrls.has(d.normalizedUrl),
        )
        .sort(
          (a, b) =>
            rankAnnualReportCandidate({
              normalizedUrl: a.normalizedUrl,
              mimeType: a.mimeType,
            }) -
            rankAnnualReportCandidate({
              normalizedUrl: b.normalizedUrl,
              mimeType: b.mimeType,
            }),
        );
      for (const obs of deduped) {
        checkedUrls.add(obs.normalizedUrl);

        // BRF-108: avvisa uppenbara företagskatalogträffar INNAN resursen
        // hämtas. Sökanropet som gav träffen är redan förbrukat och kan
        // inte sparas - det som sparas är den HTTP-hämtning
        // `verifyDocumentResource()` annars hade gjort per träff.
        const preFetch = decidePreFetch(obs.normalizedUrl);
        if (!preFetch.fetch) {
          resultsFilteredPreFetch += 1;
          preFetchRejections.push({
            url: obs.normalizedUrl,
            reason: preFetch.rejectionReason ?? 'LOW_VALUE_DIRECTORY',
          });
          continue;
        }

        // BRF-024E2 DEL 2-5: den obligatoriska gaten - oförändrad.
        const verification = await verifyDocumentResource(
          obs.normalizedUrl,
          brf,
          { pdfInspector: this.pdfIdentityInspector, safeHttp: this.safeHttp },
        );
        const explained = explainAnnualReportObservation({
          url: obs.normalizedUrl,
          verificationStatus: verification.status,
          sourcePageUrl: verification.sourcePageUrl,
          identityConfidence: verification.identityConfidence,
        });
        observations.push({
          url: obs.normalizedUrl,
          verificationStatus: verification.status,
          documentUrl: verification.documentUrl,
          sourcePageUrl: verification.sourcePageUrl,
          identityConfidence: verification.identityConfidence,
          suggestedFiscalYear: verification.suggestedFiscalYear,
          sourceClassification: explained.classification,
          explanation: explained.explanation,
        });

        if (verification.status === 'IDENTITY_CONFLICT') continue;
        if (verification.status === 'POSSIBLE_DOCUMENT_REFERENCE') continue;
        if (verification.status === 'VERIFIED_DOCUMENT') {
          // BRF-059 DEL 8 (Kroklyckan-regressionen, BRF-058): PDF-innehållets
          // EGEN klassificering (verification.suggestedDocumentType) vinner
          // alltid när den finns. Men om innehållet INTE gav ett säkert svar
          // (null - t.ex. en PDF utan maskinläsbar text, eller vars text
          // aldrig nämner "årsredovisning"), fick koden tidigare falla
          // tillbaka på `target.documentType` OKONTROLLERAT - vilket var
          // exakt hur "kroklyckan.se/onewebmedia/Stadgar.pdf" blev
          // ANNUAL_REPORT enbart för att SÖKNINGEN gällde en årsredovisning.
          // `detectDocumentType()` (candidate-scoring.ts) läser samma
          // stadgar/ekonomisk-plan-mönster som redan används överallt
          // annars (t.ex. brf-website.provider.ts) - en EXPLICIT negativ
          // signal i URL:en/filnamnet som pekar mot en ANNAN dokumenttyp än
          // den vi sökte efter blockerar därför nu den okontrollerade
          // fallbacken. Detta är INTE en ny, parallell klassificeringsregel
          // - bara samma redan etablerade regel tillämpad HÄR också.
          const filenameBasedType =
            verification.suggestedDocumentType === null
              ? (detectDocumentType(
                  verification.documentUrl ?? obs.normalizedUrl,
                ) ?? null)
              : null;
          if (
            filenameBasedType !== null &&
            filenameBasedType !== target.documentType
          ) {
            // Dokumenttypskonflikt för DETTA mål - kandidaten registrerades
            // redan i `observations` ovan (med sin ärliga
            // verificationStatus/identityConfidence), men får INTE
            // tillskrivas `target.documentType` eller stoppa sökningen
            // efter fler kandidater/frågor för detta mål.
            continue;
          }
          verifiedCandidateUrl = verification.documentUrl;
          verifiedResult = verification;
          verificationFoundThisQuery = true;
          break;
        }
      }

      if (verificationFoundThisQuery) {
        earlyStopped = queries.indexOf(query) < queries.length - 1;
        break;
      }
    }

    if (verifiedCandidateUrl && verifiedResult) {
      const provenanceQuery = queriesExecuted[queriesExecuted.length - 1] ?? '';
      const sourceNote = verifiedResult.sourcePageUrl
        ? ` (löst fram från landningssida ${verifiedResult.sourcePageUrl})`
        : '';
      // DEL 13: PDF-innehållets EGEN klassificering vinner alltid när den
      // finns - annars faller vi tillbaka på det MÅL sökningen faktiskt
      // gällde. BRF-059 DEL 8: denna fallback är nu SÄKER eftersom loopen
      // ovan redan filtrerat bort varje kandidat vars URL/filnamn
      // (detectDocumentType) uttryckligen motsäger `target.documentType` -
      // en sådan kandidat kan aldrig nå hit som `verifiedResult`.
      const resolvedDocumentType =
        verifiedResult.suggestedDocumentType ?? target.documentType;
      // DEL 12: ÅRTALET får ALDRIG gissas från vilket år queryn innehöll -
      // till skillnad från dokumenttypen ovan finns INGEN fallback här.
      // Ett dokument utan säkert fastställt årtal i sitt eget innehåll
      // förblir `suggestedFiscalYear: null`, oavsett vilket prioriterat år
      // sökningen riktades mot.
      await this.documentDiscoveryService.addManualCandidate(brf.id, {
        url: verifiedCandidateUrl,
        suggestedDocumentType: resolvedDocumentType,
        suggestedFiscalYear: verifiedResult.suggestedFiscalYear ?? undefined,
        title: verifiedResult.title ?? undefined,
        discoveryMethod: DiscoveryMethod.SEARCH,
        notes: `Hittad via SearchProvider "${this.searchProvider.name}" (BRF-026A Steg 4, mål: ${target.documentType} ${target.fiscalYear}, verifierad PDF-resurs): "${provenanceQuery}"${sourceNote}.`,
      });
    }

    return {
      documentType: target.documentType,
      fiscalYear: target.fiscalYear,
      queriesExecuted,
      requestsUsed,
      requestsReused,
      earlyStopped,
      verifiedUrl: verifiedCandidateUrl,
      observations,
      resultsFilteredPreFetch,
      preFetchRejections,
    };
  }

  // -------------------------------------------------------------------
  // Usage-loggning (DEL 19 - intent-uppdelad)
  // -------------------------------------------------------------------

  private async recordUsage(
    brfIds: string[],
    results: Array<{
      requestsUsed?: number;
      websiteRequestsUsed?: number;
      failed: boolean;
    }>,
    intent:
      | 'OFFICIAL_WEBSITE'
      | 'ANNUAL_REPORT_EXTERNAL'
      | 'MANAGER_PAGE'
      | 'BROKER_SITE',
  ): Promise<void> {
    const requestCount = results.reduce(
      (sum, r) => sum + (r.requestsUsed ?? r.websiteRequestsUsed ?? 0),
      0,
    );
    if (requestCount <= 0) return;
    // Varje rad representerar HÖGST det antal anrop som faktiskt gjordes
    // (websiteRequestsUsed/requestsUsed) - `failed` markerar om NÅGOT av
    // dem misslyckades (ett tekniskt fel per BRF räknas här som 1
    // misslyckat anrop, resten lyckade - samma konservativa princip som
    // SearchDiscoveryService.recordUsageForBatch).
    const failureCount = results.filter((r) => r.failed).length;

    const brfRows = await this.prisma.brf.findMany({
      where: { id: { in: brfIds } },
      select: { municipality: true },
    });
    const municipalities = new Set(brfRows.map((b) => b.municipality));
    const singleMunicipalityName =
      municipalities.size === 1 ? [...municipalities][0] : null;

    let municipalityCode: string | null = null;
    let municipalityName: string | null = null;
    if (singleMunicipalityName) {
      const registryMatch = await this.prisma.municipality.findUnique({
        where: {
          normalizedName: normalizeMunicipalityName(singleMunicipalityName),
        },
        select: { code: true, name: true },
      });
      municipalityCode = registryMatch?.code ?? null;
      municipalityName = registryMatch?.name ?? singleMunicipalityName;
    }

    const costConfig = loadSearchCostConfig();
    await this.searchUsageService.recordRun(
      {
        provider: this.searchProvider.name,
        requestCount,
        successCount: requestCount - failureCount,
        failureCount,
        municipalityCode,
        municipalityName,
        brfCount: brfIds.length,
        intent,
      },
      costConfig,
    );
  }
}
