/**
 * BRF-102 DEL 10/11/12/13 — från registerrader + en annons till en identitet.
 *
 * Beslutsreglerna ligger redan i `matchListingToBrf` (BRF-099B) och ändras
 * inte här. Denna modul gör det som saknades: den räknar fram de SIGNALER
 * regeln behöver ur verklig data - vilken kommun annonsen ligger i, om
 * adressen stöder eller motsäger en registerförening, och om det angivna
 * föreningsnamnet matchar.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

import {
  BrfMatchLevel,
  BrfMatchMethod,
  MunicipalityScope,
  matchListingToBrf,
  normalizeOrganisationNumber,
  statedNameMatchesRegisterName,
} from '../document-discovery/broker-municipality-discovery-logic';
import { addressToSlug } from './bjurfors-sitemap';

export interface RegisterBrf {
  id: string;
  name: string;
  organisationNumber: string | null;
  /** Föreningens registrerade korrespondensadress, som den står i registret. */
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
}

export interface ListingIdentityInput {
  /** Adressslug ur annons-URL:en, t.ex. "parkvagen-6". */
  addressSlug: string | null;
  /** Gatuadress ur annonsens strukturerade data, t.ex. "Parkvägen 6". */
  streetAddress: string | null;
  statedBrfName: string | null;
  statedOrganisationNumber: string | null;
  municipalityScope: MunicipalityScope;
}

export interface ListingBrfMatch {
  brf: RegisterBrf;
  level: BrfMatchLevel;
  method: BrfMatchMethod;
  /** Konkreta, mänskligt läsbara skäl - underlag för granskning, inte prydnad. */
  reasons: string[];
}

/**
 * En korrespondensadress är inte alltid en riktig gatuadress. Är den en
 * box- eller c/o-adress (typiskt en förvaltares postadress) säger den
 * ingenting om var föreningens fastighet ligger - och då får en avvikande
 * annonsadress ALDRIG tolkas som en motsägelse.
 *
 * Detta är samma insikt som redan är dokumenterad för SCB:s
 * kommunklassificering (BRF-055B): den registrerade adressen och
 * fastighetens fysiska läge kan legitimt peka åt olika håll.
 */
export function isStreetTypeAddress(address: string | null): boolean {
  if (!address) return false;
  const normalized = address.trim().toLowerCase();
  if (/^box\b|\bc\/o\b|^pack\b/.test(normalized)) return false;
  // En riktig gatuadress har ett husnummer.
  return /\d/.test(normalized);
}

/** Matchar annonsens adress mot en registerrads adress, båda slug-normaliserade. */
export function addressMatchesRegister(
  listing: ListingIdentityInput,
  brf: RegisterBrf,
): boolean {
  if (!isStreetTypeAddress(brf.correspondenceStreet)) return false;
  const registerSlug = addressToSlug(brf.correspondenceStreet ?? '');
  if (!registerSlug) return false;
  const listingSlugs = [
    listing.addressSlug,
    listing.streetAddress ? addressToSlug(listing.streetAddress) : null,
  ].filter((s): s is string => !!s);
  return listingSlugs.some(
    (slug) => slug === registerSlug || slug.startsWith(`${registerSlug}-`),
  );
}

/** Gatunamnet utan husnummer: "GÖTEBORGSVÄGEN 43" -> "goteborgsvagen". */
export function streetNameOnly(address: string | null): string | null {
  if (!address) return null;
  const slug = addressToSlug(address);
  const withoutNumber = slug.replace(/(-\d+[a-z]*)+$/, '');
  return withoutNumber.length > 0 ? withoutNumber : null;
}

/** Husnumret ur en adress: "Helgas väg 17" -> "17", "Tåbäcksvägen 7B" -> "7b". */
export function houseNumberOnly(address: string | null): string | null {
  if (!address) return null;
  const match = /(\d+[a-zA-ZåäöÅÄÖ]?)\s*$/.exec(address.trim());
  return match ? match[1].toLowerCase() : null;
}

