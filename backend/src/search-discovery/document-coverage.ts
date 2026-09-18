import { DocumentType } from '../../generated/prisma/client';

/**
 * BRF-026A DEL 15: en ren read-model - täcknings-MATRISEN
 * (dokumenttyp × prioriterat år) beräknas UTESLUTANDE från redan hämtade
 * Document/DocumentCandidate-rader, ingen ny lagring, ingen dubblering av
 * dokumentdata. Samma funktion driver BÅDE BRF-sidans kompakta täcknings-
 * sektion (DEL 16) och Steg 4-pipelinens "vilka mål saknas fortfarande?"-
 * beräkning (DEL 7/8) - en täckt cell (IMPORTED/PENDING) ska aldrig
 * utlösa en ny, betald sökning för samma dokumenttyp+år.
 */

// ---------------------------------------------------------------------------
// BRF-066 DEL F/G: skiljer "BRF har en årsredovisning" från "BRF har en
// AKTUELL årsredovisning" - inga nya lagrade fält (Document.fiscalYear
// räcker redan), bara två små, rena, testbara funktioner ovanpå redan
// hämtad data.
// ---------------------------------------------------------------------------

/** DEL F: senaste VERIFIERADE (dvs. faktiskt importerade, ej PENDING-
 * kandidat) årsredovisningsår för en BRF - `null` om ingen finns eller
 * inget dokument har ett känt fiscalYear. Äldre år tas ALDRIG bort/döljs
 * någon annanstans - detta är bara "vilket är det NYASTE", inte en
 * radering av historik. */
export function computeLatestVerifiedAnnualReportYear(
  documents: Array<{ documentType: DocumentType; fiscalYear: number | null }>,
): number | null {
  const years = documents
    .filter((d) => d.documentType === 'ANNUAL_REPORT' && d.fiscalYear !== null)
    .map((d) => d.fiscalYear as number);
  return years.length > 0 ? Math.max(...years) : null;
}

/**
 * DEL G: en BRF vars SENASTE verifierade årsredovisning är äldre än
 * `STALE_ANNUAL_REPORT_MAX_AGE_YEARS` år räknat från nu betraktas som
 * "stale" - INTE felaktig, bara en kandidat för fortsatt discovery efter
 * något aktuellare. Tröskeln är relativ till dagens datum (inte ett
 * hårdkodat kalenderår) - ingen manuell kodändring krävs varje nyår.
 * Exempel (sprintuppdragets eget): 2026 - 3 = 2023, så "2023 eller äldre
 * är stale under 2026" - matchar exakt.
 */
export const STALE_ANNUAL_REPORT_MAX_AGE_YEARS = 3;

export function isStaleAnnualReportYear(
  latestVerifiedYear: number | null,
  referenceDate: Date = new Date(),
): boolean {
  if (latestVerifiedYear === null) return true;
  const cutoff =
    referenceDate.getFullYear() - STALE_ANNUAL_REPORT_MAX_AGE_YEARS;
  return latestVerifiedYear <= cutoff;
}

export type CoverageStatus = 'IMPORTED' | 'PENDING' | 'MISSING';

export interface CoverageCell {
  documentType: DocumentType;
  fiscalYear: number;
  status: CoverageStatus;
}

export interface CoverageDocumentInput {
  documentType: DocumentType;
  fiscalYear: number | null;
}

/** DEL 15: en REJECTED/FAILED-kandidat räknas INTE som täckning - en mänsklig granskare avvisade just den specifika URL:en, inte målet i sig (en framtida sökning ska fortsatt få försöka igen). */
const CANDIDATE_STATUSES_COUNTING_AS_COVERAGE = new Set([
  'PENDING',
  'APPROVED',
  'IMPORTED',
]);

export interface CoverageCandidateInput {
  suggestedDocumentType: DocumentType | null;
  suggestedFiscalYear: number | null;
  status: string;
}

export interface CoverageMatrixInput {
  documentTypes: DocumentType[];
  priorityYears: number[];
  documents: CoverageDocumentInput[];
  candidates: CoverageCandidateInput[];
}

