"use client";

import { BRF_DETAIL_TABS, formatTabLabel, type BrfDetailTabId } from "@/lib/brf-detail-tabs";

/**
 * BRF-142 — ersätter BRF-116B:s `BrfSectionNav` (ankarnavigation till
 * sektioner på SAMMA långa sida) med riktig fliknavigation: endast en
 * flik-panel visas åt gången. Semantiskt korrekt tablist/tab (STEG 19) -
 * `aria-controls` pekar på respektive flikpanels id, satt av föräldern.
 */
export function BrfDetailTabs({
  activeTab,
  counts,
  onSelect,
}: {
  activeTab: BrfDetailTabId;
  /** Endast fält som faktiskt har en meningsfull count-semantik behöver finnas med. */
  counts: Partial<Record<BrfDetailTabId, number | null>>;
  onSelect: (tab: BrfDetailTabId) => void;
}) {
  return (
    <nav
      aria-label="BRF-sidans flikar"
      className="sticky top-0 z-20 -mx-4 border-b border-slate-200 bg-slate-50/95 px-4 backdrop-blur sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8"
    >
      <div role="tablist" aria-label="BRF-sidans flikar" className="flex gap-1 overflow-x-auto py-2 text-sm">
        {BRF_DETAIL_TABS.map((t) => {
          const selected = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`brf-tab-${t.id}`}
              aria-selected={selected}
              aria-controls={`brf-tabpanel-${t.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(t.id)}
              className={`shrink-0 rounded-md px-3 py-1.5 font-medium whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                selected ? "bg-white text-blue-700 shadow-sm" : "text-slate-600 hover:bg-white hover:text-blue-700"
              }`}
            >
              {formatTabLabel(t.label, counts[t.id])}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
