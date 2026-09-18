import { SEARCH_BUDGET } from './search-budget';
import { roundToOre, SearchCostConfig } from './search-cost-config';
import { SearchMethod, searchMethodHasApiCost } from './search-method';

/**
 * BRF-024E0 DEL 4: administratörens val av sökbudget PER BRF för Brave -
 * UI:s normala val är 1-3 (default 3, DEL 4). Detta är SKILT från den
 * redan befintliga tekniska taket SEARCH_BUDGET.MAX_QUERIES_PER_BRF (=6,
 * över BÅDA intents OFFICIAL_WEBSITE+ANNUAL_REPORT tillsammans) - ett
 * administrativt kostnadsval får aldrig tillåta fler frågor än den
 * tekniska query-buildern någonsin skulle bygga.
 */
export const DEFAULT_QUERIES_PER_BRF = 3;
export const MIN_QUERIES_PER_BRF = 1;
export const MAX_QUERIES_PER_BRF_UI = 3;

export function clampQueriesPerBrf(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_QUERIES_PER_BRF;
  }
  const rounded = Math.round(value);
  const clamped = Math.min(
    Math.max(rounded, MIN_QUERIES_PER_BRF),
    Math.min(MAX_QUERIES_PER_BRF_UI, SEARCH_BUDGET.MAX_QUERIES_PER_BRF),
  );
  return clamped;
}

export interface SearchCostEstimateInput {
  searchMethod: SearchMethod;
  /** DEL 5: den FAKTISKA målgruppen (redan exkluderat BRF:er med känd webbplats m.m.) - inte alltid samma som totalBrfCount. */
  targetBrfCount: number;
  totalBrfCount: number;
  queriesPerBrf: number;
  costConfig: SearchCostConfig;
}

export interface SearchCostEstimate {
  searchMethod: SearchMethod;
  hasApiCost: boolean;
  totalBrfCount: number;
  targetBrfCount: number;
  queriesPerBrf: number;
  maxRequests: number;
  costPer1000RequestsSek: number;
  /** DEL 7/8: maximal uppskattad kostnad - den VERKLIGA kostnaden kan bli lägre (early stop m.m.), aldrig högre. */
  estimatedMaxCostSek: number;
  /** DEL 20: skulle denna körning passera det konfigurerade månadsvarningstaket TILLSAMMANS med redan förbrukat denna månad? Sätts av anroparen (search-discovery.service.ts) som känner till aktuell månadsförbrukning - null här betyder "okänt/ej beräknat". */
  exceedsMonthlyWarning: boolean | null;
  /** DEL 21: passerar DENNA körning ensam antingen antals- eller kostnadströskeln för "stor körning"? */
  isLargeRun: boolean;
}

/**
 * Ren funktion - DEL 8: "Beräkningen ska göras server-side eller genom
 * delad pure-funktion så frontend inte blir enda källa." Testas explicit
 * mot sprintuppdragets egna exempel (search-cost-estimate.spec.ts):
 * 50 kr/1000 → 0,05 kr/request → 0,15 kr/BRF (3 queries) → Mölndal
 * 156 × 3 = 468 → 23,40 kr.
 */
export function computeSearchCostEstimate(
  input: SearchCostEstimateInput,
): SearchCostEstimate {
  const {
    searchMethod,
    targetBrfCount,
    totalBrfCount,
    queriesPerBrf,
    costConfig,
  } = input;
  const hasApiCost = searchMethodHasApiCost(searchMethod);

  if (!hasApiCost) {
    // DEL 22/23: GOOGLE_MANUAL och KNOWN_SOURCES_ONLY kostar 0 - ingen
    // SearchProvider anropas alls, oavsett målgruppens storlek.
    return {
      searchMethod,
      hasApiCost: false,
      totalBrfCount,
      targetBrfCount,
      queriesPerBrf: 0,
      maxRequests: 0,
      costPer1000RequestsSek: costConfig.costPer1000RequestsSek,
      estimatedMaxCostSek: 0,
      exceedsMonthlyWarning: false,
      isLargeRun: false,
    };
  }

  const maxRequests = targetBrfCount * queriesPerBrf;
  const estimatedMaxCostSek = roundToOre(
    maxRequests * costConfig.costPerRequestSek,
  );
  const isLargeRun =
    maxRequests > costConfig.largeRunRequestThreshold ||
    estimatedMaxCostSek > costConfig.largeRunCostWarningSek;

  return {
    searchMethod,
    hasApiCost: true,
    totalBrfCount,
    targetBrfCount,
    queriesPerBrf,
    maxRequests,
    costPer1000RequestsSek: costConfig.costPer1000RequestsSek,
    estimatedMaxCostSek,
    exceedsMonthlyWarning: null,
    isLargeRun,
  };
}
