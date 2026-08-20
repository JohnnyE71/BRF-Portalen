/**
 * Läser Bolagsverket-konfiguration ENDAST från miljövariabler. Inga
 * credentials hårdkodas eller loggas.
 *
 * TEST/PRODUKTION (uppdrag efter Sprint 1): Bolagsverket har bekräftat
 * separata applikationer/credentials för test ("accept2") och produktion.
 * `BOLAGSVERKET_ENVIRONMENT` styr vilken uppsättning som används -
 * `BOLAGSVERKET_TEST_*` respektive `BOLAGSVERKET_PROD_*`. FAIL-SAFE: endast
 * den exakta strängen "production" väljer produktion; allt annat (saknat,
 * tomt, felstavat) faller tillbaka till test. Produktion väljs ALDRIG
 * implicit, och faller ALDRIG tillbaka till test-credentials om
 * produktionsvariablerna saknas - då är integrationen helt enkelt inte
 * konfigurerad (`loadBolagsverketConfig` returnerar `null`).
 *
 * `loadBolagsverketConfig()` kastar ALDRIG - den returnerar `null` om
 * konfigurationen för den valda miljön saknas/är ofullständig, så att resten
 * av applikationen (build, tester, discovery-körningar) fungerar helt
 * normalt utan riktiga credentials. Anropande kod (t.ex. pilot-kommandot)
 * ansvarar för att ge ett tydligt användarmeddelande när konfigurationen
 * saknas.
 */
export type BolagsverketEnvironmentName = 'test' | 'production';

/** DI-token för den (ev. null, om inte konfigurerad) BolagsverketConfig - se bolagsverket.module.ts. */
export const BOLAGSVERKET_CONFIG = 'BOLAGSVERKET_CONFIG';

export interface BolagsverketConfig {
  environment: BolagsverketEnvironmentName;
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  apiBaseUrl: string;
  /** Tomt = ingen scope-parameter skickas. */
  scope: string;
  timeoutMs: number;
  maxRequestsPerMinute: number;
  /** Fjärrbrytare för den (medvetet inaktiva) dokumentlista-providern. */
  documentDiscoveryEnabled: boolean;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REQUESTS_PER_MINUTE = 30;

function readInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * FAIL-SAFE miljöval: ENDAST exakt "production" (efter trim) väljer
 * produktion. Allt annat - saknat, tomt, "prod", felstavat, fel skiftläge -
 * ger "test". Detta är den enda platsen i koden som avgör vilken miljö som
 * är aktiv.
 */
function resolveEnvironmentName(
  env: NodeJS.ProcessEnv,
): BolagsverketEnvironmentName {
  return env.BOLAGSVERKET_ENVIRONMENT?.trim() === 'production'
    ? 'production'
    : 'test';
}

type EnvPrefix = 'TEST' | 'PROD';

function prefixForEnvironment(
  environment: BolagsverketEnvironmentName,
): EnvPrefix {
  return environment === 'production' ? 'PROD' : 'TEST';
}

interface Credentials {
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  apiBaseUrl: string;
  scope: string;
}

/** Läser de fyra obligatoriska + en valfri variabel för given miljö-prefix. Ingen fallback till en annan miljös variabler. */
function readCredentials(
  env: NodeJS.ProcessEnv,
  prefix: EnvPrefix,
): Credentials | null {
  const clientId = env[`BOLAGSVERKET_${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = env[`BOLAGSVERKET_${prefix}_CLIENT_SECRET`]?.trim();
  const tokenUrl = env[`BOLAGSVERKET_${prefix}_TOKEN_URL`]?.trim();
  const apiBaseUrl = env[`BOLAGSVERKET_${prefix}_API_BASE_URL`]?.trim();

  if (!clientId || !clientSecret || !tokenUrl || !apiBaseUrl) {
    return null;
  }

  return {
    clientId,
    clientSecret,
    tokenUrl,
    apiBaseUrl,
    scope: env[`BOLAGSVERKET_${prefix}_SCOPE`]?.trim() ?? '',
  };
}

/** Namnen på de obligatoriska variablerna för given miljö-prefix - används endast för felmeddelanden, aldrig för att läsa värden. */
function requiredVariableNames(prefix: EnvPrefix): string[] {
  return [
    `BOLAGSVERKET_${prefix}_CLIENT_ID`,
    `BOLAGSVERKET_${prefix}_CLIENT_SECRET`,
    `BOLAGSVERKET_${prefix}_TOKEN_URL`,
    `BOLAGSVERKET_${prefix}_API_BASE_URL`,
  ];
}

/**
 * Läser konfigurationen från process.env. Returnerar `null` om någon
 * obligatorisk credential/URL saknas för den (fail-safe) valda miljön - se
 * `requiredVariableNames()`/`describeBolagsverketConfigStatus()` för vilka.
 */
export function loadBolagsverketConfig(
  env: NodeJS.ProcessEnv = process.env,
): BolagsverketConfig | null {
  const environment = resolveEnvironmentName(env);
  const credentials = readCredentials(env, prefixForEnvironment(environment));
  if (!credentials) {
    return null;
  }

  return {
    environment,
    ...credentials,
    timeoutMs: readInt(env.BOLAGSVERKET_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxRequestsPerMinute: readInt(
      env.BOLAGSVERKET_MAX_REQUESTS_PER_MINUTE,
      DEFAULT_MAX_REQUESTS_PER_MINUTE,
    ),
    documentDiscoveryEnabled:
      env.BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED?.trim() === 'true',
  };
}

/**
 * Kort, säker statustext för loggar/CLI - visar ALDRIG credential-värden.
 * Anger explicit vilken miljö som är (eller skulle vara) aktiv och vilka
 * variabelnamn som förväntas för den, så ett driftsatt "not configured"-läge
 * går att åtgärda utan att gissa.
 */
export function describeBolagsverketConfigStatus(
  config: BolagsverketConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!config) {
    const environment = resolveEnvironmentName(env);
    const prefix = prefixForEnvironment(environment);
    return (
      `Bolagsverket är INTE konfigurerat för miljön "${environment}" ` +
      `(saknar en eller flera av: ${requiredVariableNames(prefix).join(', ')}).`
    );
  }
  return (
    `Bolagsverket konfigurerat (miljö: ${config.environment}, ` +
    `bas-URL: ${config.apiBaseUrl}, maxRequestsPerMinute: ${config.maxRequestsPerMinute}).`
  );
}
