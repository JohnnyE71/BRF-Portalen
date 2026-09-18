import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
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
import { buildSearchQueries } from './search-query-builder';
import { SEARCH_BUDGET } from './search-budget';
import {
  classifyRawSearchResults,
  dedupeSearchResults,
  DedupedSearchObservation,
} from './result-classification';
import { SearchIdentityChecker } from './search-identity';
import type { WebsiteIdentityCheckInput } from './search-identity';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import {
  dedupeEvidence,
  computeIdentityConfidence,
} from '../document-discovery/providers/identity';
import { RateLimiter } from '../bolagsverket/http/rate-limiter';
import { SearchUsageService } from './search-usage.service';
import { loadSearchCostConfig } from './search-cost-config';
import { normalizeMunicipalityName } from '../brf-discovery/municipality-normalize';
import {
  clampQueriesPerBrf,
  computeSearchCostEstimate,
  SearchCostEstimate,
} from './search-cost-estimate';
import { SearchMethod } from './search-method';
import {
  DiscoveryMethod,
  ExternalSourceCandidateStatus,
  ExternalSourceKind,
  IdentityConfidence,
} from '../../generated/prisma/client';

const BRF_SELECT = {
  id: true,
  name: true,
  organisationNumber: true,
  website: true,
  municipality: true,
  correspondenceStreet: true,
  correspondencePostalCity: true,
} as const;

type BrfForSearch = {
  id: string;
  name: string;
  organisationNumber: string | null;
  website: string | null;
  municipality: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCity: string | null;
};

export type SearchDiscoveryBrfStatus =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'RESULTS_FOUND'
  | 'NO_RESULTS'
  | 'TECHNICAL_ERROR';

export interface SearchDiscoveryFoundItem {
  url: string;
  title: string | null;
  identityConfidence: IdentityConfidence;
  bestRank: number;
  foundByQueries: Array<{ query: string; rank: number }>;
  suggestedFiscalYear?: number | null;
}

export interface SearchDiscoveryPreviewResult {
  brfId: string;
  brfName: string;
  status: SearchDiscoveryBrfStatus;
  provider: string;
  queriesExecuted: string[];
  rawResultsExamined: number;
  dedupedResultsCount: number;
  potentialWebsites: SearchDiscoveryFoundItem[];
  potentialAnnualReports: SearchDiscoveryFoundItem[];
  /** DEL 14/15: antal träffar på kända katalog-/förvaltarsidor (allabolag.se m.fl.) - ALDRIG en webbplatskandidat, se result-classification.ts. */
  directoryHits: number;
  identityConflicts: number;
  robotsBlockedCount: number;
  technicalErrors: string[];
  errorMessage?: string;
}

export interface SearchDiscoveryBudgetEstimate {
  brfCount: number;
  provider: string;
  providerConfigured: boolean;
  maxQueriesPerBrf: number;
  estimatedMaxTotalQueries: number;
  maxResultsPerQuery: number;
  maxTotalResultsPerBrf: number;
}

export type SearchCandidateOutcome =
  | 'CREATED'
  | 'ALREADY_EXISTS'
  | 'NOT_FOUND_IN_FRESH_DISCOVERY'
  | 'IDENTITY_CONFLICT'
  | 'ROBOTS_BLOCKED'
  | 'PROVIDER_NOT_CONFIGURED';

export interface SearchCandidateCreationResult {
  brfId: string;
  created: number;
  items: Array<{ url: string; outcome: SearchCandidateOutcome }>;
}

const SEARCH_INTENTS: SearchIntent[] = ['OFFICIAL_WEBSITE', 'ANNUAL_REPORT'];

function toWebsiteIdentityInput(brf: BrfForSearch): WebsiteIdentityCheckInput {
  return {
    brfName: brf.name,
    organisationNumber: brf.organisationNumber,
    correspondenceStreet: brf.correspondenceStreet,
    municipality: brf.municipality,
  };
}

