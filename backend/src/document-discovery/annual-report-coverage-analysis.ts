/**
 * BRF-094: REN, testbar klassificerings-/aggregeringslogik för
 * årsredovisningstäcknings- och gap-analysen. INGEN databas-/nätverksåtkomst
 * i denna fil (se pilot/annual-report-coverage-audit.pilot.cli.ts för
 * I/O-delen, som är den enda platsen som faktiskt frågar Prisma - samma
 * separation som BRF-084A permanent regel kräver för samtliga .pilot.cli.ts-
 * filer i denna kodbas).
 *
 * DEL 4/DEL 7 (BRF-094-sprintuppdraget): "senaste årsredovisningsår"-gruppen
 * och "gap"-gruppen är SAMMA underliggande partition av en BRF:s
 * årsredovisningar, bara med två olika etikettuppsättningar (jämför "P2P2A"-
 * mönstret redan etablerat i CLAUDE.md/BRF-072A: en räknare och en lista som
 * beskriver SAMMA delmängd måste dela EXAKT samma urvalslogik). Denna fil
 * definierar därför EN gemensam klassificerare (`classifyReportRecency`) och
 * mappar den till båda etikettuppsättningarna - aldrig två separata,
 * potentiellt divergerande implementationer av samma partition.
 */

export const PRIORITY_YEARS = [2025, 2024, 2023, 2022] as const;
export type PriorityYear = (typeof PRIORITY_YEARS)[number];

export type YearBucket =
  '2025' | '2024' | '2023' | '2022' | '2021' | '2020' | 'OLDER' | 'UNKNOWN';

/** DEL 2: bucketar ett fiscalYear-värde. `null`/saknat -> UNKNOWN (aldrig gissat). */
export function bucketFiscalYear(year: number | null | undefined): YearBucket {
  if (year === null || year === undefined) return 'UNKNOWN';
  if (year === 2025) return '2025';
  if (year === 2024) return '2024';
  if (year === 2023) return '2023';
  if (year === 2022) return '2022';
  if (year === 2021) return '2021';
  if (year === 2020) return '2020';
  return 'OLDER';
}

export interface YearDistributionEntry {
  bucket: YearBucket;
  documents: number;
  uniqueBrfs: number;
}

/** DEL 2: dokumentantal OCH unikt BRF-antal per årsbucket - medvetet skilda mått. */
export function computeYearDistribution(
  rows: readonly { brfId: string; fiscalYear: number | null }[],
): YearDistributionEntry[] {
  const buckets: YearBucket[] = [
    '2025',
    '2024',
    '2023',
    '2022',
    '2021',
    '2020',
    'OLDER',
    'UNKNOWN',
  ];
  return buckets.map((bucket) => {
    const rowsInBucket = rows.filter(
      (r) => bucketFiscalYear(r.fiscalYear) === bucket,
    );
    return {
      bucket,
      documents: rowsInBucket.length,
      uniqueBrfs: new Set(rowsInBucket.map((r) => r.brfId)).size,
    };
  });
}

export interface YearCoverageResult {
  year: PriorityYear;
  totalBrf: number;
  brfWithReport: number;
  brfWithoutReport: number;
  /** null ENDAST om totalBrf===0 (aldrig NaN/gissat). */
  coveragePercent: number | null;
}

/** DEL 3: coverage för ETT prioriterat år mot en given (redan vald) population. */
export function computeYearCoverage(
  year: PriorityYear,
  totalBrf: number,
  brfWithReport: number,
): YearCoverageResult {
  return {
    year,
    totalBrf,
    brfWithReport,
    brfWithoutReport: totalBrf - brfWithReport,
    coveragePercent:
      totalBrf > 0 ? Math.round((brfWithReport / totalBrf) * 1000) / 10 : null,
  };
}

/**
 * DEL 4 + DEL 7: EN delad partition av en BRF:s årsredovisningar - "vilket är
 * det NYASTE tillgängliga årtalet (bland de faktiskt kända buckets)".
 * `NONE` = inga årsredovisningar alls. `UNKNOWN_ONLY` = minst en
 * årsredovisning finns, men samtliga saknar ett känt årtal.
 */
export type RecencyGroup =
  'Y2025' | 'Y2024' | 'Y2023' | 'Y2022' | 'OLDER' | 'UNKNOWN_ONLY' | 'NONE';

