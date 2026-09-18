/**
 * BRF-116F — Google Street View som valfri, extern byggnadsbild.
 *
 * Ren modul utan React-/Next-beroenden (testbar med `npm test`). Den bär hela
 * beslutslogiken så att komponenten bara renderar:
 *
 *  - konfiguration ur env (feature flag DEFAULT OFF, nyckel, radie, storlek),
 *  - adressvalidering: ENDAST en kanonisk, fysisk gatuadress får slås upp -
 *    box-, postbox-, c/o- och förvaltaradresser stoppas INNAN något anrop,
 *  - metadata-först: panoramat måste finnas (status OK) innan en bild-URL
 *    byggs; ZERO_RESULTS/NOT_FOUND/fel ger fallback utan bild,
 *  - prioritet: egen rättighetsklar bild > Street View > tomläge.
 *
 * Arkitekturval (§13): Street View Static API är byggt för anrop direkt från
 * webbläsaren med en nyckel som är begränsad till API:t och till HTTP-referrer
 * (här localhost:3100 / 127.0.0.1:3100). Bilden hämtas därför av
 * webbläsaren från Google - portalen proxar, lagrar eller cachar den ALDRIG,
 * och backend ser aldrig nyckeln. Nyckeln loggas inte, sparas inte i databasen
 * och ingår inte i något av portalens API-svar.
 *
 * Inga anrop sker någonsin utanför en enskild BRF-detaljsida (§14):
 * modulen importeras bara av `BrfBuildingImageCard`, som bara renderas där.
 */

export interface StreetViewConfig {
  enabled: boolean;
  apiKey: string | null;
  radiusMeters: number;
  /** "BxH", max 640x640 för standardnyckel. */
  size: string;
  /** Google Maps-värd; kan pekas om till en lokal mock i tester - aldrig i produktion. */
  baseUrl: string;
}

export const DEFAULT_STREET_VIEW_BASE_URL = "https://maps.googleapis.com";

export function readStreetViewConfig(env: {
  NEXT_PUBLIC_GOOGLE_STREETVIEW_ENABLED?: string;
  NEXT_PUBLIC_GOOGLE_STREETVIEW_API_KEY?: string;
  NEXT_PUBLIC_GOOGLE_STREETVIEW_RADIUS_METERS?: string;
  NEXT_PUBLIC_GOOGLE_STREETVIEW_SIZE?: string;
  NEXT_PUBLIC_GOOGLE_STREETVIEW_BASE_URL?: string;
}): StreetViewConfig {
  const enabled = (env.NEXT_PUBLIC_GOOGLE_STREETVIEW_ENABLED ?? "false").trim().toLowerCase() === "true";
  const key = (env.NEXT_PUBLIC_GOOGLE_STREETVIEW_API_KEY ?? "").trim();
  const radius = Number.parseInt(env.NEXT_PUBLIC_GOOGLE_STREETVIEW_RADIUS_METERS ?? "", 10);
  const size = (env.NEXT_PUBLIC_GOOGLE_STREETVIEW_SIZE ?? "").trim();
  const base = (env.NEXT_PUBLIC_GOOGLE_STREETVIEW_BASE_URL ?? "").trim();
  return {
    enabled,
    apiKey: key.length > 0 ? key : null,
    radiusMeters: Number.isFinite(radius) && radius > 0 && radius <= 200 ? radius : 50,
    size: /^\d{1,3}x\d{1,3}$/.test(size) ? size : "640x400",
    baseUrl: /^https?:\/\//.test(base) ? base.replace(/\/+$/, "") : DEFAULT_STREET_VIEW_BASE_URL,
  };
}

// ---------------------------------------------------------------------------
// Adressval (§5)
// ---------------------------------------------------------------------------

export interface AddressSource {
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
}

export type AddressRejectReason =
  | "NO_STREET" // ingen registrerad gatuadress alls
  | "CARE_OF" // c/o - adressen är någon annans (förvaltare, person)
  | "BOX_ADDRESS" // box/postbox/fack - en postadress, ingen byggnad
  | "MANAGER_ADDRESS" // kundnummer/FE-kod/förvaltarkod - fakturaadress hos förvaltare, ingen byggnad
  | "NOT_A_STREET_ADDRESS" // saknar gatunamn + husnummer
  | "INCOMPLETE"; // postnummer/ort saknas - för osäkert för uppslag

/**
 * Klassificering av ett adressVÄRDES form (§1 i checkpointen). Källfältet
 * (`Brf.correspondence*`, Bolagsverkets postadress) är alltid en POSTADRESS
 * till sin semantik; bara ett värde som ser ut som gata + husnummer och inte
 * bär box-/c/o-/förvaltarmarkörer behandlas som fysisk byggnadsadress.
 */
export type AddressShape = "PHYSICAL_ADDRESS" | "POSTAL_ADDRESS" | "BOX_ADDRESS" | "CARE_OF_ADDRESS" | "MANAGER_ADDRESS" | "UNKNOWN";

