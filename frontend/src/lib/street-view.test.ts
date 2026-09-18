/**
 * BRF-116F §19 — Street View-logiken. Google mockas alltid; inget test gör ett
 * riktigt nätverksanrop (fetchJson injiceras).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  buildImageUrl,
  buildMetadataUrl,
  chooseBuildingImageSource,
  classifyAddressShape,
  formatStreetViewDate,
  lookupStreetView,
  readStreetViewConfig,
  redactKey,
  resolveStreetViewAddress,
  streetViewCaption,
  type JsonFetcher,
  type StreetViewConfig,
} from "./street-view.ts";

const ON: StreetViewConfig = { enabled: true, apiKey: "test-key", radiusMeters: 50, size: "640x400", baseUrl: "https://maps.googleapis.com" };
const physical = { correspondenceCareOf: null, correspondenceStreet: "HELGAS VÄG 15", correspondencePostalCode: "433 51", correspondencePostalCity: "ÖJERSJÖ" };
const okMeta = (over: Record<string, unknown> = {}): JsonFetcher => async () => ({ ok: true, status: 200, json: { status: "OK", pano_id: "PANO123", date: "2023-06", copyright: "© Google", location: { lat: 57.7, lng: 12.1 }, ...over } });
const neverCalled: JsonFetcher = async () => {
  throw new Error("Google skulle inte anropas");
};

describe("konfiguration (§22)", () => {
  it("är avstängd som standard och kräver exakt 'true'", () => {
    assert.equal(readStreetViewConfig({}).enabled, false);
    assert.equal(readStreetViewConfig({ NEXT_PUBLIC_GOOGLE_STREETVIEW_ENABLED: "1" }).enabled, false);
    assert.equal(readStreetViewConfig({ NEXT_PUBLIC_GOOGLE_STREETVIEW_ENABLED: "true" }).enabled, true);
  });
  it("faller tillbaka på säkra standardvärden för radie, storlek och värd", () => {
    const c = readStreetViewConfig({ NEXT_PUBLIC_GOOGLE_STREETVIEW_RADIUS_METERS: "9999", NEXT_PUBLIC_GOOGLE_STREETVIEW_SIZE: "hugex", NEXT_PUBLIC_GOOGLE_STREETVIEW_BASE_URL: "ftp://x" });
    assert.equal(c.radiusMeters, 50);
    assert.equal(c.size, "640x400");
    assert.equal(c.baseUrl, "https://maps.googleapis.com");
    assert.equal(readStreetViewConfig({ NEXT_PUBLIC_GOOGLE_STREETVIEW_API_KEY: "  " }).apiKey, null);
  });
});

describe("adressval (§5)", () => {
  it("godkänner en fysisk gatuadress och bygger sökfråga + etikett", () => {
    const r = resolveStreetViewAddress(physical);
    assert.equal(r.eligible, true);
    if (r.eligible) {
      assert.equal(r.address.query, "Helgas Väg 15, 433 51 Öjersjö, Sverige");
      assert.equal(r.address.label, "Helgas Väg 15, Öjersjö");
    }
  });
  it("stoppar box-/förvaltaradressen från Doktor Lindh-fallet", () => {
    const r = resolveStreetViewAddress({ correspondenceCareOf: null, correspondenceStreet: "NABO 18056, Box 843", correspondencePostalCode: "85123", correspondencePostalCity: "SUNDSVALL" });
    assert.deepEqual(r, { eligible: false, reason: "BOX_ADDRESS" });
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "Box 843" }), { eligible: false, reason: "BOX_ADDRESS" });
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "Postbox 12" }), { eligible: false, reason: "BOX_ADDRESS" });
    // En ensam förvaltarkod utan "Box" faller på husnummerregeln (fem siffror är inget husnummer).
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "NABO 18056" }), { eligible: false, reason: "NOT_A_STREET_ADDRESS" });
    // Kundnummer-/FE-adresser hos förvaltare är fakturaadresser, aldrig byggnader.
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "Kundnr 1036 FE 231" }), { eligible: false, reason: "MANAGER_ADDRESS" });
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "FE 231" }), { eligible: false, reason: "MANAGER_ADDRESS" });
    // En fysisk adress med lägenhets-/uppgångssvans godkänns men svansen skickas inte till Google.
    const withSuffix = resolveStreetViewAddress({ ...physical, correspondenceStreet: "STORGATAN 10  LGH 1001" });
    assert.equal(withSuffix.eligible, true);
    if (withSuffix.eligible) assert.equal(withSuffix.address.label, "Storgatan 10, Öjersjö");
  });
  it("stoppar c/o-adresser (fält eller inbäddat)", () => {
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceCareOf: "c/o Fastighetsförvaltning AB" }), { eligible: false, reason: "CARE_OF" });
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "c/o Nabo, Storgatan 1" }), { eligible: false, reason: "CARE_OF" });
  });
  it("stoppar saknad, ofullständig eller icke-gatuadress", () => {
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: null }), { eligible: false, reason: "NO_STREET" });
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondencePostalCode: null }), { eligible: false, reason: "INCOMPLETE" });
    assert.deepEqual(resolveStreetViewAddress({ ...physical, correspondenceStreet: "Storgatan" }), { eligible: false, reason: "NOT_A_STREET_ADDRESS" });
  });
});

describe("pilotformer (§2) - värdesformer, ingen BRF hårdkodad", () => {
  // Formerna motsvarar pilot-BRF:ernas registrerade adresser (Kerstins Gård, Doktor Lindh,
  // Dalen nr 26, Guldmyntet) men testet känner inga id:n, org.nr eller namn.
  const kerstinsShape = { correspondenceCareOf: null, correspondenceStreet: "HELGAS VÄG 15", correspondencePostalCode: "433 51", correspondencePostalCity: "ÖJERSJÖ" };
  const lindhShape = { correspondenceCareOf: null, correspondenceStreet: "NABO 18056, Box 843", correspondencePostalCode: "85123", correspondencePostalCity: "SUNDSVALL" };
  const dalenShape = { correspondenceCareOf: null, correspondenceStreet: null, correspondencePostalCode: null, correspondencePostalCity: null };
  const guldmyntetShape = { correspondenceCareOf: "c/o Riksbyggen", correspondenceStreet: "Box 31060", correspondencePostalCode: "40032", correspondencePostalCity: "GÖTEBORG" };
  it("klassificerar de fem formerna PHYSICAL / BOX / UNKNOWN / BOX / MANAGER", () => {
    assert.equal(classifyAddressShape(kerstinsShape), "PHYSICAL_ADDRESS");
    assert.equal(classifyAddressShape(lindhShape), "BOX_ADDRESS");
    assert.equal(classifyAddressShape(dalenShape), "UNKNOWN");
    assert.equal(classifyAddressShape(guldmyntetShape), "BOX_ADDRESS");
    assert.equal(classifyAddressShape({ ...kerstinsShape, correspondenceCareOf: "c/o Förvaltaren AB" }), "CARE_OF_ADDRESS");
    assert.equal(classifyAddressShape({ ...kerstinsShape, correspondenceStreet: "KUNDNR 453785 FE 231" }), "MANAGER_ADDRESS");
    assert.equal(classifyAddressShape({ ...kerstinsShape, correspondencePostalCode: null }), "POSTAL_ADDRESS");
  });
  it("endast PHYSICAL_ADDRESS får göra ett metadata-anrop; övriga ger noll anrop och fallback", async () => {
    let calls = 0;
    const counting: JsonFetcher = async (url) => {
      calls++;
      return okMeta()(url);
    };
    assert.equal((await lookupStreetView(ON, kerstinsShape, counting)).status, "OK");
    assert.equal(calls, 1, "Kerstins-formen: exakt ett metadata-anrop");
    for (const shape of [lindhShape, dalenShape, guldmyntetShape]) {
      const r = await lookupStreetView(ON, shape, counting);
      assert.equal(r.status, "ADDRESS_REJECTED");
      assert.equal(chooseBuildingImageSource(0, r), "NONE", "fallback: Byggnadsbild saknas");
    }
    assert.equal(calls, 1, "box/okänd/box gav inga ytterligare anrop");
  });
});

describe("metadata först (§4) och fallback (§12)", () => {
  it("gör inget anrop när funktionen är avstängd eller nyckel saknas", async () => {
    assert.deepEqual(await lookupStreetView({ ...ON, enabled: false }, physical, neverCalled), { status: "DISABLED" });
    assert.deepEqual(await lookupStreetView({ ...ON, apiKey: null }, physical, neverCalled), { status: "NO_KEY" });
  });
  it("gör inget anrop för en avvisad adress", async () => {
    const r = await lookupStreetView(ON, { ...physical, correspondenceStreet: "Box 1" }, neverCalled);
    assert.deepEqual(r, { status: "ADDRESS_REJECTED", reason: "BOX_ADDRESS" });
  });
  it("metadata OK ger bild-URL byggd på panoramat, datum, copyright och position", async () => {
    const calls: string[] = [];
    const r = await lookupStreetView(ON, physical, async (url) => {
      calls.push(url);
      return okMeta()(url);
    });
    assert.equal(calls.length, 1, "exakt ett metadata-anrop");
    assert.match(calls[0], /^https:\/\/maps\.googleapis\.com\/maps\/api\/streetview\/metadata\?/);
    assert.match(calls[0], /source=outdoor/);
    assert.match(calls[0], /radius=50/);
    assert.equal(r.status, "OK");
    if (r.status === "OK") {
      assert.equal(r.panoId, "PANO123");
      assert.equal(r.date, "2023-06");
      assert.equal(r.copyright, "© Google");
      assert.deepEqual(r.location, { lat: 57.7, lng: 12.1 });
      assert.equal(r.imageUrl, "https://maps.googleapis.com/maps/api/streetview?size=640x400&pano=PANO123&key=test-key");
      assert.equal(streetViewCaption(r), "Gatubild från juni 2023");
    }
  });
  it("ZERO_RESULTS/NOT_FOUND ger NO_PANORAMA, aldrig en bild-URL", async () => {
    const r = await lookupStreetView(ON, physical, okMeta({ status: "ZERO_RESULTS", pano_id: undefined }));
    assert.equal(r.status, "NO_PANORAMA");
    assert.ok(!("imageUrl" in r));
  });
  it("API-fel, nekad förfrågan och nätverksfel ger ERROR utan att kasta", async () => {
    assert.equal((await lookupStreetView(ON, physical, async () => ({ ok: false, status: 403, json: null }))).status, "ERROR");
    assert.equal((await lookupStreetView(ON, physical, okMeta({ status: "REQUEST_DENIED", pano_id: undefined }))).status, "ERROR");
    assert.equal((await lookupStreetView(ON, physical, async () => { throw new Error("nätverk"); })).status, "ERROR");
  });
  it("datum utan månad eller saknat datum ger kortare bildtext (§17)", async () => {
    assert.equal(formatStreetViewDate("2021"), "2021");
    assert.equal(formatStreetViewDate(null), null);
    const r = await lookupStreetView(ON, physical, okMeta({ date: undefined }));
    if (r.status === "OK") assert.equal(streetViewCaption(r), "Gatubild");
  });
});

describe("prioritet (§6) och nyckelhantering (§3)", () => {
  it("egen bild vinner alltid över Street View; utan panorama blir det tomläge", async () => {
    const ok = await lookupStreetView(ON, physical, okMeta());
    assert.equal(chooseBuildingImageSource(1, ok), "OWN");
    assert.equal(chooseBuildingImageSource(0, ok), "STREET_VIEW");
    assert.equal(chooseBuildingImageSource(0, { status: "NO_PANORAMA", address: { query: "", label: "" }, googleStatus: "ZERO_RESULTS" }), "NONE");
    assert.equal(chooseBuildingImageSource(0, null), "NONE");
  });
  it("redactKey tar bort nyckeln ur URL:er", () => {
    const url = buildMetadataUrl(ON, { query: "X", label: "X" });
    assert.ok(url.includes("key=test-key"));
    assert.ok(!redactKey(url).includes("test-key"));
    assert.ok(!redactKey(buildImageUrl(ON, "p")).includes("test-key"));
  });
});

describe("inga bulkanrop, inga hårdkodade BRF:er (§14, §15)", () => {
  const src = join(process.cwd(), "src");
  const read = (p: string) => readFileSync(join(src, p), "utf8");
  it("Street View importeras bara av byggnadsbildkortet (aldrig av list-/registervyer)", () => {
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && !/\.test\.ts$/.test(name) && /from "@\/lib\/street-view"|from "\.\/street-view/.test(readFileSync(p, "utf8"))) importers.push(p.replace(src, "").replace(/\\/g, "/"));
      }
    };
    walk(src);
    assert.deepEqual(importers.sort(), ["/components/BrfBuildingImageCard.tsx", "/lib/street-view.ts"].filter((f) => importers.includes(f)).sort());
    assert.ok(importers.includes("/components/BrfBuildingImageCard.tsx"));
    assert.ok(!importers.some((f) => f.startsWith("/app/brfs/")), "ingen listvy får importera Street View");
  });
  it("modulen innehåller inga organisationsnummer, BRF-id:n eller adresser", () => {
    const t = read("lib/street-view.ts");
    assert.ok(!/\b\d{6}-?\d{4}\b/.test(t), "org.nr i källkod");
    assert.ok(!/\bcm[a-z0-9]{20,}\b/.test(t), "BRF-id i källkod");
    assert.ok(!/Växthusgatan|Helgas|Doktor Lindh|Dalen/i.test(t), "adress/BRF-namn i källkod");
  });
});
