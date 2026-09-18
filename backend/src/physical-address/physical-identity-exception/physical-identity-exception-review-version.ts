/**
 * BRF-129 STEG 6 — samma mönster som BRF-114:s `computeReviewVersion()`
 * (`board-extraction/board-observation.service.ts`): en deterministisk hash
 * över exakt det tillstånd som visades för granskaren. Ett beslut skickas
 * ALLTID med den `reviewVersion` klienten såg; skiljer den sig från den
 * FÄRSKT omräknade versionen vid skrivögonblicket har något ändrats sedan
 * granskningen öppnades (t.ex. en ny klassificeringskörning, en samtidig
 * annan granskares beslut, eller en ändrad fysisk identitetsstatus) - se
 * `physical-identity-exception.service.ts`s `submitDecision()`.
 *
 * Ren funktion, inga sidoeffekter.
 */
import { createHash } from 'crypto';

export interface ExceptionReviewVersionInput {
  lookupId: string;
  outcome: string;
  lantmaterietObjectId: string | null;
  /** Aktuell fysisk identitetsstatus för BRF:en (LIVE-läst, aldrig cachead) - 'NONE' om ingen rad finns ännu. */
  currentPhysicalIdentityStatus: string;
  /** Sorterade `lantmaterietObjectId` för BRF:ens redan persisterade fastigheter - fångar en ändring mellan granskningsöppning och beslut. */
  existingPropertyObjectIds: readonly string[];
  /** Antal tidigare granskningsbeslut för DENNA lookup-rad - fångar ett samtidigt, konkurrerande beslut. */
  priorReviewCount: number;
}

export function computeExceptionReviewVersion(
  input: ExceptionReviewVersionInput,
): string {
  const h = createHash('sha256');
  h.update(
    [
      input.lookupId,
      input.outcome,
      input.lantmaterietObjectId ?? '',
      input.currentPhysicalIdentityStatus,
      [...input.existingPropertyObjectIds].sort().join(','),
      String(input.priorReviewCount),
    ].join('|'),
  );
  return h.digest('hex').slice(0, 24);
}
