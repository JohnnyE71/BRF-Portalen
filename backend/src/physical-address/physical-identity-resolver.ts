/**
 * BRF-117B — ren kärna (inga Prisma-/Nest-beroenden) som bygger den
 * kanoniska `PhysicalIdentity` ur BRF-117A:s adressupplösning
 * (`PhysicalAddressResolution`) plus en fastighets-/byggnadskedja
 * (`PropertyChainOutcome`). Skriver aldrig något - `applied` är alltid
 * `false`.
 */
import {
  asWgsGeometry,
  sweref99TmToWgs84,
  transformGeometryToWgs84,
  wgsGeometryCentroid,
} from '../lantmateriet/geo/crs-transform';
import { PhysicalAddressResolution } from './physical-address-resolver';
import { PropertyChainOutcome } from './lantmateriet-property-lookup';
import {
  PhysicalIdentity,
  PhysicalIdentityAddress,
  PhysicalIdentityBuilding,
  PhysicalIdentityProperty,
} from './physical-identity-types';
import { RawAddress } from './lantmateriet-property-lookup';
import { WgsGeometry } from '../lantmateriet/geo/crs-transform';

/**
 * BRF-130 — samma centroidberäkning för fastighets- OCH byggnadsgeometri;
 * `wgsGeometryCentroid()` kan kasta för en degenererad geometri (t.ex. en
 * geometri med noll yta) - fångas här EN gång i stället för vid varje
 * anropsställe.
 */
function safeCentroid(
  geometry: WgsGeometry | null,
): PhysicalIdentityBuilding['centroid'] {
  if (!geometry) return null;
  try {
    return wgsGeometryCentroid(geometry);
  } catch {
    return null;
  }
}

/**
 * BRF-120B STEG 5/7 — bygger den kanoniska adresslistan för en fastighet ur
 * Lantmäteriets RÅA `/registerenhet/{id}`-svar. Deduplikerar på
 * `objektidentitet` (Lantmäteriets EGEN stabila nyckel - aldrig på
 * textjämförelse, som bara används för PRESENTATION/matchning, aldrig för
 * identitet). `primaryObjectId` markerar EXAKT en rad som primär (STEG
 * 7-regel 1: den redan verifierade ingångsadressen) - om den, av något skäl,
 * inte finns bland `raw` (t.ex. ett misslyckat/tomt registerenhet-svar)
 * läggs `fallbackPrimary` till separat så en redan verifierad adress ALDRIG
 * kan gå förlorad (STEG 3/14: en misslyckad kedja får aldrig försämra en
 * redan känd VERIFIED-adress).
 */
function buildAddressList(
  raw: RawAddress[],
  primaryObjectId: string,
  fallbackPrimary: PhysicalIdentityAddress,
): PhysicalIdentityAddress[] {
  const seen = new Set<string>();
  const result: PhysicalIdentityAddress[] = [];
  for (const a of raw) {
    if (seen.has(a.objektidentitet)) continue;
    seen.add(a.objektidentitet);
    let latitude: number | null = null;
    let longitude: number | null = null;
    if (a.point) {
      const wgs = sweref99TmToWgs84(a.point.easting, a.point.northing);
      latitude = wgs.lat;
      longitude = wgs.lng;
    }
    result.push({
      street: a.street,
      postalCode: a.postalCode,
      city: a.city,
      latitude,
      longitude,
      objectId: a.objektidentitet,
      isPrimary: a.objektidentitet === primaryObjectId,
    });
  }
  if (!seen.has(primaryObjectId)) {
    // Registerenhet-svaret saknade (helt eller delvis) den redan verifierade
    // ingångsadressen - lägg tillbaka den explicit i stället för att tyst
    // tappa den. Sorteras FÖRST (den är trots allt den kända primäradressen).
    result.unshift({ ...fallbackPrimary, isPrimary: true });
  }
  // Deterministisk canonical sortering (STEG 7-regel 2, för presentation av
  // sekundära adresser) - alfabetisk på gatunamn+nummer, primär alltid FÖRST.
  result.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.street.localeCompare(b.street, 'sv');
  });
  return result;
}

/**
 * BRF-125 — variant av `buildAddressList()` för den registerenhet-först-vägen
 * (`buildPhysicalIdentityFromRegisterenhet()`), som per definition INTE har
 * en redan verifierad ingångsadress att förankra som primär (ingen
 * Belägenhetsadress var någonsin inblandad - se moduldoc för
 * `resolveChainFromRegisterenhet()`). Väljer i stället, ENDAST om minst en
 * adress faktiskt finns, den alfabetiskt först sorterade som primär - samma
 * deterministiska tie-break-princip `buildAddressList()` redan använder för
 * SEKUNDÄRA adresser, inte en gissning om vilken som är "rätt" ingång.
 */
