/**
 * BRF-023A: konfiguration för SCB:s Företagsregister-API ("Sök på var" -
 * privateapi.scb.se/nv0101/v1/sokpavar). Läses ENDAST från miljövariabler,
 * exakt samma säkra mönster som `bolagsverket-config.ts` - `loadConfig()`
 * kastar ALDRIG, returnerar `null` om certifikatsökväg/lösenord saknas, så
 * resten av applikationen (build, tester, övriga integrationer) fungerar
 * helt normalt utan riktiga credentials.
 *
 * MEDVETET EN EGEN, ISOLERAD KONFIGURATION - blandas ALDRIG ihop med
 * `ScbStatisticsClient`s PxWebApi-integration (`statistics/scb/`). Det är
 * två helt olika SCB-tjänster: Företagsregister kräver klientcertifikat
 * (mTLS) och är licensierat/köpt per kategori/variabel, medan PxWebApi är
 * öppet och oautentiserat. Se ARCHITECTURE.md för den fullständiga
 * motiveringen.
 *
 * SÄKERHET (BRF-023A DEL 1/2): certifikatlösenordet loggas ALDRIG, och
 * `describeScbBusinessRegistryConfigStatus()` skriver ALDRIG ut
 * certifikatets filnamn (som innehåller SCB:s API:Id, t.ex. "A01696") -
 * bara en boolesk "konfigurerat"-status.
 */
export const SCB_BUSINESS_REGISTRY_CONFIG = 'SCB_BUSINESS_REGISTRY_CONFIG';

export interface ScbBusinessRegistryConfig {
  /** Absolut eller projekt-relativ sökväg till .pfx-certifikatet. Filinnehållet loggas/skrivs ALDRIG. */
  certPath: string;
  /** Certifikatets lösenord. Loggas/skrivs ALDRIG - inte ens i felmeddelanden. */
  certPassword: string;
  baseUrl: string;
  timeoutMs: number;
  maxRequestsPerMinute: number;
}

// SCB:s dokumenterade bas-URL (secrets/scb/"Att komma igång med Apiet.pdf",
// sid 6) - override:as via SCB_FORETAGSREGISTER_BASE_URL om SCB någon gång
// ändrar den, utan att kräva en kodändring.
const DEFAULT_BASE_URL = 'https://privateapi.scb.se/nv0101/v1/sokpavar';
const DEFAULT_TIMEOUT_MS = 15_000;
// SCB:s dokumenterade gräns (samma PDF, sid 7): "10 anrop per 10 sekunder"
// => 60/minut. Ingen säkerhetsmarginal inbyggd här - se rate-limiter.ts,
// som redan är konservativ (fast minimiintervall, aldrig en burst-tillåtande
// token-bucket).
const DEFAULT_MAX_REQUESTS_PER_MINUTE = 60;

function readInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Läser konfigurationen från process.env. Returnerar `null` om
 * `SCB_FORETAGSREGISTER_CERT_PATH` och/eller `SCB_FORETAGSREGISTER_CERT_PASSWORD`
 * saknas - integrationen är då helt enkelt inte konfigurerad.
 */
export function loadScbBusinessRegistryConfig(
  env: NodeJS.ProcessEnv = process.env,
): ScbBusinessRegistryConfig | null {
  const certPath = env.SCB_FORETAGSREGISTER_CERT_PATH?.trim();
  const certPassword = env.SCB_FORETAGSREGISTER_CERT_PASSWORD;
  if (!certPath || !certPassword) {
    return null;
  }

  return {
    certPath,
    certPassword,
    baseUrl: env.SCB_FORETAGSREGISTER_BASE_URL?.trim() || DEFAULT_BASE_URL,
    timeoutMs: readInt(env.SCB_FORETAGSREGISTER_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxRequestsPerMinute: readInt(
      env.SCB_FORETAGSREGISTER_MAX_REQUESTS_PER_MINUTE,
      DEFAULT_MAX_REQUESTS_PER_MINUTE,
    ),
  };
}

/**
 * Kort, säker statustext för loggar/CLI. Skriver ALDRIG ut certifikatets
 * sökväg/filnamn (kan innehålla SCB:s API:Id) eller lösenord - bara om
 * integrationen är konfigurerad eller ej, samt bas-URL (ofarlig, redan
 * offentligt dokumenterad).
 */
export function describeScbBusinessRegistryConfigStatus(
  config: ScbBusinessRegistryConfig | null,
): string {
  if (!config) {
    return (
      'SCB Företagsregister är INTE konfigurerat (saknar ' +
      'SCB_FORETAGSREGISTER_CERT_PATH och/eller SCB_FORETAGSREGISTER_CERT_PASSWORD).'
    );
  }
  return (
    `SCB Företagsregister konfigurerat (bas-URL: ${config.baseUrl}, ` +
    `certifikat: konfigurerat, maxRequestsPerMinute: ${config.maxRequestsPerMinute}).`
  );
}