function parseSuggestedFiscalYear(
  evidence: ReturnType<typeof dedupeEvidence>,
): number | null {
  const yearEvidence = evidence.find((e) => e.type === 'DOCUMENT_YEAR_MATCH');
  if (!yearEvidence?.detail) return null;
  const parsed = Number.parseInt(yearEvidence.detail, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * BRF-024D: orkestrerar SearchProvider-baserad discovery. Speglar
 * DocumentDiscoveryService/ExternalSourcesService strukturellt (preview ->
 * granskning -> kontrollerad kandidatgenerering), men källan är en extern
 * sökmotor istället för en redan känd webbplats. Skriver ALDRIG
 * Brf.website/Document direkt - skapar ENDAST ExternalSourceCandidate/
 * DocumentCandidate, och ENDAST via ExternalSourcesService/
 * DocumentDiscoveryServices redan existerande, granskade upsert-vägar
 * (addManualCandidate) - ingen parallell skrivväg.
 */
@Injectable()
export class SearchDiscoveryService {
  private readonly logger = new Logger(SearchDiscoveryService.name);
  private readonly rateLimiter: RateLimiter;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SEARCH_PROVIDER) private readonly searchProvider: SearchProvider,
    private readonly identityChecker: SearchIdentityChecker,
    private readonly externalSourcesService: ExternalSourcesService,
    private readonly documentDiscoveryService: DocumentDiscoveryService,
    private readonly searchUsageService: SearchUsageService,
    // BRF-024D DEL 29/39: injicerbar (aldrig NestJS-DI-styrd - byggs alltid
    // härifrån i konstruktorn) så integrationstester kan ge en RateLimiter
    // med en snabb/no-op Clock istället för att verkligen sova mellan varje
    // sökfråga (samma injicerbara-Clock-mönster som RateLimiter redan har
    // för Bolagsverket-klienten). Produktionskod använder alltid den riktiga
    // budgeten/klockan.
    @Optional() rateLimiter?: RateLimiter,
  ) {
    this.rateLimiter =
      rateLimiter ??
      new RateLimiter(SEARCH_BUDGET.MAX_PROVIDER_REQUESTS_PER_MINUTE);
  }

  estimateSearchBudget(brfIds: string[]): SearchDiscoveryBudgetEstimate {
    return {
      brfCount: brfIds.length,
      provider: this.searchProvider.name,
      providerConfigured: this.searchProvider.isConfigured(),
      maxQueriesPerBrf: SEARCH_BUDGET.MAX_QUERIES_PER_BRF,
      estimatedMaxTotalQueries:
        brfIds.length * SEARCH_BUDGET.MAX_QUERIES_PER_BRF,
      maxResultsPerQuery: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
      maxTotalResultsPerBrf: SEARCH_BUDGET.MAX_TOTAL_RESULTS_PER_BRF,
    };
  }

  /**
   * BRF-024E0 DEL 5/7/8/20/21: den administrativa preflight-kostnadsgaten.
   * `targetBrfCount` är den FAKTISKA målgruppen - `brfIds` minus BRF:er som
   * redan har en känd webbplats (Brf.website satt) ELLER en redan
   * godkänd/crawlad webbkandidat (samma "WEBBKALLA=KLAR"-villkor som
   * brf-completeness.ts:s computeWebbkalla() uttrycker, se den filens
   * kommentar - SCB-populationen ska ALDRIG användas blint som nämnare här).
   */
  async estimateSearchCost(
    brfIds: string[],
    searchMethod: SearchMethod,
    queriesPerBrfInput: number | undefined,
  ): Promise<SearchCostEstimate> {
    const queriesPerBrf = clampQueriesPerBrf(queriesPerBrfInput);
    const targetBrfCount = await this.countBrfsNeedingExternalSearch(brfIds);
    const costConfig = loadSearchCostConfig();

    const estimate = computeSearchCostEstimate({
      searchMethod,
      targetBrfCount,
      totalBrfCount: brfIds.length,
      queriesPerBrf,
      costConfig,
    });

    if (!estimate.hasApiCost) return estimate;

    // DEL 20: "denna körnings kostnad TILLSAMMANS med redan förbrukat denna
    // månad" - jämförs mot samma centrala varningströskel, skriver ALDRIG
    // något, bara en boolesk flagga UI:t kan visa en extra varning för.
    const thisMonthSoFar = await this.searchUsageService.getThisMonthCostSek();
    return {
      ...estimate,
      exceedsMonthlyWarning:
        thisMonthSoFar + estimate.estimatedMaxCostSek >
        costConfig.monthlyCostWarningSek,
    };
  }

  /**
   * DEL 5: samma villkor som computeWebbkalla()s KLAR-gren (brf-completeness.ts)
   * - en BRF som redan har en känd webbplats eller en redan godkänd/crawlad
   * webbkandidat behöver INTE en ny, betald sökning. EN batch-fråga (Prisma
   * genererar NOT EXISTS-SQL) - ingen radhämtning för att räkna.
   */
  private async countBrfsNeedingExternalSearch(
    brfIds: string[],
  ): Promise<number> {
    return this.prisma.brf.count({
      where: {
        id: { in: brfIds },
        website: null,
        externalSourceCandidates: {
          none: {
            kind: ExternalSourceKind.BRF_WEBSITE,
            status: {
              in: [
                ExternalSourceCandidateStatus.APPROVED,
                ExternalSourceCandidateStatus.CRAWLED,
              ],
            },
          },
        },
      },
    });
  }

  /**
   * DEL 21: READ-ONLY. Skapar/uppdaterar ALDRIG ExternalSourceCandidate/
   * DocumentCandidate/Document, skriver ALDRIG Brf.website - bara en
   * observationsrapport (samma princip som
   * DocumentDiscoveryService.previewAnnualReportDiscovery, BRF-024C).
   */
  async previewSearchDiscovery(
    brfIds: string[],
  ): Promise<SearchDiscoveryPreviewResult[]> {
    const results: SearchDiscoveryPreviewResult[] = [];
    for (const brfId of brfIds) {
      results.push(await this.previewOneBrf(brfId));
    }
    await this.recordUsageForBatch(brfIds, results);
    return results;
  }

  /**
   * BRF-024E0 DEL 10/17: skriver EN SearchProviderUsage-rad för HELA
   * batchen om providern faktiskt gjorde >=1 riktigt anrop (`requestCount`
   * summeras från de FAKTISKT körda queries över samtliga BRF:er, se
   * `SearchDiscoveryPreviewResult.queriesExecuted` - identiskt med antalet
   * `provider.search()`-anrop som gjordes eftersom queriesExecuted alltid
   * speglar de queries som verkligen skickades, se previewOneBrf). Skriver
   * INGEN rad om providern är DisabledSearchProvider (requestCount blir då
   * alltid 0 - previewOneBrf returnerar tidigt utan att bygga queries).
   */
  private async recordUsageForBatch(
    brfIds: string[],
    results: SearchDiscoveryPreviewResult[],
  ): Promise<void> {
    const requestCount = results.reduce(
      (sum, r) => sum + r.queriesExecuted.length,
      0,
    );
    if (requestCount <= 0) return;

    const failureCount = results.reduce(
      (sum, r) => sum + r.technicalErrors.length,
      0,
    );
    const successCount = requestCount - failureCount;

    const brfRows = await this.prisma.brf.findMany({
      where: { id: { in: brfIds } },
      select: { municipality: true },
    });
    const municipalities = new Set(brfRows.map((b) => b.municipality));
    const singleMunicipalityName =
      municipalities.size === 1 ? [...municipalities][0] : null;

    // DEL 17: municipalityCode är den äkta gruppnyckeln (namn kan
    // teoretiskt stavas olika) - slås upp mot det redan befintliga
    // kommunregistret (Municipality.normalizedName). Ingen match => raden
    // sparas ändå (DEL 10 kräver aldrig en kommun), bara utan kod/namn.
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
        successCount,
        failureCount,
        municipalityCode,
        municipalityName,
        brfCount: brfIds.length,
      },
      costConfig,
    );
  }

  private async previewOneBrf(
    brfId: string,
  ): Promise<SearchDiscoveryPreviewResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: BRF_SELECT,
    });
    if (!brf) {
      return {
        brfId,
        brfName: '(okänd BRF)',
        status: 'TECHNICAL_ERROR',
        provider: this.searchProvider.name,
        queriesExecuted: [],
        rawResultsExamined: 0,
        dedupedResultsCount: 0,
        potentialWebsites: [],
        potentialAnnualReports: [],
        directoryHits: 0,
        identityConflicts: 0,
        robotsBlockedCount: 0,
        technicalErrors: [],
        errorMessage: `BRF med id ${brfId} hittades inte.`,
      };
    }

    if (!this.searchProvider.isConfigured()) {
      return {
        brfId,
        brfName: brf.name,
        status: 'PROVIDER_NOT_CONFIGURED',
        provider: this.searchProvider.name,
        queriesExecuted: [],
        rawResultsExamined: 0,
        dedupedResultsCount: 0,
        potentialWebsites: [],
        potentialAnnualReports: [],
        directoryHits: 0,
        identityConflicts: 0,
        robotsBlockedCount: 0,
        technicalErrors: [],
      };
    }

    const context = buildSearchContext(brf);
    const queries = buildSearchQueries(context, SEARCH_INTENTS);

    const rawItems: Array<{
      item: SearchResultItem;
      query: string;
      intent: SearchIntent;
    }> = [];
    const technicalErrors: string[] = [];

    for (const query of queries) {
      try {
        await this.rateLimiter.waitForSlot();
        const response = await this.searchProvider.search(query);
        for (const item of response.results) {
          rawItems.push({ item, query: query.query, intent: query.intent });
        }
      } catch (err) {
        const message =
          err instanceof SearchProviderError
            ? `${err.code}: ${err.message}`
            : (err as Error).message;
        this.logger.warn(
          `Sökfråga "${query.query}" (${query.intent}) misslyckades för BRF ${brfId}: ${message}`,
        );
        technicalErrors.push(`${query.query}: ${message}`);
      }
    }

    const dedupedAll = dedupeSearchResults(rawItems);
    const dedupedSorted = [...dedupedAll].sort(
      (a, b) => a.bestRank - b.bestRank,
    );
    const deduped = dedupedSorted.slice(
      0,
      SEARCH_BUDGET.MAX_TOTAL_RESULTS_PER_BRF,
    );

    const potentialWebsites: SearchDiscoveryFoundItem[] = [];
    const potentialAnnualReports: SearchDiscoveryFoundItem[] = [];
    let identityConflicts = 0;
    let robotsBlockedCount = 0;
    let inspections = 0;

    for (const obs of deduped) {
      if (inspections >= SEARCH_BUDGET.MAX_IDENTITY_INSPECTIONS_PER_BRF) break;

      if (obs.classification === 'POTENTIAL_WEBSITE') {
        inspections += 1;
        const check = await this.identityChecker.checkWebsiteIdentity(
          obs.normalizedUrl,
          toWebsiteIdentityInput(brf),
        );
        if (check.status === 'ROBOTS_BLOCKED') {
          robotsBlockedCount += 1;
          continue;
        }
        if (check.identityConfidence === IdentityConfidence.CONFLICT) {
          identityConflicts += 1;
        }
        potentialWebsites.push({
          url: obs.normalizedUrl,
          title: check.title ?? obs.title,
          identityConfidence: check.identityConfidence,
          bestRank: obs.bestRank,
          foundByQueries: obs.foundByQueries.map((q) => ({
            query: q.query,
            rank: q.rank,
          })),
        });
      } else if (obs.classification === 'POTENTIAL_ANNUAL_REPORT') {
        inspections += 1;
        const inspection = await this.identityChecker.checkDocumentIdentity(
          obs.normalizedUrl,
          brf,
        );
        const evidence = dedupeEvidence(inspection.evidence);
        const identityConfidence = computeIdentityConfidence(evidence);
        if (identityConfidence === IdentityConfidence.CONFLICT) {
          identityConflicts += 1;
        }
        potentialAnnualReports.push({
          url: obs.normalizedUrl,
          title: obs.title,
          identityConfidence,
          bestRank: obs.bestRank,
          foundByQueries: obs.foundByQueries.map((q) => ({
            query: q.query,
            rank: q.rank,
          })),
          suggestedFiscalYear: parseSuggestedFiscalYear(evidence),
        });
      }
    }

    const directoryHits = deduped.filter(
      (obs) => obs.classification === 'DIRECTORY',
    ).length;

    const classifiedRaw = classifyRawSearchResults(rawItems);
    const status: SearchDiscoveryBrfStatus =
      queries.length > 0 && technicalErrors.length === queries.length
        ? 'TECHNICAL_ERROR'
        : potentialWebsites.length === 0 && potentialAnnualReports.length === 0
          ? 'NO_RESULTS'
          : 'RESULTS_FOUND';

    return {
      brfId,
      brfName: brf.name,
      status,
      provider: this.searchProvider.name,
      queriesExecuted: queries.map((q) => q.query),
      rawResultsExamined: classifiedRaw.length,
      dedupedResultsCount: dedupedAll.length,
      potentialWebsites,
      potentialAnnualReports,
      directoryHits,
      identityConflicts,
      robotsBlockedCount,
      technicalErrors,
    };
  }

  /**
   * DEL 25/26: kontrollerad kandidatgenerering FÖR WEBBPLATSER från ett
   * explicit urval av URL:er ur en tidigare preview. Preview:n är INTE
   * sparad (DEL 21), så servern kör hela sökningen live IGEN (samma
   * server-omvaliderar-alltid-princip som
   * DocumentDiscoveryService.createCandidatesFromPreviewSelection,
   * BRF-024C) - litar ALDRIG på att klientens urval fortfarande stämmer.
   */
  async createWebsiteCandidatesFromSelection(
    brfId: string,
    urls: string[],
  ): Promise<SearchCandidateCreationResult> {
    return this.createCandidatesFromSelection(brfId, urls, 'OFFICIAL_WEBSITE');
  }

  /** DEL 25/26: motsvarande för ÅRSREDOVISNINGAR (direkt-PDF-vägen, DEL 19). */
  async createDocumentCandidatesFromSelection(
    brfId: string,
    urls: string[],
  ): Promise<SearchCandidateCreationResult> {
    return this.createCandidatesFromSelection(brfId, urls, 'ANNUAL_REPORT');
  }

  private async createCandidatesFromSelection(
    brfId: string,
    urls: string[],
    intent: SearchIntent,
  ): Promise<SearchCandidateCreationResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: BRF_SELECT,
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const urlSet = new Set(urls);
    const items: SearchCandidateCreationResult['items'] = [];

    if (!this.searchProvider.isConfigured()) {
      for (const url of urls) {
        items.push({ url, outcome: 'PROVIDER_NOT_CONFIGURED' });
      }
      return { brfId, created: 0, items };
    }

    const context = buildSearchContext(brf);
    const queries = buildSearchQueries(context, [intent]);
    const rawItems: Array<{
      item: SearchResultItem;
      query: string;
      intent: SearchIntent;
    }> = [];
    for (const query of queries) {
      try {
        await this.rateLimiter.waitForSlot();
        const response = await this.searchProvider.search(query);
        for (const item of response.results) {
          if (!urlSet.has(item.url)) continue; // Bara det klienten faktiskt valt behöver granskas vidare.
          rawItems.push({ item, query: query.query, intent: query.intent });
        }
      } catch (err) {
        this.logger.warn(
          `Kandidatgenerering: sökfråga "${query.query}" misslyckades för BRF ${brfId}: ${(err as Error).message}`,
        );
      }
    }
    const freshByUrl = new Map(
      dedupeSearchResults(rawItems).map((o) => [o.normalizedUrl, o]),
    );

    let created = 0;
    for (const url of urls) {
      const obs = freshByUrl.get(url);
      if (!obs) {
        items.push({ url, outcome: 'NOT_FOUND_IN_FRESH_DISCOVERY' });
        continue;
      }

      if (intent === 'OFFICIAL_WEBSITE') {
        const outcome = await this.createOneWebsiteCandidate(brf, obs, brfId);
        items.push({ url, outcome });
        if (outcome === 'CREATED') created += 1;
      } else {
        const outcome = await this.createOneDocumentCandidate(brf, obs, brfId);
        items.push({ url, outcome });
        if (outcome === 'CREATED') created += 1;
      }
    }

    return { brfId, created, items };
  }

  private async createOneWebsiteCandidate(
    brf: BrfForSearch,
    obs: DedupedSearchObservation,
    brfId: string,
  ): Promise<SearchCandidateOutcome> {
    const existing = await this.prisma.externalSourceCandidate.findUnique({
      where: { brfId_url: { brfId, url: obs.normalizedUrl } },
      select: { id: true },
    });
    if (existing) return 'ALREADY_EXISTS';

    const check = await this.identityChecker.checkWebsiteIdentity(
      obs.normalizedUrl,
      toWebsiteIdentityInput(brf),
    );
    if (check.status === 'ROBOTS_BLOCKED') return 'ROBOTS_BLOCKED';
    if (check.identityConfidence === IdentityConfidence.CONFLICT) {
      return 'IDENTITY_CONFLICT';
    }

    const provenance = this.buildProvenanceNote(obs);
    await this.externalSourcesService.addManualCandidate(brfId, {
      url: obs.normalizedUrl,
      kind: ExternalSourceKind.BRF_WEBSITE,
      title: check.title ?? obs.title,
      discoveryMethod: DiscoveryMethod.SEARCH,
      notes: provenance,
    });
    return 'CREATED';
  }

  private async createOneDocumentCandidate(
    brf: BrfForSearch,
    obs: DedupedSearchObservation,
    brfId: string,
  ): Promise<SearchCandidateOutcome> {
    const existing = await this.prisma.documentCandidate.findUnique({
      where: { brfId_url: { brfId, url: obs.normalizedUrl } },
      select: { id: true },
    });
    if (existing) return 'ALREADY_EXISTS';

    const inspection = await this.identityChecker.checkDocumentIdentity(
      obs.normalizedUrl,
      brf,
    );
    const evidence = dedupeEvidence(inspection.evidence);
    const identityConfidence = computeIdentityConfidence(evidence);
    if (identityConfidence === IdentityConfidence.CONFLICT) {
      return 'IDENTITY_CONFLICT';
    }

    const provenance = this.buildProvenanceNote(obs);
    await this.documentDiscoveryService.addManualCandidate(brfId, {
      url: obs.normalizedUrl,
      suggestedDocumentType: 'ANNUAL_REPORT',
      suggestedFiscalYear: parseSuggestedFiscalYear(evidence) ?? undefined,
      title: obs.title,
      discoveryMethod: DiscoveryMethod.SEARCH,
      notes: provenance,
    });
    return 'CREATED';
  }

  /** DEL 27: kort, läsbar provenance-text - VILKEN/vilka frågor och bästa rank som ledde hit. Inga hemligheter (bara frågetext/rank/providernamn). */
  private buildProvenanceNote(obs: DedupedSearchObservation): string {
    const queryList = obs.foundByQueries
      .map((q) => `"${q.query}" (rank ${q.rank})`)
      .join(', ');
    return `Hittad via SearchProvider "${this.searchProvider.name}": ${queryList}.`;
  }
}
