/**
 * BRF-116F §9 (EEA): bild och karta på BRF-sidans toppgrid.
 *
 * När en Google Street View-bild faktiskt visas får kartan aldrig vara synlig
 * samtidigt - då är "Byggnadsbild" och "Karta" två flikar där exakt en visas.
 * När ingen Google-bild visas (egen bild, tomläge, flagga OFF) gäller den
 * ursprungliga layouten där bild och karta står bredvid varandra.
 *
 * Ren funktion så att den ömsesidiga uteslutningen kan testas utan React.
 */
export type VisualTab = "image" | "map";

export interface VisualPanelState {
  layout: "street-view" | "default";
  /** Bildkortet (egen bild, Street View eller tomläge) syns. */
  imageVisible: boolean;
  /** Kartan inne i flikpanelen syns. */
  mapTabVisible: boolean;
  /** Kartkolumnen bredvid bildkortet syns (endast default-layout). */
  mapColumnVisible: boolean;
  tabsVisible: boolean;
}

export function resolveVisualPanels(streetViewActive: boolean, tab: VisualTab): VisualPanelState {
  if (!streetViewActive) {
    return { layout: "default", imageVisible: true, mapTabVisible: false, mapColumnVisible: true, tabsVisible: false };
  }
  return {
    layout: "street-view",
    imageVisible: tab === "image",
    mapTabVisible: tab === "map",
    mapColumnVisible: false,
    tabsVisible: true,
  };
}
