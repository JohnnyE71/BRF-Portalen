"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";

import {
  ADDRESS_REJECT_LABELS,
  chooseBuildingImageSource,
  lookupStreetView,
  readStreetViewConfig,
  streetViewCaption,
  type AddressSource,
  type StreetViewConfig,
  type StreetViewLookup,
} from "@/lib/street-view";

/**
 * BRF-116B: byggnadsbild för en förening. Komponenten är förberedd för en
 * bildkälla med proveniens (källa, rättighet, hämtningsdatum) men scrapar
 * eller kopierar aldrig något själv.
 *
 * BRF-116F: valfri extern källa - Google Street View Static API - med
 * prioriteten egen bild > Street View > tomläge. Uppslaget görs ENDAST här
 * (kortet renderas bara på BRF-detaljsidan), metadata först, aldrig för en
 * box-/c/o-/förvaltaradress, och bilden hämtas av webbläsaren direkt från
 * Google - portalen lagrar, proxar eller cachar den aldrig. Googles inbäddade
 * attribution i bilden täcks eller beskärs inte (object-contain i lightbox,
 * object-cover i kortet men hela bildens nedre kant hålls synlig via
 * object-position bottom).
 */
export interface BrfBuildingImage {
  url: string;
  /** Beskrivande alt-text - t.ex. "Fasad, Växthusgatan 20B". */
  alt: string;
  caption?: string | null;
  /** Källa/rättighetshavare som visas för användaren. */
  sourceLabel?: string | null;
  sourceUrl?: string | null;
  capturedAt?: string | null;
}

/**
 * Konfigurationen läses HÄR (enda importören av street-view-modulen) med
 * literala `process.env.NEXT_PUBLIC_*`-referenser så att Next kan inlina dem
 * vid build. Default OFF; utan nyckel görs inget anrop.
 */
const STREET_VIEW_CONFIG: StreetViewConfig = readStreetViewConfig({
  NEXT_PUBLIC_GOOGLE_STREETVIEW_ENABLED: process.env.NEXT_PUBLIC_GOOGLE_STREETVIEW_ENABLED,
  NEXT_PUBLIC_GOOGLE_STREETVIEW_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_STREETVIEW_API_KEY,
  NEXT_PUBLIC_GOOGLE_STREETVIEW_RADIUS_METERS: process.env.NEXT_PUBLIC_GOOGLE_STREETVIEW_RADIUS_METERS,
  NEXT_PUBLIC_GOOGLE_STREETVIEW_SIZE: process.env.NEXT_PUBLIC_GOOGLE_STREETVIEW_SIZE,
  NEXT_PUBLIC_GOOGLE_STREETVIEW_BASE_URL: process.env.NEXT_PUBLIC_GOOGLE_STREETVIEW_BASE_URL,
});

export function isStreetViewEnabled(): boolean {
  return STREET_VIEW_CONFIG.enabled;
}

async function fetchJson(url: string) {
  const res = await fetch(url, { cache: "no-store" });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json };
}