export interface CoverageMatrixResult {
  cells: CoverageCell[];
  /** DEL 15: kandidater av en täckt typ men med okänt/onoterat år - kan inte fylla en specifik årscell, men är ändå relevant att visa (DEL 16 "Eventuell UNKNOWN_YEAR separat"). */
  unknownYearPendingByType: Partial<Record<DocumentType, number>>;
}

/**
 * Ren funktion, ingen databasåtkomst. `documentTypes`/`priorityYears`
 * kommer från `DocumentDiscoverySettings` (administrerbar, se DEL 4) -
 * denna funktion känner inte till settings-modellen, bara redan upplösta
 * listor, för att hållas trivialt testbar.
 */
export function computeCoverageMatrix(
  input: CoverageMatrixInput,
): CoverageMatrixResult {
  const importedKeys = new Set<string>();
  for (const doc of input.documents) {
    if (doc.fiscalYear === null) continue;
    importedKeys.add(`${doc.documentType}:${doc.fiscalYear}`);
  }

  const pendingKeys = new Set<string>();
  const unknownYearPendingByType: Partial<Record<DocumentType, number>> = {};
  for (const candidate of input.candidates) {
    if (!CANDIDATE_STATUSES_COUNTING_AS_COVERAGE.has(candidate.status))
      continue;
    if (!candidate.suggestedDocumentType) continue;
    if (candidate.suggestedFiscalYear === null) {
      unknownYearPendingByType[candidate.suggestedDocumentType] =
        (unknownYearPendingByType[candidate.suggestedDocumentType] ?? 0) + 1;
      continue;
    }
    pendingKeys.add(
      `${candidate.suggestedDocumentType}:${candidate.suggestedFiscalYear}`,
    );
  }

  const cells: CoverageCell[] = [];
  for (const documentType of input.documentTypes) {
    for (const fiscalYear of input.priorityYears) {
      const key = `${documentType}:${fiscalYear}`;
      const status: CoverageStatus = importedKeys.has(key)
        ? 'IMPORTED'
        : pendingKeys.has(key)
          ? 'PENDING'
          : 'MISSING';
      cells.push({ documentType, fiscalYear, status });
    }
  }

  return { cells, unknownYearPendingByType };
}

/**
 * DEL 8: det AKTIVA sökmålet - striktare än `selectMissingTargets()`
 * nedan (som listar VARJE formellt saknad cell, för visning/rapportering,
 * DEL 15/17). Denna funktion implementerar sprintuppdragets kärnprincip:
 * "En BRF med verifierad årsredovisning 2025 ska normalt inte behöva
 * konsumera samma externa sökbudget för 2024/2023/2022" - FÖR VARJE
 * dokumenttyp (i den ordning `documentTypes` anges, DEL 1: årsredovisning
 * FÖRE förvaltningsberättelse) skannas `priorityYears` i prioritetsordning
 * och SAMLAR saknade år ENDA TILLS det första redan täckta året nås - då
 * stoppas insamlingen för DEN typen (ett äldre, redan förbigånget år
 * söks aldrig upp i efterhand bara för att det råkar vara formellt
 * "missing" i matrisen). Ett år FÖRE den första täckningen (dvs. ett
 * NYARE, fortfarande saknat år) samlas dock in - målet är alltid den mest
 * aktuella tillgängliga dokumentationen, inte flest möjliga träffar.
 */
export function selectActiveSearchTargets(
  matrix: CoverageMatrixResult,
  documentTypes: DocumentType[],
  priorityYears: number[],
): Array<{ documentType: DocumentType; fiscalYear: number }> {
  const statusByKey = new Map<string, CoverageStatus>();
  for (const cell of matrix.cells) {
    statusByKey.set(`${cell.documentType}:${cell.fiscalYear}`, cell.status);
  }

  const targets: Array<{ documentType: DocumentType; fiscalYear: number }> = [];
  for (const documentType of documentTypes) {
    for (const fiscalYear of priorityYears) {
      const status = statusByKey.get(`${documentType}:${fiscalYear}`);
      if (status === 'IMPORTED' || status === 'PENDING') {
        // DEL 8: det första redan täckta året i prioritetsordning - sluta
        // samla in ÄLDRE år för DENNA typ, gå vidare till nästa typ.
        break;
      }
      targets.push({ documentType, fiscalYear });
    }
  }
  return targets;
}

