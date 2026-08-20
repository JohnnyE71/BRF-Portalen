import { BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS, BrfCandidateVerificationOutcome } from "@/lib/api";

// BRF-019G §1: verifieringsutfall är MEDVETET separat från candidateStatus/
// identityConfidence - egen badge, egen färgskala. Röd/amber = kräver extra
// uppmärksamhet (§5), grön = normal granskning, neutral = avvisad av
// Bolagsverket (ej en normal kandidat).
const STYLES: Record<BrfCandidateVerificationOutcome, string> = {
  VERIFIED_BRF: "bg-green-50 text-green-700",
  NOT_BRF: "bg-stone-200 text-stone-600",
  NOT_FOUND: "bg-amber-100 text-amber-700",
  IDENTITY_CONFLICT: "bg-red-100 text-red-700",
  LOOKUP_ERROR: "bg-orange-100 text-orange-700",
  NOT_VERIFIABLE: "bg-amber-100 text-amber-700",
};

export function VerificationOutcomeBadge({ outcome }: { outcome: BrfCandidateVerificationOutcome | null }) {
  if (!outcome) {
    return <span className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">Ej verifierad</span>;
  }
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[outcome]}`}>
      {BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS[outcome]}
    </span>
  );
}

export function NameConflictBadge() {
  return (
    <span className="inline-block whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
      ⚠ Namnkonflikt
    </span>
  );
}
