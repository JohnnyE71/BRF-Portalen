/**
 * BRF-117B/BRF-119 — ren härledningslogik för kartkortet (`BrfMapCard.tsx`),
 * skild från React så den kan testas med `node --test` (samma mönster som
 * `upload-action.ts`/`deep-check-summary.ts`).
 *
 * Kartan renderas ENDAST när `identity.status === "VERIFIED"` OCH det finns
 * någon geodata att visa - Lantmäteriet är sanningskälla, en postadress
 * (BRF_RECORD/BOLAGSVERKET) får aldrig ersätta en verifierad fysisk adress.
 *
 * BRF-119 STEG 2: varje icke-MAP-utfall får en egen, statusspecifik rubrik -
 * en CONFLICT ("behöver granskas") är inte samma sak som en UNRESOLVED
 * ("ännu inte verifierad") eller en CANDIDATE ("behöver verifieras"), och
 * ska aldrig döljas bakom en generisk "Kartdata saknas"-rubrik.
 */
import type { PhysicalIdentity } from "./api";

export interface AddressMarker {
  lat: number;
  lng: number;
  label: string;
  isPrimary: boolean;
}

/** BRF-130 — vilken av de tre kandidatkällorna som faktiskt gav `markerPosition`. */
export type CoordinateSource = "BUILDING" | "ADDRESS" | "PROPERTY" | null;

export interface MapView {
  kind: "MAP" | "EMPTY";
  markerPosition: { lat: number; lng: number } | null;
  /** BRF-130 — proveniens för `markerPosition`, `null` när ingen koordinat valdes. */
  coordinateSource: CoordinateSource;
  /**
   * BRF-120B STEG 9 — samtliga belägenhetsadresser som har en koordinat, inte
   * bara den primära. En fastighet som Dalen nr 26 (Växthusgatan 20 A + 20 B)
   * ska visa BÅDA markörerna, inte bara `markerPosition` (primäradressen).
   * Tom array när identiteten inte är VERIFIED eller ingen adress har koordinat.
   */
  addressMarkers: AddressMarker[];
  /** Statusspecifik rubrik - t.ex. "Fysisk plats behöver granskas" (CONFLICT). */
  headline: string;
  reasonNote: string;
}

/**
 * BRF-130 STEG 3 — en BRF:s "primary building". EXAKT EN byggnad totalt är
 * ALLTID otvetydig - "primär" är då bara ett namn på "den enda", oavsett vad
 * Lantmäteriets `isMainBuilding`-fält (Byggnad Direkt v3s `huvudbyggnad`)
 * råkar säga (bekräftat empiriskt mot LIVE data, BRF-130 STEG 8: Dalen nr 26
 * har exakt en byggnad, men Lantmäteriet anger `huvudbyggnad: false` för den
 * - byggnaden är ändå otvetydigt "byggnaden" för denna BRF). Vid 2+ byggnader
 * krävs däremot att fältet pekar ut EXAKT EN som huvudbyggnad - annars `null`,
 * gissar ALDRIG genom att falla tillbaka till "första byggnaden i listan".
 */
export function selectPrimaryBuilding<T extends { isMainBuilding: boolean | null }>(
  buildings: readonly T[],
): T | null {
  if (buildings.length === 1) return buildings[0];
  const mains = buildings.filter((b) => b.isMainBuilding === true);
  return mains.length === 1 ? mains[0] : null;
}

/**
 * BRF-130 STEG 4 — koordinat från byggnad, prioritet 1. Föredrar den
 * entydiga `isMainBuilding`-utpekade byggnadens centroid; annars (BRF-117C,
 * redan etablerat och testat beteende) den EXAKT EN byggnad som råkar ha en
 * centroid när övriga saknar en. Flera byggnader med VAR SIN centroid utan
 * en entydig huvudbyggnad är genuint tvetydigt - returnerar `null` i stället
 * för att gissa (nästa prioritetsnivå tar då över).
 */
function selectBuildingCoordinate(
  buildings: readonly { centroid: { lat: number; lng: number } | null; isMainBuilding: boolean | null }[],
): { lat: number; lng: number } | null {
  const primary = selectPrimaryBuilding(buildings);
  if (primary?.centroid) return primary.centroid;
  const withCentroid = buildings.filter((b) => b.centroid != null);
  return withCentroid.length === 1 ? withCentroid[0].centroid : null;
}

/**
 * BRF-130 STEG 4 — koordinat från fastighetsgeometrins centroid, prioritet 3
 * (efter byggnad och adress). Samma "exakt en kandidat"-princip som
 * `selectBuildingCoordinate()` - flera fastigheter med var sin centroid är
 * tvetydigt utan ett känt "primärt" fastighetsbegrepp, returnerar `null`.
 */
function selectPropertyCoordinate(
  properties: readonly { centroid: { lat: number; lng: number } | null }[],
): { lat: number; lng: number } | null {
  const withCentroid = properties.filter((p) => p.centroid != null);
  return withCentroid.length === 1 ? withCentroid[0].centroid : null;
}

/**
 * BRF-121 STEG 5 — en läsbar adressammanfattning för kartkortets alltid
 * synliga rad. Vid FÅ adresser (<=3, t.ex. Dalen nr 26:s 20 A + 20 B) listas
 * gatunamnen; vid MÅNGA (Smedensberg: 152 st) vore en hopjoinad textrad med
 * samtliga gatunamn oanvändbar UX - då visas i stället bara antalet, exakt
 * så som STEG 5 efterfrågar ("antal registrerade adresser"). Den fullständiga
 * listan finns ändå kvar, opt-in, i kortets "Teknisk information"-panel.
 */
