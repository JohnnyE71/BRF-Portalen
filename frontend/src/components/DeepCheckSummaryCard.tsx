"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import type { InboxTask } from "@/lib/api";
import type { DeepCheckSummary, SummaryItem, SummaryItemKind } from "@/lib/deep-check-summary";
import { ObservationActions } from "@/components/InboxObservationActions";

/**
 * BRF-116C §3-§5, §14-§20: den dominerande slutsammanfattningen efter en
 * avslutad BRF-kontroll. Rubrik + fakta + nästa steg överst, därefter
 * HITTAT / KRÄVER ÅTGÄRD / SAKNAS. All data kommer från
 * `deriveDeepCheckSummary()` (kanonisk Datakomplettering + inkorg +
 * körningens target-scopade fynd) - kortet härleder ingenting självt.
 *
 * CTA-hierarki (§20): primär = nästa nyttiga åtgärd (t.ex. den riktiga
 * "Ladda upp PDF"-knappen från dokumentinkorgen), sekundär = Öppna
 * BRF-sidan, tertiär = diagnostik (ligger utanför kortet).
 */

const KIND_STYLE: Record<SummaryItemKind, { badge: string; label: string }> = {
  NEW: { badge: "bg-emerald-100 text-emerald-800", label: "Nytt fynd" },
  EXISTING: { badge: "bg-slate-100 text-slate-700", label: "Finns redan" },
  APPROVED: { badge: "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200", label: "Godkänd" },
  HISTORICAL: { badge: "bg-slate-100 text-slate-600", label: "Historik" },
  BLOCKED: { badge: "bg-amber-100 text-amber-800", label: "Manuell åtgärd" },
  REVIEW: { badge: "bg-blue-100 text-blue-800", label: "Granska" },
  CONFLICT: { badge: "bg-rose-100 text-rose-800", label: "Konflikt" },
  MISSING: { badge: "bg-slate-100 text-slate-500", label: "Saknas" },
};

const TONE_STYLE: Record<DeepCheckSummary["tone"], { ring: string; heading: string; dot: string }> = {
  success: { ring: "border-emerald-200", heading: "text-emerald-900", dot: "bg-emerald-500" },
  warning: { ring: "border-amber-200", heading: "text-amber-900", dot: "bg-amber-500" },
  error: { ring: "border-rose-200", heading: "text-rose-900", dot: "bg-rose-500" },
  running: { ring: "border-blue-200", heading: "text-blue-900", dot: "bg-blue-500" },
};

