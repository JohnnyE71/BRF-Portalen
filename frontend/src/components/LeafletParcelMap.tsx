"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type { WgsGeometry } from "@/lib/api";

/**
 * BRF-117B — Lantmäteriet är sanningskälla för fysisk adress/fastighet/
 * byggnad; denna komponent (Leaflet + OpenStreetMap-tiles) är ENBART
 * presentation av redan verifierad, transformerad (EPSG:4326) geometri.
 * Datamodellen är inte låst till Leaflet - `WgsGeometry`/`markerPosition`
 * är generiska GeoJSON/lat-lng-värden en framtida kartleverantör lika gärna
 * kan konsumera.
 *
 * Leaflet laddas dynamiskt i en `useEffect` (aldrig statiskt importerat på
 * modulnivå) eftersom biblioteket kräver `window`/`document` och annars
 * kraschar under Next.js SSR/produktionsbygge.
 */
export interface LeafletAddressMarker {
  lat: number;
  lng: number;
  label: string;
  isPrimary: boolean;
}

export interface LeafletParcelMapProps {
  markerPosition: { lat: number; lng: number } | null;
  /**
   * BRF-120B STEG 9/10 — samtliga belägenhetsadresser med koordinat (t.ex.
   * Dalen nr 26:s Växthusgatan 20 A + 20 B). Har företräde framför
   * `markerPosition` när den innehåller minst en post; `markerPosition`
   * kvarstår som fallback för t.ex. en byggnadscentroid utan adresskoordinat.
   */
  addressMarkers?: readonly LeafletAddressMarker[];
  properties: readonly { geometry: WgsGeometry | null }[];
  buildings: readonly { geometry: WgsGeometry | null }[];
  className?: string;
  /** Unikt per instans - krävs eftersom flera kartor (kort + lightbox) kan finnas i DOM samtidigt. */
  instanceId: string;
}

export function LeafletParcelMap({ markerPosition, addressMarkers, properties, buildings, className = "", instanceId }: LeafletParcelMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let map: import("leaflet").Map | undefined;
    let cancelled = false;

    void (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !containerRef.current) return;

      map = L.map(containerRef.current, { attributionControl: true, zoomControl: true });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 20,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bidragsgivare',
      }).addTo(map);

      const bounds = L.latLngBounds([]);

      for (const p of properties) {
        if (!p.geometry) continue;
        const layer = L.geoJSON(p.geometry as GeoJSON.Geometry, {
          style: { color: "#2563eb", weight: 2, fillColor: "#3b82f6", fillOpacity: 0.15 },
        }).addTo(map);
        bounds.extend(layer.getBounds());
      }
      for (const b of buildings) {
        if (!b.geometry) continue;
        const layer = L.geoJSON(b.geometry as GeoJSON.Geometry, {
          style: { color: "#b45309", weight: 2, fillColor: "#f59e0b", fillOpacity: 0.35 },
        }).addTo(map);
        bounds.extend(layer.getBounds());
      }
      const markers: readonly LeafletAddressMarker[] =
        addressMarkers && addressMarkers.length > 0
          ? addressMarkers
          : markerPosition
            ? [{ lat: markerPosition.lat, lng: markerPosition.lng, label: "", isPrimary: true }]
            : [];
      for (const m of markers) {
        const icon = L.divIcon({
          className: "",
          html: `<div style="width:16px;height:16px;border-radius:50%;background:${m.isPrimary ? "#dc2626" : "#f97316"};border:2px solid white;box-shadow:0 0 0 1px rgba(0,0,0,0.3)"></div>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        });
        const marker = L.marker([m.lat, m.lng], { icon }).addTo(map);
        if (m.label) marker.bindPopup(m.label);
        bounds.extend([m.lat, m.lng]);
      }

      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [24, 24], maxZoom: 19 });
      } else {
        map.setView([62.0, 15.0], 4); // Sverige, ingen geodata tillgänglig.
      }
    })();

    return () => {
      cancelled = true;
      map?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- geometrilistorna byter identitet varje render; jämförs på innehåll via instanceId+data i förälderns key.
  }, [instanceId, markerPosition?.lat, markerPosition?.lng, addressMarkers, properties, buildings]);

  return <div ref={containerRef} className={`h-full w-full ${className}`} data-testid="leaflet-parcel-map" />;
}
