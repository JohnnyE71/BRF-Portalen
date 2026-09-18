"use client";

import { useEffect, useRef, useState } from "react";
import {
  BulkApprovalRun,
  StepHistoryEntry,
  fetchBulkApprovalRun,
  fetchLatestBulkApprovalRun,
} from "@/lib/api";

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function formatElapsedSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Samma mönster som BRF-052/053 - en enkel, löpande tidräknare.
function ElapsedTimer({ startedAt, completedAt, status }: { startedAt: string; completedAt: string | null; status: string }) {
  const isRunning = status === "PENDING" || status === "RUNNING";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isRunning) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [isRunning]);
  const startMs = new Date(startedAt).getTime();
  const endMs = !isRunning && completedAt ? new Date(completedAt).getTime() : now;
  return <span className="font-mono tabular-nums text-slate-500">{formatElapsedSeconds((endMs - startMs) / 1000)}</span>;
}

function ItemProgressBar({ processed, total, stepName, currentItemLabel }: { processed: number; total: number; stepName: string; currentItemLabel: string | null }) {
  const percent = total > 0 ? Math.round((processed / total) * 100) : 0;
  return (
    <div className="mt-2 mb-1">
      <p className="mb-1 text-xs text-slate-600">
        {stepName} — {processed} av {total} kandidater{total > 0 ? ` — ${percent} %` : ""}
      </p>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
        <div className="h-full rounded-full bg-blue-600 transition-all duration-500 ease-out" style={{ width: `${percent}%` }} />
      </div>
      {currentItemLabel && <p className="mt-1 text-xs text-slate-500">Aktuellt: {currentItemLabel}</p>}
    </div>
  );
}

function StepChecklist({ history, currentStep, totalSteps, failed }: { history: StepHistoryEntry[]; currentStep: number | null; totalSteps: number | null; failed: boolean }) {
  if (!totalSteps) return null;
  const doneSteps = new Set(history.map((h) => h.step));
  return (
    <ul className="mt-3 space-y-1 text-xs">
      {Array.from({ length: totalSteps }, (_, i) => i + 1).map((step) => {
        const entry = history.find((h) => h.step === step);
        const isDone = doneSteps.has(step);
        const isActive = !isDone && step === currentStep && !failed;
        const icon = isDone ? "✓" : isActive ? "●" : "○";
        const color = isDone ? "text-green-700" : isActive ? "text-blue-700 font-medium" : "text-slate-400";
        return (
          <li key={step} className={color}>
            {icon} {entry?.label ?? (isActive ? "Pågår…" : `Steg ${step}`)}
            {entry?.detail && <span className="ml-1 text-slate-500">— {entry.detail}</span>}
          </li>
        );
      })}
    </ul>
  );
}

const OUTCOME_LABELS: Record<string, string> = {
  APPROVED: "Ny BRF skapad",
  ALREADY_EXISTS_LINKED: "Länkad till befintlig BRF",
  BLOCKED: "Blockerad vid slutkontroll",
  FAILED: "Tekniskt fel",
};

/**
 * BRF-054: "Pågående jobb"-panel för bulk-godkännande - visar SENASTE
 * BrfBulkApprovalRun oavsett var den startades (samma refresh-/
 * navigeringsrobusthet som BRF-052/053). Monteras på /brfs/candidates.
 */
