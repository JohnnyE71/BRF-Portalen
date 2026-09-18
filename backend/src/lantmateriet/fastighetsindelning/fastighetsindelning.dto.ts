/**
 * Externa svarstyper för Fastighetsindelning Direkt (OGC API Features),
 * collection `registerenhetsomradesytor`.
 *
 * BRF-117B, empiriskt bekräftat mot ett RIKTIGT svar (Dalen nr 26,
 * 2026-09-09) - inte antaget eller gissat ur devportalens swagger-export
 * (som visade sig fela på två punkter: fel filterparameternamn och fel
 * antagen CRS, se `fastighetsindelning-client.service.ts`):
 *
 *   - Filterparametern heter `registerenhetsreferens` (API:t svarade självt
 *     med den giltiga parameterlistan i sitt 400-felmeddelande när
 *     `registerenhetsomrade` provades först).
 *   - Geometrin levereras i CRS84 (WGS84, lng/lat) SOM DEFAULT - inte
 *     SWEREF 99 TM. Se `crs-transform.ts`s `asWgsGeometry()`.
 *   - `properties` innehåller INGET areal-fält (`areal_varde`/`areal_enhet`
 *     existerar inte i ett riktigt svar) - `arealSqm` blir alltså alltid
 *     `null` för denna collection tills en annan datakälla för area hittas.
 *   - Fastighetsbeteckningen ("MÖLNDAL DALÉN 26") finns INTE här som ett
 *     enda fält - den kommer från Belägenhetsadress
 *     `registerenhetsreferens.beteckning` i stället. Denna collection ger
 *     dock samma information uppdelad: `kommunnamn`+`trakt`+`enhet`.
 */

export interface FastighetsindelningFeature {
  type: 'Feature';
  id?: string;
  /** GeoJSON-geometri (normalt Polygon) i CRS84 (WGS84, lng/lat) - se moduldoc. */
  geometry: { type: string; coordinates: unknown } | null;
  properties: {
    /** Denna GEOMETRISKA YTAS egen objektidentitet - INTE detsamma som registerenhetens. */
    objektidentitet?: string;
    /** Registerenhetens (fastighetens) objektidentitet - samma värde man filtrerade på. */
    registerenhetsreferens?: string;
    objekttyp?: string;
    kommunkod?: string;
    kommunnamn?: string;
    trakt?: string;
    /**
     * BRF-124, empiriskt bekräftat mot riktiga svar (Dalen nr 26 samt fyra
     * ytterligare kända VERIFIED-fall): `null` när fastighetsbeteckningen
     * saknar kolon (t.ex. "Dalén 26" → `block=null`, `enhet=26`), annars
     * blockdelen FÖRE kolon som sträng (t.ex. "Johanneberg 16:1" →
     * `block="16"`, `enhet=1`). Denna typ SAKNADES tidigare i kontraktet
     * (endast `enhet` dokumenterades) - lades till efter att `block`
     * bekräftats vara ett riktigt, alltid närvarande (om än ibland `null`)
     * fält i produktionssvar.
     */
    block?: string | null;
    enhet?: number;
    omradesnummer?: number;
    /** Löpnummer/etikett, t.ex. "26". */
    etikett?: string;
  };
}

export interface FastighetsindelningFeatureCollection {
  type: 'FeatureCollection';
  features: FastighetsindelningFeature[];
  numberMatched?: number;
  numberReturned?: number;
}
