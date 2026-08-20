"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import {
  ApiError,
  BRF_CANDIDATE_STATUS_LABELS,
  BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS,
  BRF_POPULATION_SOURCE_LABELS,
  Brf,
  BrfCandidate,
  BrfCandidateSortField,
  BrfCandidateStatus,
  BrfCandidateSummary,
  BrfCandidateVerificationOutcome,
  IDENTITY_CONFIDENCE_LABELS,
  IdentityConfidence,
  SortOrder,
  approveBrfCandidate,
  fetchBrfCandidates,
  fetchBrfCandidatesSummary,
  fetchBrfs,
  markBrfCandidateDuplicate,
  rejectBrfCandidate,
} from "@/lib/api";
import { IdentityConfidenceBadge } from "@/components/IdentityConfidenceBadge";
import { NameConflictBadge, VerificationOutcomeBadge } from "@/components/VerificationOutcomeBadge";

const PAGE_SIZE = 25;
const STATUS_OPTIONS: BrfCandidateStatus[] = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "DUPLICATE",
  "IMPORTED",
  "IDENTITY_CONFLICT",
  "NOT_BRF",
];
const IDENTITY_OPTIONS: IdentityConfidence[] = ["VERY_HIGH", "HIGH", "MEDIUM", "LOW", "CONFLICT"];
// BRF-019G §4: verifieringsutfall som eget filter, samma ordning som
// BolagsverketCandidateVerificationService klassificerar i.
const VERIFICATION_OUTCOME_OPTIONS: BrfCandidateVerificationOutcome[] = [
  "VERIFIED_BRF",
  "NOT_BRF",
  "NOT_FOUND",
  "IDENTITY_CONFLICT",
  "LOOKUP_ERROR",
  "NOT_VERIFIABLE",
];
const BASE_PATH = "/brfs/candidates";

// BRF-019G §5: prioriteringssignal för mänsklig granskning - INGEN
// automatisk godkännande-/avvisningslogik, bara en visuell ledtråd om VAD
// som bör granskas i vilken ordning. "attention" täcker allt som antingen
// Bolagsverket inte kunde bekräfta rakt av, ELLER som har en flaggad
// namnkonflikt, ELLER som redan är en identitetskonflikt mot ett befintligt
// register. "excluded" (NOT_BRF) är inte en normal granskningskandidat.
type PriorityTier = "attention" | "normal" | "excluded";

function getPriorityTier(c: BrfCandidate): PriorityTier {
  if (c.candidateStatus === "NOT_BRF") return "excluded";
  if (
    c.candidateStatus === "IDENTITY_CONFLICT" ||
    c.nameConflict ||
    c.verificationOutcome === "NOT_VERIFIABLE" ||
    c.verificationOutcome === "NOT_FOUND" ||
    c.verificationOutcome === "LOOKUP_ERROR" ||
    c.verificationOutcome === "IDENTITY_CONFLICT"
  ) {
    return "attention";
  }
  return "normal";
}

const PRIORITY_ROW_STYLES: Record<PriorityTier, string> = {
  attention: "border-l-4 border-l-amber-500",
  excluded: "border-l-4 border-l-stone-300",
  normal: "border-l-4 border-l-transparent",
};

const STATUS_STYLES: Record<BrfCandidateStatus, string> = {
  PENDING: "bg-amber-100 text-amber-700",
  APPROVED: "bg-blue-100 text-blue-700",
  REJECTED: "bg-slate-200 text-slate-600",
  DUPLICATE: "bg-slate-200 text-slate-600",
  IMPORTED: "bg-green-100 text-green-700",
  IDENTITY_CONFLICT: "bg-red-100 text-red-700",
  // BRF-019E: en Bolagsverket-avvisad observation - bevarad men ALDRIG en
  // normal granskningskandidat, egen (neutral, ej röd) färg för att skilja
  // den från en genuin identitetskonflikt.
  NOT_BRF: "bg-stone-200 text-stone-600",
};

