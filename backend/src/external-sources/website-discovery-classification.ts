import { SafeFetchFailureReason } from '../document-discovery/safe-fetch/safe-http-client';
import { PageLink } from './page-content-parser';

/**
 * BRF-020A2: teknisk klassificering av EN redan hämtad webbplats-probe -
 * ren funktion, ingen nätverksåtkomst. Detta är en MÄTSPRINT (§DEL 3/6) -
 * denna modul avgör "vilken teknisk kategori tillhör den här sidan", INTE
 * "är detta BRF:ens webbplats" (det avgör oförändrad
 * `external-source-identity.ts`, som denna modul aldrig duplicerar).
 */

export type PrimaryCategory =
  | 'STATIC_OR_SSR'
  | 'JS_RENDERED'
  | 'REDIRECTED_HOSTED'
  | 'UNREACHABLE'
  | 'BLOCKED'
  | 'NON_HTML'
  | 'UNKNOWN';

export type HostingType = 'OWN_DOMAIN' | 'REDIRECTED_HOSTED' | 'UNKNOWN';
export type RenderingType = 'STATIC_OR_SSR' | 'JS_RENDERED' | 'UNKNOWN';

export interface WebsiteClassification {
  primaryCategory: PrimaryCategory;
  hostingType: HostingType;
  renderingType: RenderingType;
  reason: string;
}

// -----------------------------------------------------------------------
// JS-rendering-detektion (§DEL 6) - konservativ. Ett enda <script>-tag på
// en i övrigt innehållsrik, statisk sida ska ALDRIG räcka - se testerna.
// -----------------------------------------------------------------------

