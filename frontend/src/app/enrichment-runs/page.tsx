"use client";

import { useEffect, useRef, useState } from "react";
import {
  BrfEnrichmentRun,
  EnrichmentPreflightResult,
  cancelEnrichmentRun,
  fetchEnrichmentRun,
  previewEnrichmentRun,
  startEnrichmentRun,
} from "@/lib/api";

/**
 * BRF-059 DEL 19: den tidigare saknade UI:n för enrichment-jobmotorn
 * (BRF-058:s viktigaste fynd - BRF-024E1-pipelinen kunde fram till denna
 * sprint ENDAST köras via curl, ingen progress, ingen kostnadsdialog). Egen,
 * liten sida (samma motivering som /discovery/bulk - ett flerBRF-batchjobb
 * passar inte naturligt in i en enskild BRF:s detaljsida eller
 * /settings-kontrollpanelen).
 */

const STEP_LABELS: Record<string, string> = {
  LOCAL_DOCUMENT_DISCOVERY: "Lokal dokumentdiscovery (webbplats/SBC/SvenskBRF)",
  WEBSITE_DISCOVERY: "Webbplatsdiscovery (Brave)",
  EXTERNAL_DOCUMENT_DISCOVERY: "Extern dokumentsökning (Brave)",
  DOCUMENT_IMPORT: "Dokumentimport",
  TEXT_EXTRACTION: "Textextraktion (OCR vid behov)",
  FINDING_EXTRACTION: "TV/bredbandsfynd",
  MANAGING_AGENT_EXTRACTION: "Förvaltarextraktion",
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: "Väntar",
  RUNNING: "Kör",
  COMPLETED: "Klar",
  FAILED: "Misslyckades",
  CANCELLED: "Avbruten",
};