export function classifyReportRecency(
  fiscalYears: readonly (number | null)[],
): RecencyGroup {
  if (fiscalYears.length === 0) return 'NONE';
  const buckets = new Set(fiscalYears.map((y) => bucketFiscalYear(y)));
  if (buckets.has('2025')) return 'Y2025';
  if (buckets.has('2024')) return 'Y2024';
  if (buckets.has('2023')) return 'Y2023';
  if (buckets.has('2022')) return 'Y2022';
  if (buckets.has('2021') || buckets.has('2020') || buckets.has('OLDER'))
    return 'OLDER';
  return 'UNKNOWN_ONLY';
}

/** DEL 4-etiketter ("senaste år"-vy). */
export const LATEST_GROUP_LABEL: Record<RecencyGroup, string> = {
  Y2025: 'LATEST_2025',
  Y2024: 'LATEST_2024',
  Y2023: 'LATEST_2023',
  Y2022: 'LATEST_2022',
  OLDER: 'LATEST_2021_OR_OLDER',
  UNKNOWN_ONLY: 'UNKNOWN_YEAR_ONLY',
  NONE: 'NO_ANNUAL_REPORT',
};

/** DEL 7-etiketter ("gap"-vy) - SAMMA underliggande partition, se filhuvudet. */
export const GAP_GROUP_LABEL: Record<RecencyGroup, string> = {
  Y2025: 'HAS_2025',
  Y2024: 'MISSING_2025_HAS_2024',
  Y2023: 'MISSING_2025_2024_HAS_2023',
  Y2022: 'MISSING_2025_2024_2023_HAS_2022',
  OLDER: 'ONLY_OLDER',
  UNKNOWN_ONLY: 'UNKNOWN_YEAR_ONLY',
  NONE: 'NO_ANNUAL_REPORT',
};

export interface PriorityCoverageSummary {
  BRF_WITH_AT_LEAST_ONE_2022_2025_REPORT: number;
  BRF_WITH_NO_2022_2025_REPORT: number;
  BRF_WITH_ONLY_OLDER_REPORTS: number;
  BRF_WITH_ONLY_UNKNOWN_YEAR_REPORTS: number;
  BRF_WITH_NO_REPORT_AT_ALL: number;
}

/** DEL 5: härledd direkt från `classifyReportRecency()` - ingen dubbelräkning möjlig (varje BRF ger exakt EN RecencyGroup). */
export function computePriorityCoverage(
  groups: readonly RecencyGroup[],
): PriorityCoverageSummary {
  const withPriorityReport = groups.filter(
    (g) => g === 'Y2025' || g === 'Y2024' || g === 'Y2023' || g === 'Y2022',
  ).length;
  const onlyOlder = groups.filter((g) => g === 'OLDER').length;
  const onlyUnknown = groups.filter((g) => g === 'UNKNOWN_ONLY').length;
  const noReportAtAll = groups.filter((g) => g === 'NONE').length;
  return {
    BRF_WITH_AT_LEAST_ONE_2022_2025_REPORT: withPriorityReport,
    BRF_WITH_NO_2022_2025_REPORT: onlyOlder + onlyUnknown + noReportAtAll,
    BRF_WITH_ONLY_OLDER_REPORTS: onlyOlder,
    BRF_WITH_ONLY_UNKNOWN_YEAR_REPORTS: onlyUnknown,
    BRF_WITH_NO_REPORT_AT_ALL: noReportAtAll,
  };
}

// ---------------------------------------------------------------------------
// DEL 17/18: target source confidence + acquisition-prioritering.
// ---------------------------------------------------------------------------

export type SourceConfidence =
  | 'HIGH_CONFIDENCE_SOURCE'
  | 'MEDIUM_CONFIDENCE_SOURCE'
  | 'LOW_CONFIDENCE_SOURCE'
  | 'UNKNOWN_SOURCE';

export interface SourceConfidenceInput {
  /** DEL 13: exakt tidigare document source/discovery-sida (browsable) för denna BRF. */
  hasExactPriorDocumentSource: boolean;
  /** DEL 12: verifierad official webbplats (ExternalSourceCandidate APPROVED/SAME_AS_CURRENT, kind=BRF_WEBSITE). */
  hasVerifiedOfficialWebsite: boolean;
  /** DEL 14: BoardMember/BrfContact EXACT_SOURCE från en browsable webbkälla. */
  hasBoardOrContactWebsiteSource: boolean;
  /** DEL 15: etablerad förvaltarkälla MED en browsable URL. */
  hasManagingAgentUrlSource: boolean;
  /** Annan lagrad URL med svagare koppling (t.ex. Brf.website satt men aldrig verifierad, eller en REJECTED/PENDING kandidat). */
  hasAnyOtherStoredUrl: boolean;
}

