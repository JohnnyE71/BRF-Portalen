"use client";

import { useMemo, useState } from "react";
import {
  CATEGORY_LABELS,
  CATEGORY_STYLES,
  DATA_SOURCES,
  DATA_SOURCE_STATUS_LABELS,
  DATA_SOURCE_STATUS_STYLES,
  DEVELOPMENT_HISTORY,
  DevelopmentHistoryCategory,
  DevelopmentHistoryEntry,
} from "@/lib/development-history";

/**
 * Utvecklingshistorik — en permanent, lättläst tidslinje över BRF-Portalens
 * genomförda och planerade sprintar. Ren visualisering av
 * `development-history.ts` (ingen ny domänmodell, ingen API-hämtning).
 * Kronologin är ALDRIG förvanskad av kategorifiltret nedan - filtret döljer
 * bara kort, det sorterar inte om dem.
 */

const SYSTEM_FLOW = [
  "SCB",
  "BrfCandidate",
  "Bolagsverket",
  "Brf",
  "Webbplats",
  "Årsredovisning",
  "Text / OCR",
  "Styrelse & kontakter",
  "TV & Bredband",
  "Komplett BRF-profil",
];

function HistoryCard({ entry }: { entry: DevelopmentHistoryEntry }) {
  const [expanded, setExpanded] = useState(false);
  const isPlanned = entry.status === "PLANNED";
  const isInProgress = entry.status === "IN_PROGRESS";

  return (
    <li className="relative pl-10">
      <span
        className={`absolute left-0 top-1.5 flex h-5 w-5 items-center justify-center rounded-full border-2 ${
          isPlanned ? "border-slate-300 bg-white" : isInProgress ? "border-amber-500 bg-white" : "border-blue-600 bg-blue-600"
        }`}
        aria-hidden="true"
      >
        {isInProgress && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
        {!isPlanned && !isInProgress && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
      </span>
      <div className={`rounded-xl border bg-white p-4 shadow-sm ${isPlanned ? "border-dashed border-slate-300" : "border-slate-200"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-slate-400">{entry.id}</span>
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${CATEGORY_STYLES[entry.category]}`}>
            {CATEGORY_LABELS[entry.category]}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              isPlanned ? "bg-slate-100 text-slate-500" : isInProgress ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"
            }`}
          >
            {isPlanned ? "Planerad" : isInProgress ? "Pågår" : "Klar"}
          </span>
          <span className="ml-auto text-xs text-slate-400">{entry.date}</span>
        </div>
        <h3 className="mt-1.5 text-base font-semibold text-slate-900">{entry.title}</h3>
        <p className="mt-1 text-sm text-slate-600">{entry.summary}</p>
        {entry.detail && (
          <>
            <button
              onClick={() => setExpanded((v) => !v)}
              className="mt-2 text-xs font-medium text-blue-600 hover:underline"
            >
              {expanded ? "Dölj detaljer" : "Visa mer"}
            </button>
            {expanded && <p className="mt-1.5 text-sm text-slate-600">{entry.detail}</p>}
          </>
        )}
      </div>
    </li>
  );
}

export default function DevelopmentHistoryPage() {
  const [categoryFilter, setCategoryFilter] = useState<DevelopmentHistoryCategory | "ALL">("ALL");

  const entries = useMemo(() => {
    const sorted = [...DEVELOPMENT_HISTORY].sort((a, b) => a.order - b.order);
    return categoryFilter === "ALL" ? sorted : sorted.filter((e) => e.category === categoryFilter);
  }, [categoryFilter]);

  const categories = Object.keys(CATEGORY_LABELS) as DevelopmentHistoryCategory[];
  const completedCount = DEVELOPMENT_HISTORY.filter((e) => e.status === "COMPLETED").length;
  const inProgressCount = DEVELOPMENT_HISTORY.filter((e) => e.status === "IN_PROGRESS").length;
  const plannedCount = DEVELOPMENT_HISTORY.filter((e) => e.status === "PLANNED").length;

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Utvecklingshistorik</h1>
        <p className="mt-1 text-sm text-slate-500">
          Så har BRF-Portalen byggts upp – från grundregister och BRF-discovery till dokumentanalys, kontakter och
          datakomplettering.
        </p>
        <p className="mt-1 text-xs text-slate-400">
          {completedCount} genomförda sprintar/uppdrag{inProgressCount > 0 ? ` · ${inProgressCount} pågående` : ""} ·{" "}
          {plannedCount} planerade · kronologisk ordning, kategorifiltret nedan döljer bara kort utan att sortera om dem
        </p>
      </header>

      <div className="mb-6 flex flex-wrap gap-1.5" role="group" aria-label="Filtrera efter utvecklingsområde">
        <button
          onClick={() => setCategoryFilter("ALL")}
          className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
            categoryFilter === "ALL" ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Alla ({DEVELOPMENT_HISTORY.length})
        </button>
        {categories.map((cat) => {
          const count = DEVELOPMENT_HISTORY.filter((e) => e.category === cat).length;
          if (count === 0) return null;
          return (
            <button
              key={cat}
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                categoryFilter === cat ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {CATEGORY_LABELS[cat]} ({count})
            </button>
          );
        })}
      </div>

      <ol className="relative space-y-4 border-l border-slate-200 pl-0">
        {entries.map((entry) => (
          <HistoryCard key={entry.id} entry={entry} />
        ))}
      </ol>

      <section className="mt-12">
        <h2 className="text-xl font-semibold tracking-tight text-slate-900">Datakällor & integrationer</h2>
        <p className="mt-1 text-sm text-slate-500">
          Externa register och tjänster BRF-Portalen använder eller har utvärderat. Endast källor som faktiskt finns
          dokumenterade i projektet visas här.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {DATA_SOURCES.map((source) => (
            <div key={source.name} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{source.name}</h3>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${DATA_SOURCE_STATUS_STYLES[source.status]}`}>
                  {DATA_SOURCE_STATUS_LABELS[source.status]}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-600">{source.role}</p>
              <p className="mt-1.5 text-xs text-slate-400">{source.introducedIn}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-12 mb-4">
        <h2 className="text-xl font-semibold tracking-tight text-slate-900">Övergripande systemflöde</h2>
        <p className="mt-1 text-sm text-slate-500">Vart projektet är på väg — den fullständiga kedjan från källa till komplett BRF-profil.</p>
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          {SYSTEM_FLOW.map((step, i) => (
            <span key={step} className="flex items-center gap-2">
              <span className="rounded-full border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700">{step}</span>
              {i < SYSTEM_FLOW.length - 1 && <span className="text-slate-300">→</span>}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
