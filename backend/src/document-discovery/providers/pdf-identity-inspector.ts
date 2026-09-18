import { Injectable, Logger } from '@nestjs/common';
import { IdentityEvidenceType } from '../../../generated/prisma/client';
import { SafeFetchError, SafeHttpClient } from '../safe-fetch/safe-http-client';
import { extractPdfText } from '../../documents/pdf/pdf-text-extractor';
import { classifyTextLayerQuality } from '../../documents/pdf/pdf-text-quality';
import {
  MAX_PDF_SIZE_BYTES,
  PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
  validatePdfUpload,
} from '../../documents/pdf/pdf-validation';
import { openPdfForRasterization } from '../../ocr/pdf-rasterizer';
import { OcrEngine } from '../../ocr/ocr-engine';
import {
  containsAnnualReportKeyword,
  containsManagementReportKeyword,
  extractPlausibleYears,
} from './candidate-scoring';
import { findOrgNumbersInText, orgNumbersMatch } from './org-number-match';
import { IdentityEvidenceItem } from './identity';
import { isUrlAllowedByRobots } from './robots-txt';

const MAX_PAGES_TO_INSPECT = 3;
const INSPECT_TIMEOUT_MS = 20_000;

export interface PdfIdentityResult {
  evidence: IdentityEvidenceItem[];
  inspected: boolean;
  failureReason?: string;
  /**
   * BRF-033: satt ENDAST när ett explicit räkenskapsperiod-/rubrikfynd i
   * dokumenttexten (se extractExplicitFiscalYear) SKILJER SIG från
   * suggestedFiscalYear (filnamn/kandidat). Det textbaserade fyndet vinner
   * alltid för DOCUMENT_YEAR_MATCH-evidensen - detta fält gör konflikten
   * observerbar/rapporterbar för anroparen, utan att själv lösa den eller
   * kräva någon datamodellsändring.
   */
  yearConflict?: { documentYear: number; suggestedFiscalYear: number };
  /**
   * BRF-033 DEL 6-7: satt när den vanliga PDF-textextraktionen gav
   * otillräcklig text (samma `classifyTextLayerQuality()`-bedömning som
   * `TextExtractionService` redan använder för att sätta `OCR_REQUIRED`) och
   * OCR-fallbacken därför prövades. `attempted` är alltid satt i det läget;
   * `used` är endast sant om OCR faktiskt gav text att bygga evidens ifrån.
   */
  ocrFallback?: {
    attempted: boolean;
    used: boolean;
    pagesProcessed: number;
    textLength: number;
    failureReason?: string;
  };
}

export interface ExplicitFiscalYearResult {
  year: number;
  via: 'PERIOD' | 'HEADING';
}

// BRF-033 DEL 2: de enda räkenskapsperiod-separatorerna faktiskt observerade
// i verkliga dokument hittills (BRF-032: Gamlestadstorget/Gunnaredsterrassen)
// är en-dash/em-dash/bindestreck kring "ÅÅÅÅ-MM-DD ... ÅÅÅÅ-MM-DD". Medvetet
// INGEN övergenerell parser (inga "till"/"t.o.m."-varianter) - utökas när ett
// verkligt dokument visar ett annat format, inte på förhand.
const FISCAL_PERIOD_PATTERN =
  /(20\d{2})-\d{2}-\d{2}\s*[-–—]\s*(20\d{2})-\d{2}-\d{2}/;

// BRF-033 DEL 2: en rubrik/signalfras ("Verksamhetsberättelse 2024",
// "Årsredovisning för räkenskapsåret 2024") följt av ett årtal inom några få
// ord är ett starkare tecken på det AVSEDDA räkenskapsåret än "sista lösa
// årtalet någonstans i texten" (den gamla, nu kända opålitliga heuristiken -
// se extractPlausibleYears). `{0,4}?` (icke-girig) håller mönstret snävt -
// hittar INTE ett årtal längre bort i en helt orelaterad mening.
const FISCAL_HEADING_YEAR_PATTERN =
  /(?:verksamhetsberättelse|verksamhetsberattelse|årsredovisning|arsredovisning)(?:\s+\S+){0,4}?\s+(20\d{2})\b/i;

