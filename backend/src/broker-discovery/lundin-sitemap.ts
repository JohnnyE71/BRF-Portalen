import { municipalityNameToSlug } from './bjurfors-sitemap';

/**
 * BRF-115: Lundin Fastighetsbyrå (lundin.se) publicerar en egen sitemap
 * (`Sitemap:`-raden i robots.txt, BRF-102-regeln: partens EGEN katalog före
 * ett självhärlett URL-mönster). Den innehåller INGA annons-URL:er - bara
 * områdessidor `/omrade/<slug>` - och varje områdessida listar sina annonser
 * som `/beskrivning/<objekt-id>/<adress-slug>`. Annonser upptäcks därför i
 * två steg: sitemap -> områdessida(or) för kommunen -> annonslänkar.
 *
 * robots.txt (läst 2026-09-07): `Disallow: /file/` och `Disallow: /fil/pdf/`
 * - annons- och områdessidor är tillåtna, dokumentfilerna är det inte.
 */
export const LUNDIN_BROKER_KEY = 'LUNDIN';
export const LUNDIN_ORIGIN = 'https://www.lundin.se';
export const LUNDIN_SITEMAP_URL = `${LUNDIN_ORIGIN}/sitemap.xml`;

export interface LundinSitemapEntry {
  url: string;
  kind: 'AREA' | 'OTHER';
  areaSlug: string | null;
}

export function parseLundinSitemap(xml: string): LundinSitemapEntry[] {
  const entries: LundinSitemapEntry[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const url = m[1].trim();
    if (seen.has(url)) continue;
    seen.add(url);
    let pathname: string;
    try {
      const parsed = new URL(url);
      if (!/(^|\.)lundin\.se$/i.test(parsed.hostname)) continue;
      pathname = parsed.pathname.replace(/\/+$/, '');
    } catch {
      continue;
    }
    const area = /^\/omrade\/([a-z0-9-]+)$/i.exec(pathname);
    entries.push({
      url,
      kind: area ? 'AREA' : 'OTHER',
      areaSlug: area ? area[1].toLowerCase() : null,
    });
  }
  return entries;
}

export type LundinAreaResolution =
  | { status: 'RESOLVED'; municipalitySlug: string; areaUrls: string[] }
  | { status: 'UNAVAILABLE'; municipalitySlug: string; reason: string };

/**
 * Kommun -> områdessidor, ENBART ur sitemapens egna slugs:
 *  - exakt slug ("molndal", "partille", "lerum", "harryda", "kungsbacka"),
 *  - sammansatt slug som slutar på kommunens slug ("marstrand-kungalv"),
 *  - Göteborg är uppdelat i stadsdelar utan kommunnamn i slugen; de
 *    områden som bevisligen ligger i Göteborgs kommun listas explicit.
 * Ingen URL konstrueras som inte finns i sitemapen.
 */
const GOTEBORG_AREA_SLUGS: readonly string[] = [
  'innerstaden',
  'vastra-centrum',
  'ostra-centrum',
  'vastra-goteborg',
  'ostra-goteborg',
  'orgryte',
  'hisingen',
  'torslanda',
];

export function resolveLundinAreas(
  entries: readonly LundinSitemapEntry[],
  municipalityName: string,
): LundinAreaResolution {
  const municipalitySlug = municipalityNameToSlug(municipalityName);
  const areas = entries.filter((e) => e.kind === 'AREA' && e.areaSlug);
  const matched = areas.filter((e) => {
    const slug = e.areaSlug!;
    if (slug === municipalitySlug) return true;
    if (slug.endsWith(`-${municipalitySlug}`)) return true;
    if (municipalitySlug === 'goteborg' && GOTEBORG_AREA_SLUGS.includes(slug))
      return true;
    return false;
  });
  if (matched.length === 0) {
    return {
      status: 'UNAVAILABLE',
      municipalitySlug,
      reason: `Lundin har ingen områdessida för ${municipalityName} i sin sitemap.`,
    };
  }
  return {
    status: 'RESOLVED',
    municipalitySlug,
    areaUrls: matched.map((e) => e.url),
  };
}

export interface LundinListingLink {
  url: string;
  objectId: string;
  addressSlug: string;
}

/** Annonslänkar på en områdessida: `/beskrivning/<objekt-id>/<adress-slug>`. */
export function extractLundinListingLinks(
  html: string,
  origin: string = LUNDIN_ORIGIN,
): LundinListingLink[] {
  const out = new Map<string, LundinListingLink>();
  for (const m of html.matchAll(
    /href="(?:https?:\/\/(?:www\.)?lundin\.se)?(\/beskrivning\/([A-Za-z0-9]+)\/([a-z0-9-]+))\/?"/gi,
  )) {
    const url = `${origin}${m[1]}`;
    if (out.has(url)) continue;
    out.set(url, { url, objectId: m[2], addressSlug: m[3].toLowerCase() });
  }
  return [...out.values()];
}