/**
 * DEL 7/8/15/17: destillerar matrisen till EXAKT de (typ, år)-mål en
 * batchkörning formellt saknar - i den prioritetsordning `priorityYears`
 * (settings) redan uttrycker. `documentTypes` ska anges i sin egen
 * prioritetsordning av anroparen (DEL 1: årsredovisning FÖRE
 * förvaltningsberättelse) - denna funktion uppfinner ingen egen
 * typordning. Till skillnad från `selectActiveSearchTargets()` ovan gör
 * denna INGEN "sluta vid första täckta år"-avgränsning - den är avsedd
 * för REDOVISNING (DEL 15/17: "vilka mål saknas"), inte för att avgöra
 * vad en sökning faktiskt ska försöka hitta.
 */
// ---------------------------------------------------------------------------
// BRF-028 DEL 4/5: kommun-/översiktsnivå-täckning. Samma princip som
// MunicipalityDiscoverySummaryService (BRF-019B) - ett FÅTAL batchade
// frågor (görs av DocumentCoverageService, se nedan), ingen per-kommun-
// loop. En PENDING-kandidat räknas ALDRIG som täckning (DEL 5) - den får
// en egen, tydligt separat räknare.
// ---------------------------------------------------------------------------

export interface MunicipalityCoverageBrfInput {
  id: string;
  municipality: string | null;
}

export interface MunicipalityCoverageDocumentInput {
  brfId: string;
  documentType: DocumentType;
  fiscalYear: number | null;
}

export interface MunicipalityCoveragePendingCandidateInput {
  brfId: string;
  suggestedDocumentType: DocumentType | null;
  suggestedFiscalYear: number | null;
}

export interface MunicipalityYearCoverage {
  fiscalYear: number;
  brfWithVerifiedDocument: number;
  brfWithPendingCandidateOnly: number;
}

export interface MunicipalityCoverageSummary {
  municipality: string;
  brfTotal: number;
  brfWithVerifiedAnnualReport: number;
  brfWithPendingAnnualReportCandidateOnly: number;
  brfMissingAnnualReportEntirely: number;
  coveragePercent: number;
  byYear: MunicipalityYearCoverage[];
  brfWithVerifiedManagementReport: number;
  brfWithPendingManagementReportCandidateOnly: number;
}

/**
 * Ren funktion, ingen databasåtkomst - se `DocumentCoverageService.getMunicipalitySummaries()`
 * för de (fasta, batchade) frågorna som tar fram indata.
 */
