import { LantmaterietConfig } from '../config/lantmateriet-config';
import {
  buildLantmaterietUrl,
  LantmaterietHttpClient,
  LantmaterietJsonResult,
} from '../http/lantmateriet-http-client';
import { FastighetsindelningFeatureCollection } from './fastighetsindelning.dto';

/** OGC API Features kräver detta Accept-värde - GeoJSON, inte generisk JSON (sprintkrav DEL 1). */
export const FASTIGHETSINDELNING_ACCEPT = 'application/geo+json';

/**
 * Läsklient för Fastighetsindelning Direkt (OGC API Features), collection
 * `registerenhetsomradesytor` (fastighetens/registerenhetens yta - en
 * polygon per fastighet).
 *
 * Kontraktet kommer från Lantmäteriets egen WSO2-devportal-export för
 * API:et "OGC-Features" (`/ogc-features`) - se moduldoc i
 * `fastighetsindelning.dto.ts`.
 */
export class FastighetsindelningClient {
  constructor(
    private readonly config: LantmaterietConfig,
    private readonly http: LantmaterietHttpClient,
  ) {}

  private baseUrl(): string {
    if (!this.config.ogcFeaturesBaseUrl) {
      throw new Error(
        'Fastighetsindelning Direkt är inte konfigurerat (LANTMATERIET_VER_OGC_FEATURES_BASE_URL saknas).',
      );
    }
    return this.config.ogcFeaturesBaseUrl;
  }

  /**
   * GET /fastighetsindelning/collections/registerenhetsomradesytor/items
   *   ?registerenhetsreferens={id}&crs=<CRS84>
   *
   * BRF-117B, TVÅ separata antaganden korrigerade efter ett RIKTIGT anrop
   * (Dalen nr 26, 2026-09-09) - ingetdera var uppenbart ur devportalens
   * swagger-export ensam:
   *
   *   1. Filterparametern heter `registerenhetsreferens`, INTE
   *      `registerenhetsomrade` (API:t svarade självt med den giltiga
   *      parameterlistan i sitt HTTP 400-felsvar när det förra provades).
   *   2. Geometrin kommer i CRS84 (WGS84, lng/lat) SOM DEFAULT - INTE
   *      SWEREF 99 TM som Byggnad Direkts äldre REST-produkt. `crs` skickas
   *      nu EXPLICIT för att göra detta till ett garanterat kontrakt i
   *      stället för ett implicit, potentiellt föränderligt default-beteende
   *      - se `crs-transform.ts`s `asWgsGeometry()` för hur svaret
   *      konsumeras (ALDRIG genom `transformGeometryToWgs84()`, som skulle
   *      misstolka redan-WGS84-koordinater som SWEREF99TM).
   *
   * `registerenhetObjektidentitet` = samma objektidentitet som
   * Belägenhetsadress `registerenhetsreferens.objektidentitet` gav - den
   * exakta parcelen behöver alltså aldrig sökas fram via en bounding box.
   */
  async getParcelByRegisterenhet(
    registerenhetObjektidentitet: string,
  ): Promise<LantmaterietJsonResult<FastighetsindelningFeatureCollection>> {
    const params = new URLSearchParams({
      registerenhetsreferens: registerenhetObjektidentitet,
      crs: 'http://www.opengis.net/def/crs/OGC/1.3/CRS84',
    });
    const url = `${buildLantmaterietUrl(
      this.baseUrl(),
      'fastighetsindelning/collections/registerenhetsomradesytor/items',
    )}?${params.toString()}`;
    return this.http.getJson<FastighetsindelningFeatureCollection>(
      url,
      FASTIGHETSINDELNING_ACCEPT,
    );
  }

  /**
   * GET /fastighetsindelning/collections/registerenhetsomradesytor/items
   *   ?kommunnamn={kommun}&trakt={trakt}&enhet={enhet}[&block={block}]
   *
   * BRF-124 — officiellt dokumenterade, exakta filterparametrar (samtliga
   * fyra är egna `query`-parametrar OCH riktiga fält i varje features
   * `properties`, bekräftat i devportalens OGC-Features-swagger). Empiriskt
   * verifierat mot FEM kända VERIFIED-fall i verifieringsmiljön (5/5 exakt
   * träff): `kommunnamn`/`trakt` måste vara VERSALA för exakt träff;
   * `block` UTELÄMNAS (skickas aldrig som tom sträng) när beteckningen
   * saknar kolon - annars nollställs matchningen fel (registrerad `block`
   * är då `null`, inte en tom sträng).
   *
   * INGEN fuzzy matching: samtliga kända komponenter (kommun+trakt+enhet,
   * plus block när källtexten hade ett kolon) skickas ALLTID tillsammans -
   * ett negativt kontrollprov (BRF-124 STEG 10) visade att `trakt`+`enhet`
   * ENSAMT (utan `kommunnamn`) redan inom EN kommun kan ge 10+ träffar för
   * samma trakt/enhet-kombination (olika `block`) - att utelämna en känd
   * komponent är alltså osäkert, inte bara teoretiskt.
   */
  async getParcelByDesignation(
    kommunnamn: string,
    trakt: string,
    enhet: number,
    block: string | null,
  ): Promise<LantmaterietJsonResult<FastighetsindelningFeatureCollection>> {
    const params = new URLSearchParams({
      kommunnamn: kommunnamn.toUpperCase(),
      trakt: trakt.toUpperCase(),
      enhet: String(enhet),
    });
    if (block != null) params.set('block', block);
    const url = `${buildLantmaterietUrl(
      this.baseUrl(),
      'fastighetsindelning/collections/registerenhetsomradesytor/items',
    )}?${params.toString()}`;
    return this.http.getJson<FastighetsindelningFeatureCollection>(
      url,
      FASTIGHETSINDELNING_ACCEPT,
    );
  }
}
