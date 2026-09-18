/**
 * BRF-072A DEL 4: EN gemensam, försiktig URL-normalisering för att avgöra
 * om två webbadresser pekar på "samma webbplats" - används BÅDE för
 * SAME_AS_CURRENT-klassificering (website-review) och kan återanvändas av
 * annan kod som behöver samma jämförelse. Bygger MEDVETET inte vidare på
 * `normalizeUrlForCrawl()` (document-discovery/providers/normalize-url.ts)
 * - den funktionen har ett annat syfte (sid-/dokument-dedup under crawling,
 * tar bort spårningsparametrar men rör aldrig scheme/www) och att återanvända
 * den hade krävt att ändra dess redan etablerade beteende för ett orelaterat
 * ändamål.
 *
 * VIKTIGT (DEL 4): normaliseringen är MEDVETET försiktig med path -
 * `example.se/brf-a` och `example.se/brf-b` ska ALDRIG betraktas som samma
 * webbplats (delade plattformar som HSB/Riksbyggen/SBC/Bostadsrätterna
 * hostar många olika föreningar under samma domän, bara särskiljda av path).
 * Endast scheme, hostname (case + www-prefix + IDN/punycode), trailing
 * slash och standardport normaliseras - path/query/fragment jämförs EFTER
 * att endast trivial normalisering (trailing slash) gjorts på dem.
 */

export interface NormalizedWebsite {
  /** Den fullständigt normaliserade strängen - används som jämförelsenyckel. */
  key: string;
  hostname: string;
}

function stripWww(hostname: string): string {
  return hostname.startsWith('www.') ? hostname.slice(4) : hostname;
}

function isDefaultPort(protocol: string, port: string): boolean {
  if (port === '') return true;
  return (
    (protocol === 'http:' && port === '80') ||
    (protocol === 'https:' && port === '443')
  );
}

/**
 * DEL 4: scheme (http/https) normaliseras BORT ur jämförelsen - båda är
 * redan tillåtna (se url-guard.ts ALLOWED_PROTOCOLS) och en förening som
 * bytt från http till https (eller tvärtom) har inte bytt WEBBPLATS. `new
 * URL(...)` konverterar automatiskt en Unicode-hostname till Punycode
 * (verifierat i result-classification.ts, öppettider.nu-fallet) - ingen
 * separat IDN-hantering behövs här.
 */
export function normalizeWebsiteUrl(rawUrl: string): NormalizedWebsite | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const hostname = stripWww(url.hostname.toLowerCase());
  if (!hostname) return null;

  // Trailing slash: "/" (roten) och "" är samma resurs; en icke-rot path med
  // avslutande snedstreck ("/brf-a/") räknas som samma som utan ("/brf-a") -
  // samma etablerade princip som normalizeUrlForCrawl() redan använder.
  let pathname = url.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  if (pathname === '') pathname = '/';

  // Query/fragment: en webbplatsIDENTITET (till skillnad från en specifik
  // sida) påverkas inte av spårningsparametrar/ankare - men fullständig
  // query bevaras ändå (INTE samma selektiva tracking-lista som
  // normalizeUrlForCrawl) eftersom ett query-parameter i undantagsfall FÅR
  // vara meningsbärande för en delad plattform (t.ex. ett förenings-id) -
  // DEL 4:s försiktighetsprincip väger tyngre här än bekvämlighet.
  const search = url.search;

  const portPart = isDefaultPort(url.protocol, url.port) ? '' : `:${url.port}`;

  return {
    key: `${hostname}${portPart}${pathname}${search}`,
    hostname,
  };
}

/**
 * DEL 4/5: true ENDAST om båda URL:er är giltiga och normaliserar till
 * exakt samma nyckel (hostname+port+path+query, scheme/www/trailing-slash-
 * okänsligt). `null`/ogiltiga URL:er är ALDRIG "samma" som något (även inte
 * som en annan null) - en explicit "vet inte" ska aldrig tolkas som en
 * match.
 */
export function isSameWebsite(
  urlA: string | null | undefined,
  urlB: string | null | undefined,
): boolean {
  if (!urlA || !urlB) return false;
  const a = normalizeWebsiteUrl(urlA);
  const b = normalizeWebsiteUrl(urlB);
  if (!a || !b) return false;
  return a.key === b.key;
}
