/**
 * BRF-097 DEL 16/32/33: REN, testbar aggregeringslogik för att läsa av hur
 * den redan importerade Document-populationen (och, valfritt, den redan
 * kända DocumentCandidate-populationen) skulle klassificeras av
 * `annual-report-import-policy.ts`s policy - READ-ONLY revision, ingen
 * mutation. Samma separation som BRF-084A kräver: INGEN databas-/
 * nätverksåtkomst här, se `pilot/annual-report-import-age-audit.pilot.cli.ts`
 * för I/O-delen.
 */

import { evaluateAnnualReportImportAge } from '../documents/annual-report-import-policy';

export interface ExistingAnnualReportInput {
  fiscalYear: number | null;
}

export interface ExistingAnnualReportAgeSummary {
  currentYear: number;
  minimumImportFiscalYear: number;
  totalAnnualReports: number;
  eligibleExisting: number;
  tooOldExisting: number;
  unknownYearExisting: number;
  /** DEL 16: per-år-antal för samtliga år som FAKTISKT förekommer i datan - aldrig en hårdkodad lista av år. */
  yearDistribution: Record<string, number>;
}

/** DEL 15/16: rent revisionsläge över REDAN IMPORTERADE ANNUAL_REPORT-dokument - klassificerar, muterar aldrig. */
export function summarizeExistingAnnualReportAges(
  documents: readonly ExistingAnnualReportInput[],
  currentYear: number,
): ExistingAnnualReportAgeSummary {
  let eligibleExisting = 0;
  let tooOldExisting = 0;
  let unknownYearExisting = 0;
  const yearDistribution: Record<string, number> = {};

  for (const doc of documents) {
    const outcome = evaluateAnnualReportImportAge({
      fiscalYear: doc.fiscalYear,
      currentYear,
    });
    if (outcome === 'ELIGIBLE') eligibleExisting += 1;
    else if (outcome === 'TOO_OLD') tooOldExisting += 1;
    else unknownYearExisting += 1;

    const key = doc.fiscalYear === null ? 'UNKNOWN' : String(doc.fiscalYear);
    yearDistribution[key] = (yearDistribution[key] ?? 0) + 1;
  }

  return {
    currentYear,
    minimumImportFiscalYear: currentYear - 6,
    totalAnnualReports: documents.length,
    eligibleExisting,
    tooOldExisting,
    unknownYearExisting,
    yearDistribution,
  };
}

export interface CandidateAgeAuditInput {
  suggestedDocumentType: string | null;
  suggestedFiscalYear: number | null;
  status: string;
}

export type CandidateAgeAuditBucket =
  'ELIGIBLE' | 'TOO_OLD' | 'UNKNOWN_YEAR' | 'OTHER';

export interface CandidateAgeAuditSummary {
  currentYear: number;
  totalCandidates: number;
  /** Endast PENDING + suggestedDocumentType=ANNUAL_REPORT klassificeras mot policyn - allt annat (redan IMPORTED/REJECTED/FAILED, eller en annan dokumenttyp) hamnar i OTHER (DEL 33: "DUPLICATE/OTHER"). */
  eligible: number;
  tooOld: number;
  unknownYear: number;
  other: number;
}

/** DEL 33: valfri dry-run över den REDAN KÄNDA (lokala) DocumentCandidate-populationen - 0 externa anrop, 0 mutation. */
export function summarizeCandidateAgeAudit(
  candidates: readonly CandidateAgeAuditInput[],
  currentYear: number,
): CandidateAgeAuditSummary {
  let eligible = 0;
  let tooOld = 0;
  let unknownYear = 0;
  let other = 0;

  for (const candidate of candidates) {
    if (
      candidate.status !== 'PENDING' ||
      candidate.suggestedDocumentType !== 'ANNUAL_REPORT'
    ) {
      other += 1;
      continue;
    }
    const outcome = evaluateAnnualReportImportAge({
      fiscalYear: candidate.suggestedFiscalYear,
      currentYear,
    });
    if (outcome === 'ELIGIBLE') eligible += 1;
    else if (outcome === 'TOO_OLD') tooOld += 1;
    else unknownYear += 1;
  }

  return {
    currentYear,
    totalCandidates: candidates.length,
    eligible,
    tooOld,
    unknownYear,
    other,
  };
}