/**
 * DEL 17: klassificeringsregler, i prioritetsordning (första träff vinner):
 *  1. HIGH  - vi har antingen redan hittat ETT dokument via denna exakta
 *             källa förut, eller en MÄNSKLIGT VERIFIERAD egen webbplats.
 *             Båda är "vi vet EXAKT var vi ska titta, och det har
 *             fungerat/bekräftats förut".
 *  2. MEDIUM - en webbkälla känd via styrelse-/kontaktprovenance, eller en
 *              etablerad förvaltares egen sida - troligen relevant, men
 *              ALDRIG mänskligt bekräftad SOM BRF:ens egen webbplats.
 *  3. LOW    - någon annan lagrad URL finns, men kopplingen är svagare
 *              (t.ex. ett overifierat `Brf.website`-fält).
 *  4. UNKNOWN - ingen konkret källa alls.
 */
export function classifySourceConfidence(
  input: SourceConfidenceInput,
): SourceConfidence {
  if (input.hasExactPriorDocumentSource || input.hasVerifiedOfficialWebsite) {
    return 'HIGH_CONFIDENCE_SOURCE';
  }
  if (input.hasBoardOrContactWebsiteSource || input.hasManagingAgentUrlSource) {
    return 'MEDIUM_CONFIDENCE_SOURCE';
  }
  if (input.hasAnyOtherStoredUrl) {
    return 'LOW_CONFIDENCE_SOURCE';
  }
  return 'UNKNOWN_SOURCE';
}

export type AcquisitionTier = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6';

export interface AcquisitionTierInput {
  isActive: boolean;
  missing2025: boolean;
  missing2024: boolean;
  missing2023: boolean;
  missing2022: boolean;
  sourceConfidence: SourceConfidence;
}

export interface AcquisitionTierResult {
  /** `null` = inte del av acquisition-poolen (inaktiv, eller redan har samtliga fyra prioriterade år). */
  tier: AcquisitionTier | null;
  excludedReason: 'INACTIVE' | 'COMPLETE' | null;
}

/**
 * DEL 18: enkel, transparent, deterministisk cascade - EXAKT
 * sprintuppdragets egen prioritetsordning (1. ACTIVE, 2. saknar 2025,
 * 3. ...2024, 4. ...2023, 5. ...2022, 6-7. källkonfidens). Första matchande
 * regel vinner - varje BRF hamnar i EXAKT en tier (eller exkluderas), ingen
 * dubbelräkning. P1-P4 representerar "vågor" (samtliga BRF:er som saknar
 * ÅR X med en HIGH_CONFIDENCE-källa, oavsett vilka andra år de ev. också
 * saknar) - detta stödjer BÅDE LATEST_ONLY (kör bara P1 för en BRF som
 * redan lyckats) OCH MULTI_YEAR (kör samtliga vågor en BRF förekommer i).
 */
export function computeAcquisitionTier(
  input: AcquisitionTierInput,
): AcquisitionTierResult {
  if (!input.isActive) return { tier: null, excludedReason: 'INACTIVE' };

  const missingAny =
    input.missing2025 ||
    input.missing2024 ||
    input.missing2023 ||
    input.missing2022;
  if (!missingAny) return { tier: null, excludedReason: 'COMPLETE' };

  const high = input.sourceConfidence === 'HIGH_CONFIDENCE_SOURCE';
  if (input.missing2025 && high) return { tier: 'P1', excludedReason: null };
  if (input.missing2024 && high) return { tier: 'P2', excludedReason: null };
  if (input.missing2023 && high) return { tier: 'P3', excludedReason: null };
  if (input.missing2022 && high) return { tier: 'P4', excludedReason: null };
  if (input.sourceConfidence === 'MEDIUM_CONFIDENCE_SOURCE')
    return { tier: 'P5', excludedReason: null };
  return { tier: 'P6', excludedReason: null };
}

// ---------------------------------------------------------------------------
// DEL 19: early-stop-simulering (LATEST_ONLY vs MULTI_YEAR).
// ---------------------------------------------------------------------------