function ItemRow({ item }: { item: SummaryItem }) {
  const style = KIND_STYLE[item.kind];
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2" data-testid="summary-item" data-kind={item.kind}>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-slate-900">
          {item.href ? (
            <Link href={item.href} className="hover:underline">
              {item.title}
            </Link>
          ) : (
            item.title
          )}
        </p>
        {item.detail && <p className="text-xs text-slate-600">{item.detail}</p>}
      </div>
      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${style.badge}`}>{style.label}</span>
    </li>
  );
}

function Group({ title, items, empty, testId, children }: { title: string; items: SummaryItem[]; empty: string; testId: string; children?: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid={testId} aria-labelledby={`${testId}-heading`}>
      <h3 id={`${testId}-heading`} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title} <span className="font-normal text-slate-400">({items.length})</span>
      </h3>
      {items.length === 0 ? (
        <p className="mt-2 text-xs text-slate-400">{empty}</p>
      ) : (
        <ul className="mt-1 divide-y divide-slate-100">
          {items.map((i) => (
            <ItemRow key={i.key} item={i} />
          ))}
        </ul>
      )}
      {children}
    </section>
  );
}

export function DeepCheckSummaryCard({
  summary,
  brf,
  tasks,
  onChanged,
  loadingCanonical,
}: {
  summary: DeepCheckSummary;
  brf: { id: string; name: string; organisationNumber: string | null; municipality: string | null } | null;
  /** Inkorgsuppgifterna (kanoniska) - bär den riktiga "Ladda upp PDF"-åtgärden. */
  tasks: InboxTask[];
  onChanged: () => void;
  /** Sant medan Datakomplettering/inkorg ännu hämtas efter avslutad körning. */
  loadingCanonical: boolean;
}) {
  const tone = TONE_STYLE[summary.tone];
  const next = summary.nextStep;
  const primaryTask = next?.taskKey ? (tasks.find((t) => t.taskKey === next.taskKey) ?? null) : null;
  const primaryObs = primaryTask ? (primaryTask.observations.find((o) => o.candidateId === primaryTask.primaryCandidateId) ?? primaryTask.observations[0]) : null;

  return (
    <section className={`rounded-xl border-2 bg-white p-4 shadow-sm sm:p-5 ${tone.ring}`} aria-labelledby="deep-check-summary-heading" data-testid="deep-check-summary">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
            <span className={`inline-block h-2 w-2 rounded-full ${tone.dot}`} aria-hidden="true" />
            BRF-kontroll
          </p>
          <h2 id="deep-check-summary-heading" className={`mt-1 text-xl font-semibold tracking-tight ${tone.heading}`} data-testid="summary-headline">
            {summary.headline}
          </h2>
          {brf && (
            <p className="mt-0.5 text-sm text-slate-700">
              <span className="font-medium text-slate-900">{brf.name}</span>
              {brf.organisationNumber ? <span className="tabular-nums"> · {brf.organisationNumber}</span> : null}
              {brf.municipality ? <> · {brf.municipality}</> : null}
            </p>
          )}
        </div>
        {brf && (
          <Link href={`/brf/${brf.id}`} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50" data-testid="summary-open-brf">
            Öppna BRF-sidan
          </Link>
        )}
      </div>

      {/* Fakta - en rad per påstående, aldrig råa räknare. */}
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700" data-testid="summary-facts">
        {summary.facts.map((f) => (
          <li key={f} className="flex items-center gap-1.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden="true" />
            {f}
          </li>
        ))}
        {loadingCanonical && <li className="text-slate-400">Hämtar föreningens aktuella status…</li>}
      </ul>

      {summary.sourceIssues.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status" data-testid="summary-source-issues">
          <p className="font-medium">Någon källa svarade inte den här gången</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {summary.sourceIssues.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          <p className="mt-1 text-xs">Övriga källor kontrollerades som vanligt. Kör kontrollen igen senare för att komplettera.</p>
        </div>
      )}

      {/* Nästa steg (§5) */}
      {next && (
        <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3" data-testid="summary-next-step">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-800">Nästa steg</p>
          <p className="mt-0.5 text-base font-semibold text-slate-900" data-testid="summary-next-step-label">
            {next.label}
          </p>
          {next.reason && <p className="text-xs text-slate-600">{next.reason}</p>}
          {next.blocked && <p className="mt-1 text-xs text-amber-800">Åtgärden är blockerad just nu - se orsaken ovan.</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {next.kind === "UPLOAD_PDF" && primaryTask && primaryObs ? (
              <div className="w-full" data-testid="summary-upload-action">
                <ObservationActions obs={primaryObs} task={primaryTask} onChanged={onChanged} />
              </div>
            ) : next.kind === "LINK" && !next.blocked ? (
              <Link href={next.href} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700" data-testid="summary-next-step-cta">
                {next.label}
              </Link>
            ) : null}
            {brf && next.kind !== "DONE" && (
              <Link href={next.href} className="text-sm text-blue-700 hover:underline">
                Öppna på BRF-sidan →
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Tre grupper (§4) */}
      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <Group title="Hittat" items={summary.found} empty={summary.noNewFindings ? "Inga nya fynd i denna körning." : "Inga fynd."} testId="summary-found" />
        <Group title="Kräver åtgärd" items={summary.needsAction} empty="Inget väntar på manuell åtgärd." testId="summary-needs-action" />
        <Group title="Saknas" items={summary.missing} empty={summary.completeness ? "Inget saknas enligt Datakompletteringen." : "Föreningen finns inte i portalen - ingen Datakomplettering."} testId="summary-missing" />
      </div>
    </section>
  );
}
