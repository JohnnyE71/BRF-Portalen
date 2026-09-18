"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  DocumentImportBatchRun,
  StepHistoryEntry,
  fetchDocumentImportBatchRun,
  fetchLatestDocumentImportBatchRun,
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

// Samma mönster som BRF-052:s CombinedDiscoveryPanel - en enkel, löpande
// tidräknare, ingen extra polling.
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

// BRF-053 DEL 17: EN riktig, verklig kvantitet - X av Y dokument - aldrig en
// gissad global procent (steg 1/3 är trivialt korta, steg 2/3 är det enda
// steget med item-arbete, så denna procent är hederligt både steg-lokal OCH
// den bästa tillgängliga uppskattningen av helheten).
function ItemProgressBar({ processed, total, stepName, currentItemLabel }: { processed: number; total: number; stepName: string; currentItemLabel: string | null }) {
  const percent = total > 0 ? Math.round((processed / total) * 100) : 0;
  return (
    <div className="mt-2 mb-1">
      <p className="mb-1 text-xs text-slate-600">
        {stepName} — {processed} av {total} dokument{total > 0 ? ` — ${percent} %` : ""}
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

const CANDIDATE_STATUS_LABELS: Record<string, string> = {
  PENDING: "Väntar",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  IMPORTED: "Importerad",
  FAILED: "Misslyckades",
};

/**
 * BRF-053: "Pågående jobb"-panel för dokumentimport - visar SENASTE
 * DocumentImportBatchRun oavsett vilken sida som startade den (samma
 * refresh-/navigeringsrobusthet som BRF-052:s CombinedDiscoveryPanel).
 * Monteras på både /documents (DEL 8) och /documents/candidates, och
 * pollar oberoende av var den startades.
 */
export function DocumentImportBatchPanel({ refreshSignal, onCompleted }: { refreshSignal?: number; onCompleted?: () => void }) {
  const [run, setRun] = useState<DocumentImportBatchRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const prevStatusRef = useRef<string | null>(null);

  // DEL 10: hämtar senaste körningen vid montering OCH när refreshSignal
  // ändras (t.ex. direkt efter att /documents/candidates startat en ny
  // körning) - alltid från backend, aldrig bara lokalt React-state.
  useEffect(() => {
    let cancelled = false;
    fetchLatestDocumentImportBatchRun()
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

  // DEL 10: polling medan körningen pågår - samma etablerade mönster som
  // BRF-052 (ingen SSE/WebSocket utan konkret behov).
  useEffect(() => {
    if (!run || (run.status !== "PENDING" && run.status !== "RUNNING")) return;
    let cancelled = false;
    const id = run.id;
    const interval = setInterval(async () => {
      try {
        const fresh = await fetchDocumentImportBatchRun(id);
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
  const succeeded = run.processedItems - run.failedItems;
  const failedCandidates = run.candidates.filter((c) => c.status === "FAILED");

  return (
    <div className={`mb-6 rounded-xl border p-4 text-sm shadow-sm ${run.status === "COMPLETED" ? "border-green-200 bg-green-50" : run.status === "FAILED" ? "border-red-200 bg-red-50" : "border-blue-200 bg-blue-50"}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span
          className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white ${
            run.status === "COMPLETED" ? "bg-green-700" : run.status === "FAILED" ? "bg-red-700" : "bg-blue-700"
          }`}
        >
          {run.status === "PENDING" ? "Väntar" : run.status === "RUNNING" ? "Kör" : run.status === "COMPLETED" ? "Klar" : "Misslyckades"}
        </span>
        <p className="font-medium text-slate-900">Dokumentimport ({run.totalItems} dokument)</p>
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
            {run.failedItems > 0 ? `Körning klar med ${run.failedItems} fel` : "Körning klar"}
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div>
              <p className="text-xs text-slate-500">Dokument</p>
              <p className="text-lg font-semibold text-slate-900">{run.totalItems}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Klara</p>
              <p className="text-lg font-semibold text-green-700">{succeeded}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Misslyckade</p>
              <p className={`text-lg font-semibold ${run.failedItems > 0 ? "text-red-700" : "text-slate-900"}`}>{run.failedItems}</p>
            </div>
          </div>
          {failedCandidates.length > 0 && (
            <div className="mt-3 rounded-md bg-red-50 px-3 py-2 text-xs text-red-800">
              <p className="mb-1 font-medium">Misslyckade dokument:</p>
              <ul className="space-y-0.5">
                {failedCandidates.map((c) => (
                  <li key={c.id}>
                    {c.label}
                    {c.notes && <span className="text-red-600"> — {c.notes.split("\n").slice(-1)[0]}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {expanded && (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <StepChecklist history={history} currentStep={run.currentStep} totalSteps={run.totalSteps} failed={run.status === "FAILED"} />
          <p className="mt-3 text-xs font-medium text-slate-700">Dokument i denna körning</p>
          <ul className="mt-1 max-h-64 space-y-1 overflow-y-auto text-xs">
            {run.candidates.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 border-b border-slate-100 py-1 last:border-0">
                <span className="truncate text-slate-700" title={c.label}>
                  {c.label}
                </span>
                <span className="flex items-center gap-2">
                  <span
                    className={`whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                      c.status === "IMPORTED" ? "bg-green-100 text-green-700" : c.status === "FAILED" ? "bg-red-100 text-red-700" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {CANDIDATE_STATUS_LABELS[c.status] ?? c.status}
                  </span>
                  {c.status === "IMPORTED" && c.importedDocumentId && (
                    <Link href={`/documents/${c.importedDocumentId}`} className="whitespace-nowrap text-blue-700 hover:underline">
                      Visa
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