export function computeMunicipalityCoverageSummaries(input: {
  brfs: MunicipalityCoverageBrfInput[];
  documents: MunicipalityCoverageDocumentInput[];
  pendingCandidates: MunicipalityCoveragePendingCandidateInput[];
  priorityYears: number[];
}): MunicipalityCoverageSummary[] {
  const municipalityByBrfId = new Map<string, string>();
  const brfIdsByMunicipality = new Map<string, Set<string>>();
  for (const brf of input.brfs) {
    const municipality = brf.municipality ?? 'Okänd kommun';
    municipalityByBrfId.set(brf.id, municipality);
    if (!brfIdsByMunicipality.has(municipality)) {
      brfIdsByMunicipality.set(municipality, new Set());
    }
    brfIdsByMunicipality.get(municipality)!.add(brf.id);
  }

  const verifiedAnnualReportBrfIds = new Set<string>();
  const verifiedManagementReportBrfIds = new Set<string>();
  const verifiedAnnualReportBrfIdsByYear = new Map<number, Set<string>>();
  for (const doc of input.documents) {
    if (doc.documentType === 'ANNUAL_REPORT') {
      verifiedAnnualReportBrfIds.add(doc.brfId);
      if (doc.fiscalYear !== null) {
        if (!verifiedAnnualReportBrfIdsByYear.has(doc.fiscalYear)) {
          verifiedAnnualReportBrfIdsByYear.set(doc.fiscalYear, new Set());
        }
        verifiedAnnualReportBrfIdsByYear.get(doc.fiscalYear)!.add(doc.brfId);
      }
    } else if (doc.documentType === 'MANAGEMENT_REPORT') {
      verifiedManagementReportBrfIds.add(doc.brfId);
    }
  }

  const pendingAnnualReportBrfIds = new Set<string>();
  const pendingManagementReportBrfIds = new Set<string>();
  const pendingAnnualReportBrfIdsByYear = new Map<number, Set<string>>();
  for (const candidate of input.pendingCandidates) {
    if (candidate.suggestedDocumentType === 'ANNUAL_REPORT') {
      pendingAnnualReportBrfIds.add(candidate.brfId);
      if (candidate.suggestedFiscalYear !== null) {
        if (
          !pendingAnnualReportBrfIdsByYear.has(candidate.suggestedFiscalYear)
        ) {
          pendingAnnualReportBrfIdsByYear.set(
            candidate.suggestedFiscalYear,
            new Set(),
          );
        }
        pendingAnnualReportBrfIdsByYear
          .get(candidate.suggestedFiscalYear)!
          .add(candidate.brfId);
      }
    } else if (candidate.suggestedDocumentType === 'MANAGEMENT_REPORT') {
      pendingManagementReportBrfIds.add(candidate.brfId);
    }
  }

  const municipalities = [...brfIdsByMunicipality.keys()].sort((a, b) =>
    a.localeCompare(b, 'sv'),
  );

  return municipalities.map((municipality) => {
    const brfIds = brfIdsByMunicipality.get(municipality)!;
    const brfTotal = brfIds.size;

    let verifiedAnnual = 0;
    let pendingAnnualOnly = 0;
    let verifiedManagement = 0;
    let pendingManagementOnly = 0;
    for (const brfId of brfIds) {
      const hasVerifiedAnnual = verifiedAnnualReportBrfIds.has(brfId);
      if (hasVerifiedAnnual) verifiedAnnual++;
      else if (pendingAnnualReportBrfIds.has(brfId)) pendingAnnualOnly++;

      if (verifiedManagementReportBrfIds.has(brfId)) verifiedManagement++;
      else if (pendingManagementReportBrfIds.has(brfId))
        pendingManagementOnly++;
    }

    const byYear: MunicipalityYearCoverage[] = input.priorityYears.map(
      (fiscalYear) => {
        const verifiedIds = verifiedAnnualReportBrfIdsByYear.get(fiscalYear);
        const pendingIds = pendingAnnualReportBrfIdsByYear.get(fiscalYear);
        let brfWithVerifiedDocument = 0;
        let brfWithPendingCandidateOnly = 0;
        for (const brfId of brfIds) {
          const verified = verifiedIds?.has(brfId) ?? false;
          if (verified) brfWithVerifiedDocument++;
          else if (pendingIds?.has(brfId)) brfWithPendingCandidateOnly++;
        }
        return {
          fiscalYear,
          brfWithVerifiedDocument,
          brfWithPendingCandidateOnly,
        };
      },
    );

    return {
      municipality,
      brfTotal,
      brfWithVerifiedAnnualReport: verifiedAnnual,
      brfWithPendingAnnualReportCandidateOnly: pendingAnnualOnly,
      brfMissingAnnualReportEntirely:
        brfTotal - verifiedAnnual - pendingAnnualOnly,
      coveragePercent:
        brfTotal === 0
          ? 0
          : Math.round((1000 * verifiedAnnual) / brfTotal) / 10,
      byYear,
      brfWithVerifiedManagementReport: verifiedManagement,
      brfWithPendingManagementReportCandidateOnly: pendingManagementOnly,
    };
  });
}

// ---------------------------------------------------------------------------
// BRF-040A DEL 3/12: drill-down - EXAKT de BRF:er (inom EN kommun) som
// matchar ett angivet filter, för dokumentkategorin. Samma
// klassificeringsregler (VERIFIED > PENDING-only > MISSING) som
// `computeMunicipalityCoverageSummaries` ovan - INGEN separat, avvikande
// definition av "täckt".
// ---------------------------------------------------------------------------

