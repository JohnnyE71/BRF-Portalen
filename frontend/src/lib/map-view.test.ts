import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deriveMapView, selectPrimaryBuilding, summarizeAddressList, summarizePropertyDesignations } from "./map-view.ts";
import type { PhysicalIdentity } from "./api.ts";

function identity(overrides: Partial<PhysicalIdentity>): PhysicalIdentity {
  return {
    brfId: "brf-dalen",
    status: "UNRESOLVED",
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: { addressSource: "Lantmäteriet Belägenhetsadress Direkt v4.2", propertySource: null, buildingSource: null, resolvedAt: "2026-09-08T00:00:00.000Z" },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe("deriveMapView: kartan använder ENDAST VERIFIED physicalAddress, aldrig en postadress i stället", () => {
  it("VERIFIED med koordinat på primaryAddress ⇒ MAP med den koordinaten", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Växthusgatan 20 B, 431 60 Mölndal", postalCode: "43160", city: "Mölndal", latitude: 57.66, longitude: 12.02, objectId: "addr-1" , isPrimary: true },
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.deepEqual(v.markerPosition, { lat: 57.66, lng: 12.02 });
  });

  it("VERIFIED utan adresskoordinat men med en byggnadscentroid ⇒ MAP med byggnadens centroid", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1" , isPrimary: true },
        buildings: [{ objectId: "b-1", propertyObjectId: "r-1", centroid: { lat: 57.7, lng: 12.0 }, geometry: null, isMainBuilding: null, constructionYear: null }],
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.deepEqual(v.markerPosition, { lat: 57.7, lng: 12.0 });
  });

  it("VERIFIED utan koordinat men med fastighetsgeometri ⇒ ändå MAP (kartan kan visa polygonen utan markör)", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1" , isPrimary: true },
        properties: [{ objectId: "r-1", designation: "Dalen 26", municipality: "Mölndal", geometry: { type: "Polygon", coordinates: [[[0, 0]]] }, arealSqm: null, centroid: null, addresses: [] }],
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.equal(v.markerPosition, null);
  });

  it("CANDIDATE (inte externt verifierad) ⇒ EMPTY, aldrig MAP - en postadresskandidat får aldrig visas som en verifierad fysisk plats", () => {
    const v = deriveMapView(identity({ status: "CANDIDATE", primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: null , isPrimary: true } }));
    assert.equal(v.kind, "EMPTY");
    assert.equal(v.headline, "Fysisk plats behöver verifieras");
    assert.match(v.reasonNote, /inte.*verifierad/);
  });

  it("CONFLICT ⇒ EMPTY med en egen rubrik och ett tydligt konfliktmeddelande (BRF-119 STEG 2)", () => {
    const v = deriveMapView(identity({ status: "CONFLICT" }));
    assert.equal(v.kind, "EMPTY");
    assert.equal(v.headline, "Fysisk plats behöver granskas");
    assert.match(v.reasonNote, /motstridiga/);
  });

  it("UNRESOLVED ⇒ EMPTY med en egen rubrik och ett neutralt väntar-meddelande (BRF-119 STEG 2)", () => {
    const v = deriveMapView(identity({ status: "UNRESOLVED" }));
    assert.equal(v.kind, "EMPTY");
    assert.equal(v.headline, "Fysisk plats ännu inte verifierad");
    assert.match(v.reasonNote, /fysiska fastighet/);
  });

  it("identity === null (fetch misslyckades) ⇒ EMPTY, samma statustexter som UNRESOLVED (ingen separat, förvirrande felruta)", () => {
    const v = deriveMapView(null);
    assert.equal(v.kind, "EMPTY");
    assert.equal(v.headline, "Fysisk plats ännu inte verifierad");
  });

  it("identity === undefined (hämtar fortfarande) ⇒ EMPTY med en laddningsrubrik, ingen reasonNote", () => {
    const v = deriveMapView(undefined);
    assert.equal(v.kind, "EMPTY");
    assert.match(v.headline, /Hämtar/);
  });

  it("VERIFIED med geodata ⇒ MAP med tomma rubrik-/textfält (de används inte i MAP-läget)", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Växthusgatan 20 B", postalCode: "43160", city: "Mölndal", latitude: 57.66, longitude: 12.02, objectId: "addr-1" , isPrimary: true },
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.equal(v.headline, "");
    assert.equal(v.reasonNote, "");
  });

  it("VERIFIED men helt utan geodata (varken koordinat, byggnad eller fastighetsgeometri) ⇒ EMPTY", () => {
    const v = deriveMapView(identity({ status: "VERIFIED", primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1" , isPrimary: true } }));
    assert.equal(v.kind, "EMPTY");
  });

  it("BRF-117C DEL 9/14: CONFLICT med (felaktigt) ifylld properties/buildings ⇒ ändå EMPTY - fel status får aldrig visa en karta bara för att data råkar finnas", () => {
    const v = deriveMapView(
      identity({
        status: "CONFLICT",
        properties: [{ objectId: "r-1", designation: "X", municipality: null, geometry: { type: "Polygon", coordinates: [[[0, 0]]] }, arealSqm: null, centroid: null, addresses: [] }],
        buildings: [{ objectId: "b-1", propertyObjectId: "r-1", centroid: { lat: 57.7, lng: 12.0 }, geometry: null, isMainBuilding: null, constructionYear: null }],
      }),
    );
    assert.equal(v.kind, "EMPTY");
    assert.equal(v.markerPosition, null);
  });

  it("BRF-117C DEL 6: flera byggnader, endast en senare i listan har en centroid ⇒ den hittas ändå (väljer inte blint den första)", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1" , isPrimary: true },
        buildings: [
          { objectId: "b-1", propertyObjectId: "r-1", centroid: null, geometry: null, isMainBuilding: null, constructionYear: null },
          { objectId: "b-2", propertyObjectId: "r-1", centroid: null, geometry: null, isMainBuilding: null, constructionYear: null },
          { objectId: "b-3", propertyObjectId: "r-1", centroid: { lat: 57.696, lng: 11.941 }, geometry: null, isMainBuilding: null, constructionYear: null },
        ],
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.deepEqual(v.markerPosition, { lat: 57.696, lng: 11.941 });
  });

  it("BRF-117C DEL 7/8: flera fastigheter räcker ensamt för MAP (ingen markör krävs, geometrierna kan ändå ritas)", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1" , isPrimary: true },
        properties: [
          { objectId: "r-1", designation: "A", municipality: "Mölndal", geometry: null, arealSqm: null, centroid: null, addresses: [] },
          { objectId: "r-2", designation: "B", municipality: "Mölndal", geometry: { type: "Polygon", coordinates: [[[0, 0]]] }, arealSqm: null, centroid: null, addresses: [] },
        ],
      }),
    );
    assert.equal(v.kind, "MAP");
  });

  it("BRF-120B STEG 9: Dalen nr 26 - två belägenhetsadresser (20 A + 20 B) med koordinat ⇒ BÅDA syns i addressMarkers, primär flaggad", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Växthusgatan 20B", postalCode: "43160", city: "Mölndal", latitude: 57.6587, longitude: 12.0105, objectId: "addr-b", isPrimary: true },
        addresses: [
          { street: "Växthusgatan 20B", postalCode: "43160", city: "Mölndal", latitude: 57.6587, longitude: 12.0105, objectId: "addr-b", isPrimary: true },
          { street: "Växthusgatan 20A", postalCode: "43160", city: "Mölndal", latitude: 57.6587, longitude: 12.0107, objectId: "addr-a", isPrimary: false },
        ],
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.equal(v.addressMarkers.length, 2);
    assert.equal(v.addressMarkers.filter((m) => m.isPrimary).length, 1);
    assert.deepEqual(
      v.addressMarkers.map((m) => m.label).sort(),
      ["Växthusgatan 20A", "Växthusgatan 20B"],
    );
  });

  it("BRF-120B STEG 9: en adress utan koordinat filtreras bort ur addressMarkers, men den andra syns ändå", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Med koordinat", postalCode: null, city: null, latitude: 57.7, longitude: 12.0, objectId: "addr-1", isPrimary: true },
        addresses: [
          { street: "Med koordinat", postalCode: null, city: null, latitude: 57.7, longitude: 12.0, objectId: "addr-1", isPrimary: true },
          { street: "Utan koordinat", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-2", isPrimary: false },
        ],
      }),
    );
    assert.equal(v.addressMarkers.length, 1);
    assert.equal(v.addressMarkers[0].label, "Med koordinat");
  });

  it("EMPTY-utfall (CONFLICT/CANDIDATE/UNRESOLVED) ⇒ addressMarkers alltid tom, även om identity råkar bära adresser", () => {
    const v = deriveMapView(
      identity({
        status: "CONFLICT",
        addresses: [{ street: "X", postalCode: null, city: null, latitude: 57.7, longitude: 12.0, objectId: "addr-1", isPrimary: true }],
      }),
    );
    assert.equal(v.kind, "EMPTY");
    assert.deepEqual(v.addressMarkers, []);
  });

  it("en fastighet med endast EN adress ⇒ addressMarkers har exakt en post (ingen multi-adress-regression)", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Enda gatan 1", postalCode: "12345", city: "Göteborg", latitude: 57.7, longitude: 12.0, objectId: "addr-1", isPrimary: true },
        addresses: [{ street: "Enda gatan 1", postalCode: "12345", city: "Göteborg", latitude: 57.7, longitude: 12.0, objectId: "addr-1", isPrimary: true }],
      }),
    );
    assert.equal(v.addressMarkers.length, 1);
    assert.equal(v.addressMarkers[0].isPrimary, true);
  });
});

