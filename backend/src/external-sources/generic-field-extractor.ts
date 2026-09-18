import { ExternalSourceFieldName } from '../../generated/prisma/client';
import { containsAnnualReportKeyword } from '../document-discovery/providers/candidate-scoring';
import {
  ContentBlock,
  PageLink,
  splitIntoSentences,
} from './page-content-parser';

/**
 * Generiskt extraktionslager (sprintkrav: "Bygg inte site-specifika
 * scrapers för tio sajter direkt... Börja med ett generiskt
 * extraktionslager"). Rena, deterministiska regex/nyckelordsregler - ingen
 * AI/LLM, samma stil som candidate-scoring.ts. Körs mot REDAN parsat
 * sidinnehåll (page-content-parser.ts sköter cheerio-parsningen), så filen
 * är testbar utan DOM.
 *
 * Detta är en MVP - inte tänkt att vara perfekt för alla webbplatser. Målet
 * är att hitta uppenbara, tydligt formulerade uppgifter; svagare/tvetydiga
 * träffar hoppas hellre över än gissas fram (samma "precision > recall"-
 * princip som document-discovery).
 *
 * BRF-015 DEL A: RENOVATION_INFO/PARKING/MANAGING_AGENT fångade tidigare
 * ofta menytext eftersom de sökte i hela sidans PLATTA text med ett fast
 * teckenfönster (t.ex. "RenoveringParkeringNycklarBlanketterTvättVem ansva"
 * - verkligt brus piloten hittade på brfantennen.se). De söker nu i stället
 * block-för-block (nav/header/footer redan bortfiltrerat av
 * page-content-parser.ts) och returnerar högst EN hel mening/label-värde,
 * aldrig ett godtyckligt teckenfönster. E-post/telefon/lägenhetsantal/
 * byggår/bredband/TV/dokumentlänkar är OFÖRÄNDRADE (de var redan
 * tillförlitliga och söker fortsatt i hela sidans text/länklista).
 */

export interface ExtractedFieldCandidate {
  fieldName: ExternalSourceFieldName;
  rawValue: string;
}

export interface GenericExtractionInput {
  pageText: string;
  blocks: ContentBlock[];
  links: PageLink[];
}

const MAX_RAW_VALUE_LENGTH = 200;

function truncate(value: string): string {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length > MAX_RAW_VALUE_LENGTH
    ? `${trimmed.slice(0, MAX_RAW_VALUE_LENGTH)}…`
    : trimmed;
}

function firstMatch(text: string, pattern: RegExp): RegExpMatchArray | null {
  return text.match(pattern);
}

function extractEmail(input: GenericExtractionInput): string | null {
  const mailtoLink = input.links.find((l) =>
    l.href.toLowerCase().startsWith('mailto:'),
  );
  if (mailtoLink) {
    return decodeMailtoValue(
      mailtoLink.href.slice('mailto:'.length).split('?')[0].trim(),
    ).trim();
  }
  // BRF-048 DEL 9: samma toppdomän-fix som ALL_EMAILS_PATTERN nedan - se
  // dess kommentar för den fullständiga motiveringen.
  const match = firstMatch(
    input.pageText,
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/,
  );
  return match ? match[0] : null;
}

function extractPhone(input: GenericExtractionInput): string | null {
  const telLink = input.links.find((l) =>
    l.href.toLowerCase().startsWith('tel:'),
  );
  if (telLink) {
    return telLink.href.slice('tel:'.length).trim();
  }
  // Svenskt riktnummer/mobilnummer, med eller utan bindestreck/mellanslag.
  const match = firstMatch(
    input.pageText,
    /\b0\d{1,3}[-\s]?\d{2,3}[-\s]?\d{2}[-\s]?\d{2}\b/,
  );
  return match ? match[0] : null;
}

/**
 * Söker ETT block i taget (aldrig hela sidan sammanslagen) efter en mening
 * som matchar mönstret, och returnerar just DEN meningen. Detta är
 * ersättningen för det gamla teckenfönstret - en blockgräns (ett <p>/<li>/
 * etc.) och en meningsgräns inom blocket är båda semantiskt säkrare än ett
 * godtyckligt antal tecken före/efter träffen.
 */
