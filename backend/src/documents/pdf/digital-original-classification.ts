/**
 * BRF-090 SPÅR B DEL B2-B4: ren, testbar klassificerare för om ett
 * årsredovisnings-`Document` sannolikt är ett DIGITALT ORIGINAL, ett
 * SKANNAT dokument, ett BLANDAT dokument, eller OKÄNT.
 *
 * DEL B4 (KRITISK KVALITETSREGEL): "DIGITAL_ORIGINAL" får ALDRIG betyda
 * bara "DocumentText innehåller text" - texten kan komma från OCR. Denna
 * klassificerare använder därför INTE textinnehåll alls som signal - den
 * använder UTESLUTANDE `DocumentText.extractionMethod` (redan lagrad,
 * PER SIDA, satt av den RIKTIGA extraktionspipelinen vid faktisk
 * bearbetningstid - se `text-extraction.service.ts`/`ocr.service.ts`):
 *   PDF_TEXT_LAYER = en nativ, extraherbar textlagerkälla utan OCR.
 *   OCR            = sidan saknade en användbar textlager - OCR krävdes.
 *   MANUAL         = manuellt inmatad text (t.ex. BRF-021B2-fallback) -
 *                    säger INGENTING om det ORIGINALA dokumentets natur.
 * Detta ÄR redan den etablerade "native vs OCR"-distinktionen denna sprint
 * efterfrågar - ingen ny, egen heuristik för samma sak uppfinns.
 *
 * PDF-metadata (Producer/Creator, DEL B2) hanteras MEDVETET separat (se
 * `PdfMetadataSignal` nedan) - REPORTERAS som beskrivande tilläggsinfo,
 * PÅVERKAR ALDRIG klassificeringen. Skälet: en tillförlitlig
 * mönstermatchning mot skanner-/redigeringsprogramvarunamn skulle vara en
 * gissning (STOPPREGEL: "Gissa aldrig provenance") - `extractionMethod`
 * är däremot ett redan verifierat, deterministiskt faktum.
 */

export type DigitalOriginalClassification =
  'DIGITAL_ORIGINAL' | 'SCANNED' | 'MIXED' | 'UNKNOWN';

export type DigitalOriginalConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export type DigitalOriginalReasonCode =
  | 'NATIVE_TEXT_ALL_PAGES'
  | 'OCR_ALL_PAGES'
  | 'MIXED_TEXT_AND_IMAGE_PAGES'
  | 'MANUAL_TEXT_ONLY'
  | 'INSUFFICIENT_FILE_DATA';

export interface DigitalOriginalClassificationResult {
  classification: DigitalOriginalClassification;
  confidence: DigitalOriginalConfidence;
  reasonCodes: DigitalOriginalReasonCode[];
  /** Underlaget klassificeringen byggde på - för transparens/debugging, aldrig gissat. */
  pageCounts: {
    total: number;
    nativeTextLayer: number;
    ocr: number;
    manual: number;
    unknownMethod: number;
  };
}

export type PageExtractionMethod = 'MANUAL' | 'PDF_TEXT_LAYER' | 'OCR' | null;

/**
 * DEL B2: PDF-metadata som REN, beskrivande tilläggsinformation - se
 * filens header för varför den aldrig påverkar `classification`/`confidence`.
 */
export interface PdfMetadataSignal {
  producer: string | null;
  creator: string | null;
}

export function classifyDigitalOriginal(
  pageMethods: readonly PageExtractionMethod[],
): DigitalOriginalClassificationResult {
  const pageCounts = {
    total: pageMethods.length,
    nativeTextLayer: pageMethods.filter((m) => m === 'PDF_TEXT_LAYER').length,
    ocr: pageMethods.filter((m) => m === 'OCR').length,
    manual: pageMethods.filter((m) => m === 'MANUAL').length,
    unknownMethod: pageMethods.filter((m) => m === null).length,
  };

  if (pageCounts.total === 0) {
    return {
      classification: 'UNKNOWN',
      confidence: 'LOW',
      reasonCodes: ['INSUFFICIENT_FILE_DATA'],
      pageCounts,
    };
  }

  const { nativeTextLayer, ocr, manual, unknownMethod } = pageCounts;

  // DEL B4: native OCH scanned-sidor blandade -> MIXED, oavsett hur många
  // av varje - ett enda avvikande sidextraktionssätt är en genuin signal,
  // inte brus att jämna ut.
  if (nativeTextLayer > 0 && ocr > 0) {
    return {
      classification: 'MIXED',
      confidence: 'HIGH',
      reasonCodes: ['MIXED_TEXT_AND_IMAGE_PAGES'],
      pageCounts,
    };
  }

  if (nativeTextLayer > 0 && ocr === 0 && manual === 0 && unknownMethod === 0) {
    return {
      classification: 'DIGITAL_ORIGINAL',
      confidence: 'HIGH',
      reasonCodes: ['NATIVE_TEXT_ALL_PAGES'],
      pageCounts,
    };
  }

  if (ocr > 0 && nativeTextLayer === 0 && manual === 0 && unknownMethod === 0) {
    return {
      classification: 'SCANNED',
      confidence: 'HIGH',
      reasonCodes: ['OCR_ALL_PAGES'],
      pageCounts,
    };
  }

  // DEL 021B2: en manuellt inmatad sida säger ingenting om ORIGINALETS
  // natur - varken en native-text- eller en OCR-slutsats kan dras.
  if (manual > 0 && nativeTextLayer === 0 && ocr === 0) {
    return {
      classification: 'UNKNOWN',
      confidence: 'LOW',
      reasonCodes: ['MANUAL_TEXT_ONLY'],
      pageCounts,
    };
  }

  return {
    classification: 'UNKNOWN',
    confidence: 'LOW',
    reasonCodes: ['INSUFFICIENT_FILE_DATA'],
    pageCounts,
  };
}
