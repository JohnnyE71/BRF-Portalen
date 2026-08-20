/**
 * BRF-020A DEL 4: normaliserar en URL för deduplicering under crawling -
 * "undvik oändliga URL-varianter (fragments, tracking params, ...)". Ren
 * funktion, ingen nätverksåtkomst. Detta är INTE ett skydd mot en genuint
 * oändlig sida (t.ex. en kalenderarkivsida vars sidor skiljer sig åt på ett
 * MENINGSFULLT query-parameter-värde, t.ex. `?month=1`, `?month=2`, ...) -
 * det skyddet är och förblir de befintliga hårda taken
 * (`MAX_PAGES_TOTAL`/`MAX_CANDIDATES` i brf-website.provider.ts). Denna
 * funktion tar bara bort den mest triviala, garanterat betydelselösa
 * variationen (fragment, kända spårningsparametrar, avslutande snedstreck)
 * så att två länkar till EXAKT samma resurs inte räknas som två olika sidor/
 * dokument.
 */

const TRACKING_PARAM_PREFIXES = ['utm_'];
const TRACKING_PARAM_NAMES = new Set([
  'fbclid',
  'gclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    TRACKING_PARAM_NAMES.has(lower) ||
    TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix))
  );
}

export function normalizeUrlForCrawl(url: URL): string {
  const normalized = new URL(url.toString());

  // Fragment ("#sektion") laddar aldrig en annan sida/fil - ska ALDRIG
  // påverka sid-/dokumentidentitet.
  normalized.hash = '';

  const paramsToDelete: string[] = [];
  for (const key of normalized.searchParams.keys()) {
    if (isTrackingParam(key)) paramsToDelete.push(key);
  }
  for (const key of paramsToDelete) normalized.searchParams.delete(key);
  // Stabil parameterordning - "?b=1&a=2" och "?a=2&b=1" är samma resurs.
  normalized.searchParams.sort();

  // "/sida" och "/sida/" är i praktiken samma resurs på de allra flesta
  // webbservrar - men roten ("/") ska INTE trimmas till en tom sträng.
  if (normalized.pathname.length > 1 && normalized.pathname.endsWith('/')) {
    normalized.pathname = normalized.pathname.slice(0, -1);
  }

  return normalized.toString();
}
