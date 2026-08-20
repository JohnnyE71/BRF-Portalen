/**
 * Rena, testbara parsnings-/normaliseringsfunktioner för Excel-importen av
 * grundregistret (BRF-002). Ingen funktion här rör databasen.
 */

export type YearFieldStatus = 'EMPTY' | 'DIRECT' | 'NORMALIZED' | 'REVIEW';

export interface YearParseResult {
  value: number | null;
  status: YearFieldStatus;
  /** Originalvärdet ur Excel-cellen, som sträng, för importloggen. Null om cellen var tom. */
  rawValue: string | null;
}

/**
 * Säker (lint-vänlig) stringifiering av ett Excel-cellvärde. Stringifierar
 * bara typer som har en meningsfull textrepresentation - objekt (t.ex. redan
 * felaktigt onormaliserade rich-text-/hyperlänk-värden) ger null istället för
 * att riskera "[object Object]".
 */
export function cellToString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s === '' ? null : s;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Organisationsnummer
// ---------------------------------------------------------------------------

/** Trimmar och normaliserar till formatet XXXXXX-XXXX. Returnerar null om det inte går att tolka som 10 siffror. */
export function normalizeOrgNumber(raw: unknown): string | null {
  const s = cellToString(raw);
  if (!s) return null;
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length !== 10) return null;
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

export function isValidOrgNumberFormat(value: string): boolean {
  return /^\d{6}-\d{4}$/.test(value);
}

/** Luhn-kontrollsiffra för svenska organisationsnummer (10 siffror utan bindestreck). */
export function luhnCheck(orgNumberDigits: string): boolean {
  if (!/^\d{10}$/.test(orgNumberDigits)) return false;
  let total = 0;
  for (let i = 0; i < orgNumberDigits.length; i++) {
    let d = Number(orgNumberDigits[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  return total % 10 === 0;
}

export interface OrgNumberValidation {
  normalized: string | null;
  validFormat: boolean;
  validLuhn: boolean;
}

export function validateOrgNumber(raw: unknown): OrgNumberValidation {
  const normalized = normalizeOrgNumber(raw);
  if (!normalized) {
    return { normalized: null, validFormat: false, validLuhn: false };
  }
  const validFormat = isValidOrgNumberFormat(normalized);
  const validLuhn = validFormat && luhnCheck(normalized.replace('-', ''));
  return { normalized, validFormat, validLuhn };
}

// ---------------------------------------------------------------------------
// Webbplats
// ---------------------------------------------------------------------------

/** "-" och tomt tolkas som null. Säker URL-normalisering: lägger bara till http:// om strängen otvetydigt ser ut som en bar domän. Förstör aldrig originalvärdet i osäkra fall. */
export function parseWebsite(raw: unknown): string | null {
  const s = cellToString(raw);
  if (!s || s === '-') return null;
  if (/^https?:\/\//i.test(s)) return s;
  const looksLikeBareDomain =
    /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(s) && !s.includes(' ');
  if (looksLikeBareDomain) return `http://${s}`;
  return s;
}

// ---------------------------------------------------------------------------
// E-post (endast passthrough + trim — domänen får ALDRIG tolkas som leverantörssignal)
// ---------------------------------------------------------------------------

export function parseEmail(raw: unknown): string | null {
  return cellToString(raw);
}

// ---------------------------------------------------------------------------
// Byggnadsår / Renoveringsår
// ---------------------------------------------------------------------------

const FOUR_DIGIT_YEAR = /\d{4}/g;
// "1965-69", "1929/30", "1968-72", "1993-94" osv: ett fullt årtal följt av
// separator + EN FÖRKORTAD 1-2-siffrig årsdel. Medvetet begränsat till 1-2
// siffror så att t.ex. "2003/2015" (två fullständiga årtal) INTE matchar här
// utan faller igenom till grenen som flaggar REVIEW.
const RANGE_WITH_LEADING_FULL_YEAR = /^(\d{4})\s*[-/]\s*\d{1,2}$/;

function countFourDigitYears(s: string): number[] {
  return Array.from(s.matchAll(FOUR_DIGIT_YEAR)).map((m) => Number(m[0]));
}

/** Delad kärnlogik för byggår/renoveringsår enligt BRF-002 §8: enkelt år -> DIRECT,
 * tydligt intervall (ett fullt årtal + kort suffix) -> NORMALIZED med första året,
 * flera fulla årtal -> REVIEW men med tidigaste året som värde (godkänt av användaren),
 * inget årtal alls -> REVIEW, value null. */
function parseYearGeneric(raw: unknown): YearParseResult {
  const s = cellToString(raw);
  if (!s) return { value: null, status: 'EMPTY', rawValue: null };

  if (/^\d{4}$/.test(s)) {
    return { value: Number(s), status: 'DIRECT', rawValue: s };
  }

  const rangeMatch = s.match(RANGE_WITH_LEADING_FULL_YEAR);
  if (rangeMatch) {
    return { value: Number(rangeMatch[1]), status: 'NORMALIZED', rawValue: s };
  }

  const years = countFourDigitYears(s);
  if (years.length >= 1) {
    // Flera (eller ett enda, icke-standardformat) fulla årtal i samma cell -
    // ta det tidigaste men flagga för granskning eftersom det inte är en
    // otvetydig "YYYY-YY"-intervallnotation.
    return { value: Math.min(...years), status: 'REVIEW', rawValue: s };
  }

  return { value: null, status: 'REVIEW', rawValue: s };
}

export function parseBuildYear(raw: unknown): YearParseResult {
  return parseYearGeneric(raw);
}

const LOPANDE = /^löpande$/i;

export function parseRenovationYear(raw: unknown): YearParseResult {
  const s = cellToString(raw);
  if (!s) return { value: null, status: 'EMPTY', rawValue: null };

  if (LOPANDE.test(s)) {
    return { value: null, status: 'REVIEW', rawValue: s };
  }

  if (raw instanceof Date) {
    return { value: raw.getFullYear(), status: 'NORMALIZED', rawValue: s };
  }

  if (/^\d{4}$/.test(s)) {
    return { value: Number(s), status: 'DIRECT', rawValue: s };
  }

  const rangeMatch = s.match(RANGE_WITH_LEADING_FULL_YEAR);
  if (rangeMatch) {
    return { value: Number(rangeMatch[1]), status: 'NORMALIZED', rawValue: s };
  }

  const years = countFourDigitYears(s);
  if (years.length >= 2) {
    // T.ex. "2003/2015" - två fullständiga, likvärdiga årtal. Går inte att
    // otvetydigt välja "det" renoveringsåret (kan vara två skilda
    // renoveringar) - lämna null och flagga för granskning.
    return { value: null, status: 'REVIEW', rawValue: s };
  }
  if (years.length === 1) {
    return { value: years[0], status: 'REVIEW', rawValue: s };
  }

  return { value: null, status: 'REVIEW', rawValue: s };
}
