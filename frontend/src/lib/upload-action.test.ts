import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { BLOCKED_NOTE, filePickerStrategy, lockedUploadContext, resolveInboxActionLayout } from "./upload-action.ts";

const blocked = { fetchStatus: "BLOCKED_BY_ROBOTS" as const, serverFetchAllowed: false, browsableUrl: "https://broker.example/fil/pdf/x", browsableSourcePageUrl: "https://broker.example/annons" };

describe("blockerat årsredovisningsfynd: portalen sköter hela hämtningsflödet", () => {
  it("med känt original: 'Hämta och importera' är primär, kombinerar nedladdning, Öppna original finns kvar, Källsida sekundär", () => {
    const l = resolveInboxActionLayout(blocked);
    assert.equal(l.primary, "UPLOAD");
    assert.equal(l.upload, "PRIMARY");
    assert.equal(l.uploadLabel, "Hämta och importera");
    assert.equal(l.combinesDownload, true);
    assert.equal(l.showOpenOriginal, true);
    assert.equal(l.showSourcePageSecondary, true);
    assert.equal(l.showCheckFetch, false);
    assert.equal(l.blockedNote, BLOCKED_NOTE);
    assert.ok(!BLOCKED_NOTE.includes("robots.txt"), "teknisk orsak hör hemma i teknisk information, inte i huvudtexten");
  });
  it("utan känt original: etiketten faller tillbaka till 'Ladda upp PDF' och kombinerar ingen nedladdning", () => {
    const l = resolveInboxActionLayout({ ...blocked, browsableUrl: null });
    assert.equal(l.uploadLabel, "Ladda upp PDF");
    assert.equal(l.combinesDownload, false);
    assert.equal(l.showOpenOriginal, false);
  });
  it("källa som tillåter hämtning: Hämta och verifiera primär, uppladdning sekundär (fortfarande 'Hämta och importera' när URL finns)", () => {
    const l = resolveInboxActionLayout({ ...blocked, fetchStatus: "ALLOWED", serverFetchAllowed: true });
    assert.equal(l.primary, "FETCH");
    assert.equal(l.upload, "SECONDARY");
    assert.equal(l.uploadLabel, "Hämta och importera");
    assert.equal(l.blockedNote, null);
  });
  it("okänd status med URL: Kontrollera hämtning visas, uppladdning fortfarande primär", () => {
    const l = resolveInboxActionLayout({ ...blocked, fetchStatus: "UNKNOWN" });
    assert.equal(l.showCheckFetch, true);
    assert.equal(l.primary, "UPLOAD");
  });
});

describe("filväljare: Firefox-fallback och Chromium", () => {
  it("utan showOpenFilePicker (Firefox/Safari) används den dolda inputen synkront", () => {
    assert.equal(filePickerStrategy(false), "INPUT_SYNC");
  });
  it("med showOpenFilePicker (Chromium) används den nativa väljaren", () => {
    assert.equal(filePickerStrategy(true), "NATIVE_ASYNC");
  });
});

describe("uppladdningskontext låses till exakt det klickade fyndet", () => {
  it("rätt brfId, org.nr, ANNUAL_REPORT, räkenskapsår och kandidat-id", () => {
    const ctx = lockedUploadContext({ taskKey: "brf-1:ANNUAL_REPORT:2025", brf: { id: "brf-1", organisationNumber: "7696211437" }, fiscalYear: 2025 }, { candidateId: "cand-2025", suggestedFiscalYear: 2025 });
    assert.deepEqual(ctx, { brfId: "brf-1", organisationNumber: "7696211437", documentType: "ANNUAL_REPORT", fiscalYear: 2025, candidateId: "cand-2025", taskKey: "brf-1:ANNUAL_REPORT:2025" });
  });
  it("target-scoping: kontexten kommer från uppgiftens BRF, aldrig från en annan förening", () => {
    const ctx = lockedUploadContext({ taskKey: "t", brf: { id: "brf-target", organisationNumber: null }, fiscalYear: 2024 }, { candidateId: "c", suggestedFiscalYear: null });
    assert.equal(ctx.brfId, "brf-target");
    assert.equal(ctx.fiscalYear, 2024);
  });
});

describe("källkodsskanning: en enda uppladdningsrenderare, inget kombinerat aktiveringsanrop", () => {
  const src = join(process.cwd(), "src");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(n) && !/\.test\.ts$/.test(n)) files.push(p);
    }
  };
  walk(src);
  const inboxActionsPath = join(src, "components", "InboxObservationActions.tsx");
  const inboxActionsSrc = readFileSync(inboxActionsPath, "utf8");

  it("'Ladda upp PDF på BRF-sidan' renderas inte längre som uppladdningsåtgärd", () => {
    const hits = files.filter((f) => readFileSync(f, "utf8").includes("Ladda upp PDF på BRF-sidan") && !f.endsWith("development-history.ts"));
    assert.deepEqual(hits, []);
  });
  it("den literala knappetiketten finns bara i upload-action.ts (den enda källan till sanning) - inget annat komponent-/sidfil renderar en egen hårdkodad etikett", () => {
    const literalHits = files
      .filter((f) => f !== inboxActionsPath && !f.endsWith("upload-action.ts"))
      .filter((f) => /"Hämta och importera"/.test(readFileSync(f, "utf8")))
      .map((f) => f.replace(src, "").replace(/\\/g, "/"));
    assert.deepEqual(literalHits, []);
    assert.match(inboxActionsSrc, /\{phase === "uploading" \? "Laddar upp…" : phase === "verifying" \? "Verifierar…" : layout\.uploadLabel\}/);
  });
  it("window.open() och showOpenFilePicker()/den dolda inputen anropas ALDRIG i samma klickhanterare - startDownloadAndLockContext öppnar bara originalet, aldrig filväljaren", () => {
    const i = inboxActionsSrc.indexOf("const startDownloadAndLockContext = () => {");
    assert.ok(i > 0, "startDownloadAndLockContext saknas");
    const body = inboxActionsSrc.slice(i, inboxActionsSrc.indexOf("\n    };", i));
    assert.match(body, /window\.open\(/);
    assert.ok(!/openFilePicker|onPick|showOpenFilePicker|fileRef/.test(body), "primärklicket får aldrig också öppna filväljaren - empiriskt: det failar i Chromium");
  });
  it("'Välj den hämtade filen' är en egen, separat knapp som anropar onPick/openFilePicker - en fräsch användargest", () => {
    assert.ok(
      inboxActionsSrc.includes('data-testid="inbox-pick-downloaded-file" onClick={() => void onPick()}'),
      "knappen som öppnar filväljaren i ett eget, senare klick saknas eller är omkopplad",
    );
  });
  it("Firefox-fallbacken (openFilePicker) klickar inputen synkront, utan await före click()", () => {
    const i = inboxActionsSrc.indexOf("const openFilePicker = () => {");
    assert.ok(i > 0, "openFilePicker saknas");
    const body = inboxActionsSrc.slice(i, inboxActionsSrc.indexOf("\n  };", i));
    assert.match(body, /INPUT_SYNC[\s\S]*fileRef\.current\?\.click\(\)/);
    assert.ok(!/await/.test(body), "ingen await i den synkrona vägen");
  });
  it("en avbruten filväljare kan aldrig skapa ett Document: commit anropas bara ur onCommit med previewId", () => {
    const commits = [...inboxActionsSrc.matchAll(/commitInboxImport\(/g)].length;
    assert.equal(commits, 1);
    assert.match(inboxActionsSrc, /const onCommit = async \(\) => \{[\s\S]*?commitInboxImport\(/);
  });
});
