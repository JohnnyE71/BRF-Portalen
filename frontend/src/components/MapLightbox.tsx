"use client";

import { useEffect } from "react";

/**
 * BRF-117B — samma enkla `fixed inset-0`-overlaymönster som `ImageLightbox`
 * (Escape/klick-utanför/X-knapp), men för godtyckligt innehåll (en större
 * Leaflet-karta) i stället för en `next/image`. Ingen anledning att tvinga
 * ImageLightbox att bli generisk - mönstret återanvänds, inte komponenten.
 */
export function MapLightbox({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="relative flex h-[85vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg bg-white" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2">
          <h2 className="text-sm font-medium text-slate-700">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-sm font-medium text-slate-500 hover:bg-slate-100">
            Stäng ✕
          </button>
        </div>
        <div className="flex-1">{children}</div>
      </div>
    </div>
  );
}
