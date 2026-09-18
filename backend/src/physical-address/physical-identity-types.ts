/**
 * BRF-117B — den kanoniska, generella representationen av en BRF:s fysiska
 * identitet (adress + fastighet(er) + byggnad(er)), byggd EFTER
 * `PhysicalAddressResolution` (BRF-117A, adress-endast) har gett VERIFIED
 * och en Lantmäteriet-`objektidentitet` finns att kedja vidare från.
 *
 * UI byggs ALDRIG direkt på råa Lantmäteriet-svar (sprintkrav DEL 7) - detta
 * är den enda formen komponenter/frontend känner till. Formen är generell
 * (flera fastigheter/byggnader stöds), men körs bara för Dalen nr 26 denna
 * sprint (BRF-117B DEL 19: ingen populationskörning).
 */
import { WgsGeometry, LatLng } from '../lantmateriet/geo/crs-transform';

export type PhysicalIdentityStatus =
  'VERIFIED' | 'CANDIDATE' | 'CONFLICT' | 'UNRESOLVED';

export interface PhysicalIdentityAddress {
  street: string;
  postalCode: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  /** Lantmäteriets egen adressobjektidentitet - teknisk, hör hemma bakom "Teknisk information" i UI. */
  objectId: string | null;
  /**
   * BRF-120B: sant för EXAKT en adress per fastighet (STEG 7-regeln: den
   * tidigare VERIFIED matchade ingångsadressen, annars deterministisk
   * canonical sortering). `PhysicalIdentity.primaryAddress` pekar alltid på
   * den adress i `addresses`/`properties[].addresses` som har
   * `isPrimary === true`.
   */
  isPrimary: boolean;
}

export interface PhysicalIdentityProperty {
  objectId: string;
  /** Fastighetsbeteckning, t.ex. "Dalen 26" - null om Lantmäteriet inte gav en. */
  designation: string | null;
  municipality: string | null;
  /** GeoJSON Polygon/MultiPolygon i WGS84 (EPSG:4326) - null om geometri saknas/inte kunde transformeras. */
  geometry: WgsGeometry | null;
  arealSqm: number | null;
  /**
   * BRF-130 — beräknad centroid av `geometry` (samma `wgsGeometryCentroid()`
   * som redan används för `PhysicalIdentityBuilding.centroid`). ENDAST en
   * fallback-koordinatkälla (prioritet 3 i `map-view.ts`s `deriveMapView()`)
   * när varken en entydig primär byggnad eller en adress har koordinat.
   */
  centroid: LatLng | null;
  /**
   * BRF-120B: SAMTLIGA belägenhetsadresser Lantmäteriet anger för DENNA
   * fastighet (`Belägenhetsadress Direkt GET /registerenhet/{id}`) - aldrig
   * konstruerade/gissade. En fastighet med flera legitima adresser (bevisat:
   * Dalen nr 26 - Växthusgatan 20 A + 20 B, samma fastighet, samma byggnad)
   * listar dem ALLA här, inte bara den ursprungligt matchade.
   */
  addresses: PhysicalIdentityAddress[];
  /**
   * BRF-140 — Lantmäteriets registerenhets-ID, om känt vid upplösnings-
   * tillfället (se `lantmateriet-property-lookup.ts`s `resolveChainCore()`).
   * ALDRIG del av `computeIdentityFingerprint()` (rent skrivtids-
   * hjälpfält för `matchBuildingsToProperties()` - jämförs aldrig för
   * likhet mellan en lagrad och en föreslagen identitet). Optional eftersom
   * äldre/syntetiska `PhysicalIdentity`-konstruktioner (t.ex. CANDIDATE-läge
   * utan Lantmäteriet-kedja, testfixturer) saknar detta.
   */
  registerenhetId?: string | null;
}

export interface PhysicalIdentityBuilding {
  objectId: string;
  propertyObjectId: string | null;
  centroid: LatLng | null;
  geometry: WgsGeometry | null;
  /**
   * BRF-130 — Lantmäteriets EGET `huvudbyggnad`-fält (Byggnad Direkt v3).
   * `null` = Lantmäteriet angav inget värde ("okänt"), INTE "inte
   * huvudbyggnad". En BRF:s "primary building" väljs ENDAST när exakt en
   * byggnad har `isMainBuilding === true` - se `selectPrimaryBuilding()` i
   * frontend `map-view.ts`. Aldrig härledd/gissad här.
   */
  isMainBuilding: boolean | null;
  /** Lantmäteriets `nybyggnadsar` (byggår), `null` om okänt. */
  constructionYear: number | null;
}

export interface PhysicalIdentityProvenance {
  addressSource: string;
  propertySource: string | null;
  buildingSource: string | null;
  resolvedAt: string;
}

export interface PhysicalIdentity {
  brfId: string;
  status: PhysicalIdentityStatus;
  /**
   * Endast satt vid VERIFIED/CANDIDATE - aldrig ett "val" vid CONFLICT.
   * BAKÅTKOMPATIBELT fält (BRF-117B/D) - oförändrad betydelse efter
   * BRF-120B: samma objekt som `addresses.find(a => a.isPrimary)`. Befintliga
   * konsumenter (kartkortet m.fl.) som bara känner till `primaryAddress`
   * fortsätter fungera oförändrat.
   */
  primaryAddress: PhysicalIdentityAddress | null;
  properties: PhysicalIdentityProperty[];
  buildings: PhysicalIdentityBuilding[];
  /**
   * BRF-120B: SAMTLIGA belägenhetsadresser över SAMTLIGA fastigheter,
   * flackat till en enda lista för konsumenter som inte bryr sig om
   * fastighetsgruppering (samma data som `properties[].addresses`, bara
   * omgrupperad). Primäradressen listas alltid FÖRST. Tom array när ingen
   * adress finns (CONFLICT/UNRESOLVED/aldrig kontrollerad).
   */
  addresses: PhysicalIdentityAddress[];
  provenance: PhysicalIdentityProvenance;
  notes: string[];
  /** Resolvern skriver aldrig - alltid false (jfr PhysicalAddressResolution.applied, BRF-117A). */
  applied: false;
}
