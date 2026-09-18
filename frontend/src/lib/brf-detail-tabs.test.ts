import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  resolveInitialTab,
  formatTabLabel,
  isBrfDetailTabId,
  DEFAULT_BRF_DETAIL_TAB,
  BRF_DETAIL_TABS,
} from "./brf-detail-tabs.ts";

describe("BRF-142: brf-detail-tabs", () => {
  test("resolveInitialTab: giltig ?tab= vinner alltid", () => {
    assert.equal(resolveInitialTab("board", "#sektion-kontakt"), "board");
  });

  test("resolveInitialTab: ogiltig ?tab= faller tillbaka till legacy-hash", () => {
    assert.equal(resolveInitialTab("nagot-som-inte-finns", "#sektion-webbkalla"), "sources");
  });

  test("resolveInitialTab: ingen tab, inget hash -> default (Översikt)", () => {
    assert.equal(resolveInitialTab(null, null), DEFAULT_BRF_DETAIL_TAB);
  });

  test("resolveInitialTab: ogiltigt hash faller säkert tillbaka till default", () => {
    assert.equal(resolveInitialTab(null, "#nagon-gammal-anchor-som-inte-finns"), DEFAULT_BRF_DETAIL_TAB);
  });

  test("resolveInitialTab: samtliga legacy-hash-id:n mappar till en giltig flik (regression mot BrfSectionNav/STEP_ANCHOR_IDS)", () => {
    for (const t of BRF_DETAIL_TABS) {
      assert.equal(resolveInitialTab(null, `#${t.legacyHashId}`), t.id);
    }
  });

  test("resolveInitialTab: hash utan # fungerar också", () => {
    assert.equal(resolveInitialTab(null, "sektion-historik"), "history");
  });

  test("formatTabLabel: count > 0 visas som (N)", () => {
    assert.equal(formatTabLabel("Styrelse", 5), "Styrelse (5)");
  });

  test("formatTabLabel: count = 0 visas INTE", () => {
    assert.equal(formatTabLabel("Styrelse", 0), "Styrelse");
  });

  test("formatTabLabel: count = null (ej laddat) visas INTE - undviker falsk '(0)' under laddning", () => {
    assert.equal(formatTabLabel("Styrelse", null), "Styrelse");
    assert.equal(formatTabLabel("Styrelse", undefined), "Styrelse");
  });

  test("isBrfDetailTabId: type guard fungerar korrekt", () => {
    assert.equal(isBrfDetailTabId("overview"), true);
    assert.equal(isBrfDetailTabId("nagot-ogiltigt"), false);
    assert.equal(isBrfDetailTabId(null), false);
  });

  test("BRF_DETAIL_TABS: Översikt är alltid först och är default-fliken", () => {
    assert.equal(BRF_DETAIL_TABS[0].id, "overview");
    assert.equal(BRF_DETAIL_TABS[0].id, DEFAULT_BRF_DETAIL_TAB);
  });
});