export function BrfBuildingImageCard({
  images = [],
  addressLabel,
  streetViewAddress = null,
  onStreetViewActiveChange,
  className = "",
}: {
  images?: BrfBuildingImage[];
  addressLabel?: string | null;
  /** BRF-116F: kanonisk registrerad adress - valideras i modulen innan något uppslag. Null = inget Street View. */
  streetViewAddress?: AddressSource | null;
  /** Meddelar sidan när en Google-bild faktiskt visas (EEA-layoutregeln, §9). */
  onStreetViewActiveChange?: (active: boolean) => void;
  className?: string;
}) {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const [lookup, setLookup] = useState<StreetViewLookup | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const hasOwn = images.length > 0;
  const svEnabled = !!streetViewAddress && STREET_VIEW_CONFIG.enabled && !hasOwn;
  const careOf = streetViewAddress?.correspondenceCareOf ?? null;
  const street = streetViewAddress?.correspondenceStreet ?? null;
  const postalCode = streetViewAddress?.correspondencePostalCode ?? null;
  const postalCity = streetViewAddress?.correspondencePostalCity ?? null;

  // §4/§14: ett uppslag per sidvisning, bara när egen bild saknas och flaggan är på.
  // Ingen setState synkront i effekten - allt sätts efter det asynkrona svaret.
  useEffect(() => {
    if (!svEnabled) return;
    let cancelled = false;
    void lookupStreetView(STREET_VIEW_CONFIG, { correspondenceCareOf: careOf, correspondenceStreet: street, correspondencePostalCode: postalCode, correspondencePostalCity: postalCity }, fetchJson).then((result) => {
      if (!cancelled) setLookup(result);
    });
    return () => {
      cancelled = true;
    };
  }, [svEnabled, careOf, street, postalCode, postalCity]);

  const source = imageFailed ? (hasOwn ? "OWN" : "NONE") : chooseBuildingImageSource(images.length, lookup);
  const streetViewActive = source === "STREET_VIEW";
  useEffect(() => {
    onStreetViewActiveChange?.(streetViewActive);
  }, [streetViewActive, onStreetViewActiveChange]);

  const own = hasOwn ? (images[index] ?? images[0]) : null;
  const sv = lookup?.status === "OK" ? lookup : null;
  const current: BrfBuildingImage | null =
    source === "OWN" && own
      ? own
      : source === "STREET_VIEW" && sv
        ? {
            url: sv.imageUrl,
            alt: `Google Street View: gatubild vid ${sv.address.label}`,
            caption: `${sv.address.label} · ${streetViewCaption(sv)}`,
            sourceLabel: "Google Street View",
          }
        : null;
  const count = source === "OWN" ? images.length : current ? 1 : 0;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "ArrowRight" && count > 1) setIndex((i) => (i + 1) % count);
      if (e.key === "ArrowLeft" && count > 1) setIndex((i) => (i - 1 + count) % count);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, count]);

  const pending = svEnabled && lookup === null && !hasOwn;
  const svUnavailableNote =
    !hasOwn && lookup && lookup.status !== "OK"
      ? lookup.status === "ADDRESS_REJECTED"
        ? `Street View används inte: ${ADDRESS_REJECT_LABELS[lookup.reason]}.`
        : lookup.status === "NO_PANORAMA"
          ? "Ingen gatubild finns för adressen."
          : lookup.status === "ERROR"
            ? "Gatubilden kunde inte hämtas just nu."
            : null
      : null;

  return (
    <section
      className={`flex h-full min-h-[14rem] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}
      aria-label="Byggnadsbild"
      data-testid="brf-building-image"
      data-source={source}
    >
      {current ? (
        <>
          <button
            type="button"
            className="group relative flex-1 bg-slate-100 text-left"
            onClick={() => setOpen(true)}
            aria-label={source === "STREET_VIEW" ? "Visa gatubilden från Google Street View i större format" : "Visa byggnadsbilden i större format"}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={current.url}
              alt={current.alt}
              loading="lazy"
              referrerPolicy={source === "STREET_VIEW" ? "strict-origin-when-cross-origin" : undefined}
              onError={() => setImageFailed(true)}
              className={`h-full w-full ${source === "STREET_VIEW" ? "object-cover object-bottom" : "object-cover"}`}
              data-testid={source === "STREET_VIEW" ? "brf-street-view-image" : "brf-own-image"}
            />
            {count > 1 && (
              <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
                {index + 1} / {count}
              </span>
            )}
          </button>
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-slate-500">
            <span className="min-w-0 truncate">
              {source === "STREET_VIEW" ? (
                <>
                  <span className="font-medium text-slate-700">Google Street View</span>
                  {current.caption ? ` · ${current.caption}` : ""}
                  {sv?.copyright ? ` · ${sv.copyright}` : ""}
                </>
              ) : (
                <>
                  {current.caption ?? addressLabel ?? "Byggnad"}
                  {current.sourceLabel ? ` · Källa: ${current.sourceLabel}` : ""}
                </>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {source === "OWN" && current.sourceUrl && (
                <a href={current.sourceUrl} className="rounded px-1.5 py-0.5 text-blue-600 hover:bg-slate-100" onClick={(e) => e.stopPropagation()}>
                  Visa källa
                </a>
              )}
              <button type="button" className="rounded px-1.5 py-0.5 text-blue-600 hover:bg-slate-100" onClick={() => setOpen(true)}>
                Visa större
              </button>
              {count > 1 && (
                <>
                  <button type="button" aria-label="Föregående bild" className="rounded p-1 hover:bg-slate-100" onClick={() => setIndex((i) => (i - 1 + count) % count)}>
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button type="button" aria-label="Nästa bild" className="rounded p-1 hover:bg-slate-100" onClick={() => setIndex((i) => (i + 1) % count)}>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </>
              )}
            </span>
          </div>
          {open && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={source === "STREET_VIEW" ? "Gatubild från Google Street View" : "Byggnadsbild"}
              className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-black/80 p-4"
              onClick={() => setOpen(false)}
              data-testid="brf-image-lightbox"
            >
              <button type="button" aria-label="Stäng" autoFocus className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" onClick={() => setOpen(false)}>
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
              {/* Samma bild-URL som i kortet → webbläsarens cache, inget extra Google-anrop. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={current.url} alt={current.alt} className="max-h-[85vh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
              {source === "STREET_VIEW" && (
                <p className="text-xs text-white/80">
                  Google Street View · {current.caption}
                  {sv?.copyright ? ` · ${sv.copyright}` : ""}
                </p>
              )}
            </div>
          )}
        </>
      ) : pending ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-50 px-4 py-6 text-center motion-safe:animate-pulse" data-testid="brf-building-image-pending" aria-busy="true">
          <div className="h-8 w-8 rounded-full bg-slate-200" aria-hidden="true" />
          <p className="text-sm text-slate-400">Söker gatubild…</p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-50 px-4 py-6 text-center" data-testid="brf-building-image-empty">
          <ImageOff className="h-8 w-8 text-slate-300" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-600">Byggnadsbild saknas</p>
          <p className="text-xs text-slate-400">
            {addressLabel ? `${addressLabel} · ` : ""}
            Ingen godkänd bild är registrerad för föreningen. Bilder läggs bara till med känd källa och rätt att använda dem.
            {svUnavailableNote ? ` ${svUnavailableNote}` : ""}
          </p>
        </div>
      )}
    </section>
  );
}
