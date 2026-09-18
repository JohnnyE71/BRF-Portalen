/**
 * BRF-132 STEG 1 — canonical klassificering av VILKEN av de två, ömsesidigt
 * inkompatibla vägarna en `PhysicalIdentity` verifierades via (se
 * CLAUDE.md `## Fysisk identitet`, "Två skilda, ömsesidigt inkompatibla
 * verifieringsvägar", ursprungligen upptäckt i BRF-131 STEG 8).
 *
 * Detta ÄR den kanoniska funktionen sprintuppdraget efterfrågar
 * (`getPhysicalIdentityVerificationMode()`). BRF-131s `isAddressBasedVerification()`
 * (`reverification/physical-identity-reverification.ts`) delegerar nu hit -
 * ingen ändrad semantik, bara en delad, generaliserad implementation.
 *
 * Gissar ALDRIG: en identitet vars `addressSource` inte exakt matchar en av
 * de två kända, verifierade källsträngarna (t.ex. "(ingen kontroll gjord
 * ännu)" för en aldrig kontrollerad BRF, eller en framtida, ännu okänd
 * tredje källa) klassificeras `UNKNOWN` - aldrig auto-körd av någon runner.
 */
import { PhysicalIdentity } from './physical-identity-types';

export const ADDRESS_BASED_SOURCE =
  'Lantmäteriet Belägenhetsadress Direkt v4.2';
export const REGISTER_UNIT_BASED_SOURCE =
  'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)';

export type PhysicalIdentityVerificationMode =
  'ADDRESS_BASED' | 'REGISTER_UNIT_BASED' | 'UNKNOWN';

export function getPhysicalIdentityVerificationMode(
  identity: PhysicalIdentity,
): PhysicalIdentityVerificationMode {
  if (identity.provenance.addressSource === ADDRESS_BASED_SOURCE) {
    return 'ADDRESS_BASED';
  }
  if (identity.provenance.addressSource === REGISTER_UNIT_BASED_SOURCE) {
    return 'REGISTER_UNIT_BASED';
  }
  return 'UNKNOWN';
}