/**
 * DEL 11/12. Ligger annonsen på föreningens EGEN gata?
 *
 * En förening äger nästan alltid flera portar. Att kräva exakt husnummer mot
 * registrets korrespondensadress gjorde i praktiken att INGEN Bjurfors-annons
 * kunde nå HIGH (Partille-körningen: noll av tretton), vilket gjorde hela
 * SAFE_TELECOM-grinden omöjlig att passera. Gatunivå är rätt granularitet.
 *
 * MEN med en nödvändig spärr: när föreningens eget NAMN innehåller ett
 * husnummer på samma gata måste det numret stämma. Sävedalen har både
 * "Bostadsrättsföreningen Göteborgsvägen 43" och "... 45" - två skilda
 * föreningar på samma gata. Utan spärren hade en annons på nummer 45 som
 * anger namnet "Göteborgsvägen 43" fått fullt adresstöd, och därmed HIGH,
 * mot fel förening.
 */
export function addressSupportsAtStreetLevel(
  listing: ListingIdentityInput,
  brf: RegisterBrf,
): boolean {
  if (!isStreetTypeAddress(brf.correspondenceStreet)) return false;
  const registerStreet = streetNameOnly(brf.correspondenceStreet);
  if (!registerStreet) return false;
  const listingStreets = [
    streetNameOnly(listing.addressSlug),
    streetNameOnly(listing.streetAddress),
  ].filter((s): s is string => !!s);
  if (!listingStreets.some((street) => street === registerStreet)) return false;

  // Spärren: ett husnummer i föreningens namn måste stämma med annonsens.
  const nameStreet = streetNameOnly(brf.name);
  if (nameStreet && nameStreet.endsWith(registerStreet)) {
    const nameNumber = houseNumberOnly(brf.name);
    const listingNumber =
      houseNumberOnly(listing.streetAddress) ??
      houseNumberOnly((listing.addressSlug ?? '').replace(/-/g, ' '));
    if (nameNumber && listingNumber && nameNumber !== listingNumber) {
      return false;
    }
  }
  return true;
}

/**
 * DEL 12/13. Motsäger annonsens adress att objektet tillhör föreningen?
 *
 * Kravet är HÅRT, och det är avsiktligt. Att bara jämföra registrets
 * korrespondensadress med annonsadressen räcker inte - Partille-körningen
 * visade konkret varför:
 *
 *  - Helgas väg 17 mot registrets HELGAS VÄG 15 (Brf Kerstins Gård) är SAMMA
 *    GATA, olika portnummer. En förening äger normalt flera portar på sin
 *    egen gata; det är ingen motsägelse. Samma sak för Tåbäcksvägen 7B mot 9
 *    och Lars Göks Allé 5 mot 3.
 *  - HSB Brf Furumossen i Partille har korrespondensadressen Ragnar
 *    Thorgrensgata 8 - HSB:s eget kontor, inte föreningens fastighet. En
 *    förvaltaradress kan se ut precis som en gatuadress (BRF-055B), så en
 *    avvikelse mot den bevisar ingenting.
 *
 * Därför krävs TVÅ OBEROENDE källor som pekar ut samma gata: registrets adress
 * OCH föreningens EGET NAMN. En förening som heter "Göteborgsvägen 43" och är
 * registrerad på Göteborgsvägen 43 hör bevisligen till just den gatan - och en
 * annons på Parkvägen kan då inte vara dess objekt.
 *
 * I alla andra fall hävdar vi ingen motsägelse. Utfallet blir då MEDIUM, som
 * ändå aldrig kan bli SAFE_TELECOM - säkerheten är alltså oförändrad, medan
 * risken att felaktigt påstå "adressen matchar inte" försvinner.
 */
export function addressContradictsRegister(
  listing: ListingIdentityInput,
  brf: RegisterBrf,
): boolean {
  if (!isStreetTypeAddress(brf.correspondenceStreet)) return false;
  const registerStreet = streetNameOnly(brf.correspondenceStreet);
  if (!registerStreet) return false;

  // Krav 1: föreningens eget namn måste bekräfta gatan.
  const nameSlug = addressToSlug(brf.name);
  if (!nameSlug.includes(registerStreet)) return false;

  // Krav 2: annonsen måste ligga på en ANNAN gata - inte bara ett annat
  // portnummer på samma gata.
  const listingStreets = [
    streetNameOnly(listing.addressSlug),
    streetNameOnly(listing.streetAddress),
  ].filter((s): s is string => !!s);
  if (listingStreets.length === 0) return false;
  return listingStreets.every((street) => street !== registerStreet);
}