export function summarizeAddressList(addresses: readonly { street: string }[]): string {
  if (addresses.length === 0) return "";
  if (addresses.length <= 3) return addresses.map((a) => a.street).join(", ");
  return `${addresses.length} adresser`;
}

export interface PropertySummary {
  /** Antal kända fastigheter (properties.length) - kan vara 0. */
  count: number;
  /** Beteckning(ar) att visa, eller "N fastigheter" när flera/många. Tom sträng om inga fastigheter/beteckningar är kända. */
  label: string;
}

/**
 * BRF-121 STEG 5/7 — samma "få => lista, många => räkna"-princip som
 * `summarizeAddressList`, men för fastighetsbeteckningar. En fastighet utan
 * känd beteckning bidrar bara till `count`, aldrig till `label`. BRF-120B
 * gör flera fastigheter per BRF strukturellt möjligt (ännu obevisat i
 * skarp population) - denna funktion FÅR ALDRIG anta `properties[0]` är
 * den enda fastigheten.
 */
export function summarizePropertyDesignations(properties: readonly { designation: string | null }[]): PropertySummary {
  const count = properties.length;
  if (count === 0) return { count, label: "" };
  if (count === 1) return { count, label: properties[0].designation ?? "" };
  // Tröskeln avgörs av det FAKTISKA fastighetsantalet, inte antalet unika
  // beteckningar - annars kan en fastighet utan känd beteckning (eller två
  // med samma beteckning) dölja att det totalt finns fler än tre fastigheter.
  if (count > 3) return { count, label: `${count} fastigheter` };
  const designations = Array.from(new Set(properties.map((p) => p.designation).filter((d): d is string => !!d)));
  return { count, label: designations.join(", ") };
}

/**
 * BRF-130 STEG 4 — koordinatprioritet: (1) byggnad, (2) adress, (3)
 * fastighetsgeometrins centroid, (4) en sista, tvetydig byggnadscentroid
 * (BRF-117C:s ursprungliga "hitta någon" - bevarar äldre, redan testat
 * beteende hellre än att tyst tappa en karta som tidigare visades). En
 * postadress (BRF_RECORD/BOLAGSVERKET) förekommer ALDRIG här - `verified`
 * kommer uteslutande från en `VERIFIED` fysisk identitet.
 */
function selectMarkerPosition(
  verified: PhysicalIdentity | null,
): { position: { lat: number; lng: number } | null; source: CoordinateSource } {
  if (!verified) return { position: null, source: null };
  const buildingCoord = selectBuildingCoordinate(verified.buildings);
  if (buildingCoord) return { position: buildingCoord, source: "BUILDING" };
  if (verified.primaryAddress?.latitude != null && verified.primaryAddress?.longitude != null) {
    return { position: { lat: verified.primaryAddress.latitude, lng: verified.primaryAddress.longitude }, source: "ADDRESS" };
  }
  const propertyCoord = selectPropertyCoordinate(verified.properties);
  if (propertyCoord) return { position: propertyCoord, source: "PROPERTY" };
  const anyBuildingCoord = verified.buildings.find((b) => b.centroid)?.centroid ?? null;
  return anyBuildingCoord ? { position: anyBuildingCoord, source: "BUILDING" } : { position: null, source: null };
}

export function deriveMapView(identity: PhysicalIdentity | null | undefined): MapView {
  const verified = identity && identity.status === "VERIFIED" ? identity : null;
  const { position: markerPosition, source: coordinateSource } = selectMarkerPosition(verified);
  const addressMarkers: AddressMarker[] = verified
    ? verified.addresses
        .filter((a): a is typeof a & { latitude: number; longitude: number } => a.latitude != null && a.longitude != null)
        .map((a) => ({ lat: a.latitude, lng: a.longitude, label: a.street, isPrimary: a.isPrimary }))
    : [];
  const hasGeodata = !!verified && (!!markerPosition || verified.properties.some((p) => p.geometry) || verified.buildings.some((b) => b.geometry));

  if (hasGeodata) {
    return { kind: "MAP", markerPosition, coordinateSource, addressMarkers, headline: "", reasonNote: "" };
  }

  if (identity === undefined) {
    return { kind: "EMPTY", markerPosition: null, coordinateSource: null, addressMarkers: [], headline: "Hämtar fysisk identitet…", reasonNote: "" };
  }
  if (identity && identity.status === "CONFLICT") {
    return {
      kind: "EMPTY",
      markerPosition: null,
      coordinateSource: null,
      addressMarkers: [],
      headline: "Fysisk plats behöver granskas",
      reasonNote: "Vi har hittat motstridiga adressuppgifter och visar därför ingen fastighetskarta ännu.",
    };
  }
  if (identity && identity.status === "CANDIDATE") {
    return {
      kind: "EMPTY",
      markerPosition: null,
      coordinateSource: null,
      addressMarkers: [],
      headline: "Fysisk plats behöver verifieras",
      reasonNote: "En adresskandidat finns men är ännu inte verifierad via Lantmäteriet.",
    };
  }
  // identity === null (hämtning misslyckades) eller status === "UNRESOLVED".
  return {
    kind: "EMPTY",
    coordinateSource: null,
    markerPosition: null,
    addressMarkers: [],
    headline: "Fysisk plats ännu inte verifierad",
    reasonNote: "BRF-Portalen har ännu inte kunnat fastställa föreningens fysiska fastighet.",
  };
}
