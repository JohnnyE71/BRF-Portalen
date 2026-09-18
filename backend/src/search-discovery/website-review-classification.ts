import { ExternalSourceCandidateStatus } from '../../generated/prisma/client';
import { isKnownDirectoryHost } from './result-classification';
import { isSameWebsite, normalizeWebsiteUrl } from './website-url-identity';

/**
 * BRF-072A DEL 2: den fullständiga, uttömmande klassificeringen av en
 * BRF_WEBSITE-kandidat - används BÅDE för read-only rapportering (DEL 1/2/7/
 * 11/13) och för att avgöra faktisk reconciliation (DEL 9/14) samt för att
 * driva review-kö-filtreringen (DEL 16). EN funktion, en sanning - ingen
 * parallell klassificeringslogik.
 */
export type PendingClassification =
  | 'REAL_REVIEW'
  | 'SAME_AS_CURRENT'
  | 'DIRECTORY'
  | 'ALREADY_APPLIED'
  | 'ALREADY_REJECTED'
  | 'LEGACY_CONFLICT'
  | 'INVALID_URL'
  | 'OTHER';

export interface CandidateForClassification {
  status: ExternalSourceCandidateStatus;
  url: string;
  appliedAt: Date | null;
}

export interface BrfForClassification {
  website: string | null;
}

/**
 * DEL 2/5/6: klassificeringsordning (först matchande vinner):
 *  1. redan APPLIED (appliedAt satt) -> ALREADY_APPLIED, oavsett status.
 *  2. status=REJECTED -> ALREADY_REJECTED.
 *  3. status=SAME_AS_CURRENT (redan reconcilerad) -> ALREADY_APPLIED
 *     (semantiskt "klar", ingen mänsklig åtgärd - se DEL 16, som INTE ska
 *     visa denna i "Väntar på granskning").
 *  4. ogiltig URL -> INVALID_URL.
 *  5. samma normaliserade URL som Brf.website:
 *     a. OM domänen är en känd katalog/aggregator -> LEGACY_CONFLICT
 *        (DEL 6 - kräver fortfarande ett mänskligt beslut, ska INTE
 *        auto-reconcileras).
 *     b. ANNARS -> SAME_AS_CURRENT (redo för reconciliation, DEL 5).
 *  6. känd katalog/aggregator (utan URL-match mot current) -> DIRECTORY.
 *  7. annars -> REAL_REVIEW.
 *
 * "OTHER" reserveras för framtida, ännu inte identifierade specialfall -
 * denna funktion returnerar den aldrig själv idag (DEL 2 kräver kategorin
 * i taxonomin, men inget nuvarande candidate-mönster faller under den).
 */
export function classifyCandidate(
  candidate: CandidateForClassification,
  brf: BrfForClassification,
): PendingClassification {
  if (candidate.appliedAt !== null) return 'ALREADY_APPLIED';
  if (candidate.status === ExternalSourceCandidateStatus.REJECTED) {
    return 'ALREADY_REJECTED';
  }
  if (candidate.status === ExternalSourceCandidateStatus.SAME_AS_CURRENT) {
    return 'ALREADY_APPLIED';
  }

  const normalizedCandidate = normalizeWebsiteUrl(candidate.url);
  if (!normalizedCandidate) return 'INVALID_URL';

  const isDirectory = isKnownDirectoryHost(normalizedCandidate.hostname);
  const sameAsCurrent = isSameWebsite(candidate.url, brf.website);

  if (sameAsCurrent) {
    return isDirectory ? 'LEGACY_CONFLICT' : 'SAME_AS_CURRENT';
  }
  if (isDirectory) return 'DIRECTORY';
  return 'REAL_REVIEW';
}

/** DEL 16: exakt vilka klassificeringar som får synas under "Väntar på granskning". */
export const PENDING_QUEUE_VISIBLE_CLASSIFICATIONS: ReadonlySet<PendingClassification> =
  new Set<PendingClassification>(['REAL_REVIEW', 'LEGACY_CONFLICT']);
