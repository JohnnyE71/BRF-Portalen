/**
 * BRF-145 — ren klassificering av VARFÖR två PHYSICAL_ADDRESS-formade
 * källadresser (BRF_RECORD vs BOLAGSVERKET) skiljer sig, byggd på BRF-144s
 * empiriska taxonomi (84 verkliga fall). Renodlad produktionskod av det som
 * i BRF-144 var en engångs-analys - ingen ny regel, bara samma, redan
 * verifierade kategorisering gjord om till en testbar funktion.
 *
 * Denna klassificering avgör ALDRIG om något är en konflikt (det gör
 * `resolvePhysicalAddress()`/`areSamePhysicalStreetAddress()` - se
 * `physical-address-resolver.ts`) - den beskriver bara, i efterhand, VILKEN
 * typ av skillnad som orsakade en redan fastställd CONFLICT, för läsbar
 * visning i granskningskön.
 */
import { NormalizedStreetAddress } from '../address-shape';

export type AddressSourceConflictCategory =
  'SAME_STREET_DIFFERENT_NUMBER' | 'DIFFERENT_STREET' | 'OTHER';

export function classifyAddressSourceConflict(
  a: NormalizedStreetAddress,
  b: NormalizedStreetAddress,
): AddressSourceConflictCategory {
  if (a.streetName.toLowerCase() !== b.streetName.toLowerCase()) {
    return 'DIFFERENT_STREET';
  }
  if (
    a.houseNumber !== b.houseNumber ||
    a.houseNumberSuffix !== b.houseNumberSuffix
  ) {
    return 'SAME_STREET_DIFFERENT_NUMBER';
  }
  return 'OTHER';
}

/** Läsbar svensk beskrivning - visas i granskningskön (STEG 21). */
export function describeAddressSourceConflict(
  a: NormalizedStreetAddress,
  b: NormalizedStreetAddress,
): string {
  const category = classifyAddressSourceConflict(a, b);
  switch (category) {
    case 'DIFFERENT_STREET':
      return `Olika gatunamn: "${a.streetName}" (BRF-post) mot "${b.streetName}" (Bolagsverket).`;
    case 'SAME_STREET_DIFFERENT_NUMBER':
      return `Samma gata ("${a.streetName}"), olika husnummer/suffix: "${a.houseNumber}${a.houseNumberSuffix ?? ''}" (BRF-post) mot "${b.houseNumber}${b.houseNumberSuffix ?? ''}" (Bolagsverket).`;
    default:
      return `Källorna anger olika fysiska adresser (${a.display} / ${b.display}).`;
  }
}
