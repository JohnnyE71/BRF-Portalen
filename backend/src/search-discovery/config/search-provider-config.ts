/**
 * BRF-024D: konfiguration för en riktig sök-API-leverantör. Läses ENDAST från
 * miljövariabler, exakt samma säkra mönster som
 * scb-business-registry/config/scb-business-registry-config.ts -
 * `loadSearchProviderConfig()` kastar ALDRIG, returnerar `null` om
 * `SEARCH_PROVIDER` saknas eller är satt till "disabled", så resten av
 * applikationen (build, tester, övriga integrationer) fungerar helt normalt
 * utan riktiga sök-credentials (se DisabledSearchProvider).
 *
 * SÄKERHET: `apiKey` loggas/skrivs ALDRIG - varken här, i providern, i
 * API-svar, i evidens/notes-fält eller i SourceReference.
 * `describeSearchProviderConfigStatus()` skriver ALDRIG ut nyckelns värde.
 */
export interface SearchProviderConfig {
  /** Namnet på den valda providern, t.ex. en framtida "serpapi"/"bing". Aldrig "disabled" här - då är config null. */
  providerName: string;
  apiKey: string;
  timeoutMs: number;
  maxResultsPerQuery: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESULTS_PER_QUERY = 10;

function readInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Läser konfigurationen från process.env. Returnerar `null` om
 * `SEARCH_PROVIDER` saknas, är tom, eller uttryckligen "disabled" - ELLER om
 * `SEARCH_API_KEY` saknas (en namngiven provider utan nyckel är i praktiken
 * inte konfigurerad). Ingen validering av VILKEN provider som namnges här -
 * det är search-discovery.module.ts:s registry/factory som avgör om namnet
 * motsvarar en faktiskt implementerad provider (BRF-024D DEL 7: ingen
 * påhittad leverantör byggs i denna sprint).
 */
export function loadSearchProviderConfig(
  env: NodeJS.ProcessEnv = process.env,
): SearchProviderConfig | null {
  const providerName = env.SEARCH_PROVIDER?.trim().toLowerCase();
  if (!providerName || providerName === 'disabled') {
    return null;
  }
  const apiKey = env.SEARCH_API_KEY;
  if (!apiKey) {
    return null;
  }

  return {
    providerName,
    apiKey,
    timeoutMs: readInt(env.SEARCH_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxResultsPerQuery: readInt(
      env.SEARCH_MAX_RESULTS,
      DEFAULT_MAX_RESULTS_PER_QUERY,
    ),
  };
}

/** Kort, säker statustext för loggar/CLI/preview-API. Skriver ALDRIG ut apiKey. */
export function describeSearchProviderConfigStatus(
  config: SearchProviderConfig | null,
): string {
  if (!config) {
    return (
      'Ingen SearchProvider är konfigurerad (SEARCH_PROVIDER saknas/=disabled, ' +
      'eller SEARCH_API_KEY saknas). Sökbaserad discovery kör i förhandsgranskningsläge ' +
      'med status PROVIDER_NOT_CONFIGURED.'
    );
  }
  return (
    `SearchProvider konfigurerad (providerName: ${config.providerName}, ` +
    `maxResultsPerQuery: ${config.maxResultsPerQuery}, timeoutMs: ${config.timeoutMs}).`
  );
}