export type DocumentDrillDownFilter =
  'all' | 'verified' | 'pendingOnly' | 'missing';

export interface BrfDocumentCoverageYearStatus {
  fiscalYear: number;
  status: CoverageStatus;
}

export interface BrfDocumentCoverageRow {
  id: string;
  name: string;
  municipality: string | null;
  byYear: BrfDocumentCoverageYearStatus[];
}

export interface DrillDownBrfInput {
  id: string;
  name: string;
  municipality: string | null;
}

export function computeBrfDocumentCoverageRows(input: {
  brfs: DrillDownBrfInput[];
  documents: MunicipalityCoverageDocumentInput[];
  pendingCandidates: MunicipalityCoveragePendingCandidateInput[];
  priorityYears: number[];
  filter: DocumentDrillDownFilter;
}): BrfDocumentCoverageRow[] {
  const verifiedYearsByBrf = new Map<string, Set<number>>();
  const verifiedAnyByBrf = new Set<string>();
  for (const doc of input.documents) {
    if (doc.documentType !== 'ANNUAL_REPORT') continue;
    verifiedAnyByBrf.add(doc.brfId);
    if (doc.fiscalYear === null) continue;
    if (!verifiedYearsByBrf.has(doc.brfId))
      verifiedYearsByBrf.set(doc.brfId, new Set());
    verifiedYearsByBrf.get(doc.brfId)!.add(doc.fiscalYear);
  }

  const pendingYearsByBrf = new Map<string, Set<number>>();
  const pendingAnyByBrf = new Set<string>();
  for (const candidate of input.pendingCandidates) {
    if (candidate.suggestedDocumentType !== 'ANNUAL_REPORT') continue;
    pendingAnyByBrf.add(candidate.brfId);
    if (candidate.suggestedFiscalYear === null) continue;
    if (!pendingYearsByBrf.has(candidate.brfId))
      pendingYearsByBrf.set(candidate.brfId, new Set());
    pendingYearsByBrf.get(candidate.brfId)!.add(candidate.suggestedFiscalYear);
  }

  const rows: BrfDocumentCoverageRow[] = [];
  for (const brf of input.brfs) {
    const verified = verifiedAnyByBrf.has(brf.id);
    const pendingOnly = !verified && pendingAnyByBrf.has(brf.id);
    const missing = !verified && !pendingOnly;

    const matches =
      input.filter === 'all' ||
      (input.filter === 'verified' && verified) ||
      (input.filter === 'pendingOnly' && pendingOnly) ||
      (input.filter === 'missing' && missing);
    if (!matches) continue;

    const verifiedYears = verifiedYearsByBrf.get(brf.id);
    const pendingYears = pendingYearsByBrf.get(brf.id);
    const byYear: BrfDocumentCoverageYearStatus[] = input.priorityYears.map(
      (fiscalYear) => ({
        fiscalYear,
        status: verifiedYears?.has(fiscalYear)
          ? 'IMPORTED'
          : pendingYears?.has(fiscalYear)
            ? 'PENDING'
            : 'MISSING',
      }),
    );
    rows.push({
      id: brf.id,
      name: brf.name,
      municipality: brf.municipality,
      byYear,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}

export function selectMissingTargets(
  matrix: CoverageMatrixResult,
  documentTypes: DocumentType[],
  priorityYears: number[],
): Array<{ documentType: DocumentType; fiscalYear: number }> {
  const missingByKey = new Set(
    matrix.cells
      .filter((c) => c.status === 'MISSING')
      .map((c) => `${c.documentType}:${c.fiscalYear}`),
  );
  const targets: Array<{ documentType: DocumentType; fiscalYear: number }> = [];
  for (const documentType of documentTypes) {
    for (const fiscalYear of priorityYears) {
      if (missingByKey.has(`${documentType}:${fiscalYear}`)) {
        targets.push({ documentType, fiscalYear });
      }
    }
  }
  return targets;
}