function extractSentenceFromBlocks(
  blocks: ContentBlock[],
  keywordPattern: RegExp,
): string | null {
  for (const block of blocks) {
    for (const sentence of splitIntoSentences(block.text)) {
      if (keywordPattern.test(sentence)) {
        return sentence;
      }
    }
  }
  return null;
}

const MANAGING_AGENT_LABEL_PATTERN = /förvaltare|förvaltning/i;
const MANAGING_AGENT_TRIGGER_PATTERN =
  /(förvaltas av|förvaltare|förvaltning)\s*[:-]?\s*([A-ZÅÄÖ][\wÅÄÖåäö&. ]{2,40})/;

/**
 * 1) Prioriterar en explicit label/value-struktur (<dt>Förvaltare</dt>
 *    <dd>HSB</dd> eller en tabellrad) om en sådan finns - det är den
 *    säkraste tänkbara signalen.
 * 2) Annars: samma triggerfras som tidigare, men sökt block-för-block
 *    (aldrig hela sidans sammanslagna text) så träffen inte kan sträcka sig
 *    in i ett angränsande, orelaterat menyavsnitt (se allabrf.se-brus-
 *    exemplet "Löpande ekonomi Digitala verktyg Juridik" i piloten).
 */
function extractManagingAgent(blocks: ContentBlock[]): string | null {
  const labelled = blocks.find(
    (b) => b.label && MANAGING_AGENT_LABEL_PATTERN.test(b.label),
  );
  if (labelled) return labelled.text.trim();

  for (const block of blocks) {
    const match = block.text.match(MANAGING_AGENT_TRIGGER_PATTERN);
    if (match) return match[2].trim();
  }
  return null;
}

const APARTMENT_COUNT_PATTERN = /\b(\d{1,4})\s*(lägenheter|lgh\.?|bostäder)\b/i;

function extractApartmentCount(text: string): string | null {
  const match = text.match(APARTMENT_COUNT_PATTERN);
  return match ? match[1] : null;
}

const BUILD_YEAR_PATTERN =
  /(byggår|byggd[es]?|uppförd[es]?)[^\d]{0,15}((?<!\d)(19|20)\d{2}(?!\d))/i;

function extractBuildYear(text: string): string | null {
  const match = text.match(BUILD_YEAR_PATTERN);
  return match ? match[2] : null;
}

const RENOVATION_KEYWORD_PATTERN =
  /\b(stambyte|renoverad[es]?|renovering(en)?|fönsterbyte|takbyte)\b/i;

const BROADBAND_PROVIDERS = [
  'Telia',
  'Tele2',
  'Telenor',
  'Bahnhof',
  'Bredband2',
  'Sappa',
  'Ownit',
  'Zitius',
  'IP-Only',
  'Stadsnät',
];
const TV_PROVIDERS = [
  'Telia',
  'Com Hem',
  'Comhem',
  'Canal Digital',
  'Boxer',
  'Allente',
];

function extractProviderNearKeyword(
  text: string,
  providers: string[],
  contextKeywordPattern: RegExp,
): string | null {
  for (const provider of providers) {
    const providerIndex = text.toLowerCase().indexOf(provider.toLowerCase());
    if (providerIndex === -1) continue;
    const windowStart = Math.max(0, providerIndex - 60);
    const windowEnd = Math.min(
      text.length,
      providerIndex + provider.length + 60,
    );
    const window = text.slice(windowStart, windowEnd);
    if (contextKeywordPattern.test(window)) {
      return provider;
    }
  }
  return null;
}

const BROADBAND_SPEED_PATTERN =
  /\b(\d{2,4})\s*\/?\s*(\d{2,4})?\s*mbit\s*\/?\s*s?\b/i;
const TV_PACKAGE_PATTERN = /tv-?paket\s*[:-]?\s*([\wÅÄÖåäö& ]{2,40})/i;
const BROADBAND_COST_PATTERN =
  /bredband[^.\n]{0,30}?(\d{1,4})\s*kr\s*\/?\s*(mån|år)/i;
