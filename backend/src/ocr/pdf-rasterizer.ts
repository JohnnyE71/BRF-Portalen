import * as path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';

/**
 * BRF-021B2: rastrerar varje sida i en PDF till en PNG-buffert - det
 * OCR-motorn (tesseract.js) faktiskt kan läsa (den läser bilder, inte
 * PDF-strukturen). Återanvänder MEDVETET samma minimala, handskrivna
 * pdfjs-dist-typyta som `pdf-text-extractor.ts` (BRF-003) - ingen andra
 * PDF-parser införs. Allt sker i minnet (Buffer→Buffer) - ingen temporär
 * fil skrivs till disk, se filkommentaren i ocr.service.ts DEL 11.
 */
interface PdfJsViewport {
  width: number;
  height: number;
}
interface PdfJsRenderTask {
  promise: Promise<void>;
}
interface PdfJsPageProxy {
  getViewport(params: { scale: number }): PdfJsViewport;
  render(params: {
    canvasContext: unknown;
    viewport: PdfJsViewport;
  }): PdfJsRenderTask;
}
interface PdfJsDocumentProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageProxy>;
  cleanup(): Promise<void>;
}
interface PdfJsLoadingTask {
  promise: Promise<PdfJsDocumentProxy>;
}
interface PdfJsLib {
  getDocument(params: Record<string, unknown>): PdfJsLoadingTask;
}

const STANDARD_FONT_DATA_URL =
  path
    .join(
      path.dirname(require.resolve('pdfjs-dist/package.json')),
      'standard_fonts',
    )
    .split(path.sep)
    .join('/') + '/';

// BRF-064: krävs av pdfjs-dist >=5 för att WASM-baserad JBIG2/OpenJPEG-
// avkodning ska fungera i Node.js (useWorkerFetch: false-vägen läser via
// vanlig fs, se pdfjs-dist/legacy/build/pdf.mjs NodeBinaryDataFactory).
// UTAN detta defaultar wasmUrl till null internt i pdfjs-dist, vilket ger
// den bokstavliga (icke-null-kontrollerade) strängkonkateneringen
// "null" + "jbig2_nowasm_fallback.js" = "nulljbig2_nowasm_fallback.js" -
// exakt den trasiga modulsökvägen som observerades i BRF-064:s
// stresstest-terminal ("Cannot find package 'nulljbig2_nowasm_fallback.js'").
// Filerna (jbig2.wasm/openjpeg.wasm/jbig2_nowasm_fallback.js) finns redan
// installerade under pdfjs-dist/wasm/ - de hittades bara aldrig eftersom
// sökvägen aldrig skickades in. Samma sökvägsmönster (Windows \ -> /) som
// STANDARD_FONT_DATA_URL ovan, av samma skäl.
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

/**
 * Skala för rastrering - en avvägning mellan OCR-noggrannhet (högre = fler
 * pixlar per bokstav) och minne/tid. 2.0 (~144 DPI för en normalstor
 * PDF-sida) är ett etablerat, rimligt default för Tesseract-baserad OCR.
 */
const RASTER_SCALE = 2.0;

export interface RasterizedPage {
  pageNumber: number;
  png: Buffer;
}

export interface OpenPdfForRasterization {
  /** Sidantalet - känt direkt vid inläsning (billigt, PDF:ens egen katalog), INNAN någon sida faktiskt rastreras. */
  totalPages: number;
  /** Rastrerar EN sida i taget - se rasterizePdfPages() nedan för rotorsaksresonemanget. */
  pages: AsyncGenerator<RasterizedPage, void, void>;
}

/**
 * BRF-062 DEL 6/7/9: rastrerar EN sida i taget som en async generator,
 * istället för att samla HELA dokumentets sidor i en array innan
 * funktionen ens returnerar. Rotorsak (empiriskt bekräftad, se
 * ARCHITECTURE.md "BRF-062 - TEXT_EXTRACTION-minnesdiagnostik"): den
 * tidigare implementationen höll SAMTLIGA rastrerade PNG-buffertar (en
 * per sida) i minnet SAMTIDIGT innan OCR:en ens började - för ett
 * 34-sidigt dokument observerades RSS-toppar på 800MB-2GB just av detta
 * skäl. Med en generator kan anroparen (OcrService.runOcr()) OCR:a och
 * SLÄPPA varje sidas PNG-buffert innan nästa sida ens rastreras, vilket
 * håller det STÖRSTA samtidiga minnesavtrycket till en enda sida i
 * taget oavsett dokumentets totala sidantal.
 *
 * `totalPages` exponeras SEPARAT (känt direkt via `pdf.numPages` - PDF:ens
 * egen sidkatalog, ingen rendering krävs) så att anropare som behöver ett
 * genuint "sida X av TOTALT Y"-progressvärde (t.ex. WorkQueueExecutorService)
 * kan få det UTAN att behöva rendera alla sidor i förväg.
 */
export async function openPdfForRasterization(
  data: Buffer,
): Promise<OpenPdfForRasterization> {
  const pdfjsLib = await loadPdfjs();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(data),
    useWorkerFetch: false,
    isEvalSupported: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    wasmUrl: WASM_URL,
  });
  const pdf = await loadingTask.promise;

  async function* generatePages(): AsyncGenerator<RasterizedPage, void, void> {
    try {
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: RASTER_SCALE });
        const canvas = createCanvas(
          Math.ceil(viewport.width),
          Math.ceil(viewport.height),
        );
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;
        yield { pageNumber, png: canvas.toBuffer('image/png') };
      }
    } finally {
      await pdf.cleanup();
    }
  }

  return { totalPages: pdf.numPages, pages: generatePages() };
}
