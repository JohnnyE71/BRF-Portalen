"use client";

import { useState } from "react";
import { MapPinOff } from "lucide-react";
import type { PhysicalIdentity } from "@/lib/api";
import { deriveMapView, selectPrimaryBuilding, summarizeAddressList, summarizePropertyDesignations, type CoordinateSource } from "@/lib/map-view";
import { LeafletParcelMap } from "@/components/LeafletParcelMap";
import { MapLightbox } from "@/components/MapLightbox";

/**
 * BRF-117B — kartkortet visar Lantmäteriets VERIFIERADE fastighet/byggnad,
 * inte en ungefärlig adresskarta. Lantmäteriet är sanningskälla för fysisk
 * adress/fastighet/byggnad/geometri; Leaflet+OpenStreetMap är enbart
 * PRESENTATION (§8 - datamodellen är inte låst till en kartleverantör).
 *
 * Renderar ENDAST en riktig karta när `identity.status === "VERIFIED"` och
 * det finns någon geodata att visa - annars samma tydliga tomläge som
 * tidigare (BRF-116B), nu med den faktiska anledningen (CANDIDATE/CONFLICT/
 * UNRESOLVED/väntar på svar) synlig i undertexten.
 */
/** BRF-130 STEG 1/6 - plain svensk etikett för `MapView.coordinateSource`, aldrig den råa koden i UI. */
const COORDINATE_SOURCE_LABELS: Record<Exclude<CoordinateSource, null>, string> = {
  BUILDING: "Byggnadens centrum",
  ADDRESS: "Adressens koordinat",
  PROPERTY: "Fastighetens centrum",
};

