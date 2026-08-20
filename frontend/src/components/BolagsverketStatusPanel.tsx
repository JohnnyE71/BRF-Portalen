"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, BolagsverketStatusSummary, fetchBolagsverketStatus } from "@/lib/api";

function formatDateTime(value: string | null): string {
  if (!value) return "Aldrig";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Konsoliderad, alltid-aktuell statussammanfattning (BRF-005D, krav #7) -
 * slår ihop import- och kontrolldata i EN vy. Undviker medvetet en
 * "X behöver granskas"-summering baserad på det grova outcome-läget, eftersom
 * det numera nästan alltid bara speglar den systematiska namnskillnaden.
 * "Adressavvikelser" är den siffra som faktiskt är värd att agera på.
 */
export function BolagsverketStatusPanel() {
  const [status, setStatus] = useState<BolagsverketStatusSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchBolagsverketStatus();
        if (!cancelled) setStatus(data);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta Bolagsverket-status.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3">
        <h2 className="text-sm font-semibold text-slate-900">Bolagsverket</h2>
        <p className="mt-0.5 text-xs text-slate-500">Aktuellt läge för de importerade snapshotarna, oavsett senaste körning.</p>
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {status && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="rounded-lg bg-slate-50 px-2 py-1.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-slate-900">
                {status.snapshotCount} / {status.brfWithOrgNumberCount}
              </p>
              <p className="text-[11px] text-slate-500">Snapshots</p>
            </div>
            <div className="rounded-lg bg-amber-50 px-2 py-1.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-amber-700">{status.addressDiscrepancyCount}</p>
              <p className="text-[11px] text-amber-700">Adressavvikelser</p>
            </div>
            <div className="rounded-lg bg-slate-50 px-2 py-1.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-slate-900">{status.staleSnapshotCount}</p>
              <p className="text-[11px] text-slate-500">Uppdatering tillgänglig</p>
            </div>
            <div className="rounded-lg bg-red-50 px-2 py-1.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-red-700">{status.identityConflictCount}</p>
              <p className="text-[11px] text-red-700">Identitetskonflikter</p>
            </div>
            <div className="rounded-lg bg-red-50 px-2 py-1.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-red-700">{status.checkErrorCount}</p>
              <p className="text-[11px] text-red-700">Kontrollfel</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>Senast full import: {formatDateTime(status.lastFullImportAt)}</span>
            <span>Snapshots äldre än {status.staleThresholdDays} dagar räknas som &ldquo;uppdatering tillgänglig&rdquo;.</span>
          </div>
          {status.addressDiscrepancyCount > 0 && (
            <Link href="/bolagsverket-review" className="inline-block text-xs font-medium text-blue-600 hover:underline">
              Granska adressavvikelser →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
