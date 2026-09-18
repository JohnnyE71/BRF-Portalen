/**
 * Läser Lantmäteriet-konfiguration ENDAST från miljövariabler. Inga
 * credentials hårdkodas, loggas, returneras från endpoints eller
 * dokumenteras (se CLAUDE.md, permanent regel om Lantmäteriet-secrets).
 *
 * BRF-103A (capability probe) omfattar ENDAST verifieringsmiljön. En
 * produktionsuppsättning (`LANTMATERIET_PROD_*`) finns medvetet INTE här
 * ännu - den kräver ett eget, uttryckligt sprintbeslut. FAIL-SAFE följer
 * samma princip som Bolagsverket-integrationen: `LANTMATERIET_ENV` måste
 * vara exakt "verification" för att integrationen ska anses konfigurerad;
 * allt annat (saknat, tomt, "production", felstavat) ger `null`, aldrig en
 * implicit miljöväxling.
 *
 * `loadLantmaterietConfig()` kastar ALDRIG - den returnerar `null` om något
 * obligatoriskt saknas, så att build/tester/övriga flöden fungerar helt
 * normalt utan riktiga credentials.
 */
export type LantmaterietEnvironmentName = 'verification';

/**
 * Hur klient-credentials skickas till token-endpointen. Lantmäteriets
 * API Manager är WSO2-baserad, där `Authorization: Basic base64(key:secret)`
 * är standardvägen - men RFC 6749 §2.3.1 tillåter även client_id/
 * client_secret i request-body. Vilken variant som FAKTISKT accepteras
 * fastställs empiriskt av capability-proben, aldrig genom antagande.
 */
export type LantmaterietClientAuthMethod = 'basic' | 'body';

/** DI-token för den (ev. null, om inte konfigurerad) LantmaterietConfig. */
export const LANTMATERIET_CONFIG = 'LANTMATERIET_CONFIG';

export interface LantmaterietConfig {
  environment: LantmaterietEnvironmentName;
  consumerKey: string;
  consumerSecret: string;
  tokenUrl: string;
  belagenhetsadressBaseUrl: string;
  /**
   * BRF-117B: Byggnad Direkt v3 och Fastighetsindelning Direkt (OGC API
   * Features) är EGNA produkter/prenumerationer, separata från
   * Belägenhetsadress - `null` betyder "inte konfigurerad", vilket måste
   * hanteras precis som en overifierad/oprenumererad produkt (BRF-103A:s
   * "ett giltigt token bevisar inte produktåtkomst") och aldrig antas
   * fungera bara för att Belägenhetsadress gör det.
   */
  byggnadBaseUrl: string | null;
  /** T.ex. "https://api-ver.lantmateriet.se/ogc-features/v1" (utan produktsegment). */
  ogcFeaturesBaseUrl: string | null;
  /** Tomt = ingen scope-parameter skickas. */
  scope: string;
  timeoutMs: number;
  maxRequestsPerMinute: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_REQUESTS_PER_MINUTE = 30;

function readInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** De obligatoriska variabelnamnen - används ENDAST för felmeddelanden, aldrig för att läsa värden. */
export const REQUIRED_LANTMATERIET_VARIABLES = [
  'LANTMATERIET_VER_CONSUMER_KEY',
  'LANTMATERIET_VER_CONSUMER_SECRET',
  'LANTMATERIET_VER_TOKEN_URL',
  'LANTMATERIET_VER_BELAGENHETSADRESS_BASE_URL',
] as const;

export function loadLantmaterietConfig(
  env: NodeJS.ProcessEnv = process.env,
): LantmaterietConfig | null {
  if (env.LANTMATERIET_ENV?.trim() !== 'verification') {
    return null;
  }

  const consumerKey = env.LANTMATERIET_VER_CONSUMER_KEY?.trim();
  const consumerSecret = env.LANTMATERIET_VER_CONSUMER_SECRET?.trim();
  const tokenUrl = env.LANTMATERIET_VER_TOKEN_URL?.trim();
  const belagenhetsadressBaseUrl =
    env.LANTMATERIET_VER_BELAGENHETSADRESS_BASE_URL?.trim();

  if (
    !consumerKey ||
    !consumerSecret ||
    !tokenUrl ||
    !belagenhetsadressBaseUrl
  ) {
    return null;
  }

  return {
    environment: 'verification',
    consumerKey,
    consumerSecret,
    tokenUrl,
    belagenhetsadressBaseUrl,
    byggnadBaseUrl: env.LANTMATERIET_VER_BYGGNAD_BASE_URL?.trim() || null,
    ogcFeaturesBaseUrl:
      env.LANTMATERIET_VER_OGC_FEATURES_BASE_URL?.trim() || null,
    scope: env.LANTMATERIET_VER_SCOPE?.trim() ?? '',
    timeoutMs: readInt(env.LANTMATERIET_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxRequestsPerMinute: readInt(
      env.LANTMATERIET_MAX_REQUESTS_PER_MINUTE,
      DEFAULT_MAX_REQUESTS_PER_MINUTE,
    ),
  };
}

/**
 * Vilka av de obligatoriska variablerna som saknas/är tomma. Returnerar
 * ENDAST variabelNAMN, aldrig värden - säker att skriva ut i CLI/logg.
 */
export function missingLantmaterietVariables(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return REQUIRED_LANTMATERIET_VARIABLES.filter(
    (name) => !env[name]?.trim(),
  ).slice();
}

/**
 * Kort, säker statustext för loggar/CLI - visar ALDRIG credential-värden.
 * Consumer key/secret redovisas endast som "<configured>".
 */
export function describeLantmaterietConfigStatus(
  config: LantmaterietConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!config) {
    const missing = missingLantmaterietVariables(env);
    if (env.LANTMATERIET_ENV?.trim() !== 'verification') {
      return (
        'Lantmäteriet är INTE konfigurerat: LANTMATERIET_ENV måste vara exakt ' +
        '"verification" (BRF-103A stödjer endast verifieringsmiljön).'
      );
    }
    return (
      'Lantmäteriet är INTE konfigurerat för miljön "verification" ' +
      `(saknar: ${missing.join(', ')}).`
    );
  }
  return [
    `Lantmäteriet konfigurerat (miljö: ${config.environment}).`,
    'LANTMATERIET_VER_CONSUMER_KEY=<configured>',
    'LANTMATERIET_VER_CONSUMER_SECRET=<configured>',
    `LANTMATERIET_VER_TOKEN_URL=${config.tokenUrl}`,
    `LANTMATERIET_VER_BELAGENHETSADRESS_BASE_URL=${config.belagenhetsadressBaseUrl}`,
    `LANTMATERIET_VER_BYGGNAD_BASE_URL=${config.byggnadBaseUrl ?? '<ej konfigurerad>'}`,
    `LANTMATERIET_VER_OGC_FEATURES_BASE_URL=${config.ogcFeaturesBaseUrl ?? '<ej konfigurerad>'}`,
    `timeoutMs: ${config.timeoutMs}, maxRequestsPerMinute: ${config.maxRequestsPerMinute}`,
  ].join('\n');
}
