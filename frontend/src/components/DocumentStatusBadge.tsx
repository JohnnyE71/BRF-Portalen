import { DOCUMENT_STATUS_LABELS, DocumentStatus } from "@/lib/api";

const STYLES: Record<DocumentStatus, string> = {
  UPLOADED: "bg-slate-100 text-slate-700",
  TEXT_EXTRACTED: "bg-green-100 text-green-700",
  OCR_REQUIRED: "bg-amber-100 text-amber-700",
  OCR_RUNNING: "bg-amber-100 text-amber-700",
  EXTRACTION_FAILED: "bg-red-100 text-red-700",
  INDEXED: "bg-blue-100 text-blue-700",
};

export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {DOCUMENT_STATUS_LABELS[status]}
    </span>
  );
}