const TV_COST_PATTERN = /\btv[^.\n]{0,30}?(\d{1,4})\s*kr\s*\/?\s*(mån|år)/i;
// Ingen avslutande \b - svenska böjningsformer (parkeringsplatsER/-EN,
// garageT, etc.) fortsätter direkt efter ordstammen utan gränsmarkör.
const PARKING_KEYWORD_PATTERN = /\b(parkering|garage|p-plats|parkeringsplats)/i;
const ENERGY_PATTERN = /energi(klass|deklaration)[^.\n]{0,40}/i;

const BYLAWS_LINK_PATTERN = /stadg(a|ar)/i;

function extractDocumentLinks(links: PageLink[]): {
  annualReportLink: string | null;
  bylawsLink: string | null;
} {
  let annualReportLink: string | null = null;
  let bylawsLink: string | null = null;
  for (const link of links) {
    const haystack = `${link.text} ${link.href}`;
    if (!annualReportLink && containsAnnualReportKeyword(haystack)) {
      annualReportLink = link.href;
    }
    if (!bylawsLink && BYLAWS_LINK_PATTERN.test(haystack)) {
      bylawsLink = link.href;
    }
    if (annualReportLink && bylawsLink) break;
  }
  return { annualReportLink, bylawsLink };
}

// ---------------------------------------------------------------------
// BRF-021C DEL 8/9: till skillnad från extractEmail/extractPhone ovan (som
// bara returnerar den FÖRSTA träffen för ExternalSourceFinding, oförändrat)
// behöver kontaktkategoriseringen ALLA distinkta adresser/nummer på sidan,
// var och en med sin egen "närliggande text" (blockets label/text) för att
// board-contact.service.ts ska kunna klassificera var och en individuellt
// (GENERAL/ROLE/PERSON, se contact-classification.ts). Nya, fristående
// funktioner - extractEmail/extractPhone/extractGenericFields RÖRS INTE.
// ---------------------------------------------------------------------

export interface ContactPointCandidate {
  value: string;
  /** Block-label/text där värdet hittades - `null` för en mailto:/tel:-länk utanför ett igenkänt block. Används för ROLE-klassificering av telefonnummer (contact-classification.ts). */
  nearbyText: string | null;
}

// BRF-048 DEL 9: toppdomänen begränsad till GEMENA bokstäver - se
// board-contact-extractor.ts's CO_LOCATED_EMAIL_PATTERN-kommentar för den
// fullständiga motiveringen (samma bekräftade artefakt, samma fix,
// dupliceras här av samma medvetna skäl som redan gäller för det mönstret).
const ALL_EMAILS_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/g;
const ALL_PHONES_PATTERN = /\b0\d{1,3}[-\s]?\d{2,3}[-\s]?\d{2}[-\s]?\d{2}\b/g;

/**
 * En mailto:-länk är URL-kodad (t.ex. ett felformulerat källattribut kan
 * ge en bokstavlig "%20" i hrefen) - `decodeURIComponent` normaliserar
 * detta till det faktiska tecknet innan värdet sparas. BRF-048 DEL 9: en
 * verklig, bekräftad artefakt hittades i en 80-BRF-kontrollerad
 * discoverykörning ("%20info@brfgrevegarden.se", "%20thomas.gradstedt@...")
 * - `decodeURIComponent` faller tillbaka till råvärdet vid en trasig
 * kodning (aldrig en krasch, aldrig en gissning).
 */
