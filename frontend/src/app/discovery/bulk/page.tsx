"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ApiError,
  Brf,
  BULK_DISCOVERY_ITEM_STATUS_LABELS,
  BULK_DISCOVERY_RUN_STATUS_LABELS,
  BULK_DISCOVERY_SELECTION_LABELS,
  BULK_DISCOVERY_TYPE_LABELS,
  BulkDiscoveryItemStatus,
  BulkDiscoveryPreview,
  BulkDiscoveryRun,
  BulkDiscoveryRunDetail,
  BulkDiscoveryRunStatus,
  BulkDiscoverySelectionMode,
  BulkDiscoveryType,
  cancelBulkDiscoveryRun,
  fetchBrfs,
  fetchBulkDiscoveryRun,
  listBulkDiscoveryRuns,
  previewBulkDiscovery,
  resumeBulkDiscoveryRun,
  startBulkDiscovery,
} from "@/lib/api";

const RUN_STATUS_STYLES: Record<BulkDiscoveryRunStatus, string> = {
  PENDING: "bg-slate-100 text-slate-600",
  RUNNING: "bg-blue-100 text-blue-700",
  COMPLETED: "bg-emerald-100 text-emerald-700",
  PARTIAL: "bg-amber-100 text-amber-700",
  FAILED: "bg-red-100 text-red-700",
  CANCELLED: "bg-slate-200 text-slate-600",
};

const ITEM_STATUS_STYLES: Record<BulkDiscoveryItemStatus, string> = {
  PENDING: "bg-slate-100 text-slate-600",
  RUNNING: "bg-blue-100 text-blue-700",
  COMPLETED: "bg-emerald-100 text-emerald-700",
  FAILED: "bg-red-100 text-red-700",
  SKIPPED: "bg-slate-100 text-slate-500",
};

const ACTIVE_STATUSES: BulkDiscoveryRunStatus[] = ["PENDING", "RUNNING"];
const RESUMABLE_STATUSES: BulkDiscoveryRunStatus[] = ["PARTIAL", "FAILED", "CANCELLED"];
const POLL_INTERVAL_MS = 3000;

function StatusBadge({ status, styles, labels }: { status: string; styles: Record<string, string>; labels: Record<string, string> }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${styles[status] ?? "bg-slate-100 text-slate-600"}`}>
      {labels[status] ?? status}
    </span>
  );
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "medium" });
}

function formatDuration(startedAt: string | null, completedAt: string | null): string {
  if (!startedAt) return "–";
  const end = completedAt ? new Date(completedAt).getTime() : Date.now();
  const seconds = Math.max(0, Math.round((end - new Date(startedAt).getTime()) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes} min ${rest} s`;
}

function BulkDiscoveryPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const viewRunId = searchParams.get("runId");

  const [run, setRun] = useState<BulkDiscoveryRunDetail | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [history, setHistory] = useState<BulkDiscoveryRun[]>([]);

  // Startformulär
  const [type, setType] = useState<BulkDiscoveryType>("DOCUMENTS");
  const [selectionMode, setSelectionMode] = useState<BulkDiscoverySelectionMode>("NEVER_RUN");
  const [olderThanDays, setOlderThanDays] = useState(30);
  const [concurrency, setConcurrency] = useState(3);
  const [brfSearch, setBrfSearch] = useState("");
  const [brfSearchResults, setBrfSearchResults] = useState<Brf[]>([]);
  const [selectedBrfs, setSelectedBrfs] = useState<Brf[]>([]);
  const [preview, setPreview] = useState<BulkDiscoveryPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await listBulkDiscoveryRuns({ pageSize: 20 });
        if (!cancelled) setHistory(result.items);
      } catch {
        // Historiklistan är ett komplement - tyst fel räcker, huvudvyn kräver den inte.
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll den körning som visas (oavsett om den startades i denna flik eller
  // öppnades från historiken) - sluta polla så fort den inte längre pågår.
  // OBS: ingen setRun(null) vid saknad viewRunId - RunDetailView renderas
  // ändå bara när viewRunId finns (se JSX nedan), så ett kvarvarande gammalt
  // `run`-värde är ofarligt och undviker en synkron setState direkt i effekten.
  useEffect(() => {
    if (!viewRunId) return;
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      setRunLoading(true);
      setRunError(null);
      try {
        const detail = await fetchBulkDiscoveryRun(viewRunId as string);
        if (cancelled) return;
        setRun(detail);
        if (ACTIVE_STATUSES.includes(detail.status)) {
          timeoutId = setTimeout(poll, POLL_INTERVAL_MS);
        } else {
          const result = await listBulkDiscoveryRuns({ pageSize: 20 }).catch(() => null);
          if (!cancelled && result) setHistory(result.items);
        }
      } catch (err) {
        if (cancelled) return;
        setRunError(err instanceof ApiError ? err.message : "Kunde inte hämta körningen.");
      } finally {
        if (!cancelled) setRunLoading(false);
      }
    }
    poll();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [viewRunId]);

  useEffect(() => {
    let cancelled = false;
    const timeout = setTimeout(async () => {
      if (brfSearch.trim().length < 2) {
        if (!cancelled) setBrfSearchResults([]);
        return;
      }
      try {
        const result = await fetchBrfs({ search: brfSearch.trim(), pageSize: 10 });
        if (!cancelled) setBrfSearchResults(result.items);
      } catch {
        if (!cancelled) setBrfSearchResults([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [brfSearch]);

  function openRun(id: string) {
    router.push(`/discovery/bulk?runId=${id}`);
  }
  function backToStart() {
    router.push("/discovery/bulk");
  }

  async function handlePreview() {
    setPreviewError(null);
    setStartError(null);
    setPreviewLoading(true);
    try {
      const result = await previewBulkDiscovery({
        type,
        selectionMode,
        brfIds: selectionMode === "SELECTED" ? selectedBrfs.map((b) => b.id) : undefined,
        olderThanDays: selectionMode === "OLDER_THAN_DAYS" ? olderThanDays : undefined,
      });
      setPreview(result);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Kunde inte hämta förhandsgranskning.");
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleStart() {
    setStartError(null);
    setBusy(true);
    try {
      const started = await startBulkDiscovery({
        type,
        selectionMode,
        brfIds: selectionMode === "SELECTED" ? selectedBrfs.map((b) => b.id) : undefined,
        olderThanDays: selectionMode === "OLDER_THAN_DAYS" ? olderThanDays : undefined,
        concurrency,
      });
      openRun(started.id);
    } catch (err) {
      setStartError(err instanceof ApiError ? err.message : "Kunde inte starta körningen.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!run) return;
    setBusy(true);
    try {
      const updated = await cancelBulkDiscoveryRun(run.id);
      setRun((prev) => (prev ? { ...prev, ...updated } : prev));
    } catch (err) {
      setRunError(err instanceof ApiError ? err.message : "Kunde inte avbryta körningen.");
    } finally {
      setBusy(false);
    }
  }

  async function handleResume() {
    if (!run) return;
    setBusy(true);
    try {
      await resumeBulkDiscoveryRun(run.id);
      const detail = await fetchBulkDiscoveryRun(run.id);
      setRun(detail);
    } catch (err) {
      setRunError(err instanceof ApiError ? err.message : "Kunde inte återuppta körningen.");
    } finally {
      setBusy(false);
    }
  }

  const needsWebsiteHint = selectionMode !== "SELECTED";

  return (
    <div className="mx-auto max-w-6xl px-6 py-8">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Massdiscovery</h1>
          <p className="mt-1 text-sm text-slate-500">
            Kör Document Discovery och/eller External Source Discovery (inkl. styrelse &amp; kontakt) över flera BRF:er samtidigt —
            kontrollerat, spårbart och med samma granskningskrav som en enskild körning.
          </p>
        </div>
        {viewRunId && (
          <button
            onClick={backToStart}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            ← Ny körning
          </button>
        )}
      </div>

      {!viewRunId && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="mb-4 text-sm font-semibold text-slate-900">Starta massdiscovery</h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Vad ska sökas?</label>
                <select
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as BulkDiscoveryType);
                    setPreview(null);
                  }}
                  className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                >
                  {(Object.keys(BULK_DISCOVERY_TYPE_LABELS) as BulkDiscoveryType[]).map((t) => (
                    <option key={t} value={t}>
                      {BULK_DISCOVERY_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Vilka BRF:er?</label>
                <select
                  value={selectionMode}
                  onChange={(e) => {
                    setSelectionMode(e.target.value as BulkDiscoverySelectionMode);
                    setPreview(null);
                  }}
                  className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                >
                  {(Object.keys(BULK_DISCOVERY_SELECTION_LABELS) as BulkDiscoverySelectionMode[]).map((m) => (
                    <option key={m} value={m}>
                      {BULK_DISCOVERY_SELECTION_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>

              {selectionMode === "OLDER_THAN_DAYS" && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">Äldre än (dagar)</label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={olderThanDays}
                    onChange={(e) => {
                      setOlderThanDays(Number(e.target.value) || 1);
                      setPreview(null);
                    }}
                    className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Samtidighet (concurrency)</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value) || 1)}
                  className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                />
                <p className="mt-1 text-[11px] text-slate-400">Hur många BRF:er som bearbetas parallellt. Konservativt standardvärde: 3.</p>
              </div>
            </div>

            {selectionMode === "SELECTED" && (
              <div className="mt-4">
                <label className="mb-1 block text-xs font-medium text-slate-500">Sök och lägg till BRF:er</label>
                <input
                  type="text"
                  value={brfSearch}
                  onChange={(e) => setBrfSearch(e.target.value)}
                  placeholder="Sök BRF-namn…"
                  className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                />
                {brfSearchResults.length > 0 && (
                  <div className="mt-1 max-h-48 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-sm">
                    {brfSearchResults.map((b) => (
                      <button
                        key={b.id}
                        onClick={() => {
                          if (!selectedBrfs.some((s) => s.id === b.id)) {
                            setSelectedBrfs((prev) => [...prev, b]);
                            setPreview(null);
                          }
                          setBrfSearch("");
                          setBrfSearchResults([]);
                        }}
                        className="block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-50"
                      >
                        {b.name} <span className="text-xs text-slate-400">{b.municipality}</span>
                      </button>
                    ))}
                  </div>
                )}
                {selectedBrfs.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selectedBrfs.map((b) => (
                      <span
                        key={b.id}
                        className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
                      >
                        {b.name}
                        <button
                          onClick={() => {
                            setSelectedBrfs((prev) => prev.filter((s) => s.id !== b.id));
                            setPreview(null);
                          }}
                          className="text-blue-400 hover:text-blue-700"
                          aria-label={`Ta bort ${b.name}`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="mt-5 flex items-center gap-3 border-t border-slate-100 pt-4">
              <button
                onClick={handlePreview}
                disabled={previewLoading || (selectionMode === "SELECTED" && selectedBrfs.length === 0)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {previewLoading ? "Kontrollerar…" : "Förhandsgranska"}
              </button>
              <button
                onClick={handleStart}
                disabled={busy || !preview || preview.totalSelected === 0}
                className="rounded-md bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? "Startar…" : "Starta körning"}
              </button>
              {preview && (
                <span className="text-xs text-slate-500">Förhandsgranskning måste göras om efter varje ändring av urvalet ovan.</span>
              )}
            </div>

            {previewError && <p className="mt-3 text-sm text-red-600">{previewError}</p>}
            {startError && <p className="mt-3 text-sm text-red-600">{startError}</p>}

            {preview && (
              <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-4 text-sm">
                <p className="font-medium text-slate-900">
                  {preview.totalSelected} BRF valda
                </p>
                <ul className="mt-1.5 space-y-0.5 text-slate-600">
                  <li>
                    {preview.withWebsite} har webbplats · {preview.withoutWebsite} saknar webbplats
                    {needsWebsiteHint && preview.withoutWebsite > 0 && " (dessa markeras “Hoppades över”, ingen felkörning)"}
                  </li>
                  {preview.neverRunDocuments !== null && <li>{preview.neverRunDocuments} har aldrig körts med Document Discovery</li>}
                  {preview.neverRunExternalSources !== null && (
                    <li>{preview.neverRunExternalSources} har aldrig körts med External Source Discovery</li>
                  )}
                </ul>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-3">
              <h2 className="text-sm font-semibold text-slate-900">Körningshistorik</h2>
            </div>
            {history.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">Inga massdiscovery-körningar ännu.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                      <th className="px-4 py-2 font-medium">Startad</th>
                      <th className="px-4 py-2 font-medium">Typ</th>
                      <th className="px-4 py-2 font-medium">Omfattning</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium text-right">Klara/Totalt</th>
                      <th className="px-4 py-2 font-medium text-right">Varaktighet</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((h) => (
                      <tr
                        key={h.id}
                        onClick={() => openRun(h.id)}
                        className="cursor-pointer border-b border-slate-50 hover:bg-slate-50"
                      >
                        <td className="px-4 py-2 text-slate-700">{formatDateTime(h.startedAt)}</td>
                        <td className="px-4 py-2 text-slate-600">{BULK_DISCOVERY_TYPE_LABELS[h.type]}</td>
                        <td className="px-4 py-2 text-slate-600">{BULK_DISCOVERY_SELECTION_LABELS[h.selectionMode]}</td>
                        <td className="px-4 py-2">
                          <StatusBadge status={h.status} styles={RUN_STATUS_STYLES} labels={BULK_DISCOVERY_RUN_STATUS_LABELS} />
                        </td>
                        <td className="px-4 py-2 text-right text-slate-600">
                          {h.completedCount + h.failedCount + h.skippedCount} / {h.totalCount}
                        </td>
                        <td className="px-4 py-2 text-right text-slate-500">{formatDuration(h.startedAt, h.completedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {viewRunId && (
        <RunDetailView
          run={run}
          loading={runLoading}
          error={runError}
          busy={busy}
          onCancel={handleCancel}
          onResume={handleResume}
        />
      )}
    </div>
  );
}

function RunDetailView({
  run,
  loading,
  error,
  busy,
  onCancel,
  onResume,
}: {
  run: BulkDiscoveryRunDetail | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  onCancel: () => void;
  onResume: () => void;
}) {
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (loading && !run) return <p className="text-sm text-slate-500">Laddar…</p>;
  if (!run) return null;

  const processed = run.completedCount + run.failedCount + run.skippedCount;
  const percent = run.totalCount > 0 ? Math.round((processed / run.totalCount) * 100) : 0;
  const isActive = ACTIVE_STATUSES.includes(run.status);
  const isResumable = RESUMABLE_STATUSES.includes(run.status) && run.pendingCount > 0;

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">Massdiscovery</h2>
              <StatusBadge status={run.status} styles={RUN_STATUS_STYLES} labels={BULK_DISCOVERY_RUN_STATUS_LABELS} />
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {BULK_DISCOVERY_TYPE_LABELS[run.type]} · {BULK_DISCOVERY_SELECTION_LABELS[run.selectionMode]}
              {run.olderThanDays ? ` (${run.olderThanDays} dagar)` : ""} · concurrency {run.concurrency}
            </p>
          </div>
          <div className="flex gap-2">
            {isActive && (
              <button
                onClick={onCancel}
                disabled={busy || !!run.cancelRequestedAt}
                className="rounded-md border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                {run.cancelRequestedAt ? "Avbryts…" : "Avbryt körning"}
              </button>
            )}
            {isResumable && (
              <button
                onClick={onResume}
                disabled={busy}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Återuppta
              </button>
            )}
          </div>
        </div>

        <div className="mt-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>
              {processed} / {run.totalCount} behandlade
            </span>
            <span>{percent} %</span>
          </div>
          <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all ${run.status === "FAILED" ? "bg-red-500" : "bg-blue-500"}`}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          <Stat label="Klara" value={run.completedCount} />
          <Stat label="Misslyckade" value={run.failedCount} tone={run.failedCount > 0 ? "warn" : undefined} />
          <Stat label="Hoppade över" value={run.skippedCount} />
          <Stat label="Dokumentkandidater" value={run.documentCandidatesFound} />
          <Stat label="Externa källor" value={run.externalSourceCandidatesFound} />
          <Stat label="Styrelse/kontakt" value={run.boardContactFindingsFound} />
        </div>

        {run.errorMessage && (
          <p className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">{run.errorMessage}</p>
        )}

        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4 text-xs">
          <Link href="/documents/candidates?status=PENDING" className="rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700 hover:bg-blue-100">
            Öppna dokumentkandidater →
          </Link>
          <Link href="/external-sources/review?status=PENDING" className="rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700 hover:bg-blue-100">
            Öppna externa källor →
          </Link>
          <Link href="/board-contacts/review?status=UNVERIFIED" className="rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700 hover:bg-blue-100">
            Öppna styrelse-/kontaktgranskning →
          </Link>
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Per BRF</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                <th className="px-4 py-2 font-medium">BRF</th>
                <th className="px-4 py-2 font-medium text-right">Dokument</th>
                <th className="px-4 py-2 font-medium text-right">Källor</th>
                <th className="px-4 py-2 font-medium text-right">Styrelse/kontakt</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium text-right">Tid</th>
                <th className="px-4 py-2 font-medium">Fel</th>
              </tr>
            </thead>
            <tbody>
              {run.items.map((item) => (
                <tr key={item.id} className="border-b border-slate-50 hover:bg-slate-50">
                  <td className="max-w-[220px] truncate px-4 py-2 text-slate-800" title={item.brf.name}>
                    <Link href={`/brf/${item.brf.id}`} className="hover:underline">
                      {item.brf.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-right text-slate-600">{item.documentCandidatesFound || "–"}</td>
                  <td className="px-4 py-2 text-right text-slate-600">{item.externalSourceCandidatesFound || "–"}</td>
                  <td className="px-4 py-2 text-right text-slate-600">{item.boardContactFindingsFound || "–"}</td>
                  <td className="px-4 py-2">
                    <StatusBadge status={item.status} styles={ITEM_STATUS_STYLES} labels={BULK_DISCOVERY_ITEM_STATUS_LABELS} />
                  </td>
                  <td className="px-4 py-2 text-right text-slate-500">{formatDuration(item.startedAt, item.completedAt)}</td>
                  <td className="max-w-[200px] truncate px-4 py-2 text-slate-500" title={item.errorReason ?? undefined}>
                    {item.errorReason ?? "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <div className="rounded-md border border-slate-100 bg-slate-50 px-3 py-2">
      <div className={`text-lg font-semibold tabular-nums ${tone === "warn" && value > 0 ? "text-red-600" : "text-slate-900"}`}>
        {value}
      </div>
      <div className="text-[11px] text-slate-500">{label}</div>
    </div>
  );
}

export default function BulkDiscoveryPage() {
  return (
    <Suspense fallback={<div className="px-6 py-8 text-sm text-slate-500">Laddar…</div>}>
      <BulkDiscoveryPageInner />
    </Suspense>
  );
}