describe("BRF-130 STEG 4: koordinatprioritet är byggnad > adress > fastighetscentroid, med känd coordinateSource", () => {
  it("byggnad OCH adress finns ⇒ byggnadens centroid vinner (ny prioritetsordning), coordinateSource='BUILDING'", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Adressgatan 1", postalCode: null, city: null, latitude: 57.1, longitude: 12.1, objectId: "addr-1", isPrimary: true },
        buildings: [{ objectId: "b-1", propertyObjectId: "r-1", centroid: { lat: 57.9, lng: 12.9 }, geometry: null, isMainBuilding: null, constructionYear: null }],
      }),
    );
    assert.equal(v.kind, "MAP");
    assert.deepEqual(v.markerPosition, { lat: 57.9, lng: 12.9 });
    assert.equal(v.coordinateSource, "BUILDING");
  });

  it("ingen byggnadscentroid, adress finns ⇒ adressens koordinat används, coordinateSource='ADDRESS'", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Adressgatan 1", postalCode: null, city: null, latitude: 57.1, longitude: 12.1, objectId: "addr-1", isPrimary: true },
      }),
    );
    assert.equal(v.coordinateSource, "ADDRESS");
    assert.deepEqual(v.markerPosition, { lat: 57.1, lng: 12.1 });
  });

  it("varken byggnad eller adress har koordinat, men fastigheten har en centroid ⇒ prioritet 3, coordinateSource='PROPERTY'", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1", isPrimary: true },
        properties: [{ objectId: "r-1", designation: "X", municipality: null, geometry: null, arealSqm: null, centroid: { lat: 57.5, lng: 12.5 }, addresses: [] }],
      }),
    );
    assert.equal(v.coordinateSource, "PROPERTY");
    assert.deepEqual(v.markerPosition, { lat: 57.5, lng: 12.5 });
  });

  it("flera byggnader med VAR SIN centroid, ingen entydig huvudbyggnad ⇒ byggnad är tvetydig, adressen används i stället", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Adressgatan 1", postalCode: null, city: null, latitude: 57.1, longitude: 12.1, objectId: "addr-1", isPrimary: true },
        buildings: [
          { objectId: "b-1", propertyObjectId: "r-1", centroid: { lat: 57.9, lng: 12.9 }, geometry: null, isMainBuilding: null, constructionYear: null },
          { objectId: "b-2", propertyObjectId: "r-1", centroid: { lat: 57.8, lng: 12.8 }, geometry: null, isMainBuilding: null, constructionYear: null },
        ],
      }),
    );
    assert.equal(v.coordinateSource, "ADDRESS");
    assert.deepEqual(v.markerPosition, { lat: 57.1, lng: 12.1 });
  });

  it("flera byggnader med var sin centroid, men EN är entydigt huvudbyggnad (Lantmäteriets huvudbyggnad-fält) ⇒ dess centroid används trots adress", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "Adressgatan 1", postalCode: null, city: null, latitude: 57.1, longitude: 12.1, objectId: "addr-1", isPrimary: true },
        buildings: [
          { objectId: "b-1", propertyObjectId: "r-1", centroid: { lat: 57.9, lng: 12.9 }, geometry: null, isMainBuilding: true, constructionYear: null },
          { objectId: "b-2", propertyObjectId: "r-1", centroid: { lat: 57.8, lng: 12.8 }, geometry: null, isMainBuilding: false, constructionYear: null },
        ],
      }),
    );
    assert.equal(v.coordinateSource, "BUILDING");
    assert.deepEqual(v.markerPosition, { lat: 57.9, lng: 12.9 });
  });

  it("flera byggnader utan koordinat överhuvudtaget, ingen adress, ingen fastighetscentroid ⇒ EMPTY, coordinateSource null", () => {
    const v = deriveMapView(
      identity({
        status: "VERIFIED",
        primaryAddress: { street: "X", postalCode: null, city: null, latitude: null, longitude: null, objectId: "addr-1", isPrimary: true },
        buildings: [
          { objectId: "b-1", propertyObjectId: "r-1", centroid: null, geometry: null, isMainBuilding: null, constructionYear: null },
        ],
      }),
    );
    assert.equal(v.kind, "EMPTY");
    assert.equal(v.coordinateSource, null);
  });
});

