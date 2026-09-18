import * as path from 'node:path';

/**
 * BRF-140 - extraherar INBÄDDADE rasterbilder ur en PDF (till skillnad från
 * `pdf-rasterizer.ts`, som rastrerar HELA sidor för OCR). Återanvänder
 * MEDVETET samma minimala, handskrivna pdfjs-dist-typyta och samma
 * STANDARD_FONT_DATA_URL/WASM_URL-konstruktion som `pdf-rasterizer.ts`
 * (BRF-021B2/BRF-064) - `loadPdfjs()` exporteras inte därifrån, så en egen,
 * identisk kopia av cachningen görs här (ingen delad modul fanns att
 * importera utan att omstrukturera en redan fungerande, oberoende fil).
 *
 * Tekniken (bekräftad empiriskt mot en riktig produktions-PDF under BRF-140):
 * `page.getOperatorList()` ger en lista operationer inklusive
 * `OPS.paintImageXObject`/`paintImageXObjectRepeat`, vars argument pekar på
 * ett objektnamn som löses via `page.objs.get(name, callback)` (CALLBACK-
 * stil - INTE ett returvärde, bilden är sällan klar synkront). Resultatet är
 * redan avkodad rå pixeldata (`kind` 1/2/3 = GRAYSCALE_1BPP/RGB_24BPP/
 * RGBA_32BPP) - ingen JPEG/JBIG2/OpenJPEG-avkodning krävs här (det är redan
 * gjort av pdfjs internt).
 */

interface PdfJsViewport {
  width: number;
  height: number;
}
interface PdfJsImageObject {
  width: number;
  height: number;
  kind: number;
  data?: Uint8ClampedArray;
}
interface PdfJsObjs {
  get(name: string, callback: (obj: PdfJsImageObject | null) => void): void;
}
interface PdfJsOperatorList {
  fnArray: number[];
  argsArray: unknown[][];
}
interface PdfJsPageProxy {
  getViewport(params: { scale: number }): PdfJsViewport;
  getOperatorList(): Promise<PdfJsOperatorList>;
  objs: PdfJsObjs;
  commonObjs: PdfJsObjs;
}
interface PdfJsDocumentProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageProxy>;
  cleanup(): Promise<void>;
}
interface PdfJsLoadingTask {
  promise: Promise<PdfJsDocumentProxy>;
}
interface PdfJsOps {
  paintImageXObject: number;
  paintImageXObjectRepeat: number;
}
interface PdfJsLib {
  getDocument(params: Record<string, unknown>): PdfJsLoadingTask;
  OPS: PdfJsOps;
}

const STANDARD_FONT_DATA_URL =
  path
    .join(
      path.dirname(require.resolve('pdfjs-dist/package.json')),
      'standard_fonts',
    )
    .split(path.sep)
    .join('/') + '/';

const WASM_URL =
  path
    .join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'wasm')
    .split(path.sep)
    .join('/') + '/';

let cachedPdfjsLib: PdfJsLib | null = null;

async function loadPdfjs(): Promise<PdfJsLib> {
  if (!cachedPdfjsLib) {
    const mod: unknown = await import('pdfjs-dist/legacy/build/pdf.mjs');
    cachedPdfjsLib = mod as PdfJsLib;
  }
  return cachedPdfjsLib;
}

/** Ett objekt som aldrig löser ut (trasig referens) får inte hänga hela extraktionen. */
const RESOLVE_TIMEOUT_MS = 5000;

async function resolveImageObject(
  objs: PdfJsObjs,
  name: string,
): Promise<PdfJsImageObject | null> {
  return Promise.race([
    new Promise<PdfJsImageObject | null>((resolve) => {
      try {
        objs.get(name, (obj) => resolve(obj));
      } catch {
        resolve(null);
      }
    }),
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), RESOLVE_TIMEOUT_MS),
    ),
  ]);
}

export interface ExtractedPdfImage {
  pageNumber: number;
  width: number;
  height: number;
  /** pdfjs ImageKind: 1=GRAYSCALE_1BPP, 2=RGB_24BPP, 3=RGBA_32BPP. */
  kind: number;
  /** Rå pixeldata, samma bytelayout pdfjs gav (1/3/4 bytes/pixel beroende på kind). */
  rgbData: Buffer;
}

export interface ExtractEmbeddedImagesResult {
  /**
   * BRF-140 (fynd under pilotkörning): den FAKTISKA sidräkningen enligt PDF:en
   * själv (`pdf.numPages`) - INTE `Document.pageCount` (kan vara `null` för
   * ett dokument som aldrig OCR-körts, t.ex. ett helt skannat dokument utan
   * textlager). Anroparen ska rapportera DENNA siffra i telemetri, aldrig den
   * potentiellt föråldrade/saknade DB-kolumnen.
   */
  pageCount: number;
  images: ExtractedPdfImage[];
}

export async function extractEmbeddedImages(
  pdfBuffer: Buffer,
): Promise<ExtractEmbeddedImagesResult> {
  const pdfjsLib = await loadPdfjs();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBuffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    wasmUrl: WASM_URL,
  });
  const pdf = await loadingTask.promise;
  const results: ExtractedPdfImage[] = [];

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const opList = await page.getOperatorList();
      const imageObjectNames: string[] = [];
      for (let i = 0; i < opList.fnArray.length; i++) {
        const fn = opList.fnArray[i];
        if (
          fn === pdfjsLib.OPS.paintImageXObject ||
          fn === pdfjsLib.OPS.paintImageXObjectRepeat
        ) {
          const name = opList.argsArray[i]?.[0];
          if (typeof name === 'string') imageObjectNames.push(name);
        }
      }
      for (const name of imageObjectNames) {
        const obj = await resolveImageObject(page.objs, name);
        if (!obj || !obj.data || obj.width <= 0 || obj.height <= 0) continue;
        results.push({
          pageNumber,
          width: obj.width,
          height: obj.height,
          kind: obj.kind,
          rgbData: Buffer.from(
            obj.data.buffer,
            obj.data.byteOffset,
            obj.data.byteLength,
          ),
        });
      }
    }
  } finally {
    await pdf.cleanup();
  }

  return { pageCount: pdf.numPages, images: results };
}
