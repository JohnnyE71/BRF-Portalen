/**
 * BRF-117A — värdesformsklassificering av en administrativ (post-)adress.
 *
 * `Brf.correspondence*` och `BolagsverketOrganisation.correspondence*` är
 * REGISTRERADE POSTADRESSER (Excel/Bolagsverket). Den här modulen avgör bara
 * hur VÄRDET ser ut - aldrig om adressen är föreningens fysiska fastighet.
 *
 *   VALUE SHAPE  ≠  SOURCE VERIFICATION
 *
 * En PHYSICAL_ADDRESS-form ("gata + husnummer") kan vara en styrelseledamots
 * hemadress eller förvaltarens kontor. Endast en extern verifiering
 * (Lantmäteriet) kan ge status VERIFIED - se physical-address-resolver.ts.
 *
 * Reglerna speglar medvetet frontendens `street-view.ts` (BRF-116F) så att
 * Street View-grinden och resolvern aldrig klassificerar samma värde olika.
 * Konsolidering till en delad källa är ett känt uppföljningsbehov.
 */

export type AddressShape =
  | 'PHYSICAL_ADDRESS' // gata + husnummer 1-4 siffror (+ ev. bokstav), komplett postnummer/ort
  | 'POSTAL_ADDRESS' // gatuadress men ofullständig (postnummer/ort saknas)
  | 'BOX_ADDRESS' // box/postbox/fack
  | 'CARE_OF_ADDRESS' // c/o (eget fält eller inbäddat)
  | 'MANAGER_ADDRESS' // kundnummer-/FE-/faktureringskod hos förvaltare
  | 'UNKNOWN'; // saknas eller saknar gatunamn + husnummer

export interface AdministrativeAddress {
  careOf: string | null;
  street: string | null;
  postalCode: string | null;
  postalCity: string | null;
}

export interface NormalizedStreetAddress {
  /** "Växthusgatan" (titelversal), utan husnummer. */
  streetName: string;
  /** "20" */
  houseNumber: string;
  /** "B" (versal) eller null - bevaras alltid, "20" och "20 B" är olika. */
  houseNumberSuffix: string | null;
  /** "43160" */
  postalCode: string;
  /** "Mölndal" */
  postalCity: string;
  /** Kanonisk jämförelsenyckel: "växthusgatan|20|b|43160|mölndal". */
  comparisonKey: string;
  /** "Växthusgatan 20 B, 431 60 Mölndal" */
  display: string;
}

const BOX_PATTERN =
  /(^|[\s,])(box|postbox|postbox\.|pl\.?|postlåda|fack|poste restante|p\.?o\.? box)(?=$|[\s,.\d])/i;
const CARE_OF_PATTERN = /(^|[\s,])(c\/o|co\/|att:|attn:?)(?=\s|$)/i;
const MANAGER_CODE_PATTERN =
  /(^|[\s,])(kundnr\.?|kundnummer|kund-?id|fe|ref\.?|referens|avd\.?|fakturaref\.?|avtal)\s*:?\s*\d+/i;
