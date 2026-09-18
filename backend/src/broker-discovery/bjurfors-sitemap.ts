/**
 * BRF-102 DEL 6 — URL-upplösning för Bjurfors, UTAN gissade slugs.
 *
 * BRF-099B löste kommun-URL:en genom att pröva sig fram, och en gissad
 * områdesslug (`partille-centrum`) gav 404. Den vägen är permanent stängd
 * här: samtliga URL:er i denna modul kommer från Bjurfors EGEN sitemap, som
 * deras robots.txt uttryckligen pekar ut. Vi konstruerar aldrig en
 * områdes-URL, och en kommun vars slug inte FAKTISKT förekommer i sitemapen
 * klassificeras som UNAVAILABLE i stället för att prövas mot nätverket.
 *
 * Annons-URL:erna har en stabil, deterministisk form:
 *   /sv/tillsalu/{region}/{kommun}/{område}/{adress}/
 * Djupet bär betydelse: 2 = kommunindex, 3 = områdesindex, 4 = enskild annons.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

export const BJURFORS_ORIGIN = 'https://www.bjurfors.se';
export const BJURFORS_SITEMAP_URL = `${BJURFORS_ORIGIN}/sitemap.xml`;
/** Alla annonser ligger under denna prefix - inget annat är en annons. */
const LISTING_PREFIX = '/sv/tillsalu/';

export type BjurforsUrlKind =
  /** /sv/tillsalu/{region}/{kommun}/ */
  | 'MUNICIPALITY_INDEX'
  /** /sv/tillsalu/{region}/{kommun}/{område}/ */
  | 'AREA_INDEX'
  /** /sv/tillsalu/{region}/{kommun}/{område}/{adress}/ */
  | 'LISTING'
  /** Något annat under /sv/tillsalu/ - ignoreras. */
  | 'OTHER';

export interface BjurforsSitemapEntry {
  url: string;
  kind: BjurforsUrlKind;
  region: string | null;
  municipalitySlug: string | null;
  areaSlug: string | null;
  addressSlug: string | null;
  /** `lastmod` från sitemapen, när den finns. Aldrig gissad. */
  lastModified: Date | null;
}

/**
 * Kommunnamn -> slug. Ren, deterministisk translitterering: å/ä -> a,
 * ö -> o, é -> e. Resultatet är en HYPOTES som alltid ska verifieras mot
 * sitemapens faktiska innehåll (se `resolveMunicipality`) - aldrig en
 * färdig URL att hämta.
 */
export function municipalityNameToSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[åä]/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/[éè]/g, 'e')
    .replace(/[üû]/g, 'u')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Samma translitterering för en gatuadress. Används för att jämföra
 * registrets adress mot annons-URL:ens adressslug - båda normaliseras med
 * exakt samma funktion, så jämförelsen aldrig blir asymmetrisk.
 *
 * SIFFROR BEVARAS. "Göteborgsvägen 43" och "Göteborgsvägen 45" är två skilda,
 * samtidigt existerande föreningar i Sävedalen (verifierat i registret) - att
 * strippa husnumret skulle slå ihop dem.
 */
export function addressToSlug(address: string): string {
  return municipalityNameToSlug(address);
}

function parsePathSegments(url: string): string[] | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin.toLowerCase() !== BJURFORS_ORIGIN) return null;
  if (!parsed.pathname.startsWith(LISTING_PREFIX)) return null;
  return parsed.pathname
    .slice(LISTING_PREFIX.length)
    .split('/')
    .filter((segment) => segment.length > 0);
}

/** Klassificerar en URL utifrån dess DJUP - aldrig utifrån dess ordval. */
export function classifyBjurforsUrl(url: string): BjurforsSitemapEntry | null {
  const segments = parsePathSegments(url);
  if (!segments) return null;
  const base = {
    url,
    region: segments[0] ?? null,
    municipalitySlug: segments[1] ?? null,
    areaSlug: segments[2] ?? null,
    addressSlug: segments[3] ?? null,
    lastModified: null,
  };
  if (segments.length === 2) return { ...base, kind: 'MUNICIPALITY_INDEX' };
  if (segments.length === 3) return { ...base, kind: 'AREA_INDEX' };
  if (segments.length === 4) return { ...base, kind: 'LISTING' };
  return { ...base, kind: 'OTHER' };
}

/**
 * Tolkar sitemap-XML. Medvetet en enkel, tolerant extraktion i stället för en
 * full XML-parser: filen är ~6,5 MB och vi behöver bara `<loc>`/`<lastmod>`.
 * Poster utanför /sv/tillsalu/ (bloggar, kontorssidor, utlandssidor) sållas
 * bort direkt så att inget onödigt bärs vidare.
 */
