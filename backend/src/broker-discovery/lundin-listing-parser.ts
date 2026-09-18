import type { ListingStatus } from '../document-discovery/broker-municipality-discovery-logic';
import type { ParsedDocumentLink } from './bjurfors-listing-parser';
import { LUNDIN_ORIGIN } from './lundin-sitemap';

/**
 * BRF-115: deterministisk parser för en Lundin-annons (lundin.se/beskrivning/...).
 * Verifierad mot en riktig annons 2026-09-07: adress i `<h1>`, föreningen i
 * `<div class="assoc"><i>Brf ...</i>` och i stycket "Allmänt om föreningen:
 * Brf X äger och förvaltar ...", dokument som `<a class="doc-lnk"
 * href="/fil/pdf/..." title="Årsredovisning 2025 - BRF X">`. Inget JSON-LD.
 * Parsern gissar aldrig: saknas ett fält blir det null.
 */
export interface ParsedLundinListing {
  url: string;
  status: ListingStatus;
  rawAvailability: string | null;
  streetAddress: string | null;
  locality: string | null;
  statedBrfName: string | null;
  /**
   * BRF-115: ALLA namnvarianter sidan anger (assoc-blocket, "Allmänt om
   * föreningen", dokumenttitlar), i prioritetsordning. Samma förening kan
   * stavas olika på samma sida ("Brf dalén nr 26" / "Brf Dalen nr 26" /
   * "BRF Dalen 26") - identiteten prövas mot var och en.
   */
  statedBrfNames: string[];
  statedOrganisationNumber: string | null;
  documents: ParsedDocumentLink[];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  aring: 'å',
  Aring: 'Å',
  auml: 'ä',
  Auml: 'Ä',
  ouml: 'ö',
  Ouml: 'Ö',
  eacute: 'é',
  Eacute: 'É',
  uuml: 'ü',
  Uuml: 'Ü',
};

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name] ?? whole);
}

function stripTags(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function textOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = stripTags(value);
  return cleaned.length > 0 ? cleaned : null;
}

function absoluteUrl(href: string, origin: string): string | null {
  try {
    return new URL(decodeHtmlEntities(href), origin).toString();
  } catch {
    return null;
  }
}

/** Dokumentlänkar: `a.doc-lnk`, eller varje länk vars mål är en PDF/`/fil/pdf/`-fil. */
export function extractLundinDocumentLinks(
  html: string,
  origin: string = LUNDIN_ORIGIN,
): ParsedDocumentLink[] {
  const out = new Map<string, ParsedDocumentLink>();
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1];
    const inner = m[2];
    const href = /href="([^"]+)"/i.exec(attrs)?.[1];
    if (!href) continue;
    const isDocLink =
      /class="[^"]*\bdoc-lnk\b[^"]*"/i.test(attrs) ||
      /\/fil\/pdf\//i.test(href) ||
      /\.pdf(\?|#|$)/i.test(href);
    if (!isDocLink) continue;
    const url = absoluteUrl(href, origin);
    if (!url || out.has(url)) continue;
    const title = /title="([^"]*)"/i.exec(attrs)?.[1];
    const label =
      textOrNull(title) ?? textOrNull(inner) ?? url.split('/').pop() ?? url;
    out.set(url, { url, label });
  }
  return [...out.values()];
}

/**
 * Föreningsnamn: (1) `class="assoc"><i>...</i>`, (2) "Allmänt om föreningen:
 * <Brf X> äger/förvaltar", (3) dokumenttitel "... - BRF X". Namnet
 * normaliseras till formen sidan anger; matchningen mot registret gör
 * sedan sin egen normalisering (bjurfors-brf-matching).
 */
export function extractLundinStatedBrfNames(
  html: string,
  documents: readonly ParsedDocumentLink[],
): string[] {
  const out: string[] = [];
  const push = (v: string | null) => {
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  const assoc = /class="assoc"[^>]*>\s*<i>([^<]{2,80})<\/i>/i.exec(html);
  const fromAssoc = textOrNull(assoc?.[1]);
  if (fromAssoc && /\b(brf|bostadsr)/i.test(fromAssoc)) push(fromAssoc);

  const decoded = decodeHtmlEntities(html);
  const general =
    /Allm[äa]nt om f[öo]reningen:?<\/span>\s*<span>\s*((?:Brf|BRF|Bostadsrättsföreningen)\s[^<.]{2,80}?)\s+(?:äger|förvaltar|är|har|bildades)\b/i.exec(
      decoded,
    );
  push(textOrNull(general?.[1]));

  for (const doc of documents) {
    const m = /-\s*((?:BRF|Brf|Bostadsrättsföreningen)\s+[^-]{2,60})$/i.exec(
      doc.label.trim(),
    );
    if (m) push(textOrNull(m[1]));
  }
  if (out.length === 0 && fromAssoc) push(fromAssoc);
  return out;
}

export function extractLundinStatedBrfName(
  html: string,
  documents: readonly ParsedDocumentLink[],
): string | null {
  return extractLundinStatedBrfNames(html, documents)[0] ?? null;
}

export function parseLundinListing(
  html: string,
  url: string,
): ParsedLundinListing {
  const documents = extractLundinDocumentLinks(html, LUNDIN_ORIGIN);
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  const streetAddress = textOrNull(h1);

  // Ort ur <title> "Mölndals Innerstad, 132 kvm, Växthusgatan 20B - Lundin ..."
  // - första ledet är område/ort, inte alltid kommunen; används bara som svag signal.
  const title = textOrNull(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]);
  const locality = title ? (title.split(',')[0]?.trim() ?? null) : null;

  const orgMatch =
    /org(?:\.|anisations)?\s*-?\s*n(?:r|ummer)[^0-9]{0,20}(\d{6}\s?-?\s?\d{4})/i.exec(
      html,
    );
  const statedOrganisationNumber = orgMatch
    ? orgMatch[1].replace(/\s/g, '')
    : null;

  const soldBadge =
    /class="[^"]*\b(sold|sald|s[åa]ld)\b[^"]*"|>\s*S[åa]ld\s*</i.test(html);
  const availability =
    /"availability"\s*:\s*"([^"]+)"/i.exec(html)?.[1] ?? null;
  const status: ListingStatus = availability
    ? mapAvailability(availability)
    : soldBadge
      ? 'SOLD_HISTORICAL'
      : 'ACTIVE';

  return {
    url,
    status,
    rawAvailability: availability,
    streetAddress,
    locality: locality && locality.length <= 60 ? locality : null,
    statedBrfName: extractLundinStatedBrfNames(html, documents)[0] ?? null,
    statedBrfNames: extractLundinStatedBrfNames(html, documents),
    statedOrganisationNumber,
    documents,
  };
}

function mapAvailability(value: string): ListingStatus {
  const normalized = value.toLowerCase().replace(/^.*schema\.org\//, '');
  if (normalized === 'instock' || normalized === 'limitedavailability')
    return 'ACTIVE';
  if (normalized === 'preorder' || normalized === 'backorder')
    return 'PA_FORHAND';
  if (
    normalized === 'soldout' ||
    normalized === 'discontinued' ||
    normalized === 'outofstock'
  )
    return 'SOLD_HISTORICAL';
  return 'UNKNOWN';
}
