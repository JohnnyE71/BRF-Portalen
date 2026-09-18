"use client";

import { useState } from "react";

import { PIPELINE_STATUS_LABELS, type PipelineNodeStatus } from "@/components/DeepCheckPipeline";
import { describeEvent, stepUserLabel, type SummaryEvent } from "@/lib/deep-check-summary";

/**
 * BRF-116C §8: allt tekniskt bakom EN expandering, hopfälld som standard:
 * körnings-id, råa händelsetyper, anropsräkning per kategori, stegkoder,
 * utfallskoder, varningar/fel och mäklarnas inventeringsräknare.
 * Ingenting här behövs för att förstå resultatet - det finns för felsökning.
 */
export interface DiagnosticsRun {
  id: string;
  status: string;
  externalRequestCount: number;
  requestsByCategory?: { executed?: Record<string, number>; reserved?: Record<string, number>; totalExecuted?: number; totalReserved?: number } | null;
  stepHistory: { step: string; outcome: string; externalRequests: number; findings: number; errors: string[]; warnings: string[]; note: string | null }[] | null;
  warnings: string[] | null;
  errors: string[] | null;
  events: SummaryEvent[];
  startedAt: string | null;
  completedAt: string | null;
}

export function DeepCheckDiagnostics({ run, inventory }: { run: DiagnosticsRun; inventory: { broker: string; listings: number | null; analyzed: number | null; targetMatches: number | null }[] }) {
  const [open, setOpen] = useState(false);
  const [showEvents, setShowEvents] = useState(false);
  const executed = run.requestsByCategory?.executed ?? {};
  const eventTypes = run.events.reduce<Record<string, number>>((acc, e) => {
    acc[e.type] = (acc[e.type] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" data-testid="deep-check-diagnostics">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
        aria-expanded={open}
        aria-controls="deep-check-diagnostics-panel"
        onClick={() => setOpen((v) => !v)}
        data-testid="deep-check-diagnostics-toggle"
      >
        <span className="text-sm font-semibold text-slate-900">{open ? "Dölj diagnostik" : "Visa diagnostik"}</span>
        <span className="text-xs text-slate-500">
          körnings-id, anrop per källa, stegkoder, råa händelser{" "}
          <span aria-hidden="true">{open ? "▲" : "▼"}</span>
        </span>
      </button>
      <div id="deep-check-diagnostics-panel" hidden={!open} className="space-y-4 border-t border-slate-100 px-4 py-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-slate-500">Körnings-id</dt>
            <dd className="break-all font-mono text-slate-800">{run.id}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Status (rå)</dt>
            <dd className="font-mono text-slate-800">{run.status}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Externa anrop</dt>
            <dd className="tabular-nums text-slate-800">
              {run.externalRequestCount} utförda{typeof run.requestsByCategory?.totalReserved === "number" ? ` · ${run.requestsByCategory.totalReserved} reserverade` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Tid</dt>
            <dd className="text-slate-800">
              {run.startedAt ? new Date(run.startedAt).toLocaleString("sv-SE") : "—"}
              {run.completedAt ? ` → ${new Date(run.completedAt).toLocaleTimeString("sv-SE")}` : ""}
            </dd>
          </div>
        </dl>

        {Object.keys(executed).length > 0 && (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Anrop per källkategori (utförda)</h3>
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {Object.entries(executed).map(([k, v]) => (
                <li key={k} className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200">
                  {k}: {v}
                </li>
              ))}
            </ul>
          </div>
        )}

        {inventory.length > 0 && (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Mäklarinventering (kontext, inte fynd)</h3>
            <ul className="mt-1 space-y-0.5 text-xs text-slate-700">
              {inventory.map((b) => (
                <li key={b.broker}>
                  {b.broker}: {b.listings ?? "?"} annonser i kommunen · {b.analyzed ?? 0} analyserade · {b.targetMatches ?? 0} matchade denna förening
                </li>
              ))}
            </ul>
          </div>
        )}

        {run.stepHistory && run.stepHistory.length > 0 && (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Steg (tekniska koder)</h3>
            <div className="mt-1 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500">
                  <tr>
                    <th className="py-1 pr-3 font-medium">#</th>
                    <th className="py-1 pr-3 font-medium">Steg</th>
                    <th className="py-1 pr-3 font-medium">Kod</th>
                    <th className="py-1 pr-3 font-medium">Utfall</th>
                    <th className="py-1 pr-3 font-medium">Fynd</th>
                    <th className="py-1 pr-3 font-medium">Anrop</th>
                    <th className="py-1 pr-3 font-medium">Not</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {run.stepHistory.map((s, i) => (
                    <tr key={s.step}>
                      <td className="py-1 pr-3 tabular-nums text-slate-500">{i + 1}</td>
                      <td className="py-1 pr-3 text-slate-800">{stepUserLabel(s.step)}</td>
                      <td className="py-1 pr-3 font-mono text-slate-500">{s.step}</td>
                      <td className="py-1 pr-3">
                        {PIPELINE_STATUS_LABELS[s.outcome as PipelineNodeStatus] ?? s.outcome} <span className="font-mono text-slate-400">({s.outcome})</span>
                      </td>
                      <td className="py-1 pr-3 tabular-nums">{s.findings}</td>
                      <td className="py-1 pr-3 tabular-nums">{s.externalRequests}</td>
                      <td className="py-1 pr-3 text-slate-600">
                        {s.note ?? ""}
                        {s.errors.length > 0 && <span className="text-rose-700"> {s.errors.join(" · ")}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {(run.warnings?.length ?? 0) + (run.errors?.length ?? 0) > 0 && (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Varningar och fel (råa)</h3>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
              {run.errors?.map((e, i) => (
                <li key={`e-${i}`} className="text-rose-700">
                  {e}
                </li>
              ))}
              {run.warnings?.map((w, i) => (
                <li key={`w-${i}`} className="text-amber-800">
                  {w}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Händelser ({run.events.length})</h3>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {Object.entries(eventTypes).map(([k, v]) => (
              <li key={k} className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200">
                {k}: {v}
              </li>
            ))}
          </ul>
          <button type="button" className="mt-2 text-xs text-slate-600 underline" aria-expanded={showEvents} onClick={() => setShowEvents((v) => !v)} data-testid="deep-check-diagnostics-raw-events">
            {showEvents ? "Dölj råa händelser" : "Visa råa händelser"}
          </button>
          {showEvents && (
            <ol className="mt-2 max-h-80 space-y-1 overflow-y-auto font-mono text-[11px] text-slate-700">
              {run.events.map((e, i) => (
                <li key={`${e.at}-${i}`} className="break-words">
                  <span className="text-slate-400">{e.at}</span> {describeEvent(e).technical} — {e.message}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
