"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ReactNode, Suspense, useEffect, useState } from "react";
import {
  Brf,
  DOCUMENT_STATUS_LABELS,
  DOCUMENT_TYPE_LABELS,
  DocumentItem,
  DocumentSortField,
  DocumentStatus,
  DocumentType,
  SearchTextHit,
  SortOrder,
  fetchBrfs,
  fetchDocuments,
  getDocumentFileUrl,
  searchDocumentText,
} from "@/lib/api";
import { DocumentStatusBadge } from "@/components/DocumentStatusBadge";

const PAGE_SIZE = 25;
const DOCUMENT_TYPE_OPTIONS: DocumentType[] = ["ANNUAL_REPORT", "ECONOMIC_PLAN", "BYLAWS", "AGREEMENT", "OTHER"];
const DOCUMENT_STATUS_OPTIONS: DocumentStatus[] = [
  "UPLOADED",
  "TEXT_EXTRACTED",
  "OCR_REQUIRED",
  "EXTRACTION_FAILED",
  "INDEXED",
];

const COLUMNS: { field: DocumentSortField; label: string }[] = [
  { field: "brf", label: "BRF" },
  { field: "documentType", label: "Dokumenttyp" },
  { field: "title", label: "Titel" },
  { field: "fiscalYear", label: "År" },
  { field: "status", label: "Textstatus" },
  { field: "uploadedAt", label: "Uppladdad" },
];

function SortIcon({ direction }: { direction: SortOrder | null }) {
  return (
    <span className="ml-1 inline-flex flex-col align-middle leading-none">
      <svg width="8" height="6" viewBox="0 0 8 6" className={direction === "asc" ? "fill-slate-900" : "fill-slate-300"}>
        <path d="M4 0L8 6H0L4 0Z" />
      </svg>
      <svg width="8" height="6" viewBox="0 0 8 6" className={`mt-0.5 ${direction === "desc" ? "fill-slate-900" : "fill-slate-300"}`}>
        <path d="M4 6L0 0H8L4 6Z" />
      </svg>
    </span>
  );
}

// Matchar StartSel/StopSel-markorerna som backend satter i ts_headline
// (se documents.service.ts) - osynliga kontrolltecken.
const SNIPPET_START = "";
const SNIPPET_STOP = "";

function renderSnippet(snippet: string): ReactNode {
  const segments = snippet.split(SNIPPET_START);
  return segments.map((segment, i) => {
    if (i === 0) return <span key={i}>{segment}</span>;
    const stopIndex = segment.indexOf(SNIPPET_STOP);
    if (stopIndex === -1) return <span key={i}>{segment}</span>;
    const highlighted = segment.slice(0, stopIndex);
    const rest = segment.slice(stopIndex + 1);
    return (
      <span key={i}>
        <mark className="rounded bg-yellow-200 px-0.5">{highlighted}</mark>
        {rest}
      </span>
    );
  });
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

export default function DocumentsPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-7xl px-8 py-8 text-sm text-slate-500">Laddar…</div>}>
      <DocumentsPageContent />
    </Suspense>
  );
}

