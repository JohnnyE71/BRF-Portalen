/**
 * BRF-129 STEG 3 — ren, testbar klassificering av VARFÖR ett
 * fastighetsbeteckning-uppslag blev en "exception" (kräver mänsklig
 * granskning). Detta är EN SKILD sak från `PropertyDesignationOutcome`
 * (lookup-utfallet, redan befintligt sedan BRF-125) och EN SKILD sak från
 * `PhysicalIdentityExceptionDecision` (vad en granskare faktiskt beslutar) -
 * se `PhysicalIdentityExceptionReview`-modellens dokumentation i
 * schema.prisma för hela trelagersmodellen (outcome → reason → decision).
 *
 * Ren funktion, inga sidoeffekter, inga databas-/nätverksanrop. Föreslår
 * ENDAST en trolig orsak till mänsklig granskning - skriver ALDRIG fysisk
 * identitet och kringgår ALDRIG någon guard. En föreslagen TYPO_VARIANT/
 * OCR_VARIANT är alltid en SUGGESTION för granskaren, aldrig ett skäl att
 * auto-godkänna något.
 */
import { DesignationRecoveryOutcome } from '../../lantmateriet/fastighetsindelning/designation-recovery';

export type PhysicalIdentityExceptionReason =
  | 'TYPO_VARIANT'
  | 'OCR_VARIANT'
  | 'MUNICIPALITY_MISMATCH'
  | 'MULTIPLE_LANTMATERIET_MATCHES'
  | 'NO_LANTMATERIET_MATCH'
  | 'ALREADY_VERIFIED_VARIANT'
  | 'SOURCE_CONFLICT'
  | 'PROPERTY_COLLISION'
  | 'INSUFFICIENT_EVIDENCE'
  | 'OTHER';

export interface ExceptionReasonInput {
  outcome: DesignationRecoveryOutcome;
  normalizedDesignation: string;
  /**
   * Andra redan kända, distinkta normaliserade beteckningar för SAMMA BRF
   * (t.ex. redan VERIFIED-beteckningar) - används ENDAST för att FÖRESLÅ en
   * typo-/OCR-variant-orsak åt granskaren, aldrig för att skriva något.
   */
  otherKnownDesignationsForBrf: readonly string[];
  /** Är NÅGON av `otherKnownDesignationsForBrf` redan en persisterad, VERIFIED fastighet? */
  brfAlreadyVerified: boolean;
  /** Läsbar `reason`-text från klassificeringen/`notes` (om någon), för CONFLICT-särskiljning. */
  lookupReasonText?: string | null;
}

const TRAILING_NUMBER = /^(.*?)\s+(\d{1,3}:\s*\d{1,4})$/;

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
  }
  return dp[m][n];
}

/**
 * En "trolig variant" kräver att BLOCK:ENHET-delen är EXAKT identisk (aldrig
 * fuzzy på siffrorna - en annan enhet är alltid en annan fastighet) OCH att
 * traktnamnet skiljer sig med högst 2 tecken (typo/OCR-nivå, t.ex. "å"↔"ä"
 * eller ett saknat "s"). En helt annan trakt räknas ALDRIG som en variant.
 */
export function findLikelyVariant(
  normalizedDesignation: string,
  candidates: readonly string[],
): string | null {
  const target = TRAILING_NUMBER.exec(normalizedDesignation);
  if (!target) return null;
  const [, targetTrakt, targetNumber] = target;
  for (const candidate of candidates) {
    if (candidate === normalizedDesignation) continue;
    const match = TRAILING_NUMBER.exec(candidate);
    if (!match) continue;
    const [, candidateTrakt, candidateNumber] = match;
    if (
      candidateNumber.replace(/\s+/g, '') !== targetNumber.replace(/\s+/g, '')
    ) {
      continue;
    }
    if (
      levenshtein(targetTrakt.toUpperCase(), candidateTrakt.toUpperCase()) <= 2
    ) {
      return candidate;
    }
  }
  return null;
}

export function classifyExceptionReason(
  input: ExceptionReasonInput,
): PhysicalIdentityExceptionReason {
  if (input.outcome === 'AMBIGUOUS') return 'MULTIPLE_LANTMATERIET_MATCHES';
  if (input.outcome === 'MUNICIPALITY_MISMATCH') return 'MUNICIPALITY_MISMATCH';

  if (input.outcome === 'CONFLICT') {
    if (
      input.lookupReasonText &&
      /redan[\s\S]*VERIFIED/i.test(input.lookupReasonText)
    ) {
      return 'PROPERTY_COLLISION';
    }
    return 'SOURCE_CONFLICT';
  }

  if (input.outcome === 'NO_MATCH') {
    const variant = findLikelyVariant(
      input.normalizedDesignation,
      input.otherKnownDesignationsForBrf,
    );
    if (variant) {
      return input.brfAlreadyVerified
        ? 'ALREADY_VERIFIED_VARIANT'
        : 'TYPO_VARIANT';
    }
    return 'NO_LANTMATERIET_MATCH';
  }

  if (input.outcome === 'PARSE_FAILED' || input.outcome === 'SOURCE_INVALID') {
    return 'INSUFFICIENT_EVIDENCE';
  }

  return 'OTHER';
}
