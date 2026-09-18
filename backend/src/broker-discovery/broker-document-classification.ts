import { RobotsTxtRules } from '../document-discovery/providers/robots-txt';
import {
  evaluateAnnualReportImportAge,
  type AnnualReportImportAgeOutcome,
} from '../documents/annual-report-import-policy';

/**
 * BRF-115: mäklaroberoende klassificering av en dokumentlänk på en annons.
 * Bruten ut ur Bjurfors-tjänsten (BRF-102) så att varje mäklarconnector
 * (Bjurfors, Lundin, ...) bedömer typ, räkenskapsår, ålder (BRF-097) och
 * robots-åtkomst med EXAKT samma regler. BLOCKED är alltid en FUNNEN
 * referens - aldrig NOT_FOUND, aldrig ett hämtningsförsök ändå.
 */
export type DocumentAccessStatus =
  | 'DOCUMENT_FOUND_BUT_BLOCKED'
  | 'DOCUMENT_FOUND_TOO_OLD'
  | 'DOCUMENT_FOUND_ACCESSIBLE'
  | 'DOCUMENT_FOUND_UNKNOWN_YEAR';

export interface BrokerDocumentFinding {
  url: string;
  label: string;
  documentType: 'ANNUAL_REPORT' | 'BYLAWS' | 'ENERGY_DECLARATION' | 'OTHER';
  fiscalYear: number | null;
  ageOutcome: AnnualReportImportAgeOutcome | null;
  access: DocumentAccessStatus;
  reason: string;
}

export function classifyBrokerDocument(
  doc: { url: string; label: string },
  robots: RobotsTxtRules,
  now: Date,
): BrokerDocumentFinding {
  const label = doc.label.toLowerCase();
  const urlLower = doc.url.toLowerCase();
  const documentType: BrokerDocumentFinding['documentType'] =
    /rsredovisning|arsredovisning/.test(urlLower + label)
      ? 'ANNUAL_REPORT'
      : /stadgar/.test(urlLower + label)
        ? 'BYLAWS'
        : /energideklaration/.test(urlLower + label)
          ? 'ENERGY_DECLARATION'
          : 'OTHER';

  const yearMatch = /(?:^|[^0-9])(20\d{2})(?:[^0-9]|$)/.exec(
    `${doc.url} ${doc.label}`,
  );
  const fiscalYear = yearMatch ? Number.parseInt(yearMatch[1], 10) : null;

  let ageOutcome: AnnualReportImportAgeOutcome | null = null;
  if (documentType === 'ANNUAL_REPORT') {
    ageOutcome = evaluateAnnualReportImportAge({
      fiscalYear,
      currentYear: now.getFullYear(),
    });
  }

  let allowed = false;
  try {
    allowed = robots.isAllowed(new URL(doc.url).pathname);
  } catch {
    allowed = false;
  }

  let access: DocumentAccessStatus;
  let reason: string;
  if (!allowed) {
    access = 'DOCUMENT_FOUND_BUT_BLOCKED';
    reason =
      'Mäklarens robots.txt tillåter inte nedladdning av dokumentet. Ingen hämtning görs.';
  } else if (ageOutcome === 'TOO_OLD') {
    access = 'DOCUMENT_FOUND_TOO_OLD';
    reason = `Räkenskapsåret ${fiscalYear} ligger utanför importfönstret (BRF-097).`;
  } else if (ageOutcome === 'UNKNOWN_YEAR') {
    access = 'DOCUMENT_FOUND_UNKNOWN_YEAR';
    reason =
      'Räkenskapsåret kunde inte fastställas. Klassas aldrig som för gammalt (BRF-097).';
  } else {
    access = 'DOCUMENT_FOUND_ACCESSIBLE';
    reason = 'Dokumentet är åtkomligt och inom importfönstret.';
  }
  return {
    url: doc.url,
    label: doc.label,
    documentType,
    fiscalYear,
    ageOutcome,
    access,
    reason,
  };
}