export interface EarlyStopSimulationResult {
  /** Antal BRF:er i populationen. */
  totalBrf: number;
  /** Summerat antal år-försök om samtliga 4 prioriterade år alltid provades för varje BRF (MULTI_YEAR, ingen early-stop). */
  multiYearAttempts: number;
  /** Summerat antal år-försök med LATEST_ONLY-early-stop: sluta så fort ETT år hittas (eller efter alla 4 om inget hittas). */
  latestOnlyAttempts: number;
  attemptsSavedByEarlyStop: number;
  percentSaved: number | null;
}

/**
 * DEL 19: rent räkneexempel - för en BRF med `recencyGroup` (vad som REDAN
 * finns lokalt, dvs det bästa möjliga utfallet en discovery-körning kan
 * uppnå givet samma källor) simuleras hur många av de 4 prioriterade
 * årsförsöken som LATEST_ONLY-läget skulle hinna göra innan det stannar
 * (så fort det önskade året är "hittat" - modellerat här som samma årtal
 * som redan är känt lokalt, dvs bästa möjliga proxy utan att faktiskt köra
 * någon sökning). VIKTIGT: detta är VARKEN en strikt övre eller undre
 * gräns - för en BRF som redan har ett prioriterat år lokalt räknar
 * simuleringen den (mest sannolika) bästa möjliga besparingen, men för en
 * BRF utan NÅGOT lokalt känt prioritetsår antas pessimistiskt att samtliga
 * 4 försök krävs (early-stop utlöses aldrig i denna proxy för den BRF:n,
 * även om en riktig sökning skulle kunna hitta 2025 på första försöket). En
 * riktig sökkampanj mot idag obearbetade BRF:er kan alltså realistiskt ge
 * STÖRRE besparingar än denna siffra visar - se DEL 25 för varför ingen
 * låtsaskostnad läggs ovanpå detta.
 */
export function simulateEarlyStopQueries(
  recencyGroups: readonly RecencyGroup[],
): EarlyStopSimulationResult {
  const totalBrf = recencyGroups.length;
  const multiYearAttempts = totalBrf * PRIORITY_YEARS.length;

  let latestOnlyAttempts = 0;
  for (const group of recencyGroups) {
    const rank = { Y2025: 1, Y2024: 2, Y2023: 3, Y2022: 4 } as const;
    if (group in rank) {
      latestOnlyAttempts += rank[group as keyof typeof rank];
    } else {
      // OLDER/UNKNOWN_ONLY/NONE: inget av de 4 prioriterade åren skulle
      // hittas lokalt - modellerat som att samtliga 4 försök krävs (early
      // stop kan aldrig utlösas eftersom målet aldrig nås).
      latestOnlyAttempts += PRIORITY_YEARS.length;
    }
  }

  const saved = multiYearAttempts - latestOnlyAttempts;
  return {
    totalBrf,
    multiYearAttempts,
    latestOnlyAttempts,
    attemptsSavedByEarlyStop: saved,
    percentSaved:
      multiYearAttempts > 0
        ? Math.round((saved / multiYearAttempts) * 1000) / 10
        : null,
  };
}

// ---------------------------------------------------------------------------
// DEL 21: dokumentdubblett-audit.
// ---------------------------------------------------------------------------

export type DuplicateClassification =
  'CONFIRMED_DUPLICATE' | 'POSSIBLE_DUPLICATE' | 'UNIQUE';

export interface DuplicateAuditRow {
  documentId: string;
  brfId: string;
  fiscalYear: number | null;
  fileHash: string;
}

/**
 * DEL 21: `Document.@@unique([brfId, fileHash])` gör exakt samma
 * (BRF, filhash) omöjlig i schemat - CONFIRMED_DUPLICATE kan därför bara
 * uppstå AKTIVT ÖVER olika BRF:er (byte-identisk fil kopplad till två olika
 * BRF:er). POSSIBLE_DUPLICATE = samma BRF+år men OLIKA filhash (två genuint
 * olika filer som båda påstår sig vara samma års rapport) - detta är
 * SIGNALEN som annars skulle kunna få DEL 3/DEL 6/DEL 7 att räkna fel OM de
 * inte redan dedupliceras korrekt (vilket `classifyReportRecency()`/
 * `computeYearCoverage()` gör by construction, se filhuvudet).
 */
