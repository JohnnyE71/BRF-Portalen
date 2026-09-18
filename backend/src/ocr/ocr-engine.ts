import * as fs from 'node:fs';
import * as path from 'node:path';
import { createWorker } from 'tesseract.js';

/**
 * BRF-021B2 DEL 3: tesseract.js (WASM-portering av Tesseract) - vald efter
 * en kartläggning av realistiska lokala alternativ (se sprintrapporten för
 * fullständig motivering). Avgörande skäl:
 *  - Kör HELT i Node-processen (WASM) - inget externt CLI-program att
 *    exekvera säkert (DEL 11 blir därmed inte tillämpligt - ingen
 *    process-spawn, ingen shell, inga temporära filer).
 *  - Fullt lokal bearbetning av själva dokumentinnehållet - PNG-bufferten
 *    skickas ALDRIG över nätverket.
 *  - Etablerat, öppen källkod, deterministisk motor (Tesseract), inte en
 *    betald molntjänst eller en extern AI/LLM-OCR.
 *  - Svenskt språkstöd via standard Tesseract-traineddata ("swe").
 *
 * Språkfilen (`swe.traineddata`, en generisk, allmänt tillgänglig
 * Tesseract-språkmodell - INTE BRF-dokumentinnehåll) hämtas EN GÅNG från
 * tesseract.js egen CDN och cachas sedan lokalt i `OCR_LANG_CACHE_DIR`
 * (gitignorad, utanför källkodsträdet) - efterföljande körningar läser
 * från cachen utan nätverksanrop.
 */
const OCR_LANG_CACHE_DIR = path.resolve(__dirname, '../../.ocr-lang-cache');

/** Per-sida-timeout - en trasig/extremt komplex sida ska inte kunna hänga hela körningen. */
export const OCR_PAGE_TIMEOUT_MS = 60_000;

export interface OcrPageResult {
  text: string;
  confidence: number;
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} (${ms}ms) överskreds.`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * En OCR-motorinstans för EN körning (flera sidor) - en enda
 * tesseract.js-worker återanvänds mellan sidorna (skapa/ladda språkmodellen
 * är den dyra delen, själva igenkänningen per sida är snabb).
 */
export class OcrEngine {
  private worker: Awaited<ReturnType<typeof createWorker>> | null = null;

  static readonly engineLabel = 'tesseract.js 7 (swe)';

  async init(): Promise<void> {
    // tesseract.js skriver cachefilen med ett rått fs.writeFile - skapar
    // ALDRIG katalogen åt sig själv (och sväljer tyst felet om den
    // saknas), så cachen aldrig fylls på och EN NEDLADDNING körs vid varje
    // process trots `cachePath`. Säkerställ katalogen finns FÖRE init.
    await fs.promises.mkdir(OCR_LANG_CACHE_DIR, { recursive: true });
    this.worker = await createWorker('swe', 1, {
      cachePath: OCR_LANG_CACHE_DIR,
    });
  }

  async recognizePage(png: Buffer): Promise<OcrPageResult> {
    if (!this.worker) {
      throw new Error('OcrEngine.init() måste anropas innan recognizePage().');
    }
    const { data } = await withTimeout(
      this.worker.recognize(png),
      OCR_PAGE_TIMEOUT_MS,
      'OCR-igenkänning av sida',
    );
    return { text: data.text.trim(), confidence: data.confidence };
  }

  async terminate(): Promise<void> {
    // `finally`-städning (DEL 11) - workern (och dess WASM-minne) ska
    // ALLTID frigöras, oavsett om körningen lyckades eller kastade.
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }
  }
}
