"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ApiError,
  DOCUMENT_TYPE_LABELS,
  DocumentItem,
  fetchDocument,
  formatFileSize,
  getDocumentFileUrl,
  reextractDocument,
} from "@/lib/api";
import { DocumentStatusBadge } from "@/components/DocumentStatusBadge";
import { DocumentBoardReviewCard } from "@/components/DocumentBoardReviewCard";

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900">{value ?? "–"}</dd>
    </div>
  );
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const highlightedPage = searchParams.get("page") ? Number(searchParams.get("page")) : undefined;

  const [doc, setDoc] = useState<DocumentItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reextracting, setReextracting] = useState(false);
  const [reextractMessage, setReextractMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchDocument(params.id);
        if (!cancelled) setDoc(data);
      } catch {
        if (!cancelled) setError("Kunde inte hämta dokumentet. Det kanske inte finns.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [params.id]);

  async function handleReextract() {
    setReextracting(true);
    setReextractMessage(null);
    try {
      const updated = await reextractDocument(params.id);
      setDoc(updated);
      setReextractMessage("Textextraktionen kördes om.");
    } catch (err) {
      setReextractMessage(err instanceof ApiError ? err.message : "Omextrahering misslyckades.");
    } finally {
      setReextracting(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/documents" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till dokumentregistret
      </Link>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {doc && (
        <>
          <header className="mb-6">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{doc.title}</h1>
            <p className="mt-1 text-sm text-slate-500">
              <Link href={`/brf/${doc.brf.id}`} className="text-blue-600 hover:underline">
                {doc.brf.name}
              </Link>
              {" · "}
              {DOCUMENT_TYPE_LABELS[doc.documentType]}
              {doc.fiscalYear ? ` · ${doc.fiscalYear}` : ""}
            </p>
          </header>

          {highlightedPage && (
            <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
              Öppnad från en sökträff på sida {highlightedPage}.
            </div>
          )}

          <section className="space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">Metadata</h2>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field label="Filnamn" value={doc.originalFileName} />
                <Field label="Filstorlek" value={formatFileSize(doc.fileSizeBytes)} />
                <Field label="Källa" value={doc.sourceName ?? (doc.sourceUrl ? new URL(doc.sourceUrl).hostname : null)} />
                <Field label="Uppladdad" value={formatDateTime(doc.uploadedAt)} />
                <Field label="Textstatus" value={<DocumentStatusBadge status={doc.status} />} />
                <Field label="Sidor (text extraherad / totalt)" value={`${doc.extractedPageCount} / ${doc.pageCount ?? "?"}`} />
              </dl>
              <div className="mt-4">
                <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">SHA-256</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-slate-600">{doc.fileHash}</dd>
              </div>
              {doc.sourceUrl && (
                <div className="mt-4">
                  <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Källa (URL)</dt>
                  <dd className="mt-0.5 break-all text-sm">
                    <a href={doc.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                      {doc.sourceUrl}
                    </a>
                  </dd>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <a
                href={getDocumentFileUrl(doc.id, highlightedPage)}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Visa PDF
              </a>
              <button
                onClick={handleReextract}
                disabled={reextracting}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {reextracting ? "Kör om…" : "Kör om textextraktion"}
              </button>
              {reextractMessage && <span className="text-sm text-slate-600">{reextractMessage}</span>}
            </div>

            {doc.documentType === "ANNUAL_REPORT" && (
              <div data-testid="extracted-information">
                <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Extraherad information</h2>
                <DocumentBoardReviewCard documentId={doc.id} compact />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