function DocumentsPageContent() {
  const searchParams = useSearchParams();

  // Innehållssökning (fulltext i dokumenttext)
  const [contentQuery, setContentQuery] = useState("");
  const [debouncedContentQuery, setDebouncedContentQuery] = useState("");
  const [contentResults, setContentResults] = useState<SearchTextHit[]>([]);
  const [contentSearching, setContentSearching] = useState(false);

  // Registervy (metadatafilter) - brfId/documentType/status kan förifyllas via
  // URL-query (t.ex. länkar från dashboarden), se lib/api.ts fetchDocuments.
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [brfId, setBrfId] = useState(searchParams.get("brfId") ?? "");
  const [documentType, setDocumentType] = useState(searchParams.get("documentType") ?? "");
  const [status, setStatus] = useState(searchParams.get("status") ?? "");
  const [fiscalYear, setFiscalYear] = useState("");
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<DocumentSortField>("uploadedAt");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");

  const [brfs, setBrfs] = useState<Brf[]>([]);
  const [items, setItems] = useState<DocumentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchBrfs({ pageSize: 250, sortBy: "name" }).then((res) => setBrfs(res.items)).catch(() => setBrfs([]));
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedContentQuery(contentQuery.trim()), 300);
    return () => clearTimeout(t);
  }, [contentQuery]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!debouncedContentQuery) {
        setContentResults([]);
        return;
      }
      setContentSearching(true);
      try {
        const hits = await searchDocumentText(debouncedContentQuery);
        if (!cancelled) setContentResults(hits);
      } catch {
        if (!cancelled) setContentResults([]);
      } finally {
        if (!cancelled) setContentSearching(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [debouncedContentQuery]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchDocuments({
          search: debouncedSearch,
          brfId: brfId || undefined,
          documentType: (documentType as DocumentType) || undefined,
          status: (status as DocumentStatus) || undefined,
          fiscalYear: fiscalYear ? Number(fiscalYear) : undefined,
          page,
          pageSize: PAGE_SIZE,
          sortBy,
          sortOrder,
        });
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      } catch {
        if (!cancelled) setError("Kunde inte hämta dokumentlistan.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, brfId, documentType, status, fiscalYear, page, sortBy, sortOrder]);

  function handleSort(field: DocumentSortField) {
    if (field === sortBy) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortOrder("asc");
    }
    setPage(1);
  }

  const showingContentSearch = debouncedContentQuery.length > 0;

  return (
    <div className="mx-auto max-w-7xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Dokument</h1>
        <p className="mt-1 text-sm text-slate-500">Centralt dokumentregister över alla BRF:er</p>
      </header>

      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
          Sök i dokumenttext (innehåll)
        </label>
        <input
          type="search"
          value={contentQuery}
          onChange={(e) => setContentQuery(e.target.value)}
          placeholder="T.ex. Tele2, gruppavtal, bredband…"
          className="w-full max-w-xl rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
      </div>

      {showingContentSearch ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {contentSearching && <p className="p-4 text-sm text-slate-500">Söker…</p>}
          {!contentSearching && contentResults.length === 0 && (
            <p className="p-4 text-sm text-slate-500">Inga träffar för &quot;{debouncedContentQuery}&quot;.</p>
          )}
          <ul className="divide-y divide-slate-100">
            {contentResults.map((hit, i) => (
              <li key={`${hit.documentId}-${hit.pageNumber}-${i}`} className="p-4 hover:bg-slate-50">
                <Link href={`/documents/${hit.documentId}?page=${hit.pageNumber}`} className="text-sm font-medium text-blue-600 hover:underline">
                  {hit.brfName} · {hit.documentTitle}
                  {hit.fiscalYear ? ` (${hit.fiscalYear})` : ""} · sida {hit.pageNumber}
                </Link>
                <p className="mt-1 text-sm text-slate-600">{renderSnippet(hit.snippet)}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Sök på titel eller BRF-namn…"
              className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            <select
              value={brfId}
              onChange={(e) => {
                setBrfId(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="">Alla BRF:er</option>
              {brfs.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <select
              value={documentType}
              onChange={(e) => {
                setDocumentType(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="">Alla dokumenttyper</option>
              {DOCUMENT_TYPE_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {DOCUMENT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="">Alla statusar</option>
              {DOCUMENT_STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {DOCUMENT_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
            <input
              type="number"
              value={fiscalYear}
              onChange={(e) => {
                setFiscalYear(e.target.value);
                setPage(1);
              }}
              placeholder="År"
              className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  {COLUMNS.map((col) => (
                    <th key={col.field} className="px-4 py-3 font-medium">
                      <button type="button" onClick={() => handleSort(col.field)} className="inline-flex items-center hover:text-slate-900">
                        {col.label}
                        <SortIcon direction={sortBy === col.field ? sortOrder : null} />
                      </button>
                    </th>
                  ))}
                  <th className="px-4 py-3 font-medium">Fil</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {error && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-red-600">
                      {error}
                    </td>
                  </tr>
                )}
                {!error && !loading && items.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                      Inga dokument matchade filtren.
                    </td>
                  </tr>
                )}
                {!error &&
                  items.map((doc) => (
                    <tr key={doc.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-slate-600">
                        <Link href={`/brf/${doc.brf.id}`} className="text-blue-600 hover:underline">
                          {doc.brf.name}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{DOCUMENT_TYPE_LABELS[doc.documentType]}</td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <Link href={`/documents/${doc.id}`} className="text-blue-600 hover:underline">
                          {doc.title}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{doc.fiscalYear ?? "–"}</td>
                      <td className="px-4 py-3">
                        <DocumentStatusBadge status={doc.status} />
                      </td>
                      <td className="px-4 py-3 text-slate-600">{formatDateTime(doc.uploadedAt)}</td>
                      <td className="px-4 py-3">
                        <a
                          href={getDocumentFileUrl(doc.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-blue-600 hover:underline"
                        >
                          Visa PDF
                        </a>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 text-xs text-slate-500">{loading ? "Laddar…" : `${total} dokument totalt`}</div>

          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Föregående
              </button>
              <span>
                Sida {page} av {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Nästa
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