export function classifyAddressShape(brf: AddressSource): AddressShape {
  const r = resolveStreetViewAddress(brf);
  if (r.eligible) return "PHYSICAL_ADDRESS";
  switch (r.reason) {
    case "BOX_ADDRESS":
      return "BOX_ADDRESS";
    case "CARE_OF":
      return "CARE_OF_ADDRESS";
    case "MANAGER_ADDRESS":
      return "MANAGER_ADDRESS";
    case "INCOMPLETE":
      return "POSTAL_ADDRESS";
    default:
      return "UNKNOWN";
  }
}

export interface StreetViewAddress {
  /** Fullständig söksträng till Google (gata, postnummer ort, land). */
  query: string;
  /** Kort etikett för användaren ("Exempelgatan 12, Exempelstad"). */
  label: string;
}

export type AddressResolution = { eligible: true; address: StreetViewAddress } | { eligible: false; reason: AddressRejectReason };

const BOX_PATTERN = /(^|[\s,])(box|postbox|postbox\.|pl\.?|postlåda|fack|poste restante|p\.?o\.? box)(?=$|[\s,.\d])/i;
const CARE_OF_PATTERN = /(^|[\s,])(c\/o|co\/|att:|attn:?)(?=\s|$)/i;
/** Förvaltar-/faktureringskoder: "Kundnr 1036 FE 231", "FE 231", "Ref 123" - generella ordformer, ingen förvaltarlista. */
const MANAGER_CODE_PATTERN = /(^|[\s,])(kundnr\.?|kundnummer|kund-?id|fe|ref\.?|referens|avd\.?|fakturaref\.?|avtal)\s*:?\s*\d+/i;
/** Gatunamn (minst två bokstäver) följt av husnummer 1-4 siffror + ev. bokstav; resten (uppgång, lgh, våning) tolereras. */
const STREET_HEAD_PATTERN = /^([\p{L}][\p{L}\s.'\-:]*[\p{L}.])\s+(\d{1,4})(?!\d)\s?([A-Za-z](?![\p{L}]))?/u;

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/(^|[\s\-/])(\p{L})/gu, (m, sep: string, ch: string) => sep + ch.toUpperCase());
}

export function resolveStreetViewAddress(brf: AddressSource): AddressResolution {
  const street = (brf.correspondenceStreet ?? "").replace(/\s+/g, " ").trim();
  if (!street) return { eligible: false, reason: "NO_STREET" };
  // Box före c/o: "c/o Förvaltaren, Box 1" är framför allt en boxadress (ingen byggnad).
  if (BOX_PATTERN.test(street)) return { eligible: false, reason: "BOX_ADDRESS" };
  // Förvaltarkod före c/o (samma ordning som backendens address-shape.ts).
  if (MANAGER_CODE_PATTERN.test(street)) return { eligible: false, reason: "MANAGER_ADDRESS" };
  const careOf = (brf.correspondenceCareOf ?? "").trim();
  if (careOf || CARE_OF_PATTERN.test(street)) return { eligible: false, reason: "CARE_OF" };
  // Huvudet måste vara gata + husnummer ("Exempelgatan 12"); en svans som uppgång,
  // "LGH 1001", "BV", "Gårdshus" påverkar inte byggnaden och skickas inte med.
  const head = STREET_HEAD_PATTERN.exec(street.split(",")[0].trim());
  if (!head) return { eligible: false, reason: "NOT_A_STREET_ADDRESS" };
  const streetOnly = `${head[1].trim()} ${head[2]}${head[3] ? head[3].toUpperCase() : ""}`;
  const postalCode = (brf.correspondencePostalCode ?? "").replace(/\s+/g, "").trim();
  const city = (brf.correspondencePostalCity ?? "").trim();
  if (!/^\d{5}$/.test(postalCode) || !city) return { eligible: false, reason: "INCOMPLETE" };
  const prettyStreet = titleCase(streetOnly);
  const prettyCity = titleCase(city);
  return {
    eligible: true,
    address: {
      query: `${prettyStreet}, ${postalCode.slice(0, 3)} ${postalCode.slice(3)} ${prettyCity}, Sverige`,
      label: `${prettyStreet}, ${prettyCity}`,
    },
  };
}

export const ADDRESS_REJECT_LABELS: Record<AddressRejectReason, string> = {
  NO_STREET: "ingen registrerad gatuadress",
  CARE_OF: "registrerad adress är en c/o-adress",
  BOX_ADDRESS: "registrerad adress är en boxadress",
  MANAGER_ADDRESS: "registrerad adress är en förvaltar-/faktureringsadress",
  NOT_A_STREET_ADDRESS: "registrerad adress är ingen gatuadress",
  INCOMPLETE: "registrerad adress är ofullständig",
};

// ---------------------------------------------------------------------------
// Metadata först (§4), sedan bild
// ---------------------------------------------------------------------------