function buildAddressListWithoutKnownPrimary(
  raw: RawAddress[],
): PhysicalIdentityAddress[] {
  const seen = new Set<string>();
  const result: PhysicalIdentityAddress[] = [];
  for (const a of raw) {
    if (seen.has(a.objektidentitet)) continue;
    seen.add(a.objektidentitet);
    let latitude: number | null = null;
    let longitude: number | null = null;
    if (a.point) {
      const wgs = sweref99TmToWgs84(a.point.easting, a.point.northing);
      latitude = wgs.lat;
      longitude = wgs.lng;
    }
    result.push({
      street: a.street,
      postalCode: a.postalCode,
      city: a.city,
      latitude,
      longitude,
      objectId: a.objektidentitet,
      isPrimary: false,
    });
  }
  result.sort((a, b) => a.street.localeCompare(b.street, 'sv'));
  if (result.length > 0) result[0].isPrimary = true;
  return result;
}

/**
 * BRF-125 — bygger `PhysicalIdentity` från en REDAN KÄND registerenhet
 * (`registerenhetsreferens` från en fastighetsbeteckning-träff i
 * Fastighetsindelning Direkt), utan någon föregående adressupplösning.
 * Parallell, syskon-funktion till `buildPhysicalIdentity()` (adressvägen) -
 * delar samma slutliga `PhysicalIdentity`-form men har ett annat ingångsläge
 * och därför ingen `PhysicalAddressResolution` att utgå från.
 *
 * VIKTIG SKILLNAD mot adressvägen: om Fastighetsindelning inte returnerar
 * NÅGON fastighetsyta för registerenheten kan detta INTE bli VERIFIED (till
 * skillnad från adressvägen, som alltid har en redan verifierad adress att
 * falla tillbaka på) - status blir då `UNRESOLVED` med en förklarande
 * anteckning (STEG 13: "tvinga aldrig fram" adress/byggnad utan stöd).
 */
export async function buildPhysicalIdentityFromRegisterenhet(
  brfId: string,
  registerenhetId: string,
  designation: string | null,
  resolveChain: (
    registerenhetId: string,
    designation: string | null,
  ) => Promise<PropertyChainOutcome>,
  now: () => Date = () => new Date(),
): Promise<PhysicalIdentity> {
  const resolvedAt = now().toISOString();
  const base: PhysicalIdentity = {
    brfId,
    status: 'UNRESOLVED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource:
        'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)',
      propertySource: null,
      buildingSource: null,
      resolvedAt,
    },
    notes: [],
    applied: false,
  };

  const outcome = await resolveChain(registerenhetId, designation);

  if (outcome.kind === 'NOT_ENABLED') {
    return {
      ...base,
      notes: [
        'Fastighets-/byggnadskedjan (Byggnad Direkt/Fastighetsindelning Direkt) är inte aktiverad.',
      ],
    };
  }
  if (outcome.kind === 'UNAVAILABLE') {
    return { ...base, notes: [outcome.note] };
  }

  const { chain } = outcome;
  if (chain.properties.length === 0) {
    // Ingen fastighetsyta gick att slå upp för registerenheten - kan inte
    // bli VERIFIED utan en enda bekräftad fastighet (STEG 13: tvinga aldrig
    // fram en identitet Lantmäteriet inte faktiskt stödjer).
    return { ...base, notes: [...chain.warnings] };
  }

  const addressList = buildAddressListWithoutKnownPrimary(chain.addresses);
  const properties: PhysicalIdentityProperty[] = chain.properties.map((p) => {
    const geometry = asWgsGeometry(p.geometry);
    return {
      objectId: p.objektidentitet,
      designation: p.designation,
      municipality: p.municipality,
      geometry,
      centroid: safeCentroid(geometry),
      arealSqm: p.arealSqm,
      addresses: addressList,
      registerenhetId: p.registerenhetId,
    };
  });
  const buildings: PhysicalIdentityBuilding[] = chain.buildings.map((b) => {
    const geometry = transformGeometryToWgs84(b.geometry);
    return {
      objectId: b.objektidentitet,
      propertyObjectId: b.propertyObjectId,
      geometry,
      centroid: safeCentroid(geometry),
      isMainBuilding: b.isMainBuilding,
      constructionYear: b.constructionYear,
    };
  });

  return {
    ...base,
    status: 'VERIFIED',
    primaryAddress: addressList.find((a) => a.isPrimary) ?? null,
    properties,
    buildings,
    addresses: addressList,
    provenance: {
      ...base.provenance,
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt v3',
    },
    notes:
      addressList.length > 1
        ? [
            ...chain.warnings,
            `Fastigheten har ${addressList.length} belägenhetsadresser enligt Lantmäteriet.`,
          ]
        : [...chain.warnings],
  };
}

