/**
 * BRF-020C DEL 2: rena, testbara hjälpfunktioner för SCB PxWebApi v2:s
 * json-stat2-svarsformat. Läser ALLTID dimensionsordning/kategoriindex ur
 * själva svarets metadata (`dimension.<id>.category.index`) istället för
 * att anta en fast array-ordning - ett tabellsvar med en annan
 * dimensionsordning (eller en framtida SCB-ändring) ska aldrig tyst läsa
 * fel värde. Inget nätverk här.
 */

export interface JsonStat2Category {
  /** kod -> position (0-baserad) inom just den dimensionen. */
  index: Record<string, number>;
  /** kod -> läsbar etikett. */
  label: Record<string, string>;
}

export interface JsonStat2Dimension {
  label: string;
  category: JsonStat2Category;
}

export interface JsonStat2Dataset {
  version: string;
  class: string;
  label: string;
  source?: string;
  updated?: string;
  note?: string[];
  /** Dimensionernas ID i EXAKT samma ordning som `size`. */
  id: string[];
  /** Antal kategorier per dimension, samma ordning som `id`. */
  size: number[];
  dimension: Record<string, JsonStat2Dimension>;
  value: Array<number | null>;
}

/**
 * Bygger stride (steglängd i den platta `value`-arrayen) per dimension,
 * enligt json-stat2:s standardadressering (rad-major/C-order - SISTA
 * dimensionen i `id` varierar snabbast). Verifierat mot verkliga SCB-svar
 * i BRF-020B/C (t.ex. TAB824: Region varierar långsammast, Upplåtelseform
 * snabbast).
 */
function computeStrides(size: number[]): number[] {
  const strides = new Array<number>(size.length);
  let stride = 1;
  for (let i = size.length - 1; i >= 0; i--) {
    strides[i] = stride;
    stride *= size[i];
  }
  return strides;
}

/**
 * Slår upp ETT värde i datasetet via en explicit kod PER dimension (t.ex.
 * `{ Region: "1480", Upplatelseform: "2", ContentsCode: "BO0104AH", Tid: "2025" }`).
 * Kastar om en dimension saknas i selektorn eller om en given kod inte
 * finns i den dimensionen - hellre ett tydligt fel än att tyst läsa fel
 * cell.
 */
export function readJsonStat2Value(
  dataset: JsonStat2Dataset,
  selector: Record<string, string>,
): number | null {
  const strides = computeStrides(dataset.size);
  let flatIndex = 0;
  for (let i = 0; i < dataset.id.length; i++) {
    const dimId = dataset.id[i];
    const code = selector[dimId];
    if (code === undefined) {
      throw new Error(
        `readJsonStat2Value: saknar kod för dimensionen "${dimId}" i selektorn.`,
      );
    }
    const dim = dataset.dimension[dimId];
    const position = dim?.category.index[code];
    if (position === undefined) {
      throw new Error(
        `readJsonStat2Value: koden "${code}" finns inte i dimensionen "${dimId}".`,
      );
    }
    flatIndex += position * strides[i];
  }
  return dataset.value[flatIndex] ?? null;
}

/**
 * Summerar värdet över SAMTLIGA kategorier i en given dimension (t.ex.
 * `Hustyp`), med övriga dimensioner fixerade via `fixedSelector`.
 *
 * BRF-020C DEL 2 (kontraktsdetalj, live-verifierad): PxWebApi v2 aggregerar
 * automatiskt EN dimension server-side om den utelämnas helt ur anropet -
 * MEN bara så länge INGEN annan dimension i samma anrop använder `*`
 * (wildcard). Så fort en wildcard förekommer måste ALLA dimensioner anges
 * explicit, och server-side-aggregeringen uteblir. Denna funktion låter
 * klienten då göra samma summering själv, lokalt, utan gissning.
 * Ignorerar `null`-celler (uppgift saknas) istället för att låta dem
 * förvandla hela summan till `null`.
 */
export function sumJsonStat2OverDimension(
  dataset: JsonStat2Dataset,
  sumDimension: string,
  fixedSelector: Record<string, string>,
): number {
  const dim = dataset.dimension[sumDimension];
  if (!dim) {
    throw new Error(
      `sumJsonStat2OverDimension: dimensionen "${sumDimension}" finns inte i datasetet.`,
    );
  }
  let sum = 0;
  for (const code of Object.keys(dim.category.index)) {
    const value = readJsonStat2Value(dataset, {
      ...fixedSelector,
      [sumDimension]: code,
    });
    if (value !== null) sum += value;
  }
  return sum;
}

/**
 * Itererar ALLA kombinationer av en given dimensions kategorier (t.ex.
 * samtliga år i `Tid`) och returnerar `{ code, label, value }` för var och
 * en, med övriga dimensioner fixerade via `fixedSelector`. Används för att
 * importera en hel tidsserie utan att hårdkoda vilka årtal som finns.
 */
export function readJsonStat2Series(
  dataset: JsonStat2Dataset,
  seriesDimension: string,
  fixedSelector: Record<string, string>,
): Array<{ code: string; label: string; value: number | null }> {
  const dim = dataset.dimension[seriesDimension];
  if (!dim) {
    throw new Error(
      `readJsonStat2Series: dimensionen "${seriesDimension}" finns inte i datasetet.`,
    );
  }
  const codes = Object.entries(dim.category.index).sort((a, b) => a[1] - b[1]);
  return codes.map(([code]) => ({
    code,
    label: dim.category.label[code] ?? code,
    value: readJsonStat2Value(dataset, {
      ...fixedSelector,
      [seriesDimension]: code,
    }),
  }));
}
