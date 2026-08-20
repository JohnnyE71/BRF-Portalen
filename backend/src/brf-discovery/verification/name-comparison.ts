/**
 * BRF-019E §6: Bolagsverkets namn används som en SEKUNDÄR kvalitetskontroll,
 * ALDRIG som primär identitetsnyckel (organisationsnummer är och förblir det
 * enda som avgör identitet - se ExistingBrfMatcher/klassificeringen i
 * classify-bolagsverket-verification.ts). Denna funktion fattar INGA
 * identitetsbeslut - den producerar bara en signal (`NAME_CONFLICT`) som
 * routar en redan VERIFIED_BRF-kandidat till extra mänsklig granskning.
 *
 * Konservativ normalisering: case, whitespace, interpunktion, samt en
 * deterministisk BRF ↔ Bostadsrättsförening/Bostadsrättsföreningen-
 * likställning. Ett ledande HSB/Riksbyggen-prefix (inkl. "HSB:s"/"HSB's")
 * stripps ENDAST när det står allra först i strängen - en riskfri,
 * testbar regel som inte kan råka trimma bort ett namn där "HSB"/
 * "Riksbyggen" förekommer mitt i själva föreningsnamnet.
 */
export type NameComparison = 'MATCH' | 'BRF_PREFIX_VARIATION' | 'NAME_CONFLICT';

export interface NameComparisonResult {
  comparison: NameComparison;
  normalizedSourceName: string;
  normalizedBolagsverketName: string;
}

// Prefixet stripps INNAN interpunktion normaliseras bort, så att t.ex.
// "HSB:s" fångas som en enhet (kolonet skiljer annars "s" från "hsb" när
// det bara ersätts med mellanslag).
const LEADING_ORGANIZER_PREFIX = /^(hsb[:'’]?s?|riksbyggen)\s+/;
const LEGAL_FORM_PATTERN =
  /\bbostadsrättsföreningen\b|\bbostadsrättsförening\b/g;

function normalizeName(raw: string): string {
  let s = raw.toLowerCase().trim();
  s = s.replace(LEADING_ORGANIZER_PREFIX, '');
  s = s.replace(/[.,:;]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(LEGAL_FORM_PATTERN, 'brf');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/** Betydelsebärande ord - utesluter legal form-token och det korta, betydelselösa "i" (som i "Brf X i Mölndal"). */
function significantTokens(normalized: string): Set<string> {
  return new Set(
    normalized
      .split(' ')
      .filter((token) => token.length >= 2 && token !== 'brf' && token !== 'i'),
  );
}

/**
 * Jämför en källas (t.ex. svenskbrf.se) namnobservation mot Bolagsverkets
 * officiella namn. `MATCH` = identiskt efter normalisering (täcker även
 * ren BRF-prefixvariation, t.ex. "HSB Brf X" vs "Bostadsrättsföreningen X").
 * `BRF_PREFIX_VARIATION` = skiljer sig, men delar minst ett betydelsebärande
 * ord (rimlig variation, INTE en konflikt). `NAME_CONFLICT` = delar INGET
 * betydelsebärande ord - flaggas för manuell granskning (§6).
 */
export function compareCandidateNames(
  sourceName: string,
  bolagsverketName: string,
): NameComparisonResult {
  const normalizedSourceName = normalizeName(sourceName);
  const normalizedBolagsverketName = normalizeName(bolagsverketName);

  if (normalizedSourceName === normalizedBolagsverketName) {
    return {
      comparison: 'MATCH',
      normalizedSourceName,
      normalizedBolagsverketName,
    };
  }

  const sourceTokens = significantTokens(normalizedSourceName);
  const bolagsverketTokens = significantTokens(normalizedBolagsverketName);
  let sharedTokenCount = 0;
  for (const token of sourceTokens) {
    if (bolagsverketTokens.has(token)) sharedTokenCount += 1;
  }

  return {
    comparison: sharedTokenCount > 0 ? 'BRF_PREFIX_VARIATION' : 'NAME_CONFLICT',
    normalizedSourceName,
    normalizedBolagsverketName,
  };
}