export function classifyDocumentDuplicates(
  docs: readonly DuplicateAuditRow[],
): Map<string, DuplicateClassification> {
  const result = new Map<string, DuplicateClassification>();

  const byHash = new Map<string, DuplicateAuditRow[]>();
  for (const d of docs) {
    const list = byHash.get(d.fileHash) ?? [];
    list.push(d);
    byHash.set(d.fileHash, list);
  }
  const confirmedIds = new Set<string>();
  for (const rows of byHash.values()) {
    if (rows.length > 1) {
      for (const r of rows) confirmedIds.add(r.documentId);
    }
  }

  const byBrfYear = new Map<string, DuplicateAuditRow[]>();
  for (const d of docs) {
    if (confirmedIds.has(d.documentId) || d.fiscalYear === null) continue;
    const key = `${d.brfId}::${d.fiscalYear}`;
    const list = byBrfYear.get(key) ?? [];
    list.push(d);
    byBrfYear.set(key, list);
  }
  const possibleIds = new Set<string>();
  for (const rows of byBrfYear.values()) {
    if (rows.length > 1) {
      for (const r of rows) possibleIds.add(r.documentId);
    }
  }

  for (const d of docs) {
    if (confirmedIds.has(d.documentId)) {
      result.set(d.documentId, 'CONFIRMED_DUPLICATE');
    } else if (possibleIds.has(d.documentId)) {
      result.set(d.documentId, 'POSSIBLE_DUPLICATE');
    } else {
      result.set(d.documentId, 'UNIQUE');
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// DEL 22: UNKNOWN year audit.
// ---------------------------------------------------------------------------

export type YearResolvability =
  'YEAR_DETERMINISTIC' | 'YEAR_POSSIBLE' | 'YEAR_UNKNOWN';

export interface UnknownYearInput {
  /** Distinkta `DocumentCandidate.suggestedFiscalYear`-värden bland kandidater som pekar på detta importerade dokument. */
  suggestedFiscalYears: readonly number[];
  /** Distinkta, regex-extraherade 4-siffriga årtal (19xx/20xx) ur titel/filnamn. */
  titleYearMatches: readonly number[];
}

/**
 * DEL 22: READ-ONLY, ingen skrivning. `YEAR_DETERMINISTIC` = ett redan
 * existerande, STRUKTURERAT fält (`DocumentCandidate.suggestedFiscalYear`)
 * ger ETT entydigt svar - detta är INTE en gissning, bara en kopiering av
 * ett redan beräknat värde som av någon anledning aldrig speglades till
 * `Document.fiscalYear`. `YEAR_POSSIBLE` = endast en heuristisk
 * textmatchning (titel/filnamn) - kräver mänsklig bekräftelse innan den
 * skrivs någonstans. `YEAR_UNKNOWN` = ingen ledtråd alls.
 */
export function classifyUnknownYearDocument(
  input: UnknownYearInput,
): YearResolvability {
  if (input.suggestedFiscalYears.length === 1) return 'YEAR_DETERMINISTIC';
  if (input.titleYearMatches.length >= 1) return 'YEAR_POSSIBLE';
  return 'YEAR_UNKNOWN';
}

/** DEL 22: extraherar plausibla 4-siffriga årtal (1990-2029) ur en titel/filnamn - REN textmatchning, ingen extraction/AI. */
export function extractPlausibleYearsFromText(text: string): number[] {
  const matches = text.match(/(19[9]\d|20[0-2]\d)/g) ?? [];
  return [...new Set(matches.map(Number))].sort((a, b) => b - a);
}

// ---------------------------------------------------------------------------
// DEL 23: provenance gap impact.
// ---------------------------------------------------------------------------

export type ProvenanceGapClassification =
  'BROWSABLE' | 'SOURCE_KNOWN_BUT_NOT_BROWSABLE' | 'SOURCE_UNKNOWN';

export function classifyProvenanceGap(input: {
  origin: 'CANONICAL' | 'LEGACY_FALLBACK' | 'UNKNOWN';
  hasBrowsableUrl: boolean;
}): ProvenanceGapClassification {
  if (input.origin === 'UNKNOWN') return 'SOURCE_UNKNOWN';
  return input.hasBrowsableUrl ? 'BROWSABLE' : 'SOURCE_KNOWN_BUT_NOT_BROWSABLE';
}

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

export { roundTo1 };
