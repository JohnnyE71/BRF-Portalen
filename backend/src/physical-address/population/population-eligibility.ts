/**
 * BRF-136 — ren, testbar beslutskärna (inga Prisma-/Nest-beroenden) för
 * review-aware populationseligibilitet. Duplicerar INGET av BRF-133s
 * fingerprint-/stale-logik - anroparen (`population-run.service.ts`) skickar
 * in en redan hämtad `openReviewFingerprint` (BRF-133s `currentFingerprint`
 * på ett OPEN granskningsobjekt för samma brfId+verificationMode, eller
 * `null` om inget sådant objekt finns) och en färskt omräknad
 * `currentFingerprint` (via `computeIdentityFingerprint()`, OFÖRÄNDRAD).
 *
 * STEG 3 - beslutstabell:
 *   inget OPEN review för detta brfId+mode              → ELIGIBLE
 *   OPEN review, dess fingerprint == aktuell fingerprint  → REVIEW_PENDING (exkludera)
 *   OPEN review, dess fingerprint != aktuell fingerprint  → ELIGIBLE (potentiellt stale -
 *     exkludera INTE blint; BRF-133s EGEN, oförändrade recordBlockedChange()-
 *     dedup/supersede-logik hanterar detta korrekt när målet faktiskt
 *     omverifieras på nytt)
 *
 * APPROVED/REJECTED/STALE/SUPERSEDED-granskningsobjekt är per definition
 * ALDRIG "OPEN" - anroparens egen `status: 'OPEN'`-scopade fråga garanterar
 * redan att endast genuint öppna, oavgjorda fall någonsin når denna funktion.
 * Det är SÅ dessa statusar naturligt slutar blockera framtida population
 * (STEG 15) - ingen särskild återöppningslogik behövs.
 */
export type PopulationEligibilityReason = 'ELIGIBLE' | 'REVIEW_PENDING';

export interface PopulationEligibilityDecision {
  eligible: boolean;
  reason: PopulationEligibilityReason;
}

export interface PopulationEligibilityInput {
  /** BRF-133s `currentFingerprint` på ett OPEN granskningsobjekt för samma
   * brfId+verificationMode, eller `null` om inget sådant objekt finns. */
  openReviewFingerprint: string | null;
  /** Färskt omräknad `computeIdentityFingerprint()` av den AKTUELLA, lagrade
   * canonical identiteten (`PhysicalIdentityPersistenceService.getStored()`). */
  currentFingerprint: string;
}

export function classifyPopulationEligibility(
  input: PopulationEligibilityInput,
): PopulationEligibilityDecision {
  if (input.openReviewFingerprint == null) {
    return { eligible: true, reason: 'ELIGIBLE' };
  }
  if (input.openReviewFingerprint === input.currentFingerprint) {
    return { eligible: false, reason: 'REVIEW_PENDING' };
  }
  return { eligible: true, reason: 'ELIGIBLE' };
}

export interface PopulationEligibilitySummary {
  rawEligibleCount: number;
  reviewPendingExcludedCount: number;
  effectiveEligibleCount: number;
}

export function summarize(
  rawCount: number,
  excludedBrfIds: readonly string[],
): PopulationEligibilitySummary {
  return {
    rawEligibleCount: rawCount,
    reviewPendingExcludedCount: excludedBrfIds.length,
    effectiveEligibleCount: rawCount - excludedBrfIds.length,
  };
}
