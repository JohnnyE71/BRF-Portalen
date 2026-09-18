"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import {
  ApiError,
  DISCOVERY_METHOD_LABELS,
  DiscoveryMethod,
  EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS,
  EXTERNAL_SOURCE_KIND_LABELS,
  ExternalSourceCandidate,
  ExternalSourceCandidateGlobal,
  ExternalSourceCandidateSortField,
  ExternalSourceCandidateStatus,
  ExternalSourceCandidatesSummary,
  IDENTITY_CONFIDENCE_LABELS,
  IDENTITY_EVIDENCE_IS_WARNING,
  IdentityConfidence,
  IdentityEvidenceItem,
  SortOrder,
  approveExternalSourceCandidate,
  fetchExternalSourceCandidate,
  fetchExternalSourceCandidatesGlobal,
  fetchExternalSourceCandidatesSummary,
  formatIdentityEvidence,
  recrawlExternalSourceCandidate,
  rejectExternalSourceCandidate,
} from "@/lib/api";
import { ExternalSourceCandidateStatusBadge } from "@/components/ExternalSourceCandidateStatusBadge";
import { IdentityConfidenceBadge } from "@/components/IdentityConfidenceBadge";

const PAGE_SIZE = 25;
const STATUS_OPTIONS: ExternalSourceCandidateStatus[] = ["PENDING", "APPROVED", "REJECTED", "CRAWLED", "CRAWL_FAILED"];
const IDENTITY_OPTIONS: IdentityConfidence[] = ["VERY_HIGH", "HIGH", "MEDIUM", "LOW", "CONFLICT"];
const BASE_PATH = "/external-sources/review";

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
  field: ExternalSourceCandidateSortField;
  activeField: ExternalSourceCandidateSortField | undefined;
  sortOrder: SortOrder;
  onSort: (field: ExternalSourceCandidateSortField) => void;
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

/** Samma princip som motsvarande hjälpfunktion i /documents/candidates - läser
 * bara av vilka evidenstyper som redan finns, beräknar ingen ny identitet. */
function summarizeEvidence(evidence: IdentityEvidenceItem[]): { label: string; warn: boolean }[] {
  const has = (t: string) => evidence.some((e) => e.type === t);
  const items: { label: string; warn: boolean }[] = [];
  if (has("ORGANISATION_NUMBER_CONFLICT")) {
    items.push({ label: "Org.nr-konflikt", warn: true });
  } else if (has("ORGANISATION_NUMBER_ON_PAGE")) {
    items.push({ label: "Org.nr", warn: false });
  }
  if (has("OFFICIAL_BRF_DOMAIN")) items.push({ label: "Officiell domän", warn: false });
  if (has("OFFICIAL_MANAGER_DOMAIN")) items.push({ label: "Förvaltardomän", warn: false });
  if (has("EXACT_BRF_NAME_ON_PAGE")) items.push({ label: "Namn", warn: false });
  if (has("ADDRESS_MATCH_ON_PAGE")) items.push({ label: "Adress", warn: false });
  if (has("NAME_AND_MUNICIPALITY_MATCH_ON_PAGE")) items.push({ label: "Namn+kommun", warn: false });
  return items;
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString("sv-SE");
}

function shortSource(candidate: ExternalSourceCandidateGlobal): string {
  if (candidate.title) return candidate.title;
  try {
    const u = new URL(candidate.url);
    return u.pathname && u.pathname !== "/" ? u.pathname : candidate.domain;
  } catch {
    return candidate.domain;
  }
}

export default function ExternalSourceCandidatesReviewPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <ExternalSourceCandidatesReviewInner />
    </Suspense>
  );
}

function ExternalSourceCandidatesReviewInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const status = (searchParams.get("status") as ExternalSourceCandidateStatus | null) ?? undefined;
  const identity = (searchParams.get("identity") as IdentityConfidence | null) ?? undefined;
  const domain = searchParams.get("domain") ?? undefined;
  const method = (searchParams.get("method") as DiscoveryMethod | null) ?? undefined;
  const brfId = searchParams.get("brfId") ?? undefined;
  const brfSearchParam = searchParams.get("brf") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const sortBy = (searchParams.get("sortBy") as ExternalSourceCandidateSortField | null) ?? undefined;
  const sortOrder = (searchParams.get("sortOrder") as SortOrder | null) ?? "asc";

  const [summary, setSummary] = useState<ExternalSourceCandidatesSummary | null>(null);
  const [items, setItems] = useState<ExternalSourceCandidateGlobal[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [confirmingConflictId, setConfirmingConflictId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewDetail, setPreviewDetail] = useState<ExternalSourceCandidate | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // Lokalt bufferstate för fritextsökningen - samma anledning som i
  // board-contacts/review: en input vars value läses direkt från URL:en och
  // skriver tillbaka via router.push() per tangenttryckning kan tappa
  // tecken vid snabb inmatning.
  const [brfSearch, setBrfSearch] = useState(brfSearchParam);

  useEffect(() => {
    const timeout = setTimeout(() => {
      if (brfSearch !== brfSearchParam) {
        const params = new URLSearchParams(searchParams.toString());
        if (brfSearch) params.set("brf", brfSearch);
        else params.delete("brf");
        params.delete("page");
        router.replace(`${BASE_PATH}?${params.toString()}`);
      }
    }, 300);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brfSearch]);

  const setParam = useCallback(
    (key: string, value: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value) params.set(key, value);
      else params.delete(key);
      params.delete("page");
      router.push(`${BASE_PATH}?${params.toString()}`);
    },
    [router, searchParams],
  );

  function setPage(p: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (p > 1) params.set("page", String(p));
    else params.delete("page");
    router.push(`${BASE_PATH}?${params.toString()}`);
  }

  function handleSort(field: ExternalSourceCandidateSortField) {
    const params = new URLSearchParams(searchParams.toString());
    if (sortBy === field) {
      params.set("sortOrder", sortOrder === "asc" ? "desc" : "asc");
    } else {
      params.set("sortBy", field);
      params.set("sortOrder", field === "discoveredAt" ? "desc" : "asc");
    }
    params.delete("page");
    router.push(`${BASE_PATH}?${params.toString()}`);
  }

  useEffect(() => {
    let cancelled = false;
    fetchExternalSourceCandidatesSummary()
      .then((s) => {
        if (!cancelled) setSummary(s);
      })
      .catch(() => {
        if (!cancelled) setSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchExternalSourceCandidatesGlobal({
          status,
          identityConfidence: identity,
          domain,
          discoveryMethod: method,
          brfId,
          brfSearch: brfSearchParam || undefined,
          page,
          pageSize: PAGE_SIZE,
          sortBy,
          sortOrder,
        });
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta externa källkandidater.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [status, identity, domain, method, brfId, brfSearchParam, page, sortBy, sortOrder, refreshToken]);

  // OBS: sätter medvetet INTE previewDetail till null när previewId blir
  // null (stängd förhandsgranskning) - render-villkoret nedan
  // (`previewDetail.id === c.id`) skyddar redan mot att visa inaktuella
  // detaljer för fel kandidat, och att undvika en bar setState()-anrop
  // direkt i effektkroppen är i linje med projektets etablerade mönster.
  useEffect(() => {
    if (!previewId) return;
    let cancelled = false;
    async function load() {
      setPreviewLoading(true);
      try {
        const d = await fetchExternalSourceCandidate(previewId as string);
        if (!cancelled) setPreviewDetail(d);
      } catch {
        if (!cancelled) setPreviewDetail(null);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [previewId]);

  // §27: rent tangentbordsfokus - flyttar bara den markerade raden och kan
  // öppna förhandsgranskningen (Enter). Godkänner/avvisar ALDRIG något.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (items.length === 0) return;
      const idx = focusedId ? items.findIndex((i) => i.id === focusedId) : -1;
      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedId(items[Math.min(items.length - 1, idx + 1)].id);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedId(items[Math.max(0, idx - 1)].id);
      } else if (e.key === "Enter" && focusedId) {
        e.preventDefault();
        setPreviewId((prev) => (prev === focusedId ? null : focusedId));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, focusedId]);

  function findNextPendingId(afterId: string): string | null {
    const idx = items.findIndex((i) => i.id === afterId);
    if (idx === -1) return null;
    for (let i = idx + 1; i < items.length; i++) {
      if (items[i].status === "PENDING") return items[i].id;
    }
    return null;
  }

  async function handleApprove(candidate: ExternalSourceCandidateGlobal) {
    setBusyId(candidate.id);
    setRowError(null);
    const nextId = findNextPendingId(candidate.id);
    try {
      await approveExternalSourceCandidate(candidate.id);
      setConfirmingConflictId(null);
      setRefreshToken((t) => t + 1);
      setPreviewId(nextId);
      setFocusedId(nextId);
    } catch (err) {
      setRowError({
        id: candidate.id,
        message: err instanceof ApiError ? err.message : "Godkännande/hämtning misslyckades.",
      });
    } finally {
      setBusyId(null);
    }
  }

  function startReject(id: string) {
    setRejectingId(id);
    setRejectReason("");
    setRowError(null);
  }

  function cancelReject() {
    setRejectingId(null);
    setRejectReason("");
  }

  async function confirmReject(candidate: ExternalSourceCandidateGlobal) {
    setBusyId(candidate.id);
    setRowError(null);
    const nextId = findNextPendingId(candidate.id);
    try {
      await rejectExternalSourceCandidate(candidate.id, rejectReason.trim() || undefined);
      setRejectingId(null);
      setRejectReason("");
      setRefreshToken((t) => t + 1);
      setPreviewId(nextId);
      setFocusedId(nextId);
    } catch (err) {
      setRowError({
        id: candidate.id,
        message: err instanceof ApiError ? err.message : "Avvisning misslyckades.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleRecrawl(candidate: ExternalSourceCandidateGlobal) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await recrawlExternalSourceCandidate(candidate.id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({
        id: candidate.id,
        message: err instanceof ApiError ? err.message : "Ny hämtning misslyckades.",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Externa källor — Granskning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Automatiskt hittade externa källor (BRF-webbplatser, förvaltar-/mäklarsidor) som väntar på granskning,
          oavsett vilken BRF de tillhör. Godkännande hämtar och extraherar sidan - precis som på BRF:ens egen sida.
        </p>
        {brfId && (
          <button
            onClick={() => setParam("brfId", null)}
            className="mt-2 inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
          >
            Filtrerat till en BRF ✕
          </button>
        )}
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STATUS_OPTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setParam("status", status === s ? null : s)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              status === s ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS[s]} ({summary?.byStatus[s] ?? "…"})
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select
          value={identity ?? ""}
          onChange={(e) => setParam("identity", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla identitetsnivåer</option>
          {IDENTITY_OPTIONS.map((i) => (
            <option key={i} value={i}>
              {IDENTITY_CONFIDENCE_LABELS[i]}
            </option>
          ))}
        </select>
        <select
          value={domain ?? ""}
          onChange={(e) => setParam("domain", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla domäner</option>
          {(summary?.domains ?? []).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select
          value={method ?? ""}
          onChange={(e) => setParam("method", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla upptäcktssätt</option>
          {(summary?.discoveryMethods ?? []).map((m) => (
            <option key={m} value={m}>
              {DISCOVERY_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
        <input
          value={brfSearch}
          onChange={(e) => setBrfSearch(e.target.value)}
          placeholder="Sök BRF-namn eller org.nr…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1100px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <SortableTh label="BRF" field="brf" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <SortableTh label="Källa" field="domain" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <SortableTh
                label="Identitet"
                field="identityConfidence"
                activeField={sortBy}
                sortOrder={sortOrder}
                onSort={handleSort}
              />
              <th className="px-3 py-2 font-medium">Evidens</th>
              <SortableTh label="Status" field="status" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <SortableTh label="Upptäckt" field="discoveredAt" activeField={sortBy} sortOrder={sortOrder} onSort={handleSort} />
              <th className="px-3 py-2 font-medium">Åtgärder</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!loading && !error && items.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                  Inga externa källkandidater matchade filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((c) => {
                const evidenceSummary = summarizeEvidence(c.evidence);
                const isPreviewing = previewId === c.id;
                const isFocused = focusedId === c.id;
                return (
                  <Fragment key={c.id}>
                    <tr
                      className={`align-middle transition-colors hover:bg-slate-100 ${isFocused ? "bg-blue-50" : ""}`}
                    >
                      <td className="max-w-[160px] px-3 py-2 align-middle">
                        <Link
                          href={`/brf/${c.brf.id}`}
                          className="block truncate font-medium text-blue-700 hover:underline"
                          title={c.brf.name}
                        >
                          {c.brf.name}
                        </Link>
                        <p className="mt-0.5 truncate text-xs text-slate-400" title={c.brf.organisationNumber ?? undefined}>
                          {c.brf.organisationNumber ?? "–"}
                        </p>
                      </td>
                      <td className="max-w-[200px] px-3 py-2 align-middle" title={c.url}>
                        <p className="truncate font-medium text-slate-900">{c.domain}</p>
                        <p className="mt-0.5 truncate text-xs text-slate-500">{shortSource(c)}</p>
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <IdentityConfidenceBadge confidence={c.identityConfidence} />
                      </td>
                      <td className="max-w-[160px] px-3 py-2 align-middle">
                        {evidenceSummary.length === 0 ? (
                          <span className="text-xs text-slate-400">–</span>
                        ) : (
                          <p className="truncate text-xs">
                            {evidenceSummary.map((s, i) => (
                              <span key={s.label} className={s.warn ? "text-red-600" : "text-slate-500"}>
                                {i > 0 ? " · " : ""}
                                {s.warn ? "⚠" : "✓"} {s.label}
                              </span>
                            ))}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <ExternalSourceCandidateStatusBadge status={c.status} />
                        {(c.status === "REJECTED" || c.status === "CRAWL_FAILED") && c.crawlError && (
                          <p className="mt-0.5 max-w-[140px] truncate text-[11px] text-red-500" title={c.crawlError}>
                            {c.crawlError}
                          </p>
                        )}
                      </td>
                      <td
                        className="whitespace-nowrap px-3 py-2 align-middle text-xs text-slate-600"
                        title={formatDateTime(c.discoveredAt)}
                      >
                        {formatDate(c.discoveredAt)}
                      </td>
                      <td className="px-3 py-2 align-top">
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            onClick={() => setPreviewId((prev) => (prev === c.id ? null : c.id))}
                            title="Förhandsgranska"
                            className="inline-flex items-center justify-center rounded-md p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                          >
                            <EyeIcon />
                            <span className="sr-only">Förhandsgranska</span>
                          </button>
                          <a
                            href={c.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Öppna källa"
                            className="inline-flex items-center justify-center rounded-md p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                          >
                            <ExternalLinkIcon />
                            <span className="sr-only">Öppna källa</span>
                          </a>
                          {c.status === "PENDING" && rejectingId !== c.id && confirmingConflictId !== c.id && (
                            <>
                              <button
                                onClick={() =>
                                  c.identityConfidence === "CONFLICT" ? setConfirmingConflictId(c.id) : handleApprove(c)
                                }
                                disabled={busyId === c.id}
                                title="Godkänn och hämta"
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
                          {(c.status === "CRAWLED" || c.status === "CRAWL_FAILED" || c.status === "APPROVED") && (
                            <button
                              onClick={() => handleRecrawl(c)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Hämta igen
                            </button>
                          )}
                        </div>
                        {confirmingConflictId === c.id && (
                          <div className="mt-1.5 w-56 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                            <p className="mb-1.5 font-medium">
                              ⚠ Identitetskontrollen hittade en konflikt för denna källa. Är du säker på att den tillhör
                              rätt BRF?
                            </p>
                            <div className="flex gap-2">
                              <button
                                onClick={() => handleApprove(c)}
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
                    </tr>
                    {isPreviewing && (
                      <tr key={`${c.id}-preview`} className="bg-slate-50">
                        <td colSpan={7} className="px-4 py-4">
                          {previewLoading && <p className="text-xs text-slate-500">Laddar detaljer…</p>}
                          {!previewLoading && previewDetail && previewDetail.id === c.id && (
                            <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
                              <div>
                                <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">BRF</p>
                                <p className="text-slate-800">{c.brf.name}</p>
                                <p className="text-slate-500">{c.brf.organisationNumber ?? "Org.nr saknas"}</p>
                                <p className="text-slate-500">{c.brf.municipality ?? "–"}</p>
                              </div>
                              <div>
                                <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Källa</p>
                                <p className="break-all text-blue-700">
                                  <a href={previewDetail.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                                    {previewDetail.url}
                                  </a>
                                </p>
                                <p className="text-slate-500">
                                  {EXTERNAL_SOURCE_KIND_LABELS[previewDetail.kind]} · {DISCOVERY_METHOD_LABELS[previewDetail.discoveryMethod]}
                                </p>
                                <p className="text-slate-500">Upptäckt: {formatDateTime(previewDetail.discoveredAt)}</p>
                                {previewDetail.lastCrawledAt && (
                                  <p className="text-slate-500">Senast hämtad: {formatDateTime(previewDetail.lastCrawledAt)}</p>
                                )}
                              </div>
                              <div>
                                <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Evidens</p>
                                {previewDetail.evidence.length === 0 && <p className="text-slate-400">Ingen evidens insamlad.</p>}
                                <ul className="space-y-0.5">
                                  {previewDetail.evidence.map((ev, i) => (
                                    <li
                                      key={`${ev.type}-${i}`}
                                      className={IDENTITY_EVIDENCE_IS_WARNING[ev.type] ? "text-red-700" : "text-slate-600"}
                                    >
                                      {IDENTITY_EVIDENCE_IS_WARNING[ev.type] ? "⚠ " : "✓ "}
                                      {formatIdentityEvidence(ev)}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                              <div>
                                <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Extraherade uppgifter</p>
                                {previewDetail.findings.length === 0 && (
                                  <p className="text-slate-400">Inga fynd ännu (visas efter godkännande/hämtning).</p>
                                )}
                                <dl className="space-y-0.5">
                                  {previewDetail.findings.map((f) => (
                                    <div key={f.id} className="flex gap-1">
                                      <dt className="text-slate-400">{f.fieldName}:</dt>
                                      <dd className="text-slate-700">{f.rawValue}</dd>
                                    </div>
                                  ))}
                                </dl>
                                {previewDetail.crawlError && (
                                  <p className="mt-1 text-red-600">{previewDetail.crawlError}</p>
                                )}
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
          </tbody>
        </table>
      </div>

      <div className="mt-3 text-xs text-slate-500">{loading ? "Laddar…" : `${total} kandidater totalt`}</div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
          <button
            onClick={() => setPage(Math.max(1, page - 1))}
            disabled={page <= 1}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Föregående
          </button>
          <span>
            Sida {page} av {totalPages}
          </span>
          <button
            onClick={() => setPage(Math.min(totalPages, page + 1))}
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