describe("BRF-130 STEG 3: selectPrimaryBuilding() - gissar aldrig, kräver Lantmäteriets EGET huvudbyggnad-fält", () => {
  it("exakt en byggnad med isMainBuilding=true ⇒ den byggnaden", () => {
    const buildings = [
      { id: "a", isMainBuilding: false },
      { id: "b", isMainBuilding: true },
      { id: "c", isMainBuilding: null },
    ];
    assert.deepEqual(selectPrimaryBuilding(buildings), { id: "b", isMainBuilding: true });
  });

  it("noll byggnader med isMainBuilding=true ⇒ null (gissar aldrig på 'första byggnaden')", () => {
    const buildings = [
      { id: "a", isMainBuilding: false },
      { id: "b", isMainBuilding: null },
    ];
    assert.equal(selectPrimaryBuilding(buildings), null);
  });

  it("två eller fler byggnader med isMainBuilding=true (oväntad Lantmäteriet-data) ⇒ null, väljer aldrig en av dem godtyckligt", () => {
    const buildings = [
      { id: "a", isMainBuilding: true },
      { id: "b", isMainBuilding: true },
    ];
    assert.equal(selectPrimaryBuilding(buildings), null);
  });

  it("tom lista ⇒ null", () => {
    assert.equal(selectPrimaryBuilding([]), null);
  });

  it("BRF-130 STEG 8 (bekräftat mot LIVE Lantmäteriet-data, Dalen nr 26): EXAKT EN byggnad totalt är alltid otvetydig, ÄVEN om Lantmäteriet anger isMainBuilding=false för den", () => {
    const buildings = [{ id: "only", isMainBuilding: false }];
    assert.deepEqual(selectPrimaryBuilding(buildings), { id: "only", isMainBuilding: false });
  });

  it("EXAKT EN byggnad med isMainBuilding=null (helt okänt) ⇒ ändå otvetydig, samma princip", () => {
    const buildings = [{ id: "only", isMainBuilding: null }];
    assert.deepEqual(selectPrimaryBuilding(buildings), { id: "only", isMainBuilding: null });
  });
});

