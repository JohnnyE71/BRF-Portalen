import { Injectable, Logger } from '@nestjs/common';
import { IdentityEvidenceType } from '../../../generated/prisma/client';
import { SafeFetchError, SafeHttpClient } from '../safe-fetch/safe-http-client';
import { extractPdfText } from '../../documents/pdf/pdf-text-extractor';
import {
  MAX_PDF_SIZE_BYTES,
  PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
  validatePdfUpload,
} from '../../documents/pdf/pdf-validation';
import {
  containsAnnualReportKeyword,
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
}

/**
 * Ren funktion: letar efter identitetssignaler i redan extraherad text
 * (t.ex. de första sidorna av en PDF). Utbruten separat från `inspect()` så
 * evidensreglerna kan testas direkt utan nätverk/PDF-parsning.
 */
export function buildPdfTextEvidence(
  text: string,
  brf: { name: string; organisationNumber: string | null },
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

  if (containsAnnualReportKeyword(text)) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      detail: 'ANNUAL_REPORT',
    });
  }

  const years = extractPlausibleYears(text);
  if (years.length > 0) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      detail: String(years[years.length - 1]),
    });
  }

  return evidence;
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
      const inspectedText = extraction.pages
        .slice(0, MAX_PAGES_TO_INSPECT)
        .map((p) => p.text)
        .join(' ');

      return {
        evidence: buildPdfTextEvidence(inspectedText, brf),
        inspected: true,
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