const STREET_HEAD_PATTERN =
  /^([\p{L}][\p{L}\s.'\-:]*[\p{L}.])\s+(\d{1,4})(?!\d)\s?([A-Za-z](?![\p{L}]))?/u;

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(
      /(^|[\s\-/])(\p{L})/gu,
      (_m, sep: string, ch: string) => sep + ch.toUpperCase(),
    );
}

function collapse(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

export function classifyAddressShape(a: AdministrativeAddress): AddressShape {
  const street = collapse(a.street);
  if (!street) return 'UNKNOWN';
  // Box före c/o: "c/o Förvaltaren, Box 1" är framför allt en boxadress.
  if (BOX_PATTERN.test(street)) return 'BOX_ADDRESS';
  // Förvaltarkod före c/o: "c/o Föreningen, Kundnummer: 3384, FE 231" är en faktureringsadress.
  if (MANAGER_CODE_PATTERN.test(street)) return 'MANAGER_ADDRESS';
  if (collapse(a.careOf) || CARE_OF_PATTERN.test(street))
    return 'CARE_OF_ADDRESS';
  const head = STREET_HEAD_PATTERN.exec(street.split(',')[0].trim());
  if (!head) return 'UNKNOWN';
  const postalCode = collapse(a.postalCode).replace(/\s+/g, '');
  const city = collapse(a.postalCity);
  if (!/^\d{5}$/.test(postalCode) || !city) return 'POSTAL_ADDRESS';
  return 'PHYSICAL_ADDRESS';
}

/**
 * Normaliserar en PHYSICAL_ADDRESS-formad adress för jämförelse och
 * visning. Returnerar null för alla andra former - normalisering får aldrig
 * "rädda" en box-/c/o-/förvaltaradress till en fysisk kandidat.
 *
 * Tolererad normalisering (§15): versaler/gemener, extra whitespace,
 * postnummerformat ("431 60"/"43160"), "20B" ↔ "20 B". Bevaras strikt:
 * husnummer och bokstavssuffix - "20" och "20 B" är olika adresser.
 */
export function normalizePhysicalAddress(
  a: AdministrativeAddress,
): NormalizedStreetAddress | null {
  if (classifyAddressShape(a) !== 'PHYSICAL_ADDRESS') return null;
  const street = collapse(a.street).split(',')[0].trim();
  const head = STREET_HEAD_PATTERN.exec(street);
  if (!head) return null;
  const streetName = titleCase(head[1].trim());
  const houseNumber = head[2];
  const suffix = head[3] ? head[3].toUpperCase() : null;
  const postalCode = collapse(a.postalCode).replace(/\s+/g, '');
  const postalCity = titleCase(collapse(a.postalCity));
  return {
    streetName,
    houseNumber,
    houseNumberSuffix: suffix,
    postalCode,
    postalCity,
    comparisonKey: [
      streetName.toLowerCase(),
      houseNumber,
      suffix?.toLowerCase() ?? '',
      postalCode,
      postalCity.toLowerCase(),
    ].join('|'),
    display: `${streetName} ${houseNumber}${suffix ? ` ${suffix}` : ''}, ${postalCode.slice(0, 3)} ${postalCode.slice(3)} ${postalCity}`,
  };
}

/**
 * BRF-145 — kanonisk nyckel för en byggnads FYSISKA gatuadressidentitet:
 * gata + bashusnummer + suffix, MEDVETET UTAN postnummer/ort. Postnummer är
 * postroutingmetadata (kan skilja mellan två källor som ändå syftar på
 * exakt samma fysiska plats - BRF-144 mätte 26 sådana verkliga fall) och är
 * ALDRIG en del av en byggnads fysiska identitet - till skillnad från gata,
 * husnummer och suffix, som ALLA tre är bindande och ALDRIG toleranta här
 * (BRF-144 STEG 15: "husnumren ligger nära" eller en stavningslikhet är
 * INTE tillräcklig evidens - `10` och `10A` är ALLTID olika, `Exempelgatan`
 * och en stavningsvariant är ALLTID olika, ingen fuzzy-matchning görs här).
 */
export function physicalStreetIdentityKey(a: {
  streetName: string;
  houseNumber: string;
  houseNumberSuffix: string | null;
}): string {
  return [
    a.streetName.toLowerCase(),
    a.houseNumber,
    a.houseNumberSuffix?.toLowerCase() ?? '',
  ].join('|');
}

/**
 * BRF-145 — avgör om två REDAN normaliserade `PHYSICAL_ADDRESS`-kandidater
 * representerar SAMMA fysiska gatuadress, tolerant ENDAST mot att
 * postnummer/ort skiljer sig. Se `physicalStreetIdentityKey()` för exakt
 * vilka komponenter som jämförs och varför. Denna funktion avgör INGET
 * annat - inte vilken källa som "vinner", inte vilket postnummer som ska
 * användas framåt (se `physical-address-resolver.ts` STEG 9-motivering).
 */
export function areSamePhysicalStreetAddress(
  a: NormalizedStreetAddress,
  b: NormalizedStreetAddress,
): boolean {
  return physicalStreetIdentityKey(a) === physicalStreetIdentityKey(b);
}
