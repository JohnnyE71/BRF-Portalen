import * as path from 'node:path';

/**
 * pdfjs-dist v6 är rent ESM (ingen CommonJS-build längre). Backend körs som
 * CommonJS (Prisma 7-begränsning, se ARCHITECTURE.md), så vi laddar biblioteket
 * via dynamisk import() - det fungerar problemfritt från CJS i Node.
 *
 * Vi undviker medvetet att bero på pdfjs-dist:s fulla (och versionskänsliga)
 * TypeScript-typer och beskriver istället bara den lilla delmängd av API:t
 * vi faktiskt använder.
 */
interface PdfJsTextItem {
  str?: string;
}
interface PdfJsTextContent {
  items: PdfJsTextItem[];
}
interface PdfJsPageProxy {
  getTextContent(): Promise<PdfJsTextContent>;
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

// pdfjs-dist validerar detta som en "URL" (kräver avslutande "/") - normalisera
// bort Windows backslashes så det fungerar plattformsoberoende.
const STANDARD_FONT_DATA_URL =
  path
    .join(
      path.dirname(require.resolve('pdfjs-dist/package.json')),
      'standard_fonts',
    )
    .split(path.sep)
    .join('/') + '/';

let cachedPdfjsLib: PdfJsLib | null = null;

async function loadPdfjs(): Promise<PdfJsLib> {
  if (!cachedPdfjsLib) {
    // Går via `unknown` istället för en direkt cast på import()-uttrycket,
    // eftersom `eslint --fix` (no-unnecessary-type-assertion) annars tar
    // bort en enstegscast här och gör bygget trasigt.
    const mod: unknown = await import('pdfjs-dist/legacy/build/pdf.mjs');
    cachedPdfjsLib = mod as PdfJsLib;
  }
  return cachedPdfjsLib;
}

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export interface PdfExtractionResult {
  pageCount: number;
  pages: ExtractedPage[];
  /** false om ingen sida innehöll extraherbar text (typiskt en skannad/bildbaserad PDF). */
  hasExtractableText: boolean;
}

function normalizeWhitespace(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * BRF-031 DEL 7/8: rotorsaken till att flera dokument fick status
 * `EXTRACTION_FAILED` trots att extraktionen i själva verket lyckats fullt
 * ut och gav läsbar text för samtliga sidor: en trasig/skadad inbäddad
 * font (pdfjs varnar "TT: undefined function") kan få pdfjs att avkoda
 * enstaka tecken som NUL-byte (U+0000) mitt i annars normal text. Postgres
 * `text`-kolumner kan aldrig lagra NUL-byte (`22021: invalid byte
 * sequence`) - `documentText.upsert()` kastade då på just den sidan, resten
 * av sidorna hade redan skrivits (därför fanns läsbar text kvar), och det
 * riktiga felet svaldes tyst av det yttre catch-blocket i
 * `TextExtractionService`. NUL-byte är aldrig meningsfullt textinnehåll -
 * att ta bort den (inte hela sidan) är den korrekta, minimala fixen.
 * `split`/`join` istället för en regex-literal med kontrolltecken, för att
 * undvika att lägga ett bokstavligt NUL-byte i själva källkodsfilen.
 */
export function stripNulBytes(raw: string): string {
  return raw.split(String.fromCharCode(0)).join('');
}

/** Extraherar text sida för sida ur en PDF-buffert. Rör aldrig originalfilen - läser bara in den i minnet. */
export async function extractPdfText(
  data: Buffer,
): Promise<PdfExtractionResult> {
  const pdfjsLib = await loadPdfjs();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(data),
    useWorkerFetch: false,
    isEvalSupported: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  });

  const pdf = await loadingTask.promise;
  try {
    const pages: ExtractedPage[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = normalizeWhitespace(
        stripNulBytes(content.items.map((item) => item.str ?? '').join(' ')),
      );
      pages.push({ pageNumber, text });
    }
    const hasExtractableText = pages.some((p) => p.text.length > 0);
    return { pageCount: pdf.numPages, pages, hasExtractableText };
  } finally {
    await pdf.cleanup();
  }
}
