import { DOCUMENT_CANDIDATE_STATUS_LABELS, DocumentCandidateStatus } from "@/lib/api";

const STYLES: Record<DocumentCandidateStatus, string> = {
  PENDING: "bg-amber-100 text-amber-700",
  APPROVED: "bg-blue-100 text-blue-700",
  REJECTED: "bg-slate-200 text-slate-600",
  IMPORTED: "bg-green-100 text-green-700",
  FAILED: "bg-red-100 text-red-700",
};

export function DocumentCandidateStatusBadge({ status }: { status: DocumentCandidateStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {DOCUMENT_CANDIDATE_STATUS_LABELS[status]}
    </span>
  );
}
