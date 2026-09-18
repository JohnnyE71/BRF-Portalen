/**
 * BRF-117B — koordinattransformation SWEREF 99 TM (EPSG:3006) → WGS84
 * (EPSG:4326).
 *
 * Lantmäteriets Byggnad Direkt och Fastighetsindelning Direkt (OGC API
 * Features) levererar geometri i EPSG:3006 (Byggnad Direkt anger detta
 * explicit i sitt GeoJSON `crs`-fält; Fastighetsindelning defaultar till
 * SWEREF 99 TM om inget `crs`/`bbox-crs` anges). En webbkarta (Leaflet,
 * OpenStreetMap-tiles) behöver WGS84 (lat/lng).
 *
 * Använder `proj4` (etablerat, väl underhållet bibliotek för exakt detta
 * ändamål) - ingen egen, approximativ koordinatmatematik skrivs här.
 * SWEREF 99 TM-definitionen nedan är EPSG:3006:s officiella
 * proj4-sträng (https://epsg.io/3006), oförändrad.
 */
import proj4 from 'proj4';

const SWEREF99TM_DEF =
  '+proj=utm +zone=33 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
const WGS84_DEF = '+proj=longlat +datum=WGS84 +no_defs';

const transformer = proj4(SWEREF99TM_DEF, WGS84_DEF);

export interface LatLng {
  lat: number;
  lng: number;
}

/** [easting, northing] i EPSG:3006 → { lat, lng } i EPSG:4326. */
export function sweref99TmToWgs84(easting: number, northing: number): LatLng {
  const [lng, lat] = transformer.forward([easting, northing]);
  return { lat, lng };
}

/** WGS84 tillbaka till SWEREF 99 TM - används endast av tester/verifiering. */
export function wgs84ToSweref99Tm(
  lat: number,
  lng: number,
): { easting: number; northing: number } {
  const [easting, northing] = transformer.inverse([lng, lat]);
  return { easting, northing };
}

export type GeoJsonPosition = readonly [number, number];
export type GeoJsonPolygonCoordinates = readonly (readonly GeoJsonPosition[])[];
export type GeoJsonMultiPolygonCoordinates =
  readonly GeoJsonPolygonCoordinates[];

export interface WgsPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}
export interface WgsMultiPolygon {
  type: 'MultiPolygon';
  coordinates: number[][][][];
}
export type WgsGeometry = WgsPolygon | WgsMultiPolygon;

function transformRing(ring: readonly GeoJsonPosition[]): number[][] {
  return ring.map(([e, n]) => {
    const { lat, lng } = sweref99TmToWgs84(e, n);
    // GeoJSON-ordning: [longitude, latitude].
    return [lng, lat];
  });
}

/**
 * Transformerar en GeoJSON Polygon/MultiPolygon (koordinater i EPSG:3006)
 * till samma geometrityp i EPSG:4326. Returnerar `null` för allt annat
 * (Point/LineString hanteras separat via `sweref99TmToWgs84`) - anropare ska
 * aldrig gissa fram en geometri denna funktion inte själv kan transformera.
 */
export function transformGeometryToWgs84(
  geometry: { type: string; coordinates: unknown } | null | undefined,
): WgsGeometry | null {
  if (!geometry) return null;
  if (geometry.type === 'Polygon') {
    const rings = geometry.coordinates as GeoJsonPolygonCoordinates;
    return { type: 'Polygon', coordinates: rings.map(transformRing) };
  }
  if (geometry.type === 'MultiPolygon') {
    const polygons = geometry.coordinates as GeoJsonMultiPolygonCoordinates;
    return {
      type: 'MultiPolygon',
      coordinates: polygons.map((rings) => rings.map(transformRing)),
    };
  }
  return null;
}

function stripZ(ring: readonly (readonly number[])[]): number[][] {
  return ring.map(([lng, lat]) => [lng, lat]);
}

/**
 * BRF-117B, empiriskt bekräftat (Dalen nr 26, 2026-09-09): Fastighetsindelning
 * Direkts OGC-Features-`items`-resurs levererar geometri i CRS84 (WGS84,
 * lng/lat) SOM DEFAULT - INTE i SWEREF 99 TM som Byggnad Direkts äldre
 * REST-produkt gör. En `Polygon`/`MultiPolygon` från Fastighetsindelning ska
 * därför ALDRIG skickas genom `transformGeometryToWgs84()` (som skulle
 * misstolka redan-WGS84-koordinater som SWEREF99TM och ge helt fel resultat,
 * t.ex. lat≈0.0005 i stället för lat≈57.66 - reproducerat konkret under
 * denna sprints pilot). Denna funktion validerar bara typen/formen och
 * kastar bort en eventuell Z-komponent - ingen koordinattransformation.
 */
export function asWgsGeometry(
  geometry: { type: string; coordinates: unknown } | null | undefined,
): WgsGeometry | null {
  if (!geometry) return null;
  if (geometry.type === 'Polygon') {
    const rings = geometry.coordinates as GeoJsonPolygonCoordinates;
    return { type: 'Polygon', coordinates: rings.map(stripZ) };
  }
  if (geometry.type === 'MultiPolygon') {
    const polygons = geometry.coordinates as GeoJsonMultiPolygonCoordinates;
    return {
      type: 'MultiPolygon',
      coordinates: polygons.map((rings) => rings.map(stripZ)),
    };
  }
  return null;
}

/** Geometrisk centroid (enkelt medelvärde av ytterringens hörn) i WGS84 - för kartcentrering/markör, inte en exakt "center of mass"-beräkning. */
export function wgsGeometryCentroid(geometry: WgsGeometry): LatLng {
  const outerRing =
    geometry.type === 'Polygon'
      ? geometry.coordinates[0]
      : geometry.coordinates[0]?.[0];
  if (!outerRing || outerRing.length === 0) {
    throw new Error(
      'Geometrin saknar koordinater - ingen centroid kan beräknas.',
    );
  }
  let sumLat = 0;
  let sumLng = 0;
  for (const [lng, lat] of outerRing) {
    sumLat += lat;
    sumLng += lng;
  }
  return { lat: sumLat / outerRing.length, lng: sumLng / outerRing.length };
}
