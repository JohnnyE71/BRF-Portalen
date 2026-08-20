"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  BolagsverketBulkCheckRun,
  fetchLatestBolagsverketBulkCheckRun,
  triggerBolagsverketBulkCheck,
} from "@/lib/api";

/** Måttlig polling (inte aggressiv realtid) - bara medan en körning faktiskt pågår. */
const POLL_INTERVAL_MS = 4000;

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Trigger + körstatus för masskontroll mot Bolagsverket. READ-ONLY vad
 * gäller BRF-data - denna panel kan ALDRIG leda till en apply. Se
 * backend/src/bolagsverket/bulk-check/ för själva körningen.
 */
export function BolagsverketBulkCheckPanel() {
  const [run, setRun] = useState<BolagsverketBulkCheckRun | null>(null);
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
        const latest = await fetchLatestBolagsverketBulkCheckRun();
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
        const latest = await fetchLatestBolagsverketBulkCheckRun();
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
      const started = await triggerBolagsverketBulkCheck();
      setRun(started);
      startPolling();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte starta kontrollen.");
    } finally {
      setStarting(false);
    }
  }

  const isRunning = run?.status === "RUNNING";

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Bolagsverket-kontroll</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Jämför samtliga BRF:er med organisationsnummer mot Bolagsverket. Read-only - ingen BRF-data ändras.
          </p>
        </div>
        <button
          onClick={handleStart}
          disabled={loading || starting || isRunning}
          className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isRunning ? "Kontroll pågår…" : starting ? "Startar…" : "Kontrollera alla mot Bolagsverket"}
        </button>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !run && !error && (
        <p className="text-xs text-slate-400">Ingen kontroll har körts ännu.</p>
      )}

      {run && (
        <div className="space-y-2">
          {isRunning && (
            <div>
              <div className="mb-1 flex items-baseline justify-between text-xs">
                <span className="font-medium text-slate-700">
                  Kontrollerar… {run.checkedCount} / {run.totalCount}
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
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <div className="rounded-lg bg-slate-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-slate-900">{run.checkedCount}</p>
                  <p className="text-[11px] text-slate-500">Kontrollerade</p>
                </div>
                <div className="rounded-lg bg-emerald-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-emerald-700">{run.noDifferencesCount}</p>
                  <p className="text-[11px] text-emerald-700">Utan avvikelser</p>
                </div>
                <div className="rounded-lg bg-blue-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-blue-700">{run.remoteOnlyOnlyCount}</p>
                  <p className="text-[11px] text-blue-700">Kan kompletteras</p>
                </div>
                <div className="rounded-lg bg-amber-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-amber-700">{run.hasDifferentCount}</p>
                  <p className="text-[11px] text-amber-700">Skiljer sig</p>
                </div>
                <div className="rounded-lg bg-red-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-red-700">{run.identityConflictCount}</p>
                  <p className="text-[11px] text-red-700">Identitetskonflikter</p>
                </div>
                <div className="rounded-lg bg-red-50 px-2 py-1.5 text-center">
                  <p className="text-lg font-semibold tabular-nums text-red-700">{run.checkErrorCount}</p>
                  <p className="text-[11px] text-red-700">Kontrollfel</p>
                </div>
              </div>
              <div className="flex items-center justify-between pt-1">
                <p className="text-[11px] text-slate-400">
                  Klar {run.completedAt ? formatDateTime(run.completedAt) : ""}
                </p>
                {run.remoteOnlyOnlyCount + run.hasDifferentCount + run.identityConflictCount + run.checkErrorCount >
                  0 && (
                  <Link href="/bolagsverket-review" className="text-xs font-medium text-blue-600 hover:underline">
                    Gå till granskningskö →
                  </Link>
                )}
              </div>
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
