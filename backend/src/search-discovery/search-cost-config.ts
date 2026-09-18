/**
 * BRF-024E0 DEL 6: EN central, testbar kostnadskonfiguration - läses
 * ENDAST från miljövariabler (samma säkra läs-en-gång-mönster som
 * config/search-provider-config.ts), och återanvänds identiskt av
 * preflight-estimatet (DEL 7/8), den faktiska usage-beräkningen (DEL 12)
 * och Inställningar-sidan (DEL 13). Inget pris hårdkodas utspritt någon
 * annanstans i UI/backend - allt går via denna fil.
 */
export interface SearchCostConfig {
  /** DEL 6: t.ex. 50 (kr per 1000 sökningar). */
  costPer1000RequestsSek: number;
  /** Härlett - 50/1000 = 0,05 kr/request. Aldrig avrundat i mellansteg. */
  costPerRequestSek: number;
  /** DEL 20: mjukt varningstak för ackumulerad kostnad denna kalendermånad. */
  monthlyCostWarningSek: number;
  /** DEL 21: extra bekräftelse krävs om en enskild körning skulle passera detta antal anrop... */
  largeRunRequestThreshold: number;
  /** ...ELLER denna uppskattade maxkostnad (kr) - vilketdera som nås först. */
  largeRunCostWarningSek: number;
}

const DEFAULT_COST_PER_1000_REQUESTS_SEK = 50;
const DEFAULT_MONTHLY_COST_WARNING_SEK = 100;
const DEFAULT_LARGE_RUN_REQUEST_THRESHOLD = 1000;
const DEFAULT_LARGE_RUN_COST_WARNING_SEK = 50;

function readPositiveFloat(
  value: string | undefined,
  fallback: number,
): number {
  if (!value) return fallback;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Läser konfigurationen från process.env. Kastar ALDRIG - en saknad/ogiltig
 * miljövariabel faller tillbaka till ett dokumenterat, konservativt
 * standardvärde istället för att stoppa applikationsstarten (samma princip
 * som loadSearchProviderConfig).
 */
export function loadSearchCostConfig(
  env: NodeJS.ProcessEnv = process.env,
): SearchCostConfig {
  const costPer1000RequestsSek = readPositiveFloat(
    env.SEARCH_COST_PER_1000_REQUESTS_SEK,
    DEFAULT_COST_PER_1000_REQUESTS_SEK,
  );
  return {
    costPer1000RequestsSek,
    costPerRequestSek: costPer1000RequestsSek / 1000,
    monthlyCostWarningSek: readPositiveFloat(
      env.SEARCH_MONTHLY_COST_WARNING_SEK,
      DEFAULT_MONTHLY_COST_WARNING_SEK,
    ),
    largeRunRequestThreshold: readPositiveFloat(
      env.SEARCH_LARGE_RUN_REQUEST_THRESHOLD,
      DEFAULT_LARGE_RUN_REQUEST_THRESHOLD,
    ),
    largeRunCostWarningSek: readPositiveFloat(
      env.SEARCH_LARGE_RUN_COST_WARNING_SEK,
      DEFAULT_LARGE_RUN_COST_WARNING_SEK,
    ),
  };
}

/** Avrundar till öre (2 decimaler) - ENDA platsen pengar avrundas, alltid sist. */
export function roundToOre(value: number): number {
  return Math.round(value * 100) / 100;
}
