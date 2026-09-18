import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeIdentityDiffLines } from "./physical-identity-review-diff.ts";
import type { PhysicalIdentity } from "./api.ts";
import {
  PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS,
  PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS,
  PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS,
  PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS,
} from "./physical-identity-review-labels.ts";

function identity(overrides: Partial<PhysicalIdentity> = {}): PhysicalIdentity {
  return {
    brfId: "brf-1",
    status: "VERIFIED",
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: { addressSource: "Lantmäteriet Belägenhetsadress Direkt v4.2", propertySource: null, buildingSource: null, resolvedAt: "2026-09-13T00:00:00.000Z" },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe("BRF-133: computeIdentityDiffLines() — visar ENDAST det som faktiskt ändrats", () => {
  it("inga skillnader ⇒ en läsbar 'ingen skillnad'-rad, aldrig en tom lista", () => {
    const a = identity();
    const b = identity();
    const lines = computeIdentityDiffLines(a, b);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /ingen skillnad/i);
  });

  it("ändrat antal byggnader syns som Nuvarande → Föreslaget", () => {
    const current = identity({ buildings: [] });
    const proposed = identity({
      buildings: [
        { objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: null, constructionYear: null },
        { objectId: "b2", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: null, constructionYear: null },
      ],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l.includes("Byggnader: 0 → 2")));
  });

  it("BRF-139 STEG 11: en NY byggnad beskrivs med sina EGNA attribut, inte bara som en räknad förändring", () => {
    const current = identity({ buildings: [] });
    const proposed = identity({
      buildings: [
        { objectId: "b1-abcdefgh", propertyObjectId: "p1", geometry: null, centroid: { lat: 57.7, lng: 11.9 }, isMainBuilding: true, constructionYear: 1965 },
      ],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l.includes("Byggnader: 0 → 1")));
    const detailLine = lines.find((l) => l.startsWith("Ny byggnad i förslaget"));
    assert.ok(detailLine, "förväntade en detaljerad rad om den nya byggnaden");
    assert.match(detailLine!, /huvudbyggnad ja/);
    assert.match(detailLine!, /byggår 1965/);
    assert.match(detailLine!, /57\.70000, 11\.90000/);
  });

  it("BRF-139 STEG 11: en byggnad som FÖRSVINNER ur förslaget beskrivs explicit", () => {
    const current = identity({
      buildings: [{ objectId: "b1-abcdefgh", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: false, constructionYear: 1980 }],
    });
    const proposed = identity({ buildings: [] });
    const lines = computeIdentityDiffLines(current, proposed);
    const detailLine = lines.find((l) => l.startsWith("Byggnad saknas i förslaget"));
    assert.ok(detailLine, "förväntade en detaljerad rad om den försvunna byggnaden");
    assert.match(detailLine!, /byggår 1980/);
  });

  it("BRF-139 STEG 11: en NY fastighet beskrivs med sin beteckning", () => {
    const current = identity({ properties: [] });
    const proposed = identity({
      properties: [{ objectId: "p1", designation: "Mölndal Dalén 26", municipality: "Mölndal", geometry: null, centroid: null, arealSqm: null, addresses: [] }],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l === "Ny fastighet i förslaget: Mölndal Dalén 26"));
  });

  it("ändrat antal fastigheter syns", () => {
    const current = identity({
      properties: [{ objectId: "p1", designation: "X 1:1", municipality: null, geometry: null, centroid: null, arealSqm: null, addresses: [] }],
    });
    const proposed = identity({
      properties: [
        { objectId: "p1", designation: "X 1:1", municipality: null, geometry: null, centroid: null, arealSqm: null, addresses: [] },
        { objectId: "p2", designation: "X 1:2", municipality: null, geometry: null, centroid: null, arealSqm: null, addresses: [] },
      ],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l.includes("Fastigheter: 1 → 2")));
  });

  it("en ändrad huvudbyggnad-status för SAMMA byggnads-ID syns", () => {
    const current = identity({
      buildings: [{ objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: null, constructionYear: null }],
    });
    const proposed = identity({
      buildings: [{ objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: true, constructionYear: null }],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l.includes("huvudbyggnad") && l.includes("okänt → ja")));
  });

  it("ett ändrat byggår för samma byggnad syns", () => {
    const current = identity({
      buildings: [{ objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: true, constructionYear: 1990 }],
    });
    const proposed = identity({
      buildings: [{ objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: null, isMainBuilding: true, constructionYear: 1995 }],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l.includes("byggår 1990 → 1995")));
  });

  it("en ändrad status syns", () => {
    const current = identity({ status: "VERIFIED" });
    const proposed = identity({ status: "CONFLICT" });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.ok(lines.some((l) => l.includes("Status: VERIFIED → CONFLICT")));
  });

  it("en OFÖRÄNDRAD byggnad (samma id, samma attribut) bidrar INGET till diffen", () => {
    const current = identity({
      buildings: [{ objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: { lat: 1, lng: 1 }, isMainBuilding: true, constructionYear: 1990 }],
    });
    const proposed = identity({
      buildings: [{ objectId: "b1", propertyObjectId: "p1", geometry: null, centroid: { lat: 1, lng: 1 }, isMainBuilding: true, constructionYear: 1990 }],
    });
    const lines = computeIdentityDiffLines(current, proposed);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /ingen skillnad/i);
  });
});

describe("BRF-133: etikettkartor — svenska, aldrig rå enum-läckage (STEG 9/19)", () => {
  it("PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS täcker båda värdena med svensk text", () => {
    assert.equal(PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS.STRUCTURAL_CHANGE, "Strukturell förändring");
    assert.equal(PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS.IDENTITY_CONFLICT, "Identitetskonflikt");
  });

  it("PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS täcker båda vägarna med svensk text", () => {
    assert.equal(PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS.ADDRESS_BASED, "Adressbaserad");
    assert.equal(PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS.REGISTER_UNIT_BASED, "Registerenhetsbaserad");
  });

  it("PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS täcker samtliga fem statusar med svensk text, ingen rå enum", () => {
    const labels = Object.values(PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS);
    assert.equal(labels.length, 5);
    for (const label of labels) {
      assert.notEqual(label, label.toUpperCase()); // ingen rå SCREAMING_SNAKE_CASE-enum läcker igenom.
    }
  });

  it("PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS täcker samtliga tre beslut med svensk text", () => {
    assert.equal(Object.keys(PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS).length, 3);
    assert.equal(PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS.APPROVE_PROPOSED, "Godkänn föreslagen identitet");
    assert.equal(PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS.KEEP_CURRENT, "Behåll nuvarande identitet");
    assert.equal(PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS.DEFER, "Avvakta");
  });
});