export function BrfMapCard({ identity, addressLabel, className = "" }: { identity?: PhysicalIdentity | null; addressLabel?: string | null; className?: string }) {
  const [showLarge, setShowLarge] = useState(false);
  const [showSource, setShowSource] = useState(false);

  const verified = identity && identity.status === "VERIFIED" ? identity : null;
  const view = deriveMapView(identity);

  if (view.kind === "EMPTY") {
    return (
      <section className={`flex h-full min-h-[14rem] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm ${className}`} aria-label="Karta" data-testid="brf-map">
        <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-50 px-4 py-6 text-center" data-testid="brf-map-empty" data-status={identity?.status ?? "UNKNOWN"}>
          <MapPinOff className="h-8 w-8 text-slate-300" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-600">{view.headline}</p>
          <p className="text-xs text-slate-400">
            {addressLabel ? `Registrerad adress: ${addressLabel}. ` : ""}
            {view.reasonNote}
          </p>
        </div>
      </section>
    );
  }

  if (!verified) return null; // view.kind === "MAP" implyerar VERIFIED - narrowing-hjälp åt TypeScript.
  // BRF-120B STEG 9 — visa samtliga kända belägenhetsadresser, inte bara den
  // primära (Dalen nr 26: Växthusgatan 20 A + 20 B delar en fastighet/byggnad).
  const addressList = verified.addresses.length > 0 ? verified.addresses : verified.primaryAddress ? [verified.primaryAddress] : [];
  const addressSummary = summarizeAddressList(addressList);
  const hasMultipleAddresses = addressList.length > 1;
  // BRF-121 STEG 5/7 — en BRF kan strukturellt ha flera fastigheter (BRF-120B);
  // anta ALDRIG att `properties[0]` är den enda. `label` blir "N fastigheter"
  // istället för en lång, hopjoinad beteckningslista när det finns fler än tre.
  const propertySummary = summarizePropertyDesignations(verified.properties);
  const designation = propertySummary.label || null;
  // BRF-130 STEG 3/6 — endast satt när Lantmäteriets EGET huvudbyggnad-fält
  // entydigt pekar ut EN byggnad (aldrig en gissad "första byggnaden").
  const primaryBuilding = selectPrimaryBuilding(verified.buildings);

  return (
    <section className={`flex h-full min-h-[14rem] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm ${className}`} aria-label="Karta" data-testid="brf-map">
      <p className="border-b border-slate-100 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Fastighet</p>
      <div className="relative flex-1" style={{ minHeight: "12rem" }}>
        <LeafletParcelMap instanceId={`card-${verified.brfId}`} markerPosition={view.markerPosition} addressMarkers={view.addressMarkers} properties={verified.properties} buildings={verified.buildings} />
      </div>
      <div className="space-y-1 border-t border-slate-100 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-slate-700" data-testid="brf-map-address-summary">
            {hasMultipleAddresses ? `Adresser: ${addressSummary}` : (verified.primaryAddress?.street ?? addressLabel ?? "Okänd adress")}
          </span>
          {designation && <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">{designation}</span>}
        </div>
        <p className="text-xs text-emerald-700">Verifierad via Lantmäteriet</p>
        <div className="flex items-center gap-3 pt-1 text-xs">
          <button type="button" onClick={() => setShowLarge(true)} className="font-medium text-blue-600 hover:underline">
            Visa större karta
          </button>
          <button type="button" onClick={() => setShowSource((v) => !v)} className="font-medium text-blue-600 hover:underline">
            Visa källa
          </button>
        </div>
        {showSource && (
          <div className="mt-1 rounded-md bg-slate-50 p-2 text-[11px] text-slate-600" data-testid="brf-map-provenance">
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
              <dt className="text-slate-400">{hasMultipleAddresses ? "Adresser" : "Fysisk adress"}</dt>
              <dd>
                {addressSummary || "–"} ({addressList.length} st)
              </dd>
              {propertySummary.count > 0 && (
                <>
                  <dt className="text-slate-400">{propertySummary.count > 1 ? "Fastigheter" : "Fastighet"}</dt>
                  <dd>
                    {propertySummary.label || "okänd beteckning"} ({propertySummary.count} st)
                  </dd>
                </>
              )}
              <dt className="text-slate-400">Status</dt>
              <dd>Verifierad</dd>
              <dt className="text-slate-400">Adress</dt>
              <dd>{verified.provenance.addressSource}</dd>
              <dt className="text-slate-400">Fastighet</dt>
              <dd>{verified.provenance.propertySource ?? "ej hämtad"}</dd>
              <dt className="text-slate-400">Byggnad</dt>
              <dd>
                {verified.provenance.buildingSource ?? "ej hämtad"} ({verified.buildings.length} st)
                {primaryBuilding?.constructionYear ? ` · byggår ${primaryBuilding.constructionYear}` : ""}
              </dd>
              {view.coordinateSource && (
                <>
                  <dt className="text-slate-400">Kartkoordinat</dt>
                  <dd>{COORDINATE_SOURCE_LABELS[view.coordinateSource]}</dd>
                </>
              )}
              <dt className="text-slate-400">Senast verifierad</dt>
              <dd>{new Date(verified.provenance.resolvedAt).toLocaleString("sv-SE")}</dd>
            </dl>
            {verified.primaryAddress?.objectId && (
              <details className="mt-1.5">
                <summary className="cursor-pointer text-slate-400">Teknisk information</summary>
                <p className="mt-1 break-all font-mono text-[10px] text-slate-400">
                  {addressList.map((a, i) => (
                    <span key={a.objectId ?? i}>
                      adress-objektidentitet{hasMultipleAddresses ? ` (${a.street})` : ""}: {a.objectId ?? "–"}
                      <br />
                    </span>
                  ))}
                  {verified.properties.map((p, i) => (
                    <span key={p.objectId ?? i}>
                      fastighets-objektidentitet{propertySummary.count > 1 ? ` (${p.designation ?? "okänd beteckning"})` : ""}: {p.objectId ?? "–"}
                      <br />
                    </span>
                  ))}
                </p>
              </details>
            )}
          </div>
        )}
      </div>
      {showLarge && (
        <MapLightbox title={`Fastighetskarta - ${addressSummary}`} onClose={() => setShowLarge(false)}>
          <LeafletParcelMap instanceId={`lightbox-${verified.brfId}`} markerPosition={view.markerPosition} addressMarkers={view.addressMarkers} properties={verified.properties} buildings={verified.buildings} />
        </MapLightbox>
      )}
    </section>
  );
}
