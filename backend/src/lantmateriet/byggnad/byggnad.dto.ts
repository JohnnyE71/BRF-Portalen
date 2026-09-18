/**
 * Externa svarstyper för Byggnad Direkt v3.
 *
 * Härledda ur Lantmäteriets egen, publicerade JSON-schemadefinition
 * (`byggnad-3.0.3.json`, `docs/api/lantmateriet/`) - inget fält är gissat.
 * Typerna är medvetet DEFENSIVA (allt optional utom det schemat kräver),
 * samma princip som `belagenhetsadress.dto.ts`.
 *
 * VIKTIGT (kontrollerat i schemat, inte antaget): en `byggnad`-features
 * GeoJSON-nivå `geometry` är ALLTID `null` i denna produkt - den faktiska
 * byggnadsytan ligger i stället under
 * `properties.byggnadsdel[].byggnadsyta.yta` (en egen GeoJSON-geometri,
 * typiskt Polygon/MultiPolygon), en per insamlingsläge (t.ex. "Takkant").
 */

/** Byggnaders objektidentitet (UUID). Tom array = inga byggnader hittades. */
export type ByggnadsreferensResponse = string[];

export interface ByggnadsdelYta {
  insamlingslage?: string;
  byggnadsyta?: {
    koordinatsystemPlan?: string;
    koordinatsystemHojd?: string;
    /** GeoJSON-geometri (Polygon/MultiPolygon) i det system `koordinatsystemPlan` anger - normalt EPSG:3006. */
    yta?: { type: string; coordinates: unknown } | null;
  };
}

export interface ByggnadsattributResponse {
  husnummer?: number;
  nybyggnadsar?: number;
  huvudbyggnad?: boolean;
  tillbyggnadsar?: number;
}

export interface RegisterenhetsreferensResponse {
  objektidentitet: string;
  beteckning?: string;
}

export interface ByggnadFeature {
  type: 'Feature';
  id: string;
  /** Alltid null i denna produkt - se moduldoc. */
  geometry: null;
  properties: {
    objektstatus?: string;
    byggnadsattribut?: ByggnadsattributResponse;
    byggnadsdel?: ByggnadsdelYta[];
    tillhor?: {
      registerenhetsreferens?: RegisterenhetsreferensResponse;
    };
  };
}

export interface ByggnadResponse {
  type: 'FeatureCollection';
  crs?: { type: string; properties: { name: string } };
  features: ByggnadFeature[];
}

export interface HealthResponse {
  up: boolean;
}
