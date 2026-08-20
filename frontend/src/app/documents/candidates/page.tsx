"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import {
  ApiError,
  Brf,
  DISCOVERY_METHOD_LABELS,
  DISCOVERY_METHODS_WITH_POSSIBLE_ROBOTS_RESTRICTION,
  DOCUMENT_TYPE_LABELS,
  DocumentCandidate,
  DocumentCandidateSortField,
  DocumentCandidateStatus,
  IDENTITY_EVIDENCE_IS_WARNING,
  IdentityEvidenceItem,
  SortOrder,
  approveDocumentCandidate,
  fetchBrfs,
  fetchDocumentCandidates,
  formatIdentityEvidence,
  rejectDocumentCandidate,
} from "@/lib/api";
import { DocumentCandidateStatusBadge } from "@/components/DocumentCandidateStatusBadge";
import { IdentityConfidenceBadge } from "@/components/IdentityConfidenceBadge";

const PAGE_SIZE = 25;
const STATUS_OPTIONS: DocumentCandidateStatus[] = ["PENDING", "APPROVED", "REJECTED", "IMPORTED", "FAILED"];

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

function SortableTh({
  label,
  field,
  activeField,
  sortOrder,
  onSort,
}: {
  label: string;
  field: DocumentCandidateSortField;
  activeField: DocumentCandidateSortField;
  sortOrder: SortOrder;
  onSort: (field: DocumentCandidateSortField) => void;
}) {
  const active = activeField === field;
  return (
    <th className="px-3 py-2 font-medium">
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex items-center whitespace-nowrap hover:text-slate-900 ${active ? "font-semibold text-slate-800" : ""}`}
      >
        {label}
        <SortIcon direction={active ? sortOrder : null} />
      </button>
    </th>
  );
}

function EyeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function ExternalLinkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
    </svg>
  );
}

/** Kompakt, alltid synlig sammanfattning av evidensen (fullständig lista visas
 * fortfarande vid klick på identitetsmärket). Ändrar inte evidenslogiken -
 * läser bara av vilka evidenstyper som redan finns. */
function summarizeEvidence(evidence: IdentityEvidenceItem[]): { label: string; warn: boolean }[] {
  const has = (t: string) => evidence.some((e) => e.type === t);
  const items: { label: string; warn: boolean }[] = [];
  if (has("ORGANISATION_NUMBER_CONFLICT")) {
    items.push({ label: "Org.nr-konflikt", warn: true });
  } else if (has("ORGANISATION_NUMBER_IN_DOCUMENT") || has("ORGANISATION_NUMBER_ON_PAGE")) {
    items.push({ label: "Org.nr", warn: false });
  }
  if (has("EXACT_BRF_NAME_IN_DOCUMENT") || has("EXACT_BRF_NAME_ON_PAGE")) {
    items.push({ label: "Namn", warn: false });
  }
  if (has("DOCUMENT_TYPE_MATCH")) items.push({ label: "Typ", warn: false });
  if (has("DOCUMENT_YEAR_MATCH")) items.push({ label: "Årtal", warn: false });
  return items;
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString("sv-SE");
}

export default function DocumentCandidatesPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-7xl px-8 py-8 text-sm text-slate-500">Laddar…</div>}>
      <DocumentCandidatesPageContent />
    </Suspense>
  );
}

function DocumentCandidatesPageContent() {
  const searchParams = useSearchParams();
  const [brfs, setBrfs] = useState<Brf[]>([]);
  const [brfId, setBrfId] = useState(searchParams.get("brfId") ?? "");
  const [status, setStatus] = useState<DocumentCandidateStatus | "">(
    (searchParams.get("status") as DocumentCandidateStatus | null) ?? "",
  );
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<DocumentCandidateSortField>("discoveredAt");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");

  const [items, setItems] = useState<DocumentCandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [expandedEvidenceId, setExpandedEvidenceId] = useState<string | null>(null);
  const [confirmingConflictId, setConfirmingConflictId] = useState<string | null>(null);

  useEffect(() => {
    fetchBrfs({ pageSize: 250, sortBy: "name" }).then((res) => setBrfs(res.items)).catch(() => setBrfs([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchDocumentCandidates({
          brfId: brfId || undefined,
          status: status || undefined,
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
        if (!cancelled) setError("Kunde inte hämta dokumentkandidaterna.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [brfId, status, page, sortBy, sortOrder, refreshToken]);

  function handleSort(field: DocumentCandidateSortField) {
    if (field === sortBy) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      // OBS: identityConfidence sorteras med Postgres nativa enum-ordning,
      // som följer DEKLARATIONSORDNINGEN i schema.prisma (VERY_HIGH...
      // CONFLICT) - ASC ger alltså "bäst först" (motsatsen mot
      // relevanceScore, en vanlig siffra där högre = bättre = desc).
      setSortOrder(field === "relevanceScore" ? "desc" : "asc");
    }
    setPage(1);
  }

  async function handleApprove(candidate: DocumentCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await approveDocumentCandidate(candidate.id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({
        id: candidate.id,
        message: err instanceof ApiError ? err.message : "Godkännande/import misslyckades.",
      });
    } finally {
      setBusyId(null);
    }
  }

  function startReject(candidateId: string) {
    setRejectingId(candidateId);
    setRejectReason("");
    setRowError(null);
  }

  function cancelReject() {
    setRejectingId(null);
    setRejectReason("");
  }

  async function confirmReject(candidate: DocumentCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await rejectDocumentCandidate(candidate.id, rejectReason.trim() || undefined);
      setRejectingId(null);
      setRejectReason("");
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({
        id: candidate.id,
        message: err instanceof ApiError ? err.message : "Avvisning misslyckades.",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-7xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Dokumentkandidater</h1>
        <p className="mt-1 text-sm text-slate-500">
          Automatiskt hittade dokument som väntar på granskning innan de importeras till en BRF:s dokumentarkiv.
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-3">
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
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as DocumentCandidateStatus | "");
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="">Alla statusar</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <SortableTh label="BRF" field="brf" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <th className="px-3 py-2 font-medium">Dokument</th>
              <SortableTh label="Identitet" field="identityConfidence" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <SortableTh label="Status" field="status" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <th className="px-3 py-2 font-medium">Åtgärder</th>
              <SortableTh label="Poäng" field="relevanceScore" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <th className="px-3 py-2 font-medium">Källa</th>
              <SortableTh label="Hittad" field="discoveredAt" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {error && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-sm text-red-600">
                  {error}
                </td>
              </tr>
            )}
            {!error && !loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-500">
                  Inga dokumentkandidater matchade filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((c) => {
                const evidenceSummary = summarizeEvidence(c.evidence);
                const showEvidenceSummary = evidenceSummary.length > 0 && expandedEvidenceId !== c.id;
                return (
                  <tr key={c.id} className="align-middle transition-colors hover:bg-slate-100">
                    <td className="max-w-[160px] px-3 py-2 align-middle">
                      <Link
                        href={`/brf/${c.brf.id}`}
                        className="block truncate font-medium text-blue-700 hover:underline"
                        title={c.brf.municipality ? `${c.brf.name} · ${c.brf.municipality}` : c.brf.name}
                      >
                        {c.brf.name}
                      </Link>
                    </td>
                    <td className="max-w-[200px] px-3 py-2 align-middle">
                      <p className="truncate font-medium text-slate-900" title={c.title ?? c.discoveredFileName ?? undefined}>
                        {c.title || c.discoveredFileName || "(namnlös)"}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {c.suggestedDocumentType ? DOCUMENT_TYPE_LABELS[c.suggestedDocumentType] : "Okänd typ"}
                        {c.suggestedFiscalYear ? ` · ${c.suggestedFiscalYear}` : ""}
                      </p>
                    </td>
                    <td className="px-3 py-2 align-middle">
                      <button
                        type="button"
                        onClick={() => setExpandedEvidenceId((prev) => (prev === c.id ? null : c.id))}
                        className="block"
                        title="Klicka för att visa detaljerad evidens"
                      >
                        <IdentityConfidenceBadge confidence={c.identityConfidence} />
                      </button>
                      {showEvidenceSummary && (
                        <p className="mt-1 truncate text-xs">
                          {evidenceSummary.map((s, i) => (
                            <span key={s.label} className={s.warn ? "text-red-600" : "text-slate-500"}>
                              {i > 0 ? " · " : ""}
                              {s.warn ? "⚠" : "✓"} {s.label}
                            </span>
                          ))}
                        </p>
                      )}
                      {expandedEvidenceId === c.id && (
                        <ul className="mt-1.5 space-y-0.5 text-xs">
                          {c.evidence.length === 0 && <li className="text-slate-500">Ingen evidens insamlad.</li>}
                          {c.evidence.map((ev, i) => (
                            <li
                              key={`${ev.type}-${i}`}
                              className={IDENTITY_EVIDENCE_IS_WARNING[ev.type] ? "text-red-700" : "text-slate-600"}
                            >
                              {IDENTITY_EVIDENCE_IS_WARNING[ev.type] ? "⚠ " : "✓ "}
                              {formatIdentityEvidence(ev)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td className="px-3 py-2 align-middle">
                      <DocumentCandidateStatusBadge status={c.status} />
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="flex flex-wrap items-center gap-1">
                        <a
                          href={c.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Förhandsgranska dokumentet"
                          className="inline-flex items-center justify-center rounded-md p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                        >
                          <EyeIcon />
                          <span className="sr-only">Förhandsgranska</span>
                        </a>
                        {c.sourcePageUrl && (
                          <a
                            href={c.sourcePageUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Öppna källsidan"
                            className="inline-flex items-center justify-center rounded-md p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                          >
                            <ExternalLinkIcon />
                            <span className="sr-only">Öppna källa</span>
                          </a>
                        )}
                        {(c.status === "PENDING" || c.status === "FAILED") &&
                          rejectingId !== c.id &&
                          confirmingConflictId !== c.id && (
                            <>
                              <button
                                onClick={() =>
                                  c.identityConfidence === "CONFLICT"
                                    ? setConfirmingConflictId(c.id)
                                    : handleApprove(c)
                                }
                                disabled={busyId === c.id}
                                title="Godkänn och importera"
                                className={`rounded-md px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-white disabled:opacity-50 ${
                                  c.identityConfidence === "CONFLICT"
                                    ? "bg-amber-600 hover:bg-amber-700"
                                    : "bg-green-600 hover:bg-green-700"
                                }`}
                              >
                                {busyId === c.id ? "…" : c.identityConfidence === "CONFLICT" ? "⚠ Godkänn" : "Godkänn"}
                              </button>
                              <button
                                onClick={() => startReject(c.id)}
                                disabled={busyId === c.id}
                                className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Avvisa
                              </button>
                            </>
                          )}
                        {c.status === "IMPORTED" && c.importedDocumentId && (
                          <Link href={`/documents/${c.importedDocumentId}`} className="text-xs font-medium whitespace-nowrap text-green-700 hover:underline">
                            Visa
                          </Link>
                        )}
                      </div>
                      {confirmingConflictId === c.id && (
                        <div className="mt-1.5 w-56 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                          <p className="mb-1.5 font-medium">
                            ⚠ Ett annat organisationsnummer hittades i dokumentet än det förväntade. Är du säker på
                            att detta dokument tillhör rätt BRF?
                          </p>
                          <div className="flex gap-2">
                            <button
                              onClick={() => {
                                setConfirmingConflictId(null);
                                handleApprove(c);
                              }}
                              disabled={busyId === c.id}
                              className="rounded-lg bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                            >
                              Godkänn ändå
                            </button>
                            <button
                              onClick={() => setConfirmingConflictId(null)}
                              disabled={busyId === c.id}
                              className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Avbryt
                            </button>
                          </div>
                        </div>
                      )}
                      {rejectingId === c.id && (
                        <div className="mt-1.5 flex w-52 flex-col gap-1.5">
                          <input
                            type="text"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder="Anledning (valfritt)"
                            className="rounded-lg border border-slate-300 px-2 py-1 text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <div className="flex gap-2">
                            <button
                              onClick={() => confirmReject(c)}
                              disabled={busyId === c.id}
                              className="rounded-lg bg-slate-700 px-2 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              {busyId === c.id ? "Avvisar…" : "Bekräfta"}
                            </button>
                            <button
                              onClick={cancelReject}
                              disabled={busyId === c.id}
                              className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Avbryt
                            </button>
                          </div>
                        </div>
                      )}
                      {rowError?.id === c.id && <p className="mt-1 w-52 text-xs text-red-600">{rowError.message}</p>}
                    </td>
                    <td className="px-3 py-2 align-middle text-xs text-slate-500" title={c.notes ?? undefined}>
                      {c.relevanceScore ?? "–"} p
                    </td>
                    <td className="max-w-[130px] px-3 py-2 align-middle">
                      <p className="truncate text-xs text-slate-600" title={`${c.sourceDomain} · ${DISCOVERY_METHOD_LABELS[c.discoveryMethod]}`}>
                        {c.sourceDomain}
                      </p>
                      {DISCOVERY_METHODS_WITH_POSSIBLE_ROBOTS_RESTRICTION.includes(c.discoveryMethod) &&
                        c.status !== "IMPORTED" && (
                          <p
                            className="mt-0.5 text-[11px] leading-tight text-amber-700"
                            title="Dokumentet upptäcktes via källans publika metadata. Automatisk hämtning kan vara blockerad av källans robots-policy - provas och verifieras först vid Godkänn."
                          >
                            ⚠ Ej garanterad auto-hämtning
                          </p>
                        )}
                    </td>
                    <td
                      className="whitespace-nowrap px-3 py-2 align-middle text-xs text-slate-600"
                      title={formatDateTime(c.discoveredAt)}
                    >
                      {formatDate(c.discoveredAt)}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>

      <div className="mt-3 text-xs text-slate-500">{loading ? "Laddar…" : `${total} kandidater totalt`}</div>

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
    </div>
  );
}