export function parseBjurforsSitemap(xml: string): BjurforsSitemapEntry[] {
  const entries: BjurforsSitemapEntry[] = [];
  const urlBlock = /<url>([\s\S]*?)<\/url>/g;
  let match: RegExpExecArray | null;
  while ((match = urlBlock.exec(xml)) !== null) {
    const block = match[1];
    const loc = /<loc>([^<]+)<\/loc>/.exec(block)?.[1]?.trim();
    if (!loc) continue;
    const classified = classifyBjurforsUrl(loc);
    if (!classified || classified.kind === 'OTHER') continue;
    const lastmodRaw = /<lastmod>([^<]+)<\/lastmod>/.exec(block)?.[1]?.trim();
    let lastModified: Date | null = null;
    if (lastmodRaw) {
      const parsed = new Date(lastmodRaw);
      if (!Number.isNaN(parsed.getTime())) lastModified = parsed;
    }
    entries.push({ ...classified, lastModified });
  }
  return entries;
}

export type MunicipalityResolution =
  | {
      status: 'RESOLVED';
      municipalitySlug: string;
      region: string;
      indexUrl: string;
      listingUrls: string[];
      areaIndexUrls: string[];
    }
  | {
      status: 'UNAVAILABLE';
      /** Varför kommunen inte kunde lösas - alltid konkret, aldrig "okänt". */
      reason: string;
      attemptedSlug: string;
    };

/**
 * DEL 6. Löser en kommun mot sitemapens FAKTISKA innehåll.
 *
 * Kommunen anses löst först när dess slug bevisligen förekommer i sitemapen.
 * Saknas den returneras UNAVAILABLE - vi provar aldrig alternativa stavningar
 * mot nätverket, och vi bygger aldrig en index-URL som sitemapen inte redan
 * innehåller. Det är skillnaden mot BRF-099B:s gissade slug som gav 404.
 *
 * En kommun kan legitimt sakna kommunindex men ändå ha annonser (Bjurfors
 * publicerar inte alltid alla nivåer); index-URL:en härleds då från den
 * region annonserna faktiskt ligger i, inte från en gissning.
 */
export function resolveMunicipality(
  entries: readonly BjurforsSitemapEntry[],
  municipalityName: string,
): MunicipalityResolution {
  const slug = municipalityNameToSlug(municipalityName);
  if (!slug) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Kommunnamnet gav ingen användbar slug.',
      attemptedSlug: slug,
    };
  }
  const matching = entries.filter((e) => e.municipalitySlug === slug);
  if (matching.length === 0) {
    return {
      status: 'UNAVAILABLE',
      reason: `Bjurfors sitemap innehåller inga objekt för kommunslug "${slug}". Ingen URL gissas.`,
      attemptedSlug: slug,
    };
  }
  const region = matching.find((e) => e.region)?.region;
  if (!region) {
    return {
      status: 'UNAVAILABLE',
      reason: `Kommunslug "${slug}" saknar region i sitemapen.`,
      attemptedSlug: slug,
    };
  }
  const explicitIndex = matching.find((e) => e.kind === 'MUNICIPALITY_INDEX');
  return {
    status: 'RESOLVED',
    municipalitySlug: slug,
    region,
    indexUrl:
      explicitIndex?.url ??
      `${BJURFORS_ORIGIN}${LISTING_PREFIX}${region}/${slug}/`,
    listingUrls: matching.filter((e) => e.kind === 'LISTING').map((e) => e.url),
    areaIndexUrls: matching
      .filter((e) => e.kind === 'AREA_INDEX')
      .map((e) => e.url),
  };
}

/**
 * Länkar på kommunindexsidan som pekar på en enskild annons i SAMMA kommun.
 *
 * Sidan är renderad HTML utan strukturerad data, så vi läser bara ut
 * href-attributen och klassificerar dem med exakt samma djupregel som
 * sitemapen - ingen egen, avvikande tolkning. Länkar till andra kommuner
 * ignoreras: kontorssidan för en kommun listar bevisligen även objekt i
 * grannkommuner (BRF-099B DEL 8).
 */
export function extractListingLinksFromIndexHtml(
  html: string,
  municipalitySlug: string,
): string[] {
  const found = new Set<string>();
  const hrefPattern = /href="([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = hrefPattern.exec(html)) !== null) {
    const raw = match[1];
    if (!raw.includes(LISTING_PREFIX)) continue;
    const absolute = raw.startsWith('http')
      ? raw
      : `${BJURFORS_ORIGIN}${raw.startsWith('/') ? '' : '/'}${raw}`;
    const classified = classifyBjurforsUrl(absolute);
    if (!classified || classified.kind !== 'LISTING') continue;
    if (classified.municipalitySlug !== municipalitySlug) continue;
    found.add(classified.url);
  }
  return [...found];
}
