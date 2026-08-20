import { IDENTITY_CONFIDENCE_LABELS, IdentityConfidence } from "@/lib/api";

const STYLES: Record<IdentityConfidence, string> = {
  VERY_HIGH: "bg-green-100 text-green-800",
  HIGH: "bg-green-50 text-green-700",
  MEDIUM: "bg-amber-100 text-amber-700",
  LOW: "bg-slate-100 text-slate-600",
  CONFLICT: "bg-red-100 text-red-700",
};

export function IdentityConfidenceBadge({ confidence }: { confidence: IdentityConfidence }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[confidence]}`}>
      {confidence === "CONFLICT" && "⚠ "}
      {IDENTITY_CONFIDENCE_LABELS[confidence]}
    </span>
  );
}
