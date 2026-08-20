import { AGREEMENT_STATUS_LABELS, AgreementStatus } from "@/lib/api";

const STYLES: Record<AgreementStatus, string> = {
  ACTIVE: "bg-green-100 text-green-700",
  UPCOMING: "bg-blue-100 text-blue-700",
  EXPIRED: "bg-slate-200 text-slate-600",
  TERMINATED: "bg-red-100 text-red-700",
  UNKNOWN: "bg-slate-100 text-slate-500",
};

export function AgreementStatusBadge({ status }: { status: AgreementStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {AGREEMENT_STATUS_LABELS[status]}
    </span>
  );
}