function StatusBadge({ status }: { status: BrfCandidateStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
      {BRF_CANDIDATE_STATUS_LABELS[status]}
    </span>
  );
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/** Inline mini-sök för att länka en kandidat som DUPLICATE mot en befintlig BRF (§34). */
function DuplicateLinker({
  onConfirm,
  onCancel,
  busy,
}: {
  onConfirm: (brfId: string) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Brf[]>([]);
  const [selected, setSelected] = useState<Brf | null>(null);

  useEffect(() => {
    const timeout = setTimeout(() => {
      if (query.trim().length < 2) {
        setResults([]);
        return;
      }
      fetchBrfs({ search: query.trim(), page: 1, pageSize: 8 })
        .then((res) => setResults(res.items))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(timeout);
  }, [query]);

  return (
    <div className="mt-1.5 w-64 rounded-lg border border-slate-300 bg-white p-2 shadow-sm">
      {!selected ? (
        <>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Sök BRF-namn…"
            className="mb-1.5 w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
            autoFocus
          />
          {results.length > 0 && (
            <ul className="mb-1.5 max-h-32 space-y-0.5 overflow-y-auto">
              {results.map((b) => (
                <li key={b.id}>
                  <button
                    onClick={() => setSelected(b)}
                    className="w-full truncate rounded px-1.5 py-1 text-left text-xs text-slate-700 hover:bg-slate-100"
                    title={b.name}
                  >
                    {b.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="mb-1.5 truncate text-xs font-medium text-slate-800" title={selected.name}>
          {selected.name}
        </p>
      )}
      <div className="flex gap-1.5">
        {selected && (
          <button
            onClick={() => onConfirm(selected.id)}
            disabled={busy}
            className="rounded-md bg-slate-700 px-2 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? "…" : "Bekräfta dubblett"}
          </button>
        )}
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Avbryt
        </button>
      </div>
    </div>
  );
}

export default function BrfCandidatesReviewPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-7xl px-8 py-8 text-sm text-slate-500">Laddar…</div>}>
      <BrfCandidatesReviewInner />
    </Suspense>
  );
}

function BrfCandidatesReviewInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const status = (searchParams.get("status") as BrfCandidateStatus | null) ?? undefined;
  const municipality = searchParams.get("municipality") ?? undefined;
  const identity = (searchParams.get("identity") as IdentityConfidence | null) ?? undefined;
  const verificationOutcome =
    (searchParams.get("verificationOutcome") as BrfCandidateVerificationOutcome | null) ?? undefined;
  const nameConflictParam = searchParams.get("nameConflict");
  const nameConflict = nameConflictParam === "true" ? true : nameConflictParam === "false" ? false : undefined;
  const searchParam = searchParams.get("search") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const sortBy = (searchParams.get("sortBy") as BrfCandidateSortField | null) ?? undefined;
  const sortOrder = (searchParams.get("sortOrder") as SortOrder | null) ?? "desc";

  const [summary, setSummary] = useState<BrfCandidateSummary | null>(null);
  const [items, setItems] = useState<BrfCandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState(searchParam);

  useEffect(() => {
    const timeout = setTimeout(() => {
      if (searchInput !== searchParam) {
        const params = new URLSearchParams(searchParams.toString());
        if (searchInput) params.set("search", searchInput);
        else params.delete("search");
        params.delete("page");
        router.replace(`${BASE_PATH}?${params.toString()}`);
      }
    }, 300);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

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

  function handleSort(field: BrfCandidateSortField) {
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
    fetchBrfCandidatesSummary()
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
        const res = await fetchBrfCandidates({
          status,
          municipality,
          identityConfidence: identity,
          verificationOutcome,
          nameConflict,
          search: searchParam || undefined,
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
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta BRF-kandidater.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [
    status,
    municipality,
    identity,
    verificationOutcome,
    nameConflict,
    searchParam,
    page,
    sortBy,
    sortOrder,
    refreshToken,
  ]);

  async function handleApprove(candidate: BrfCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await approveBrfCandidate(candidate.id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Godkännande misslyckades." });
    } finally {
      setBusyId(null);
    }
  }

  function startReject(id: string) {
    setRejectingId(id);
    setRejectReason("");
    setRowError(null);
  }

  async function confirmReject(candidate: BrfCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await rejectBrfCandidate(candidate.id, rejectReason.trim() || undefined);
      setRejectingId(null);
      setRejectReason("");
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Avvisning misslyckades." });
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDuplicate(candidate: BrfCandidate, linkedBrfId: string) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await markBrfCandidateDuplicate(candidate.id, linkedBrfId);
      setDuplicatingId(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Kunde inte markera dubblett." });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-7xl px-8 py-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">BRF-kandidater — Granskning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Potentiellt nya bostadsrättsföreningar från Population Discovery. Godkännande bekräftar bara att en
          kandidat är en legitim ny förening — det skapar ALDRIG en BRF automatiskt i registret.
        </p>
        <Link href="/brfs/discovery" className="mt-2 inline-block text-xs font-medium text-blue-600 hover:underline">
          → Starta en ny Population Discovery-körning
        </Link>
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
            {BRF_CANDIDATE_STATUS_LABELS[s]} ({summary?.byStatus[s] ?? "…"})
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          value={municipality ?? ""}
          onChange={(e) => setParam("municipality", e.target.value || null)}
          placeholder="Kommun…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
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
        {/* BRF-019G §4: verifieringsutfall och namnkonflikt är EGNA filter,
            kombinerbara fritt med status/kommun/identitet ovan. */}
        <select
          value={verificationOutcome ?? ""}
          onChange={(e) => setParam("verificationOutcome", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla verifieringsutfall</option>
          {VERIFICATION_OUTCOME_OPTIONS.map((v) => (
            <option key={v} value={v}>
              {BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS[v]}
            </option>
          ))}
        </select>
        <select
          value={nameConflictParam ?? ""}
          onChange={(e) => setParam("nameConflict", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Namnkonflikt: alla</option>
          <option value="true">Endast namnkonflikt</option>
          <option value="false">Utan namnkonflikt</option>
        </select>
        <input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Sök namn eller org.nr…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1100px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("name")}>
                BRF
              </th>
              <th className="px-3 py-2 font-medium">Org.nr</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("municipality")}>
                Kommun
              </th>
              <th className="px-3 py-2 font-medium">Adress</th>
              <th className="px-3 py-2 font-medium">Källa</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("identityConfidence")}>
                Identitet
              </th>
              <th className="px-3 py-2 font-medium">Verifiering</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("candidateStatus")}>
                Status
              </th>
              <th className="px-3 py-2 font-medium">Åtgärd</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!loading && !error && items.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-500">
                  Inga BRF-kandidater matchade filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((c) => {
                const isPreviewing = previewId === c.id;
                const priority = getPriorityTier(c);
                return (
                  <Fragment key={c.id}>
                    <tr
                      className={`align-middle transition-colors hover:bg-slate-100 ${PRIORITY_ROW_STYLES[priority]}`}
                      title={
                        priority === "attention"
                          ? "Kräver extra uppmärksamhet vid granskning"
                          : priority === "excluded"
                            ? "Ej en normal granskningskandidat (avvisad av Bolagsverket)"
                            : undefined
                      }
                    >
                      <td className="max-w-[180px] px-3 py-2 align-middle">
                        <button
                          onClick={() => setPreviewId((prev) => (prev === c.id ? null : c.id))}
                          className="block truncate text-left font-medium text-blue-700 hover:underline"
                          title={c.name}
                        >
                          {c.name}
                        </button>
                      </td>
                      <td className="px-3 py-2 align-middle whitespace-nowrap text-slate-700">
                        {c.organisationNumber ?? "–"}
                      </td>
                      <td className="px-3 py-2 align-middle text-slate-700">{c.municipality ?? "–"}</td>
                      <td className="max-w-[160px] px-3 py-2 align-middle truncate text-slate-600" title={c.address ?? undefined}>
                        {[c.address, c.postalCode, c.city].filter(Boolean).join(", ") || "–"}
                      </td>
                      <td className="px-3 py-2 align-middle text-slate-600">
                        {c.discoveredInRun ? BRF_POPULATION_SOURCE_LABELS[c.discoveredInRun.source] : "–"}
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <IdentityConfidenceBadge confidence={c.identityConfidence} />
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <div className="flex flex-wrap items-center gap-1">
                          <VerificationOutcomeBadge outcome={c.verificationOutcome} />
                          {c.nameConflict && <NameConflictBadge />}
                        </div>
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <StatusBadge status={c.candidateStatus} />
                        {c.candidateStatus === "REJECTED" && c.rejectionReason && (
                          <p className="mt-0.5 max-w-[140px] truncate text-[11px] text-red-500" title={c.rejectionReason}>
                            {c.rejectionReason}
                          </p>
                        )}
                        {c.linkedBrf && (
                          <Link href={`/brf/${c.linkedBrf.id}`} className="mt-0.5 block truncate text-[11px] text-blue-600 hover:underline">
                            → {c.linkedBrf.name}
                          </Link>
                        )}
                      </td>
                      <td className="px-3 py-2 align-top">
                        {c.candidateStatus === "PENDING" && rejectingId !== c.id && duplicatingId !== c.id && (
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              onClick={() => handleApprove(c)}
                              disabled={busyId === c.id}
                              className="rounded-md bg-green-600 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-white hover:bg-green-700 disabled:opacity-50"
                            >
                              {busyId === c.id ? "…" : "Godkänn"}
                            </button>
                            <button
                              onClick={() => startReject(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Avvisa
                            </button>
                            <button
                              onClick={() => setDuplicatingId(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Dubblett
                            </button>
                          </div>
                        )}
                        {c.candidateStatus === "IDENTITY_CONFLICT" && rejectingId !== c.id && duplicatingId !== c.id && (
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              onClick={() => startReject(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Avvisa
                            </button>
                            <button
                              onClick={() => setDuplicatingId(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Dubblett
                            </button>
                          </div>
                        )}
                        {rejectingId === c.id && (
                          <div className="flex w-52 flex-col gap-1.5">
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
                                onClick={() => setRejectingId(null)}
                                disabled={busyId === c.id}
                                className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Avbryt
                              </button>
                            </div>
                          </div>
                        )}
                        {duplicatingId === c.id && (
                          <DuplicateLinker
                            busy={busyId === c.id}
                            onCancel={() => setDuplicatingId(null)}
                            onConfirm={(brfId) => confirmDuplicate(c, brfId)}
                          />
                        )}
                        {rowError?.id === c.id && <p className="mt-1 w-52 text-xs text-red-600">{rowError.message}</p>}
                      </td>
                    </tr>
                    {isPreviewing && (
                      <tr className="bg-slate-50">
                        <td colSpan={9} className="px-4 py-4">
                          <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">BRF (källans observation)</p>
                              <p className="text-slate-800">{c.name}</p>
                              <p className="text-slate-500">{c.organisationNumber ?? "Org.nr saknas"}</p>
                              <p className="text-slate-500">{c.organisationForm ?? "–"}</p>
                            </div>
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Plats (enligt källan)</p>
                              <p className="text-slate-700">{c.municipality ?? "–"}</p>
                              <p className="text-slate-500">{[c.address, c.postalCode, c.city].filter(Boolean).join(", ") || "–"}</p>
                              <p className="text-slate-500">Registrerad: {formatDate(c.registrationDate)}</p>
                              <p className="text-slate-500">Källstatus: {c.sourceStatus ?? "–"}</p>
                            </div>
                            {/* BRF-019G §3: dedikerad Bolagsverket-sektion, separat från källans
                                egen observation ovan - Bolagsverket anger ingen kommun/adress för
                                organisationen (se organisation-mapper.ts), så INGEN postadress
                                visas eller kan av misstag tolkas som BRF:ens geografiska adress
                                här. §2: källans namn ställs uttryckligen mot Bolagsverkets namn
                                när nameConflict är satt. */}
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Bolagsverket-verifiering</p>
                              {!c.verificationOutcome && <p className="text-slate-400">Ingen verifiering gjord ännu.</p>}
                              {c.verificationOutcome && (
                                <>
                                  <p className="text-slate-700">
                                    <VerificationOutcomeBadge outcome={c.verificationOutcome} />
                                  </p>
                                  <p className="mt-1 text-slate-500">Organisationsnummer: {c.organisationNumber ?? "–"}</p>
                                  {c.bolagsverketName && <p className="text-slate-500">Officiellt namn: {c.bolagsverketName}</p>}
                                  {c.bolagsverketOrganisationForm && (
                                    <p className="text-slate-500">Organisationsform: {c.bolagsverketOrganisationForm}</p>
                                  )}
                                  <p className="text-slate-500">Verifieringstidpunkt: {formatDateTime(c.verifiedAt)}</p>
                                  <p className="text-slate-500">Källa: Bolagsverket</p>
                                  {c.verificationErrorMessage && (
                                    <p className="mt-1 text-orange-600">Fel: {c.verificationErrorMessage}</p>
                                  )}
                                  {c.nameConflict && (
                                    <div className="mt-1.5 rounded-md border border-red-200 bg-red-50 p-1.5">
                                      <p className="font-medium text-red-700">⚠ Namnkonflikt — kräver manuell granskning</p>
                                      <p className="mt-0.5 text-slate-600">Källans namn: {c.name}</p>
                                      <p className="text-slate-600">Bolagsverkets namn: {c.bolagsverketName ?? "–"}</p>
                                    </div>
                                  )}
                                  <p className="mt-1 text-[11px] text-slate-400">
                                    Bolagsverket anger ingen postadress/kommun för organisationen i denna vy — platsuppgifterna ovan kommer uteslutande från källan.
                                  </p>
                                </>
                              )}
                            </div>
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Evidens</p>
                              {c.evidence.length === 0 && <p className="text-slate-400">Ingen evidens.</p>}
                              <ul className="space-y-0.5">
                                {c.evidence.map((ev, i) => (
                                  <li key={`${ev.type}-${i}`} className="text-slate-600">
                                    ✓ {ev.detail ?? ev.type}
                                  </li>
                                ))}
                              </ul>
                              <p className="mt-2 mb-1 font-semibold text-slate-500 uppercase tracking-wide">Upptäckt</p>
                              <p className="text-slate-500">Först sett: {formatDateTime(c.discoveredAt)}</p>
                              <p className="text-slate-500">Senast sett: {formatDateTime(c.lastObservedAt)}</p>
                              {c.discoveredInRun && (
                                <p className="text-slate-500">
                                  Discovery-källa: {BRF_POPULATION_SOURCE_LABELS[c.discoveredInRun.source]} · {c.discoveredInRun.scopeValue}
                                </p>
                              )}
                              {c.reviewedAt && <p className="text-slate-500">Granskad: {formatDateTime(c.reviewedAt)}</p>}
                            </div>
                          </div>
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
