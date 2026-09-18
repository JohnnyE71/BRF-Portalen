/**
 * BRF-102 DEL 8/9/16/26 — parsning av EN Bjurfors-annonssida.
 *
 * Sidan bär två skilda informationslager, och vi håller dem isär:
 *   1. `application/ld+json` (schema.org RealEstateListing) - STRUKTURERAD,
 *      leverantörsoberoende data: adress, postnummer, ort, publiceringsdatum
 *      och `offers.availability`. Detta är den auktoritativa källan för
 *      annonsens status (DEL 9) - aldrig URL:ens ordval.
 *   2. Renderad HTML i `.o-columns__chunk`-block med en `h3`-rubrik och
 *      antingen en `dl.c-details` (nyckel/värde) eller fritext. Här ligger
 *      föreningsnamn, TV/bredband och dokumentlänkar.
 *
 * Parsern TOLKAR inte och gissar inte - den returnerar det sidan faktiskt
 * säger, med rå text bevarad. All klassificering sker i separata moduler.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

import * as cheerio from 'cheerio';
import { ListingStatus } from '../document-discovery/broker-municipality-discovery-logic';

export interface ParsedListingSection {
  heading: string;
  /** Nyckel/värde-par från `dl.c-details`, i sidans egen ordning. */
  details: { key: string; value: string }[];
  /** Fritextstycken under rubriken. */
  paragraphs: string[];
}

export interface ParsedDocumentLink {
  url: string;
  /** Länktexten/filnamnet som sidan visar, t.ex. "arsredovisning-ar-2025.pdf". */
  label: string;
}

export interface ParsedBjurforsListing {
  url: string;
  /** Rå `offers.availability` från schema.org, bevarad även när den är okänd. */
  rawAvailability: string | null;
  status: ListingStatus;
  streetAddress: string | null;
  postalCode: string | null;
  locality: string | null;
  /** `datePosted` - annonsens publiceringsdatum, INTE hämtningstidpunkten. */
  listingDate: Date | null;
  /** Föreningsnamnet som annonsen SJÄLV anger, ordagrant. */
  statedBrfName: string | null;
  statedOrganisationNumber: string | null;
  /** Fritexten under rubriken "TV/bredband", ordagrant. */
  telecomText: string | null;
  /** Månadsavgiften som annonsen anger, i kronor. */
  monthlyFeeSek: number | null;
  /** Fotnoten som förklarar vad avgiften innehåller - avgörande för DEL 19. */
  feeFootnote: string | null;
  documents: ParsedDocumentLink[];
  sections: ParsedListingSection[];
}

/**
 * DEL 9. schema.org-availability -> vår statusmodell.
 *
 * `PreOrder` är Bjurfors representation av "på förhand"/kommande objekt -
 * bekräftat mot en verklig annons. Ett okänt värde blir UNKNOWN och behåller
 * sin råtext; vi mappar aldrig in det i en känd status på gissning.
 */
export function mapAvailabilityToStatus(
  availability: string | null,
): ListingStatus {
  if (!availability) return 'UNKNOWN';
  const normalized = availability.toLowerCase().replace(/^.*schema\.org\//, '');
  if (normalized === 'instock' || normalized === 'limitedavailability') {
    return 'ACTIVE';
  }
  if (normalized === 'preorder' || normalized === 'backorder') {
    return 'PA_FORHAND';
  }
  if (
    normalized === 'soldout' ||
    normalized === 'discontinued' ||
    normalized === 'outofstock'
  ) {
    return 'SOLD_HISTORICAL';
  }
  return 'UNKNOWN';
}

function textOf(value: string | undefined | null): string | null {
  if (value === undefined || value === null) return null;
  const cleaned = value
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** "4 378 kr" -> 4378. Returnerar null när ingen entydig summa finns. */
export function parseSekAmount(raw: string | null): number | null {
  if (!raw) return null;
  const match = /(\d[\d\s\u00A0.]*)\s*kr/i.exec(raw.replace(/\u00A0/g, ' '));
  if (!match) return null;
  const digits = match[1].replace(/[\s.]/g, '');
  if (!/^\d+$/.test(digits)) return null;
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) ? value : null;
}

interface RealEstateListingLd {
  '@type'?: string;
  datePosted?: string;
  offers?: {
    availability?: string;
    itemOffered?: {
      address?: {
        streetAddress?: string;
        postalCode?: string;
        addressLocality?: string;
      };
    };
  };
}

function findRealEstateListing(
  $: cheerio.CheerioAPI,
): RealEstateListingLd | null {
  const blocks = $('script[type="application/ld+json"]').toArray();
  for (const block of blocks) {
    const raw = $(block).text();
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // En trasig JSON-LD-block ska aldrig fälla hela parsningen - resten av
      // sidan är fortfarande fullt användbar.
      continue;
    }
    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    for (const candidate of candidates) {
      if (
        candidate &&
        typeof candidate === 'object' &&
        (candidate as RealEstateListingLd)['@type'] === 'RealEstateListing'
      ) {
        return candidate as RealEstateListingLd;
      }
    }
  }
  return null;
}