function decodeMailtoValue(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Alla DISTINKTA (case-okänslig) e-postadresser på sidan - mailto:-länkar och blocktext. */
export function extractAllEmails(
  input: GenericExtractionInput,
): ContactPointCandidate[] {
  const found = new Map<string, ContactPointCandidate>();

  for (const link of input.links) {
    if (!link.href.toLowerCase().startsWith('mailto:')) continue;
    const value = decodeMailtoValue(
      link.href.slice('mailto:'.length).split('?')[0].trim(),
    ).trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (!found.has(key))
      found.set(key, { value, nearbyText: link.text || null });
  }

  for (const block of input.blocks) {
    const matches = block.text.match(ALL_EMAILS_PATTERN) ?? [];
    for (const value of matches) {
      const key = value.toLowerCase();
      if (!found.has(key)) {
        found.set(key, { value, nearbyText: block.label ?? block.text });
      }
    }
  }

  return [...found.values()];
}

/** Alla DISTINKTA telefonnummer på sidan - tel:-länkar och blocktext, samma princip som extractAllEmails. */
export function extractAllPhones(
  input: GenericExtractionInput,
): ContactPointCandidate[] {
  const found = new Map<string, ContactPointCandidate>();

  for (const link of input.links) {
    if (!link.href.toLowerCase().startsWith('tel:')) continue;
    const value = link.href.slice('tel:'.length).trim();
    if (!value) continue;
    if (!found.has(value)) found.set(value, { value, nearbyText: null });
  }

  for (const block of input.blocks) {
    const matches = block.text.match(ALL_PHONES_PATTERN) ?? [];
    for (const value of matches) {
      if (!found.has(value)) {
        found.set(value, { value, nearbyText: block.label ?? block.text });
      }
    }
  }

  return [...found.values()];
}

export function extractGenericFields(
  input: GenericExtractionInput,
): ExtractedFieldCandidate[] {
  const results: ExtractedFieldCandidate[] = [];
  const push = (fieldName: ExternalSourceFieldName, value: string | null) => {
    if (value && value.trim()) {
      results.push({ fieldName, rawValue: truncate(value) });
    }
  };

  push(ExternalSourceFieldName.EMAIL, extractEmail(input));
  push(ExternalSourceFieldName.PHONE, extractPhone(input));
  push(
    ExternalSourceFieldName.MANAGING_AGENT,
    extractManagingAgent(input.blocks),
  );
  push(
    ExternalSourceFieldName.APARTMENT_COUNT,
    extractApartmentCount(input.pageText),
  );
  push(ExternalSourceFieldName.BUILD_YEAR, extractBuildYear(input.pageText));
  push(
    ExternalSourceFieldName.RENOVATION_INFO,
    extractSentenceFromBlocks(input.blocks, RENOVATION_KEYWORD_PATTERN),
  );
  push(
    ExternalSourceFieldName.BROADBAND_PROVIDER,
    extractProviderNearKeyword(
      input.pageText,
      BROADBAND_PROVIDERS,
      /bredband|internet/i,
    ),
  );
  push(
    ExternalSourceFieldName.BROADBAND_SPEED,
    firstMatch(input.pageText, BROADBAND_SPEED_PATTERN)?.[0] ?? null,
  );
  push(
    ExternalSourceFieldName.TV_PROVIDER,
    extractProviderNearKeyword(input.pageText, TV_PROVIDERS, /\btv\b/i),
  );
  push(
    ExternalSourceFieldName.TV_PACKAGE,
    firstMatch(input.pageText, TV_PACKAGE_PATTERN)?.[1] ?? null,
  );
  push(
    ExternalSourceFieldName.BROADBAND_COST,
    firstMatch(input.pageText, BROADBAND_COST_PATTERN)?.[0] ?? null,
  );
  push(
    ExternalSourceFieldName.TV_COST,
    firstMatch(input.pageText, TV_COST_PATTERN)?.[0] ?? null,
  );
  push(
    ExternalSourceFieldName.PARKING,
    extractSentenceFromBlocks(input.blocks, PARKING_KEYWORD_PATTERN),
  );
  push(
    ExternalSourceFieldName.ENERGY_INFO,
    firstMatch(input.pageText, ENERGY_PATTERN)?.[0] ?? null,
  );

  const { annualReportLink, bylawsLink } = extractDocumentLinks(input.links);
  push(ExternalSourceFieldName.ANNUAL_REPORT_LINK, annualReportLink);
  push(ExternalSourceFieldName.BYLAWS_LINK, bylawsLink);

  return results;
}
