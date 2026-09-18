import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { selectStreetViewAddressInput } from "./street-view-input.ts";

const postal = { correspondenceCareOf: null, correspondenceStreet: "HELGAS VÄG 15", correspondencePostalCode: "433 51", correspondencePostalCity: "ÖJERSJÖ" };
const verified = { status: "VERIFIED" as const, primary: { normalized: { streetName: "Växthusgatan", houseNumber: "20", houseNumberSuffix: "B", postalCode: "43160", postalCity: "Mölndal" } } };

describe("BRF-117A Street View-adapter (§22)", () => {
  it("VERIFIED fysisk adress prioriteras före postadressen", () => {
    assert.deepEqual(selectStreetViewAddressInput(verified, postal), { correspondenceCareOf: null, correspondenceStreet: "Växthusgatan 20 B", correspondencePostalCode: "43160", correspondencePostalCity: "Mölndal" });
  });
  it("CANDIDATE, CONFLICT, UNRESOLVED och NOT_APPLICABLE ändrar ingenting - BRF-116F-beteendet består", () => {
    for (const status of ["CANDIDATE", "CONFLICT", "UNRESOLVED", "NOT_APPLICABLE"] as const) {
      assert.equal(selectStreetViewAddressInput({ ...verified, status }, postal), postal, status);
    }
    assert.equal(selectStreetViewAddressInput(null, postal), postal);
  });
  it("utan postadress och utan verifierad fysisk adress blir det inget anrop (null)", () => {
    assert.equal(selectStreetViewAddressInput({ status: "CANDIDATE", primary: null }, null), null);
  });
});