function parseBrfIds(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function ProgressBar({ processed, total }: { processed: number; total: number }) {
  const percent = total > 0 ? Math.round((processed / total) * 100) : 0;
  return (
    <div className="mt-2 mb-1">
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-blue-600 transition-all duration-500 ease-out"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

export default function EnrichmentRunsPage() {
  const [brfIdsRaw, setBrfIdsRaw] = useState("");
  const [selectionLabel, setSelectionLabel] = useState("");
  const [preflight, setPreflight] = useState<EnrichmentPreflightResult | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [run, setRun] = useState<BrfEnrichmentRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  function startPolling(runId: string) {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const fresh = await fetchEnrichmentRun(runId);
        setRun(fresh);
        if (fresh.status !== "PENDING" && fresh.status !== "RUNNING" && pollRef.current) {
          clearInterval(pollRef.current);
        }
      } catch {
        // ett enskilt pollningsanrop får inte krascha UI:t
      }
    }, 1500);
  }

  async function handlePreflight() {
    setError(null);
    const brfIds = parseBrfIds(brfIdsRaw);
    if (brfIds.length === 0) {
      setError("Ange minst ett Brf-id.");
      return;
    }
    setPreflightLoading(true);
    try {
      const result = await previewEnrichmentRun(brfIds);
      setPreflight(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Förhandsgranskning misslyckades.");
    } finally {
      setPreflightLoading(false);
    }
  }

  async function handleStart() {
    setError(null);
    const brfIds = parseBrfIds(brfIdsRaw);
    if (brfIds.length === 0) {
      setError("Ange minst ett Brf-id.");
      return;
    }
    try {
      const started = await startEnrichmentRun(brfIds, selectionLabel || undefined);
      setRun(started);
      startPolling(started.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Start misslyckades.");
    }
  }

  async function handleCancel() {
    if (!run) return;
    try {
      const cancelled = await cancelEnrichmentRun(run.id);
      setRun(cancelled);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Avbrytning misslyckades.");
    }
  }

  const isRunning = run?.status === "PENDING" || run?.status === "RUNNING";

  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="mb-1 text-xl font-semibold text-slate-900">Enrichment-körning</h1>
      <p className="mb-6 text-sm text-slate-600">
        Kör webbplats-/dokumentdiscovery, import, textextraktion, TV/bredbandsfynd och
        förvaltarextraktion i EN asynkron, progress-spårad körning över ett urval BRF:er
        (BRF-059).
      </p>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <label className="mb-1 block text-xs font-medium text-slate-700">
          Brf-id:n (kommaseparerat eller ett per rad)
        </label>
        <textarea
          className="w-full rounded-md border border-slate-300 p-2 text-sm"
          rows={4}
          value={brfIdsRaw}
          onChange={(e) => {
            setBrfIdsRaw(e.target.value);
            setPreflight(null);
          }}
          disabled={isRunning}
        />
        <label className="mt-3 mb-1 block text-xs font-medium text-slate-700">
          Beskrivning (valfritt)
        </label>
        <input
          className="w-full rounded-md border border-slate-300 p-2 text-sm"
          value={selectionLabel}
          onChange={(e) => setSelectionLabel(e.target.value)}
          disabled={isRunning}
          placeholder="t.ex. Teknisk testbatch BRF-059 DEL 20"
        />

        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={handlePreflight}
            disabled={preflightLoading || isRunning}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Förhandsgranska
          </button>
          <button
            type="button"
            onClick={handleStart}
            disabled={isRunning}
            className="rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            Starta
          </button>
          {isRunning && (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-md border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
            >
              Avbryt
            </button>
          )}
        </div>

        {error && <p className="mt-3 text-sm text-red-700">{error}</p>}

        {preflight && (
          <div className="mt-4 rounded-md bg-slate-50 p-3 text-sm">
            <p className="font-medium text-slate-900">Förhandsgranskning</p>
            <ul className="mt-1 space-y-0.5 text-slate-700">
              <li>Urval: {preflight.brfCount} BRF</li>
              <li>Har redan årsredovisning: {preflight.alreadyHasAnnualReport}</li>
              <li>Behöver webbplatsdiscovery: {preflight.needsWebsiteDiscovery}</li>
              <li>Behöver extern dokumentsökning: {preflight.needsExternalDocumentSearch}</li>
              <li>Beräknade Brave-queries: {preflight.websiteQueriesEstimate + preflight.externalDocumentQueriesEstimate}</li>
              <li className="font-medium">Maxkostnad: {preflight.estimatedMaxCostSek.toFixed(2)} kr</li>
            </ul>
          </div>
        )}
      </div>

      {run && (
        <div
          className={`mt-6 rounded-xl border p-4 text-sm shadow-sm ${
            run.status === "COMPLETED"
              ? "border-green-200 bg-green-50"
              : run.status === "FAILED"
                ? "border-red-200 bg-red-50"
                : run.status === "CANCELLED"
                  ? "border-amber-200 bg-amber-50"
                  : "border-blue-200 bg-blue-50"
          }`}
        >
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span
              className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white ${
                run.status === "COMPLETED"
                  ? "bg-green-700"
                  : run.status === "FAILED"
                    ? "bg-red-700"
                    : run.status === "CANCELLED"
                      ? "bg-amber-700"
                      : "bg-blue-700"
              }`}
            >
              {STATUS_LABELS[run.status] ?? run.status}
            </span>
            <p className="font-medium text-slate-900">
              {run.selectionLabel ?? `${run.brfIds.length} BRF`}
            </p>
          </div>

          {run.currentStep && run.totalSteps && (
            <p className="text-xs text-slate-600">
              Steg {run.currentStep} av {run.totalSteps} —{" "}
              {STEP_LABELS[run.stepName ?? ""] ?? run.stepName}
            </p>
          )}
          <ProgressBar processed={run.processedItems} total={run.totalItems} />
          {run.currentItemLabel && (
            <p className="text-xs text-slate-500">Aktuellt: {run.currentItemLabel}</p>
          )}

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
            <div>
              <p className="text-xs text-slate-500">Bearbetade</p>
              <p className="text-lg font-semibold text-slate-900">
                {run.processedItems} / {run.totalItems}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Lyckade</p>
              <p className="text-lg font-semibold text-green-700">{run.successCount}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Misslyckade</p>
              <p className="text-lg font-semibold text-red-700">{run.failedCount}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Hoppade över</p>
              <p className="text-lg font-semibold text-slate-600">{run.skippedCount}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Kostnad (est. / faktisk)</p>
              <p className="text-lg font-semibold text-slate-900">
                {(run.estimatedCostSek ?? 0).toFixed(2)} / {run.actualCostSek.toFixed(2)} kr
              </p>
            </div>
          </div>

          {run.errorMessage && (
            <div className="mt-3 rounded-md bg-red-100 px-3 py-2 text-xs text-red-800">
              {run.errorMessage}
            </div>
          )}

          {run.stepHistory && run.stepHistory.length > 0 && (
            <div className="mt-3 border-t border-slate-200 pt-3">
              <p className="mb-1 text-xs font-medium text-slate-700">Steghistorik</p>
              <ul className="space-y-1 text-xs text-slate-600">
                {run.stepHistory.map((entry, i) => (
                  <li key={i}>
                    {STEP_LABELS[entry.step] ?? entry.step}: {entry.successCount} lyckade,{" "}
                    {entry.failedCount} misslyckade, {entry.skippedCount} hoppade över (av{" "}
                    {entry.totalItems})
                    {entry.requestsExecuted !== undefined && (
                      <span className="text-slate-500">
                        {" "}
                        — {entry.requestsExecuted} nya Brave-anrop, {entry.requestsReused ?? 0}{" "}
                        återanvända (kostnads-idempotens, BRF-060)
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
