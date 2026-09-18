import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { resolveVisualPanels } from "./visual-panels.ts";

describe("EEA: Street View och karta aldrig samtidigt (§9)", () => {
  it("default-layout utan Google-bild: bild och kartkolumn bredvid varandra, inga flikar", () => {
    const s = resolveVisualPanels(false, "image");
    assert.deepEqual(s, { layout: "default", imageVisible: true, mapTabVisible: false, mapColumnVisible: true, tabsVisible: false });
    assert.equal(resolveVisualPanels(false, "map").mapTabVisible, false, "utan Street View finns ingen kartflik att öppna");
  });
  it("med Google-bild: flikar, standard = Byggnadsbild, kartan aldrig synlig samtidigt", () => {
    const img = resolveVisualPanels(true, "image");
    assert.equal(img.layout, "street-view");
    assert.equal(img.tabsVisible, true);
    assert.equal(img.imageVisible, true);
    assert.equal(img.mapTabVisible, false);
    assert.equal(img.mapColumnVisible, false);
    const map = resolveVisualPanels(true, "map");
    assert.equal(map.imageVisible, false);
    assert.equal(map.mapTabVisible, true);
    assert.equal(map.mapColumnVisible, false);
  });
  it("invarianten håller för alla kombinationer: när Street View är aktiv är aldrig bild och någon karta synliga samtidigt", () => {
    for (const tab of ["image", "map"] as const) {
      const s = resolveVisualPanels(true, tab);
      assert.equal(s.imageVisible && (s.mapTabVisible || s.mapColumnVisible), false, `tab=${tab}`);
      assert.equal(s.imageVisible || s.mapTabVisible, true, "något visas alltid");
    }
  });
});