/**
 * BRF-033 DEL 1-2: rotorsaken till de falska "årskonflikterna" i
 * BRF-030/031/032 var att `extractPlausibleYears()` (design: "sista lösa
 * årtalet i en KORT text som ett filnamn/länktext") applicerades på HELA
 * rapporttexter, där det ofta råkar fånga en framåtblickande mening
 * ("...fortsätter in på 2025") eller räkenskapsårets slutår, inte det
 * avsedda räkenskapsåret. Denna funktion söker EFTER starkare, mer
 * specifika signaler FÖRST - se buildPdfTextEvidence() för hur den
 * kombineras med suggestedFiscalYear och den gamla heuristiken i en
 * definierad precedensordning (period > rubrik > suggestedFiscalYear >
 * gammal heuristik).
 */
export function extractExplicitFiscalYear(
  text: string,
): ExplicitFiscalYearResult | null {
  const periodMatch = FISCAL_PERIOD_PATTERN.exec(text);
  if (periodMatch) {
    // Brutet räkenskapsår (t.ex. 2024-07-01 – 2025-06-30): projektets
    // etablerade, av BRF-032 bekräftade konvention är att STARTÅRET är
    // räkenskapsåret ("fiscal year 2024").
    return { year: Number(periodMatch[1]), via: 'PERIOD' };
  }
  const headingMatch = FISCAL_HEADING_YEAR_PATTERN.exec(text);
  if (headingMatch) {
    return { year: Number(headingMatch[1]), via: 'HEADING' };
  }
  return null;
}

/**
 * Ren funktion: letar efter identitetssignaler i redan extraherad text
 * (t.ex. de första sidorna av en PDF). Utbruten separat från `inspect()` så
 * evidensreglerna kan testas direkt utan nätverk/PDF-parsning.
 */
export function buildPdfTextEvidence(
  text: string,
  brf: { name: string; organisationNumber: string | null },
  /**
   * BRF-033 DEL 4: precedensens steg 3 (kandidatens/filnamnets redan kända
   * suggestedFiscalYear) - används ENDAST som fallback när texten varken
   * innehåller en explicit räkenskapsperiod eller en rubriksignal (steg
   * 1-2). Rankas medvetet FÖRE den gamla "sista lösa årtalet"-heuristiken
   * (steg 4), eftersom den senare är den KÄNT opålitliga signalen denna
   * sprint åtgärdar - se extractExplicitFiscalYear().
   */
  suggestedFiscalYear?: number,
): IdentityEvidenceItem[] {
  const evidence: IdentityEvidenceItem[] = [];
  const lower = text.toLowerCase();

  const orgMatches = findOrgNumbersInText(text);
  if (brf.organisationNumber) {
    const matching = orgMatches.find((m) =>
      orgNumbersMatch(m.normalized, brf.organisationNumber),
    );
    if (matching) {
      evidence.push({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
        detail: matching.formatted,
      });
    } else if (orgMatches.length > 0) {
      // Ett ANNAT giltigt (Luhn-godkänt) org.nr hittades i dokumentet där
      // BRF:ens eget förväntades - flagga tydligt, importera aldrig
      // automatiskt. Detta är den viktigaste säkerhetsspärren i BRF-004B.
      evidence.push({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
        detail: orgMatches.map((m) => m.formatted).join(', '),
      });
    }
  }

  const name = brf.name.trim().toLowerCase();
  if (name.length >= 3 && lower.includes(name)) {
    evidence.push({ type: IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT });
  }

  // BRF-026A DEL 13: ANNUAL_REPORT kollas ALLTID FÖRST och vinner alltid -
  // en årsredovisnings FÖRSTA SIDOR (`MAX_PAGES_TO_INSPECT`) innehåller
  // praktiskt taget alltid en "Förvaltningsberättelse"-rubrik som en av sina
  // egna sektioner. Att kolla båda oberoende av varandra hade fått VARJE
  // årsredovisning att även flaggas som en förvaltningsberättelse - se
  // candidate-scoring.ts:s `detectDocumentType()` för samma, medvetet
  // identiska prioritetsordning.
  if (containsAnnualReportKeyword(text)) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      detail: 'ANNUAL_REPORT',
    });
  } else if (containsManagementReportKeyword(text)) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      detail: 'MANAGEMENT_REPORT',
    });
  }

  // BRF-033 DEL 2-4: precedens 1(period) > 2(rubrik) > 3(suggestedFiscalYear)
  // > 4(gammal "sista lösa årtalet"-heuristik, oförändrad som sista utväg).
  const explicitFiscalYear = extractExplicitFiscalYear(text);
  if (explicitFiscalYear) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      detail: String(explicitFiscalYear.year),
    });
  } else if (suggestedFiscalYear) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      detail: String(suggestedFiscalYear),
    });
  } else {
    const years = extractPlausibleYears(text);
    if (years.length > 0) {
      evidence.push({
        type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
        detail: String(years[years.length - 1]),
      });
    }
  }

  return evidence;
}