export function BulkApprovalPanel({ refreshSignal, onCompleted }: { refreshSignal?: number; onCompleted?: () => void }) {
  const [run, setRun] = useState<BulkApprovalRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const prevStatusRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchLatestBulkApprovalRun()
      .then((fresh) => {
        if (!cancelled) setRun(fresh);
      })
      .catch(() => {
        if (!cancelled) setRun(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshSignal]);

  useEffect(() => {
    if (!run || (run.status !== "PENDING" && run.status !== "RUNNING")) return;
    let cancelled = false;
    const id = run.id;
    const interval = setInterval(async () => {
      try {
        const fresh = await fetchBulkApprovalRun(id);
        if (!cancelled) setRun(fresh);
      } catch {
        // ett enskilt pollningsanrop får inte krascha UI:t
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [run?.id, run?.status]);

  useEffect(() => {
    const status = run?.status ?? null;
    if (status && prevStatusRef.current && prevStatusRef.current !== status && (status === "COMPLETED" || status === "FAILED")) {
      onCompleted?.();
    }
    prevStatusRef.current = status;
  }, [run?.status, onCompleted]);

  if (loading || !run) return null;

  const history = run.stepHistory ?? [];
  const isRunning = run.status === "PENDING" || run.status === "RUNNING";
  const approvedCount = run.results.filter((r) => r.outcome === "APPROVED" || r.outcome === "ALREADY_EXISTS_LINKED").length;
  const createdCount = run.results.filter((r) => r.outcome === "APPROVED").length;
  const linkedCount = run.results.filter((r) => r.outcome === "ALREADY_EXISTS_LINKED").length;

  return (
    <div className={`mb-4 rounded-xl border p-4 text-sm shadow-sm ${run.status === "COMPLETED" ? "border-green-200 bg-green-50" : run.status === "FAILED" ? "border-red-200 bg-red-50" : "border-blue-200 bg-blue-50"}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span
          className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white ${
            run.status === "COMPLETED" ? "bg-green-700" : run.status === "FAILED" ? "bg-red-700" : "bg-blue-700"
          }`}
        >
          {run.status === "PENDING" ? "Väntar" : run.status === "RUNNING" ? "Kör" : run.status === "COMPLETED" ? "Klar" : "Misslyckades"}
        </span>
        <p className="font-medium text-slate-900">Bulk-godkännande ({run.totalItems} kandidater)</p>
        <p className="text-xs text-slate-500">startad {formatDateTime(run.startedAt)}</p>
        <ElapsedTimer startedAt={run.startedAt} completedAt={run.completedAt} status={run.status} />
        <button type="button" onClick={() => setExpanded((v) => !v)} className="ml-auto text-xs font-medium text-blue-700 hover:underline">
          {expanded ? "Dölj detaljer" : "Visa detaljer"}
        </button>
      </div>

      {isRunning && run.currentStep && run.totalSteps && run.stepName && (
        <ItemProgressBar processed={run.processedItems} total={run.totalItems} stepName={`Steg ${run.currentStep} av ${run.totalSteps} — ${run.stepName}`} currentItemLabel={run.currentItemLabel} />
      )}

      {run.status === "FAILED" && (
        <div className="mt-3 rounded-md bg-red-100 px-3 py-2 text-xs text-red-800">
          <p className="font-medium">
            Körningen avbröts i steg {run.currentStep ?? "?"} av {run.totalSteps ?? "?"}
            {run.stepName ? ` — "${run.stepName}"` : ""}.
          </p>
          {run.errorMessage && <p className="mt-1">{run.errorMessage}</p>}
        </div>
      )}

      {run.status === "COMPLETED" && (
        <div className="mt-3">
          <p className="mb-2 font-medium text-slate-900">
            {run.totalItems} kandidater behandlade
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-500">Godkända totalt</p>
              <p className="text-lg font-semibold text-green-700">{approvedCount}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Nya BRF skapade</p>
              <p className="text-lg font-semibold text-slate-900">{createdCount}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Redan registrerade</p>
              <p className="text-lg font-semibold text-slate-900">{linkedCount}</p>
            </div>
            <div>
              <p className={`text-lg font-semibold ${run.failedItems > 0 ? "text-amber-700" : "text-slate-900"}`}>{run.failedItems}</p>
              <p className="text-xs text-slate-500">Kräver fortsatt granskning / fel</p>
            </div>
          </div>
        </div>
      )}

      {expanded && (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <StepChecklist history={history} currentStep={run.currentStep} totalSteps={run.totalSteps} failed={run.status === "FAILED"} />
          <p className="mt-3 text-xs font-medium text-slate-700">Kandidater i denna körning</p>
          <ul className="mt-1 max-h-64 space-y-1 overflow-y-auto text-xs">
            {run.results.map((r) => (
              <li key={r.candidateId} className="flex items-center justify-between gap-2 border-b border-slate-100 py-1 last:border-0">
                <span className="truncate text-slate-700" title={r.reason}>
                  {r.label}
                  {r.reason && <span className="text-slate-500"> — {r.reason}</span>}
                </span>
                <span
                  className={`whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    r.outcome === "APPROVED" || r.outcome === "ALREADY_EXISTS_LINKED"
                      ? "bg-green-100 text-green-700"
                      : r.outcome === "BLOCKED"
                        ? "bg-amber-100 text-amber-700"
                        : "bg-red-100 text-red-700"
                  }`}
                >
                  {OUTCOME_LABELS[r.outcome] ?? r.outcome}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
