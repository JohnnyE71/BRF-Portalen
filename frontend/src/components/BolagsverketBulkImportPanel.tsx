"use client";

import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  BolagsverketBulkImportRun,
  fetchLatestBolagsverketBulkImportRun,
  triggerBolagsverketBulkImport,
} from "@/lib/api";

/** Måttlig polling (inte aggressiv realtid) - bara medan en körning faktiskt pågår. */
const POLL_INTERVAL_MS = 4000;

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Trigger + körstatus för massimport av Bolagsverket-snapshots (BRF-005C).
 * HÄMTAR OCH UPSERTAR ENDAST BolagsverketOrganisation - rör aldrig Brf-fält.
 * Helt separat från "Kontrollera alla mot Bolagsverket" (som numera bara
 * läser redan importerade snapshots, utan nätverksanrop) - se
 * BolagsverketBulkCheckPanel.tsx.
 */
export function BolagsverketBulkImportPanel() {
  const [run, setRun] = useState<BolagsverketBulkImportRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  function startPolling() {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const latest = await fetchLatestBolagsverketBulkImportRun();
        setRun(latest);
        if (latest && latest.status !== "RUNNING") stopPolling();
      } catch {
        // Tillfälligt nätverksfel under polling - försök igen nästa intervall.
      }
    }, POLL_INTERVAL_MS);
  }

  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      setLoading(true);
      try {
        const latest = await fetchLatestBolagsverketBulkImportRun();
        if (cancelled) return;
        setRun(latest);
        if (latest?.status === "RUNNING") startPolling();
      } catch {
        // Ingen tidigare körning eller tillfälligt fel - visa bara knappen.
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadInitial();
    return () => {
      cancelled = true;
      stopPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleStart() {
    setStarting(true);
    setError(null);
    try {
      const started = await triggerBolagsverketBulkImport();
      setRun(started);
      startPolling();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte starta importen.");
    } finally {
      setStarting(false);
    }
  }

  const isRunning = run?.status === "RUNNING";

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Bolagsverket-import</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Hämtar Bolagsverkets uppgifter för samtliga BRF:er med organisationsnummer och sparar dem separat. Ändrar
            aldrig BRF-Portalens egna uppgifter.
          </p>
        </div>
        <button
          onClick={handleStart}
          disabled={loading || starting || isRunning}
          className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isRunning ? "Importerar…" : starting ? "Startar…" : "Hämta Bolagsverket-data för alla BRF"}
        </button>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !run && !error && (
        <p className="text-xs text-slate-400">Ingen import har körts ännu.</p>
      )}

      {run && (
        <div className="space-y-2">
          {isRunning && (
            <div>
              <div className="mb-1 flex items-baseline justify-between text-xs">
                <span className="font-medium text-slate-700">
                  Importerar… {run.checkedCount} / {run.totalCount}
                </span>
                <span className="tabular-nums text-slate-500">
                  {run.totalCount > 0 ? Math.round((run.checkedCount / run.totalCount) * 100) : 0}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-500 transition-all"
                  style={{ width: `${run.totalCount > 0 ? (run.checkedCount / run.totalCount) * 100 : 0}%` }}
                />
              </div>
            </div>
          )}

          {run.status === "COMPLETED" && (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg bg-slate-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-slate-900">{run.checkedCount}</p>
                  <p className="text-[11px] text-slate-500">Kontrollerade</p>
                </div>
                <div className="rounded-lg bg-emerald-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-emerald-700">{run.importedCount}</p>
                  <p className="text-[11px] text-emerald-700">Importerade</p>
                </div>
                <div className="rounded-lg bg-red-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-red-700">{run.failedCount}</p>
                  <p className="text-[11px] text-red-700">Fel</p>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">Klar {run.completedAt ? formatDateTime(run.completedAt) : ""}</p>
            </>
          )}

          {run.status === "FAILED" && (
            <p className="text-sm text-red-600">Körningen misslyckades: {run.errorMessage ?? "Okänt fel."}</p>
          )}
        </div>
      )}
    </div>
  );
}
