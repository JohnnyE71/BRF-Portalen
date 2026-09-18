"use client";
import { useState } from "react";

import { Check, Info, Loader2, TriangleAlert, X } from "lucide-react";

import { describeEvent, isListingDiagnostic, sourceUserLabel, stepUserLabel, type SummaryEvent } from "@/lib/deep-check-summary";

/**
 * BRF-101 DEL 41: aktivitetsloggen - varje rad är en verklig, tidsstämplad
 * händelse från körningen (ingen simulering).
 *
 * BRF-116C §7/§14: raderna skrivs i användarspråk (`describeEvent`), den råa
 * händelsetypen ligger bakom "Visa teknisk information", annons-för-annons-
 * diagnostiken (BRF-115A) är dold som standard, och loggen fälls ihop av
 * sig själv när körningen är klar så att sammanfattningen dominerar.
 */
export type DeepCheckEvent = SummaryEvent;

function StatusDot({ status }: { status: DeepCheckEvent["status"] }) {
  const base =
    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full";
  if (status === "SUCCESS")
    return (
      <span className={`${base} bg-emerald-100 text-emerald-700`}>
        <Check className="h-3 w-3" />
      </span>
    );
  if (status === "ERROR")
    return (
      <span className={`${base} bg-red-100 text-red-700`}>
        <X className="h-3 w-3" />
      </span>
    );
  if (status === "WARNING")
    return (
      <span className={`${base} bg-amber-100 text-amber-700`}>
        <TriangleAlert className="h-3 w-3" />
      </span>
    );
  if (status === "RUNNING")
    return (
      <span className={`${base} bg-blue-100 text-blue-700`}>
        <Loader2 className="h-3 w-3 motion-safe:animate-spin motion-reduce:animate-none" />
      </span>
    );
  return (
    <span className={`${base} bg-slate-100 text-slate-500`}>
      <Info className="h-3 w-3" />
    </span>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "--:--:--"
    : d.toLocaleTimeString("sv-SE", { hour12: false });
}

function isDisplayable(event: DeepCheckEvent): boolean {
  return event.type !== "STEP_STARTED";
}

function isResolved(
  events: DeepCheckEvent[],
  index: number,
  runFinished: boolean,
): boolean {
  const event = events[index];
  if (event.type !== "SOURCE_REQUEST") return true;
  if (runFinished) return true;
  return events
    .slice(index + 1)
    .some(
      (e) =>
        ((e.type === "SOURCE_RESULT" || e.type === "SOURCE_UNAVAILABLE") &&
          e.source === event.source) ||
        (e.type === "STEP_FINISHED" && e.step === event.step),
    );
}

export function DeepCheckActivityLog({
  events,
  running,
}: {
  events: DeepCheckEvent[];
  running: boolean;
}) {
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);
  // §14: öppen under körning, hopfälld när körningen är klar. Användarens
  // eget val gäller tills körläget ändras (ingen setState i en effekt).
  const [override, setOverride] = useState<{ running: boolean; open: boolean } | null>(null);
  const open = override && override.running === running ? override.open : running;
  const setOpen = (next: boolean | ((prev: boolean) => boolean)) =>
    setOverride({ running, open: typeof next === "function" ? next(open) : next });

  const diagnosticCount = events.filter((e) => isDisplayable(e) && isListingDiagnostic(e)).length;
  const rows = events.filter((e) => isDisplayable(e) && (showDiagnostics || !isListingDiagnostic(e))).map((event, index, all) => ({
    event,
    resolved: isResolved(all, index, !running),
    described: describeEvent(event),
  }));
  const visibleCount = rows.length;

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" data-testid="deep-check-activity">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <button
          type="button"
          className="flex items-center gap-2 text-left"
          aria-expanded={open}
          aria-controls="deep-check-activity-panel"
          onClick={() => setOpen((v) => !v)}
          data-testid="activity-toggle"
        >
          <h2 className="text-sm font-semibold text-slate-900">
            {running ? "Aktivitet i realtid" : "Aktivitetslogg"}
          </h2>
          <span className="text-xs text-slate-500">
            {visibleCount} händelser <span aria-hidden="true">{open ? "▲" : "▼"}</span>
          </span>
        </button>
        {open && (
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className="text-[11px] text-slate-500 underline"
              aria-pressed={showTechnical}
              onClick={() => setShowTechnical((v) => !v)}
              data-testid="activity-show-technical"
            >
              {showTechnical ? "Dölj teknisk information" : "Visa teknisk information"}
            </button>
            {diagnosticCount > 0 && (
              <button
                type="button"
                className="text-[11px] text-slate-500 underline"
                aria-pressed={showDiagnostics}
                onClick={() => setShowDiagnostics((v) => !v)}
                data-testid="activity-show-diagnostics"
              >
                {showDiagnostics ? "Dölj analyserade annonser" : `Visa analyserade annonser (${diagnosticCount})`}
              </button>
            )}
          </div>
        )}
      </header>
      <div id="deep-check-activity-panel" hidden={!open} className="max-h-[26rem] overflow-y-auto px-4 py-3">
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">
            {running ? "Väntar på första händelsen…" : "Inga händelser."}
          </p>
        ) : (
          <ol className="space-y-3">
            {rows.map(({ event, resolved, described }, index) => (
              <li key={`${event.at}-${index}`} className="flex gap-3">
                <time
                  className="w-16 shrink-0 pt-0.5 font-mono text-[11px] tabular-nums text-slate-400"
                  dateTime={event.at}
                >
                  {formatTime(event.at)}
                </time>
                <StatusDot
                  status={
                    resolved && event.status === "RUNNING" ? "INFO" : event.status
                  }
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm leading-snug text-slate-800">
                    {described.text}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {stepUserLabel(event.step)}
                    {event.source ? ` · ${sourceUserLabel(event.source)}` : ""}
                    {showTechnical && (
                      <span className="ml-1 font-mono text-slate-400" data-testid="activity-technical">
                        [{described.technical}]
                      </span>
                    )}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