export function buildMetadataUrl(cfg: StreetViewConfig, address: StreetViewAddress): string {
  const q = new URLSearchParams({
    location: address.query,
    radius: String(cfg.radiusMeters),
    source: "outdoor",
    key: cfg.apiKey ?? "",
  });
  return `${cfg.baseUrl}/maps/api/streetview/metadata?${q.toString()}`;
}

export function buildImageUrl(cfg: StreetViewConfig, panoId: string): string {
  const q = new URLSearchParams({ size: cfg.size, pano: panoId, key: cfg.apiKey ?? "" });
  return `${cfg.baseUrl}/maps/api/streetview?${q.toString()}`;
}

/** Tar bort nyckeln ur en URL - för felmeddelanden/diagnostik. Nyckeln får aldrig lämna webbläsaren i klartext. */
export function redactKey(url: string): string {
  return url.replace(/([?&]key=)[^&]*/g, "$1<redacted>");
}

export type StreetViewLookup =
  | { status: "DISABLED" }
  | { status: "NO_KEY" }
  | { status: "ADDRESS_REJECTED"; reason: AddressRejectReason }
  | { status: "NO_PANORAMA"; address: StreetViewAddress; googleStatus: string }
  | { status: "ERROR"; address: StreetViewAddress; googleStatus: string | null; httpStatus: number | null }
  | {
      status: "OK";
      address: StreetViewAddress;
      panoId: string;
      /** "ÅÅÅÅ-MM" enligt Google, eller null. */
      date: string | null;
      copyright: string | null;
      location: { lat: number; lng: number } | null;
      imageUrl: string;
    };

export interface JsonFetchResult {
  ok: boolean;
  status: number;
  json: unknown;
}

export type JsonFetcher = (url: string) => Promise<JsonFetchResult>;

export async function lookupStreetView(cfg: StreetViewConfig, brf: AddressSource, fetchJson: JsonFetcher): Promise<StreetViewLookup> {
  if (!cfg.enabled) return { status: "DISABLED" };
  if (!cfg.apiKey) return { status: "NO_KEY" };
  const resolved = resolveStreetViewAddress(brf);
  if (!resolved.eligible) return { status: "ADDRESS_REJECTED", reason: resolved.reason };
  const { address } = resolved;
  let res: JsonFetchResult;
  try {
    res = await fetchJson(buildMetadataUrl(cfg, address));
  } catch {
    return { status: "ERROR", address, googleStatus: null, httpStatus: null };
  }
  if (!res.ok) return { status: "ERROR", address, googleStatus: null, httpStatus: res.status };
  const body = (res.json ?? {}) as { status?: unknown; pano_id?: unknown; date?: unknown; copyright?: unknown; location?: { lat?: unknown; lng?: unknown } };
  const googleStatus = typeof body.status === "string" ? body.status : "UNKNOWN";
  if (googleStatus === "OK" && typeof body.pano_id === "string" && body.pano_id.length > 0) {
    const lat = typeof body.location?.lat === "number" ? body.location.lat : null;
    const lng = typeof body.location?.lng === "number" ? body.location.lng : null;
    return {
      status: "OK",
      address,
      panoId: body.pano_id,
      date: typeof body.date === "string" && /^\d{4}(-\d{2})?$/.test(body.date) ? body.date : null,
      copyright: typeof body.copyright === "string" ? body.copyright : null,
      location: lat !== null && lng !== null ? { lat, lng } : null,
      imageUrl: buildImageUrl(cfg, body.pano_id),
    };
  }
  if (googleStatus === "ZERO_RESULTS" || googleStatus === "NOT_FOUND") return { status: "NO_PANORAMA", address, googleStatus };
  // REQUEST_DENIED / OVER_QUERY_LIMIT / INVALID_REQUEST / UNKNOWN_ERROR / oväntad kropp
  return { status: "ERROR", address, googleStatus, httpStatus: res.status };
}

// ---------------------------------------------------------------------------
// Prioritet (§6) och presentation (§7, §17)
// ---------------------------------------------------------------------------

export type BuildingImageSource = "OWN" | "STREET_VIEW" | "NONE";

export function chooseBuildingImageSource(ownImageCount: number, lookup: StreetViewLookup | null): BuildingImageSource {
  if (ownImageCount > 0) return "OWN";
  if (lookup?.status === "OK") return "STREET_VIEW";
  return "NONE";
}

const SV_MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];

/** "2023-06" → "juni 2023"; "2023" → "2023"; annars null. */
export function formatStreetViewDate(date: string | null): string | null {
  if (!date) return null;
  const m = /^(\d{4})(?:-(\d{2}))?$/.exec(date);
  if (!m) return null;
  if (!m[2]) return m[1];
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? `${SV_MONTHS[month - 1]} ${m[1]}` : m[1];
}

/** Bildtext: "Gatubild från juni 2023" - eller bara "Gatubild" när datum saknas (§17). */
export function streetViewCaption(lookup: Extract<StreetViewLookup, { status: "OK" }>): string {
  const d = formatStreetViewDate(lookup.date);
  return d ? `Gatubild från ${d}` : "Gatubild";
}