/**
 * BRF-033 DEL 6-7: OCR-fallback för identitetskontrollen. Återanvänder de
 * rena, storage-/DB-oberoende byggstenarna bakom den redan befintliga,
 * explicit triggade `OcrService` (BRF-021B2) - `rasterizePdfPages()` och
 * `OcrEngine` (tesseract.js) - EXAKT som de är, ingen andra OCR-motor eller
 * -pipeline. Skiljer sig medvetet från `OcrService.runOcr()` genom att
 * ALDRIG skriva till Document/DocumentText/StorageProvider: precis som
 * `extractPdfText()` ovan hålls resultatet bara i minnet och kastas när
 * anropet returnerar - denna kontroll gäller en ännu inte importerad
 * kandidat, inte ett redan sparat dokument. Kostnadsbegränsad till samma
 * `MAX_PAGES_TO_INSPECT` som den vanliga inspektionen (OCR är dyrt per
 * sida). BRF-062 DEL 6/7/9: rastreringen görs numera EN sida i taget och
 * avbryts direkt efter `MAX_PAGES_TO_INSPECT` sidor - att rastrera HELA
 * dokumentet (som tidigare) höll samma typ av minneskrävande PNG-buffertar
 * för samtliga sidor i minnet samtidigt som orsakade de empiriskt
 * bekräftade minnestopparna i `OcrService.runOcr()` (se
 * ARCHITECTURE.md), trots att bara de första sidorna någonsin användes här.
 */
async function runOcrFallback(
  pdfBuffer: Buffer,
): Promise<{ text: string; pagesProcessed: number }> {
  const { pages } = await openPdfForRasterization(pdfBuffer);
  const engine = new OcrEngine();
  try {
    await engine.init();
    const texts: string[] = [];
    let pagesProcessed = 0;
    for await (const page of pages) {
      if (pagesProcessed >= MAX_PAGES_TO_INSPECT) break;
      pagesProcessed += 1;
      const result = await engine.recognizePage(page.png);
      texts.push(result.text);
    }
    return { text: texts.join(' '), pagesProcessed };
  } finally {
    await engine.terminate();
  }
}

/**
 * Hämtar en PDF-kandidat säkert (via SafeHttpClient), extraherar text från
 * de FÖRSTA sidorna, och letar efter identitetssignaler - UTAN att någonsin
 * skapa ett Document eller spara filen via StorageProvider. Bufferten och
 * den extraherade texten hålls bara som lokala variabler under detta anrop
 * och kastas (GC:as) när metoden returnerar - ingen temporär fil skrivs.
 */