/**
 * DEL 11/12/13. Bedömer EN annons mot HELA kommunregistret och returnerar de
 * matchningar som är värda att visa.
 *
 * Motsägelsen är det viktiga: när annonsen anger ett föreningsnamn som
 * matchar en registerrad, men annonsens adress bevisligen är en annan gata än
 * den föreningens egen registrerade gatuadress, blir resultatet CONFLICT -
 * inte MEDIUM. Det verkliga fallet är Parkvägen 6 i Sävedalen, vars
 * Förening-block anger "Göteborgsvägen 43" (en verklig Partilleförening på
 * just Göteborgsvägen 43). Ingen telekom- eller dokumentuppgift från den
 * annonsen får tillskrivas den föreningen.
 */
export function matchListingAgainstRegister(
  listing: ListingIdentityInput,
  register: readonly RegisterBrf[],
): ListingBrfMatch[] {
  const matches: ListingBrfMatch[] = [];
  for (const brf of register) {
    const nameMatches = statedNameMatchesRegisterName(
      listing.statedBrfName,
      brf.name,
    );
    // Exakt adress är starkast; gatunivå duger som korroboration när
    // föreningens namn inte motsäger den (se addressSupportsAtStreetLevel).
    const addressSupports =
      addressMatchesRegister(listing, brf) ||
      addressSupportsAtStreetLevel(listing, brf);
    // En motsägelse kräver att annonsen först pekat ut just denna förening
    // vid namn - annars finns ingen identitet att motsäga.
    const addressContradicts =
      nameMatches &&
      !addressSupports &&
      addressContradictsRegister(listing, brf);

    const result = matchListingToBrf({
      statedOrganisationNumber: listing.statedOrganisationNumber,
      registerOrganisationNumber: brf.organisationNumber,
      statedNameMatchesRegister: nameMatches,
      addressSupportsRegisterBrf: addressSupports,
      addressContradictsRegisterBrf: addressContradicts,
      municipalityScope: listing.municipalityScope,
    });
    if (result.level === 'NO_MATCH') continue;

    const reasons: string[] = [];
    if (
      listing.statedOrganisationNumber &&
      brf.organisationNumber &&
      normalizeOrganisationNumber(listing.statedOrganisationNumber) ===
        normalizeOrganisationNumber(brf.organisationNumber)
    ) {
      reasons.push('Organisationsnumret på annonsen matchar registret.');
    }
    if (nameMatches) {
      reasons.push(
        `Annonsen anger föreningsnamnet "${listing.statedBrfName}".`,
      );
    }
    if (addressSupports) {
      reasons.push(
        `Annonsadressen motsvarar föreningens registrerade adress (${brf.correspondenceStreet}).`,
      );
    }
    if (addressContradicts) {
      reasons.push(
        `Annonsadressen (${listing.streetAddress ?? listing.addressSlug}) är en annan gata än föreningens registrerade adress (${brf.correspondenceStreet}).`,
      );
    }
    matches.push({ brf, level: result.level, method: result.method, reasons });
  }
  return matches;
}

const LEVEL_RANK: Record<BrfMatchLevel, number> = {
  CONFLICT: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
  NO_MATCH: 0,
};

/**
 * Den matchning som ska styra vad som visas och sparas.
 *
 * CONFLICT rankas HÖGST - avsiktligt. En konstaterad motsägelse får aldrig
 * gömmas bakom en svagare men "positiv" matchning mot en annan förening: att
 * annonsen bevisligen pekar fel är den viktigaste informationen vi har om den.
 */
export function selectPrimaryMatch(
  matches: readonly ListingBrfMatch[],
): ListingBrfMatch | null {
  if (matches.length === 0) return null;
  return [...matches].sort(
    (a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level],
  )[0];
}