const FRAMEWORK_MARKERS: { pattern: RegExp; label: string }[] = [
  { pattern: /<app-root[\s>]/i, label: 'Angular (<app-root>)' },
  { pattern: /\bng-version=/i, label: 'Angular (ng-version)' },
  { pattern: /id=["']root["']/i, label: 'React/generisk SPA-root (#root)' },
  { pattern: /data-reactroot/i, label: 'React (data-reactroot)' },
  { pattern: /__NEXT_DATA__/i, label: 'Next.js (__NEXT_DATA__)' },
  { pattern: /__NUXT__/i, label: 'Nuxt.js (__NUXT__)' },
  { pattern: /id=["']app["']/i, label: 'Generiskt SPA-mount (#app)' },
];

// Under dessa trösklar räknas sidans SERVER-HTML som innehållsmässigt
// "tunn" - men BARA i kombination med minst en ramverksmarkör ovan
// klassificeras sidan som JS_RENDERED (§DEL 6: "en JavaScript-fil på sidan
// betyder INTE automatiskt JS_RENDERED").
const THIN_CONTENT_MAX_CHARS = 200;
const THIN_CONTENT_MAX_LINKS = 3;

export interface JsRenderingSignals {
  visibleTextLength: number;
  linkCount: number;
  scriptBundleCount: number;
  frameworkMarkersFound: string[];
  /** Tunt innehåll (kort text + få länkar) - i sig INTE en JS-slutsats, se `likelyJsRendered`. */
  contentLooksThin: boolean;
  likelyJsRendered: boolean;
}

export function detectJsRendering(
  html: string,
  parsed: { pageText: string; links: PageLink[] },
): JsRenderingSignals {
  const frameworkMarkersFound = FRAMEWORK_MARKERS.filter((m) =>
    m.pattern.test(html),
  ).map((m) => m.label);
  const scriptBundleCount = (html.match(/<script[^>]*\ssrc=/gi) ?? []).length;
  const visibleTextLength = parsed.pageText.length;
  const linkCount = parsed.links.length;

  const contentLooksThin =
    visibleTextLength < THIN_CONTENT_MAX_CHARS &&
    linkCount < THIN_CONTENT_MAX_LINKS;
  const likelyJsRendered = contentLooksThin && frameworkMarkersFound.length > 0;

  return {
    visibleTextLength,
    linkCount,
    scriptBundleCount,
    frameworkMarkersFound,
    contentLooksThin,
    likelyJsRendered,
  };
}

// -----------------------------------------------------------------------
// Hosting-jämförelse (§DEL 3: REDIRECTED_HOSTED)
// -----------------------------------------------------------------------

/**
 * Grov, medvetet enkel bas-domän (sista två DNS-etiketterna, t.ex.
 * "sbc.se" ur "hemsida.sbc.se"). Hanterar INTE flerledade publika suffix
 * (t.ex. brittiska ".co.uk") korrekt - en känd, dokumenterad approximation
 * som räcker för svenska BRF-webbplatser (`.se`/`.com`/`.nu`/...), inte en
 * generell publik-suffix-lista-implementation.
 */
function approximateBaseDomain(hostname: string): string {
  const parts = hostname.toLowerCase().split('.');
  return parts.slice(-2).join('.');
}

/** True om den slutliga värden ligger på en ANNAN bas-domän än den ursprungliga - en riktig hosting-omdirigering, inte bara http→https/www-normalisering inom samma domän. */
export function isRedirectedToOtherHost(
  originalUrl: string,
  finalUrl: string,
): boolean {
  try {
    const originalHost = approximateBaseDomain(new URL(originalUrl).hostname);
    const finalHost = approximateBaseDomain(new URL(finalUrl).hostname);
    return originalHost !== finalHost;
  } catch {
    return false;
  }
}

// -----------------------------------------------------------------------
// Probe-utfall och slutgiltig klassificering
// -----------------------------------------------------------------------

export type ProbeOutcome =
  | { kind: 'ROBOTS_DISALLOWED' }
  | {
      kind: 'FETCH_ERROR';
      reason: SafeFetchFailureReason;
      httpStatus?: number;
      message: string;
    }
  | {
      kind: 'FETCHED';
      originalUrl: string;
      finalUrl: string;
      statusCode: number;
      contentType: string;
      redirectCount: number;
      jsSignals: JsRenderingSignals;
    };

const BLOCKING_HTTP_STATUSES = new Set([401, 403, 429]);

/**
 * §DEL 3: exakt EN primär kategori per sida - "UNKNOWN är bättre än en
 * gissning" vid osäkerhet. §DEL 3 OBS: REDIRECTED_HOSTED beskriver
 * hostingformen; en samtidigt JS-renderad omdirigerad sida får
 * `primaryCategory: 'REDIRECTED_HOSTED'` MEN `renderingType: 'JS_RENDERED'`
 * som en separat egenskap - ingen dubbelräkning i sammanfattningen så länge
 * bara `primaryCategory` summeras till totalen.
 */
export function classifyWebsite(outcome: ProbeOutcome): WebsiteClassification {
  if (outcome.kind === 'ROBOTS_DISALLOWED') {
    return {
      primaryCategory: 'BLOCKED',
      hostingType: 'UNKNOWN',
      renderingType: 'UNKNOWN',
      reason: 'robots.txt förbjuder hämtning av denna sida.',
    };
  }

  if (outcome.kind === 'FETCH_ERROR') {
    if (outcome.reason === 'WRONG_CONTENT_TYPE') {
      return {
        primaryCategory: 'NON_HTML',
        hostingType: 'UNKNOWN',
        renderingType: 'UNKNOWN',
        reason: `Svaret var inte HTML (${outcome.message}).`,
      };
    }
    if (
      outcome.reason === 'HTTP_ERROR' &&
      outcome.httpStatus &&
      BLOCKING_HTTP_STATUSES.has(outcome.httpStatus)
    ) {
      return {
        primaryCategory: 'BLOCKED',
        hostingType: 'UNKNOWN',
        renderingType: 'UNKNOWN',
        reason: `HTTP ${outcome.httpStatus} - uttrycklig åtkomstblockering.`,
      };
    }
    // DNS_RESOLUTION_FAILED/TIMEOUT/NETWORK_ERROR/TOO_MANY_REDIRECTS/
    // TOO_LARGE/FORBIDDEN_URL (vår EGEN SSRF-guard, inte målets blockering)/
    // övriga HTTP-statusar (t.ex. 404/5xx) - alla tekniska
    // otillgänglighetsfall som inte är en uttrycklig blockering.
    return {
      primaryCategory: 'UNREACHABLE',
      hostingType: 'UNKNOWN',
      renderingType: 'UNKNOWN',
      reason: `${outcome.reason}: ${outcome.message}`,
    };
  }

  // kind === 'FETCHED'
  const hostedElsewhere = isRedirectedToOtherHost(
    outcome.originalUrl,
    outcome.finalUrl,
  );
  const hostingType: HostingType = hostedElsewhere
    ? 'REDIRECTED_HOSTED'
    : 'OWN_DOMAIN';
  // BRF-020A2 §DEL 3: tunt innehåll UTAN igenkänd ramverksmarkör är genuint
  // osäkert - kan vara en riktig, ovanligt kort sida ELLER en JS-app vars
  // ramverk inte fångas av FRAMEWORK_MARKERS. "UNKNOWN är bättre än en
  // gissning" - gissar INTE STATIC_OR_SSR i det läget.
  const renderingType: RenderingType = outcome.jsSignals.likelyJsRendered
    ? 'JS_RENDERED'
    : outcome.jsSignals.contentLooksThin
      ? 'UNKNOWN'
      : 'STATIC_OR_SSR';

  if (hostedElsewhere) {
    return {
      primaryCategory: 'REDIRECTED_HOSTED',
      hostingType,
      renderingType,
      reason: `Omdirigerad till en annan värd (${new URL(outcome.finalUrl).hostname}).`,
    };
  }
  if (renderingType === 'JS_RENDERED') {
    return {
      primaryCategory: 'JS_RENDERED',
      hostingType,
      renderingType,
      reason: `Tunt serverinnehåll (${outcome.jsSignals.visibleTextLength} tecken, ${outcome.jsSignals.linkCount} länkar) + ramverksmarkör (${outcome.jsSignals.frameworkMarkersFound.join(', ')}).`,
    };
  }
  if (renderingType === 'UNKNOWN') {
    return {
      primaryCategory: 'UNKNOWN',
      hostingType,
      renderingType,
      reason: `Tunt serverinnehåll (${outcome.jsSignals.visibleTextLength} tecken, ${outcome.jsSignals.linkCount} länkar) men ingen igenkänd ramverksmarkör - kan inte klassificeras säkert.`,
    };
  }
  return {
    primaryCategory: 'STATIC_OR_SSR',
    hostingType,
    renderingType,
    reason: 'Server-HTML innehåller verkligt sidinnehåll.',
  };
}