@Injectable()
export class PdfIdentityInspector {
  private readonly logger = new Logger(PdfIdentityInspector.name);

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async inspect(
    url: string,
    brf: { name: string; organisationNumber: string | null },
    /** ENDAST för integrationstester mot en lokal http.createServer(). */
    allowLoopbackForTests = false,
    /**
     * BRF-033 DEL 2/4: kandidatens redan kända suggestedFiscalYear (filnamn/
     * länktext) - vidarebefordras hit så buildPdfTextEvidence() kan använda
     * den som precedenssteg 3, och så en avvikelse mot ett textbaserat fynd
     * kan exponeras via PdfIdentityResult.yearConflict.
     */
    suggestedFiscalYear?: number,
  ): Promise<PdfIdentityResult> {
    try {
      // BRF-020A4 DEL 5: samma robots.txt-hänsyn som gäller för det faktiska
      // importförsöket (approveAndImport) - denna extra PDF-textinspektion
      // vid discovery-tillfället ska INTE hämta en URL vars egen robots.txt
      // förbjuder sökvägen (verifierat fall: hemma.sbc.se, BRF-020A3/A4).
      const allowedByRobots = await isUrlAllowedByRobots(this.safeHttp, url);
      if (!allowedByRobots) {
        throw new SafeFetchError(
          'FORBIDDEN_URL',
          'Källans robots.txt tillåter inte automatisk hämtning av denna sökväg.',
        );
      }

      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
        maxBytes: MAX_PDF_SIZE_BYTES,
        timeoutMs: INSPECT_TIMEOUT_MS,
        allowLoopbackForTests,
      });

      const validation = validatePdfUpload(
        res.body,
        String(res.headers['content-type'] ?? 'application/pdf'),
      );
      if (!validation.valid) {
        return {
          evidence: [],
          inspected: false,
          failureReason: `INVALID_PDF:${validation.reason}`,
        };
      }

      const extraction = await extractPdfText(res.body);
      const nativePages = extraction.pages.slice(0, MAX_PAGES_TO_INSPECT);
      let inspectedText = nativePages.map((p) => p.text).join(' ');
      let ocrFallback: PdfIdentityResult['ocrFallback'];

      // BRF-033 DEL 6-7: OCR-fallback - triggas ENDAST när den vanliga
      // textextraktionen (av de sidor vi faktiskt inspekterar) gav
      // otillräcklig text, enligt SAMMA bedömning (`classifyTextLayerQuality`)
      // som redan avgör OCR_REQUIRED vid import. Fallback, aldrig standard -
      // körs inte om texten redan är godkänd.
      if (classifyTextLayerQuality(nativePages) !== 'TEXT_LAYER_GOOD') {
        try {
          const ocrResult = await runOcrFallback(res.body);
          const usable = ocrResult.text.trim().length > 0;
          ocrFallback = {
            attempted: true,
            used: usable,
            pagesProcessed: ocrResult.pagesProcessed,
            textLength: ocrResult.text.length,
          };
          if (usable) {
            inspectedText = ocrResult.text;
          }
        } catch (ocrErr) {
          ocrFallback = {
            attempted: true,
            used: false,
            pagesProcessed: 0,
            textLength: 0,
            failureReason: (ocrErr as Error).message,
          };
          this.logger.warn(
            `OCR-fallback misslyckades för ${url}: ${(ocrErr as Error).message}`,
          );
        }
      }

      // BRF-033 DEL 2/4: konflikt-observabilitet (test F) - ett explicit
      // period-/rubrikfynd i texten vinner ALLTID för själva evidensen (se
      // buildPdfTextEvidence), men om det skiljer sig från suggestedFiscalYear
      // ska avvikelsen kunna observeras/rapporteras av anroparen utan att
      // automatiskt lösas eller kräva någon datamodellsändring.
      const explicitFiscalYear = extractExplicitFiscalYear(inspectedText);
      const yearConflict =
        explicitFiscalYear &&
        suggestedFiscalYear !== undefined &&
        explicitFiscalYear.year !== suggestedFiscalYear
          ? {
              documentYear: explicitFiscalYear.year,
              suggestedFiscalYear,
            }
          : undefined;

      return {
        evidence: buildPdfTextEvidence(inspectedText, brf, suggestedFiscalYear),
        inspected: true,
        yearConflict,
        ocrFallback,
      };
    } catch (err) {
      const reason = err instanceof SafeFetchError ? err.reason : 'UNKNOWN';
      this.logger.warn(
        `PDF-identitetskontroll misslyckades för ${url}: ${reason} - ${(err as Error).message}`,
      );
      return { evidence: [], inspected: false, failureReason: reason };
    }
  }
}
