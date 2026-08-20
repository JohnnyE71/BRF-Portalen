import { luhnCheck } from '../../brf-import/parsers';

/**
 * Hittar giltiga (Luhn-godkända) svenska organisationsnummer i en godtycklig
 * text (t.ex. extraherad PDF-text). Detta är INTE samma sak som att
 * validera ett redan känt org.nr (se brf-import/parsers.ts för det) - här
 * söker vi efter okänt antal möjliga org.nr-liknande sekvenser i fri text
 * och filtrerar bort sådant som bara råkar se ut som ett (telefonnummer,
 * fakturanummer m.m.) via Luhn-kontrollen, som en slumpmässig 10-siffrig
 * sekvens bara klarar i ~1 fall av 10.
 */
const ORG_NUMBER_PATTERN = /\b(\d{6})[-\s]?(\d{4})\b/g;

export interface OrgNumberMatch {
  /** 10 siffror utan bindestreck - används för jämförelse. */
  normalized: string;
  /** XXXXXX-XXXX - används för visning. */
  formatted: string;
}

export function findOrgNumbersInText(text: string): OrgNumberMatch[] {
  const results: OrgNumberMatch[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(ORG_NUMBER_PATTERN)) {
    const normalized = `${match[1]}${match[2]}`;
    if (seen.has(normalized)) continue;
    if (!luhnCheck(normalized)) continue;
    seen.add(normalized);
    results.push({ normalized, formatted: `${match[1]}-${match[2]}` });
  }
  return results;
}

export function normalizeOrgNumberDigits(value: string): string {
  return value.replace(/[^0-9]/g, '');
}

/** Jämför två organisationsnummer oavsett format (med/utan bindestreck). */
export function orgNumbersMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  const normalizedA = normalizeOrgNumberDigits(a);
  const normalizedB = normalizeOrgNumberDigits(b);
  if (normalizedA.length !== 10 || normalizedB.length !== 10) return false;
  return normalizedA === normalizedB;
}