describe("summarizeAddressList (BRF-121 STEG 5): få adresser listas, många räknas - annars blir Smedensbergs 152 adresser en oanvändbar textrad", () => {
  it("0 adresser ⇒ tom sträng", () => {
    assert.equal(summarizeAddressList([]), "");
  });

  it("1-3 adresser ⇒ kommaseparerad lista (Dalen nr 26: 20 A + 20 B)", () => {
    assert.equal(summarizeAddressList([{ street: "Växthusgatan 20B" }, { street: "Växthusgatan 20A" }]), "Växthusgatan 20B, Växthusgatan 20A");
  });

  it("exakt 3 adresser ⇒ fortfarande listade, inte räknade", () => {
    assert.equal(summarizeAddressList([{ street: "A" }, { street: "B" }, { street: "C" }]), "A, B, C");
  });

  it("fler än 3 adresser (Smedensberg-skalan) ⇒ endast antalet, aldrig en hopjoinad textrad", () => {
    const many = Array.from({ length: 152 }, (_, i) => ({ street: `Gata ${i}` }));
    assert.equal(summarizeAddressList(many), "152 adresser");
  });
});

describe("summarizePropertyDesignations (BRF-121 STEG 5/7): anta ALDRIG att properties[0] är den enda fastigheten", () => {
  it("0 fastigheter ⇒ count 0, tom label", () => {
    assert.deepEqual(summarizePropertyDesignations([]), { count: 0, label: "" });
  });

  it("1 fastighet ⇒ dess egen beteckning", () => {
    assert.deepEqual(summarizePropertyDesignations([{ designation: "Dalen 26" }]), { count: 1, label: "Dalen 26" });
  });

  it("1 fastighet utan känd beteckning ⇒ count 1, tom label (aldrig 'null' eller 'undefined' i texten)", () => {
    assert.deepEqual(summarizePropertyDesignations([{ designation: null }]), { count: 1, label: "" });
  });

  it("flera fastigheter (2-3) med OLIKA beteckningar ⇒ samtliga listas, ingen 'välj första'-förkortning", () => {
    const v = summarizePropertyDesignations([{ designation: "Dalen 26" }, { designation: "Dalen 27" }]);
    assert.equal(v.count, 2);
    assert.equal(v.label, "Dalen 26, Dalen 27");
  });

  it("flera fastigheter med SAMMA beteckning ⇒ dedupliceras till en post i label, men count speglar det verkliga fastighetsantalet", () => {
    const v = summarizePropertyDesignations([{ designation: "Dalen 26" }, { designation: "Dalen 26" }]);
    assert.equal(v.count, 2);
    assert.equal(v.label, "Dalen 26");
  });

  it("fler än 3 fastigheter ⇒ endast antalet i label, count speglar samtliga (inkl. de utan känd beteckning)", () => {
    const v = summarizePropertyDesignations([{ designation: "A" }, { designation: "B" }, { designation: "C" }, { designation: null }]);
    assert.equal(v.count, 4);
    assert.equal(v.label, "4 fastigheter");
  });
});
