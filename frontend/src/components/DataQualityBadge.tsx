import { DATA_QUALITY_LABELS, DataQualityLevel } from "@/lib/api";

const STYLES: Record<DataQualityLevel, string> = {
  VERIFIED: "bg-green-100 text-green-700",
  CALCULATED: "bg-blue-100 text-blue-700",
  INFERRED: "bg-amber-100 text-amber-700",
  UNKNOWN: "bg-slate-100 text-slate-500",
};

export function DataQualityBadge({ quality }: { quality: DataQualityLevel }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${STYLES[quality]}`}>
      {DATA_QUALITY_LABELS[quality]}
    </span>
  );
}
