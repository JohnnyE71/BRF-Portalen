"use client";

import { Check, CircleDot, Circle, TriangleAlert, PauseCircle } from "lucide-react";
import type { SimpleSourceStatus, SourceStatusRow } from "@/lib/deep-check-summary";

/**
 * BRF-118 §5/§6/§7: den stora detaljpanelen för DET AKTIVA steget under en
 * körning. Allt innehåll kommer från redan härledd, verklig data
 * (`describeCurrentActivity`/`deriveSourceStatuses`, se deep-check-summary.ts)
 * - panelen lägger till NOLL ny logik för vad som "borde" hända, bara
 * presentation. Innehåller ingen tidsuppskattning, eftersom en sådan inte
 * går att beräkna ur den verkliga körningen.
 */

export interface CurrentActivityView {
  headline: string;
  details: string[];
}

function checklistIcon(status: SimpleSourceStatus) {
  switch (status) {
    case "Kontrollerad":
    case "Fynd":
      return <Check className="h-3.5 w-3.5 text-emerald-600" />;
    case "Pausad":
      return <PauseCircle className="h-3.5 w-3.5 text-slate-400" />;
    case "Fel":
      return <TriangleAlert className="h-3.5 w-3.5 text-amber-600" />;
    case "Pågår":
      return <CircleDot className="h-3.5 w-3.5 text-blue-600" />;
    default:
      return <Circle className="h-3.5 w-3.5 text-slate-300" />;
  }
}

export function DeepCheckStepPanel({
  stepLabel,
  currentStep,
  totalSteps,
  progress,
  activity,
  sourceRows,
  brfName,
}: {
  stepLabel: string | null;
  currentStep: number | null;
  totalSteps: number | null;
  progress: number;
  activity: CurrentActivityView | null;
  sourceRows: SourceStatusRow[];
  brfName: string | null;
}) {
  return (
    <section
      className="relative overflow-hidden rounded-2xl border border-blue-100 bg-gradient-to-b from-blue-50/70 to-white p-5 shadow-sm"
      aria-live="polite"
      data-testid="deep-check-now"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-800">
          Steg {currentStep ?? "–"} av {totalSteps ?? 12}
          {stepLabel && <span> · {stepLabel}</span>}
        </p>
        <p className="text-xs font-semibold tabular-nums text-blue-700">{progress}%</p>
      </div>

      <div className="mt-2 h-2 overflow-hidden rounded-full bg-blue-100/70">
        <div
          className="h-full rounded-full bg-gradient-to-r from-blue-500 to-blue-600 transition-all duration-500"
          style={{ width: `${progress}%` }}
          role="progressbar"
          aria-label="Kontrollens förlopp"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
        />
      </div>

      <p className="mt-3 text-base font-semibold text-slate-900">
        {activity?.headline ?? "Startar kontrollen…"}
        {brfName ? <span className="font-normal text-slate-600"> · {brfName}</span> : null}
      </p>
      {activity && activity.details.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-x-4 text-sm text-slate-700">
          {activity.details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}

      {/* §5: en ärlig checklista över de källor detta steg faktiskt rör -
          härledd ur samma sourceRows som källpanelen, aldrig en egen gissning. */}
      {sourceRows.length > 0 && (
        <ul className="mt-4 space-y-1.5 border-t border-blue-100 pt-3" data-testid="deep-check-now-checklist">
          {sourceRows.map((row) => (
            <li key={row.source} className="flex items-center gap-2 text-sm text-slate-700">
              {checklistIcon(row.status)}
              <span className={row.status === "Pågår" ? "font-medium text-slate-900" : ""}>{row.label}</span>
              {row.detail && <span className="text-xs text-slate-400">— {row.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
