import { EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS, ExternalSourceCandidateStatus } from "@/lib/api";

const STYLES: Record<ExternalSourceCandidateStatus, string> = {
  PENDING: "bg-amber-100 text-amber-700",
  APPROVED: "bg-blue-100 text-blue-700",
  REJECTED: "bg-slate-200 text-slate-600",
  CRAWLED: "bg-green-100 text-green-700",
  CRAWL_FAILED: "bg-red-100 text-red-700",
  SAME_AS_CURRENT: "bg-teal-100 text-teal-700",
};

export function ExternalSourceCandidateStatusBadge({ status }: { status: ExternalSourceCandidateStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS[status]}
    </span>
  );
}
