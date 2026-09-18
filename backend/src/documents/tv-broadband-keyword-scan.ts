/**
 * BRF-024F DEL 14/15: en READ-ONLY textsökning i redan extraherad
 * `DocumentText` efter TV-/bredbandsrelaterade begrepp - ren
 * observation/rapportering inför BRF-025B, ALDRIG en skrivväg. Denna
 * modul skapar/ändrar ALDRIG `Agreement`/`AgreementService`/`Supplier`/
 * `PriceRecord` - den returnerar bara var (sida/kontext) ett begrepp
 * förekom, för mänsklig granskning/rapportering.
 */

export const TV_BROADBAND_KEYWORDS = [
  'bredband',
  'bredbandsavtal',
  'internet',
  'internetanslutning',
  'fiber',
  'fiberanslutning',
  'fibernät',
  'tv',
  'kabel-tv',
  'kabeltv',
  'digital-tv',
  'gruppavtal',
  'kollektivt',
  'kollektivt avtal',
  'kollektiv anslutning',
  'kommunikationsoperatör',
  'nätägare',
  'öppet nät',
] as const;

export interface TvBroadbandKeywordMatch {
  keyword: string;
  pageNumber: number;
  /** Kort textutdrag runt träffen - för mänsklig granskning, ALDRIG sparat/tolkat automatiskt. */
  context: string;
}

const CONTEXT_RADIUS_CHARS = 60;

function extractContext(
  text: string,
  matchIndex: number,
  matchLength: number,
): string {
  const start = Math.max(0, matchIndex - CONTEXT_RADIUS_CHARS);
  const end = Math.min(
    text.length,
    matchIndex + matchLength + CONTEXT_RADIUS_CHARS,
  );
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

// JS RegExp \b är ASCII-bara (\w = [A-Za-z0-9_]) - å/ä/ö räknas INTE som
// ordtecken, så \btv\b skulle felaktigt matcha inuti "tvättstuga"/
// "tvättmaskiner" (gränsen "v|ä" ser ut som en \b-gräns för regexmotorn).
// Bekräftat mot en RIKTIG årsredovisning i BRF-024F:s livepilot - detta
// är INTE ett teoretiskt hörnfall. Egen, svensk-medveten ordgräns istället.
const SWEDISH_WORD_CHARS = 'a-zA-ZåäöÅÄÖ0-9_';
const LEFT_BOUNDARY = `(?<![${SWEDISH_WORD_CHARS}])`;
const RIGHT_BOUNDARY = `(?![${SWEDISH_WORD_CHARS}])`;

/**
 * Skannar en lista redan hämtade sidor (`DocumentText`-rader) efter de
 * fördefinierade begreppen (case-insensitive, svensk-medveten ordgräns).
 * Ren funktion, inget nätverk/databas - anroparen hämtar texten separat
 * (read-only `documentText.findMany`).
 */
export function scanPagesForTvBroadbandKeywords(
  pages: Array<{ pageNumber: number; text: string }>,
  keywords: readonly string[] = TV_BROADBAND_KEYWORDS,
): TvBroadbandKeywordMatch[] {
  const matches: TvBroadbandKeywordMatch[] = [];
  for (const page of pages) {
    for (const keyword of keywords) {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Svenska böjningsformer ("operatören", "bredbandet") gör en strikt
      // högergräns ENDAST för mycket korta nyckelord ("tv") där en
      // obegränsad prefixmatchning annars ger falska träffar (t.ex.
      // "tvist"/"tvätt...").
      const strictRightBoundary = keyword.length <= 3;
      const pattern = new RegExp(
        `${LEFT_BOUNDARY}${escaped}${strictRightBoundary ? RIGHT_BOUNDARY : ''}`,
        'gi',
      );
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(page.text)) !== null) {
        matches.push({
          keyword,
          pageNumber: page.pageNumber,
          context: extractContext(page.text, match.index, match[0].length),
        });
        if (match[0].length === 0) pattern.lastIndex += 1; // undvik oändlig loop vid ev. 0-breddsträff
      }
    }
  }
  return matches;
}
