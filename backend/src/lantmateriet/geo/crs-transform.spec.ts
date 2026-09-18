import {
  sweref99TmToWgs84,
  wgs84ToSweref99Tm,
  transformGeometryToWgs84,
  asWgsGeometry,
  wgsGeometryCentroid,
  type WgsPolygon,
} from './crs-transform';

describe('crs-transform (EPSG:3006 -> EPSG:4326)', () => {
  it('Stockholm Centralstation: känd SWEREF99TM/WGS84-koordinat matchar inom 1 meter', () => {
    // Källa: Lantmäteriet/epsg.io referenspar - SWEREF99TM (674032, 6580822) <-> WGS84 (59.330231, 18.059196).
    const { lat, lng } = sweref99TmToWgs84(674032, 6580822);
    expect(lat).toBeCloseTo(59.330231, 5);
    expect(lng).toBeCloseTo(18.059196, 4);
  });

  it('rundtur (WGS84 -> SWEREF99TM -> WGS84) återger samma koordinat', () => {
    const original = { lat: 57.7089, lng: 11.9746 }; // Göteborg, ett känt värde inom Sverige.
    const { easting, northing } = wgs84ToSweref99Tm(original.lat, original.lng);
    const back = sweref99TmToWgs84(easting, northing);
    expect(back.lat).toBeCloseTo(original.lat, 6);
    expect(back.lng).toBeCloseTo(original.lng, 6);
  });

  it('SWEREF99TM-koordinater för Sverige ger rimliga WGS84-värden (inom Sveriges gränser)', () => {
    const { lat, lng } = sweref99TmToWgs84(319000, 6398000); // ungefär Malmö-området
    expect(lat).toBeGreaterThan(55);
    expect(lat).toBeLessThan(69.5);
    expect(lng).toBeGreaterThan(10.5);
    expect(lng).toBeLessThan(24.5);
  });

  it('transformerar en Polygon (EPSG:3006) till WGS84 med bevarad struktur', () => {
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [319000, 6398000],
          [319100, 6398000],
          [319100, 6398100],
          [319000, 6398100],
          [319000, 6398000],
        ],
      ],
    };
    const result = transformGeometryToWgs84(polygon);
    expect(result?.type).toBe('Polygon');
    expect(result?.coordinates[0]).toHaveLength(5);
    const [lng, lat] = result!.coordinates[0][0];
    expect(lat).toBeGreaterThan(55);
    expect(lng).toBeGreaterThan(10.5);
  });

  it('transformerar en MultiPolygon (EPSG:3006) till WGS84', () => {
    const multi = {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [319000, 6398000],
            [319100, 6398000],
            [319100, 6398100],
            [319000, 6398000],
          ],
        ],
      ],
    };
    const result = transformGeometryToWgs84(multi);
    expect(result?.type).toBe('MultiPolygon');
    expect(result?.coordinates[0][0]).toHaveLength(4);
  });

  it('returnerar null för geometrityper som inte hanteras (t.ex. Point/LineString/null)', () => {
    expect(
      transformGeometryToWgs84({ type: 'Point', coordinates: [1, 2] }),
    ).toBeNull();
    expect(transformGeometryToWgs84(null)).toBeNull();
    expect(transformGeometryToWgs84(undefined)).toBeNull();
  });

  it('beräknar en centroid inom ytterringens koordinater för en Polygon', () => {
    const wgsPolygon = transformGeometryToWgs84({
      type: 'Polygon',
      coordinates: [
        [
          [319000, 6398000],
          [319100, 6398000],
          [319100, 6398100],
          [319000, 6398100],
          [319000, 6398000],
        ],
      ],
    }) as WgsPolygon;
    const centroid = wgsGeometryCentroid(wgsPolygon);
    const lats = wgsPolygon.coordinates[0].map((c) => c[1]);
    const lngs = wgsPolygon.coordinates[0].map((c) => c[0]);
    expect(centroid.lat).toBeGreaterThanOrEqual(Math.min(...lats));
    expect(centroid.lat).toBeLessThanOrEqual(Math.max(...lats));
    expect(centroid.lng).toBeGreaterThanOrEqual(Math.min(...lngs));
    expect(centroid.lng).toBeLessThanOrEqual(Math.max(...lngs));
  });

  it('beräknar en centroid för en MultiPolygon (första polygonens yttre ring)', () => {
    const wgsMulti = transformGeometryToWgs84({
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [319000, 6398000],
            [319100, 6398000],
            [319100, 6398100],
            [319000, 6398000],
          ],
        ],
      ],
    })!;
    const centroid = wgsGeometryCentroid(wgsMulti);
    expect(Number.isFinite(centroid.lat)).toBe(true);
    expect(Number.isFinite(centroid.lng)).toBe(true);
  });
});