export async function buildPhysicalIdentity(
  addressResolution: PhysicalAddressResolution,
  resolveChain: (objektidentitet: string) => Promise<PropertyChainOutcome>,
  now: () => Date = () => new Date(),
): Promise<PhysicalIdentity> {
  const resolvedAt = now().toISOString();
  const notes = [...addressResolution.notes];
  const base: PhysicalIdentity = {
    brfId: addressResolution.brfId,
    status: 'UNRESOLVED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: null,
      buildingSource: null,
      resolvedAt,
    },
    notes,
    applied: false,
  };

  if (addressResolution.status === 'NOT_APPLICABLE') {
    return { ...base, status: 'UNRESOLVED' };
  }
  if (addressResolution.status === 'CONFLICT') {
    return { ...base, status: 'CONFLICT' };
  }
  if (
    addressResolution.status === 'UNRESOLVED' ||
    addressResolution.status === 'CANDIDATE'
  ) {
    const c = addressResolution.primary;
    const candidateAddress: PhysicalIdentityAddress | null = c?.normalized
      ? {
          street: c.normalized.display,
          postalCode: c.normalized.postalCode,
          city: c.normalized.postalCity,
          latitude: null,
          longitude: null,
          objectId: null,
          isPrimary: true,
        }
      : null;
    return {
      ...base,
      status: addressResolution.status,
      primaryAddress: candidateAddress,
      addresses: candidateAddress ? [candidateAddress] : [],
    };
  }

  // status === 'VERIFIED'
  const exactMatch = addressResolution.lantmateriet.matches.find(
    (m) => m.exactHouseNumber,
  );
  const candidate = addressResolution.primary!;
  const verifiedAddress: PhysicalIdentityAddress = {
    street: candidate.normalized!.display,
    postalCode: candidate.normalized!.postalCode,
    city: candidate.normalized!.postalCity,
    latitude: null,
    longitude: null,
    objectId: exactMatch?.objektidentitet ?? null,
    isPrimary: true,
  };

  if (!exactMatch) {
    // Ska inte kunna hända (VERIFIED kräver exakt en exactMatch i BRF-117A),
    // men om det ändå gör det: visa den verifierade adressen utan kedja.
    return {
      ...base,
      status: 'VERIFIED',
      primaryAddress: verifiedAddress,
      addresses: [verifiedAddress],
    };
  }

  const outcome = await resolveChain(exactMatch.objektidentitet);

  if (outcome.kind === 'NOT_ENABLED') {
    return {
      ...base,
      status: 'VERIFIED',
      primaryAddress: verifiedAddress,
      addresses: [verifiedAddress],
      notes: [
        ...notes,
        'Fastighets-/byggnadskedjan (Byggnad Direkt/Fastighetsindelning Direkt) är inte aktiverad.',
      ],
    };
  }
  if (outcome.kind === 'UNAVAILABLE') {
    return {
      ...base,
      status: 'VERIFIED',
      primaryAddress: verifiedAddress,
      addresses: [verifiedAddress],
      notes: [...notes, outcome.note],
    };
  }

  const { chain } = outcome;
  if (chain.addressPoint) {
    const { lat, lng } = sweref99TmToWgs84(
      chain.addressPoint.easting,
      chain.addressPoint.northing,
    );
    verifiedAddress.latitude = lat;
    verifiedAddress.longitude = lng;
  }

  // BRF-120B STEG 5/7: SAMTLIGA belägenhetsadresser för registerenheten,
  // med den redan verifierade ingångsadressen som primär. Lantmäteriets
  // adresser är knutna till REGISTERENHETEN, inte till en enskild
  // fastighetsyta - samma adresslista gäller därför för VARJE property i
  // `properties[]` (normalt bara en) - ingen gissad uppdelning (STEG 13).
  const addressList = buildAddressList(
    chain.addresses,
    verifiedAddress.objectId ?? '',
    verifiedAddress,
  );

  // BRF-117B: Fastighetsindelning Direkts OGC-Features-resurs levererar
  // redan WGS84 (CRS84) - se `asWgsGeometry()`s dokkommentar. Transformeras
  // ALDRIG med `transformGeometryToWgs84()` (som antar EPSG:3006-indata).
  const properties: PhysicalIdentityProperty[] = chain.properties.map((p) => {
    const geometry = asWgsGeometry(p.geometry);
    return {
      objectId: p.objektidentitet,
      designation: p.designation,
      municipality: p.municipality,
      geometry,
      centroid: safeCentroid(geometry),
      arealSqm: p.arealSqm,
      addresses: addressList,
      registerenhetId: p.registerenhetId,
    };
  });
  const buildings: PhysicalIdentityBuilding[] = chain.buildings.map((b) => {
    const geometry = transformGeometryToWgs84(b.geometry);
    return {
      objectId: b.objektidentitet,
      propertyObjectId: b.propertyObjectId,
      geometry,
      centroid: safeCentroid(geometry),
      isMainBuilding: b.isMainBuilding,
      constructionYear: b.constructionYear,
    };
  });

  return {
    ...base,
    status: 'VERIFIED',
    primaryAddress: addressList.find((a) => a.isPrimary) ?? verifiedAddress,
    properties,
    buildings,
    addresses: addressList,
    provenance: {
      ...base.provenance,
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt v3',
    },
    notes:
      addressList.length > 1
        ? [
            ...notes,
            ...chain.warnings,
            `Fastigheten har ${addressList.length} belägenhetsadresser enligt Lantmäteriet.`,
          ]
        : [...notes, ...chain.warnings],
  };
}
