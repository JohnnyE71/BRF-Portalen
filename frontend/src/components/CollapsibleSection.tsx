"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/**
 * BRF-116B: sektion på BRF-sidan som kan fällas ihop. Tomma sekundära
 * sektioner startar hopfällda men behåller alltid en rad som förklarar
 * vad som saknas och vad nästa möjliga handling är (`summary`/`action`).
 */
export function CollapsibleSection({
  id,
  title,
  summary,
  badge,
  action,
  defaultOpen,
  children,
}: {
  id?: string;
  title: string;
  /** Kort statusrad som alltid syns - även när sektionen är hopfälld. */
  summary?: ReactNode;
  badge?: ReactNode;
  /** Primär handling som alltid syns i rubrikraden. */
  action?: ReactNode;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = id ? `${id}-panel` : undefined;
  return (
    <section id={id} className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-sm" data-testid={id ? `section-${id}` : undefined}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={panelId}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden="true" />
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-600">{title}</h2>
          {badge}
          {summary && <span className="ml-1 truncate text-xs text-slate-500">{summary}</span>}
        </button>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
      <div id={panelId} hidden={!open} className="border-t border-slate-100 px-4 py-4 sm:px-5">
        {children}
      </div>
    </section>
  );
}