describe('asWgsGeometry (redan-WGS84-geometri, t.ex. Fastighetsindelning Direkts OGC-Features-resurs)', () => {
  // BRF-117B, reproducerar ett konkret, verifierat fel: Fastighetsindelning
  // Direkts collection `registerenhetsomradesytor` levererar geometri i
  // CRS84 (WGS84) SOM DEFAULT - inte SWEREF99TM. Att av misstag köra den
  // genom `transformGeometryToWgs84()` (som antar EPSG:3006-indata) gav
  // konkret lat≈0.0005/lng≈10.5 för Dalen nr 26 - helt fel, upptäckt via
  // riktig pilotkörning, inte bara ett teoretiskt scenario.
  const realDalenParcelPolygon = {
    type: 'Polygon',
    coordinates: [
      [
        [12.010526380696225, 57.65852616849468],
        [12.010846682262404, 57.65857861899266],
        [12.010593797944592, 57.65902188369985],
        [12.010526380696225, 57.65852616849468],
      ],
    ],
  };

  it('passerar redan-WGS84-koordinater OFÖRÄNDRADE (ingen transform)', () => {
    const result = asWgsGeometry(realDalenParcelPolygon) as WgsPolygon;
    expect(result.type).toBe('Polygon');
    expect(result.coordinates).toEqual(realDalenParcelPolygon.coordinates);
    // Sanity: koordinaterna ska ligga i Sverige (lat 55-69, lng 10.5-24.5) -
    // om transformGeometryToWgs84() användes i stället skulle lat hamna ≈0.
    for (const [lng, lat] of result.coordinates[0]) {
      expect(lat).toBeGreaterThan(55);
      expect(lat).toBeLessThan(69.5);
      expect(lng).toBeGreaterThan(10.5);
      expect(lng).toBeLessThan(24.5);
    }
  });

  it('KONTRAST: samma koordinater genom transformGeometryToWgs84() (fel funktion) ger uppenbart trasiga värden - bekräftar varför asWgsGeometry() krävs', () => {
    const wronglyTransformed = transformGeometryToWgs84(
      realDalenParcelPolygon,
    ) as WgsPolygon;
    const [lng, lat] = wronglyTransformed.coordinates[0][0];
    expect(lat).toBeLessThan(1); // ska INTE hamna i Sverige - bevisar att fel funktion användes.
    expect(lng).toBeLessThan(11);
  });

  it('kastar bort en eventuell Z-komponent utan att kasta fel', () => {
    const withZ = {
      type: 'Polygon',
      coordinates: [
        [
          [12.01, 57.66, 0.001],
          [12.02, 57.66, 0.001],
          [12.02, 57.67, 0.001],
          [12.01, 57.66, 0.001],
        ],
      ],
    };
    const result = asWgsGeometry(withZ) as WgsPolygon;
    expect(result.coordinates[0][0]).toEqual([12.01, 57.66]);
  });

  it('MultiPolygon hanteras likadant (ingen transform)', () => {
    const multi = {
      type: 'MultiPolygon',
      coordinates: [realDalenParcelPolygon.coordinates],
    };
    const result = asWgsGeometry(multi);
    expect(result?.type).toBe('MultiPolygon');
    expect(result?.coordinates[0]).toEqual(realDalenParcelPolygon.coordinates);
  });

  it('returnerar null för null/undefined/okänd geometrityp', () => {
    expect(asWgsGeometry(null)).toBeNull();
    expect(asWgsGeometry(undefined)).toBeNull();
    expect(asWgsGeometry({ type: 'Point', coordinates: [1, 2] })).toBeNull();
  });
});