/**
 * Läser ut annonsens innehållsblock. Varje block har en `h3`-rubrik och
 * antingen nyckel/värde-par eller fritext - vi bevarar båda formerna som de
 * är, så att en senare klassificerare alltid kan gå tillbaka till råtexten.
 */
function parseSections($: cheerio.CheerioAPI): ParsedListingSection[] {
  const sections: ParsedListingSection[] = [];
  $('.o-columns__chunk').each((_, element) => {
    const chunk = $(element);
    const heading = textOf(chunk.find('h3').first().text());
    if (!heading) return;
    const details: { key: string; value: string }[] = [];
    chunk.find('dl.c-details').each((__, list) => {
      const nodes = $(list).children().toArray();
      let pendingKey: string | null = null;
      for (const node of nodes) {
        const tag = (node as { tagName?: string }).tagName?.toLowerCase();
        if (tag === 'dt') {
          pendingKey = textOf($(node).text());
        } else if (tag === 'dd' && pendingKey) {
          const value = textOf($(node).text());
          if (value) details.push({ key: pendingKey, value });
          pendingKey = null;
        }
      }
    });
    const paragraphs = chunk
      .find('p')
      .toArray()
      .map((p) => textOf($(p).text()))
      .filter((t): t is string => t !== null);
    sections.push({ heading, details, paragraphs });
  });
  return sections;
}

function findSection(
  sections: readonly ParsedListingSection[],
  headingPattern: RegExp,
): ParsedListingSection | null {
  return sections.find((s) => headingPattern.test(s.heading)) ?? null;
}

function findDetail(
  section: ParsedListingSection | null,
  keyPattern: RegExp,
): string | null {
  if (!section) return null;
  return section.details.find((d) => keyPattern.test(d.key))?.value ?? null;
}

/**
 * DEL 19/20. Avgiftsfotnoten ("*Inkl värme, vatten, parkering ... och fiber.")
 * är det enda som avgör om månadsavgiften innehåller bredband/TV. Utan den
 * kan en avgift ALDRIG tolkas som en telekomavgift - se
 * `classifyFeeSemantics`.
 */
function extractFee($: cheerio.CheerioAPI): {
  monthlyFeeSek: number | null;
  feeFootnote: string | null;
} {
  const bodyText = textOf($('body').text()) ?? '';
  const feeMatch = /Avgift:\s*([\d\s\u00A0.]+kr)/i.exec(bodyText);
  const footnoteMatch = /\*\s*(Inkl[^*]{0,300}?\.)/i.exec(bodyText);
  return {
    monthlyFeeSek: feeMatch ? parseSekAmount(feeMatch[1]) : null,
    feeFootnote: footnoteMatch ? textOf(footnoteMatch[1]) : null,
  };
}

/**
 * DEL 26. Dokumentlänkar. Vi samlar ALLA PDF-länkar på sidan, inte bara de i
 * dokumentblocket - åtkomstkontrollen (robots) och identitetskontrollen sker
 * senare och separat, så parsern får aldrig sålla bort en länk i förväg.
 */
function extractDocuments(
  $: cheerio.CheerioAPI,
  baseUrl: string,
): ParsedDocumentLink[] {
  const seen = new Map<string, ParsedDocumentLink>();
  $('a[href]').each((_, element) => {
    const href = $(element).attr('href');
    if (!href || !/\.pdf(\?|#|$)/i.test(href)) return;
    let absolute: string;
    try {
      absolute = new URL(href, baseUrl).toString();
    } catch {
      return;
    }
    if (seen.has(absolute)) return;
    const label =
      textOf($(element).text()) ??
      decodeURIComponent(absolute.split('/').pop() ?? absolute);
    seen.set(absolute, { url: absolute, label });
  });
  return [...seen.values()];
}

export function parseBjurforsListing(
  html: string,
  url: string,
): ParsedBjurforsListing {
  const $ = cheerio.load(html);
  const sections = parseSections($);
  const ld = findRealEstateListing($);

  const rawAvailability = ld?.offers?.availability ?? null;
  const address = ld?.offers?.itemOffered?.address;
  const datePostedRaw = ld?.datePosted ?? null;
  let listingDate: Date | null = null;
  if (datePostedRaw) {
    const parsed = new Date(datePostedRaw);
    if (!Number.isNaN(parsed.getTime())) listingDate = parsed;
  }

  const associationSection = findSection(
    sections,
    /^bostadsr.ttsf.rening$|^f.rening/i,
  );
  const telecomSection = findSection(sections, /tv\s*\/\s*bredband|bredband/i);
  const fee = extractFee($);

  return {
    url,
    rawAvailability,
    status: mapAvailabilityToStatus(rawAvailability),
    streetAddress: textOf(address?.streetAddress),
    postalCode: textOf(address?.postalCode),
    locality: textOf(address?.addressLocality),
    listingDate,
    statedBrfName: findDetail(associationSection, /^namn$/i),
    statedOrganisationNumber: findDetail(
      associationSection,
      /organisationsnummer|org\.?\s*nr/i,
    ),
    telecomText: telecomSection?.paragraphs.join(' ') ?? null,
    monthlyFeeSek: fee.monthlyFeeSek,
    feeFootnote: fee.feeFootnote,
    documents: extractDocuments($, url),
    sections,
  };
}
