/**
 * BRF-117A §22 — adapter mellan fysisk adressupplösning och Street View.
 *
 * Prioritet:
 *   1. en VERIFIED fysisk adress (Lantmäteriet) - används som Street View-input
 *   2. annars BRF-116F:s befintliga, säkra postadresskandidat (värdesform
 *      PHYSICAL_ADDRESS valideras i street-view.ts som förut)
 *   3. annars inget anrop (null)
 *
 * En CANDIDATE/CONFLICT/UNRESOLVED fysisk adress ändrar INGENTING - den är
 * inte säkrare än postadressen den härleddes ur. Modulen är medvetet skild
 * från `street-view.ts` (som bara får importeras av BrfBuildingImageCard).
 */
export interface StreetViewPostalInput {
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
}

export interface PhysicalAddressForStreetView {
  status: "UNRESOLVED" | "CANDIDATE" | "VERIFIED" | "CONFLICT" | "NOT_APPLICABLE";
  primary: { normalized: { streetName: string; houseNumber: string; houseNumberSuffix: string | null; postalCode: string; postalCity: string } | null } | null;
}

export function selectStreetViewAddressInput(physical: PhysicalAddressForStreetView | null, postal: StreetViewPostalInput | null): StreetViewPostalInput | null {
  if (physical && physical.status === "VERIFIED" && physical.primary?.normalized) {
    const n = physical.primary.normalized;
    return {
      correspondenceCareOf: null,
      correspondenceStreet: `${n.streetName} ${n.houseNumber}${n.houseNumberSuffix ? ` ${n.houseNumberSuffix}` : ""}`,
      correspondencePostalCode: n.postalCode,
      correspondencePostalCity: n.postalCity,
    };
  }
  return postal;
}
