import type { DocumentType } from '../../generated/prisma/client';

/**
 * BRF-108 - fördelning av sökbudget över prioriterade räkenskapsår.
 *
 * BRF-107 mätte year starvation konkret: av 20 föreningar fick 2025 ett
 * försök hos alla, 2024 hos 16 - och **2023 och 2022 hos ingen enda**.
 * Orsaken var att varje mål fick hela den kvarvarande budgeten
 * (`queries.slice(0, remainingBudget)`), så de första målen konsumerade
 * allt innan de äldre åren nåddes.
 *
 * Lösningen är två pass:
 *
 *   PASS 1 - TÄCKNING: varje saknat prioriterat år får ETT försök, i
 *            prioritetsordning, innan något år får ett andra.
 *   PASS 2 - DJUP:     återstående budget läggs på de år som fortfarande
 *            saknar ett verifierat dokument, i samma prioritetsordning.
 *
 * Prioriteten är oförändrad (2025 → 2024 → 2023 → 2022). Det som ändras är
 * att prioritet inte längre betyder "får förbruka allt".
 *
 * Ren funktion - ingen databas, inget nätverk.
 */

export interface CoverageTarget {
  documentType: DocumentType;
  fiscalYear: number;
}

export type SearchPass = 'COVERAGE' | 'DEPTH';

/** Den budget ETT mål får - täckning plus eventuell fördjupning. */
export interface TargetBudget {
  target: CoverageTarget;
  /** Totalt antal sökfrågor målet får använda. */
  queryBudget: number;
  /** Hur mycket som kommer från täckningspasset (alltid 0 eller 1). */
  coverageQueries: number;
  /** Hur mycket som kommer från djuppasset. */
  depthQueries: number;
}

export interface CoveragePlanInput {
  /** Aktiva mål i prioritetsordning, som pipelinen redan räknat fram. */
  targets: readonly CoverageTarget[];
  /** Total sökbudget för denna förening. */
  totalBudget: number;
}

export interface CoveragePlan {
  /** Mål som får minst en fråga, i prioritetsordning. */
  budgets: TargetBudget[];
  /** Mål som inte fick plats alls inom budgeten. */
  unreachedTargets: CoverageTarget[];
  coverageBudgetUsed: number;
  depthBudgetUsed: number;
}

/**
 * Fördelar budgeten över målen.
 *
 * PASS 1 (täckning): varje mål får en fråga, i prioritetsordning, så långt
 * budgeten räcker. Det är detta som gör att 2023 och 2022 inte längre kan
 * svältas ut av 2025.
 *
 * PASS 2 (djup): det som blir över delas ut varv för varv, fortfarande i
 * prioritetsordning - så 2025 får sin andra fråga före 2024:s andra.
 *
 * Varje mål körs sedan EN gång med sin totala budget. Att i stället köra
 * samma mål flera gånger skulle bara upprepa samma sökfråga, eftersom
 * frågelistan byggs om från början vid varje anrop.
 */
export function planYearCoverage(input: CoveragePlanInput): CoveragePlan {
  const budgets: TargetBudget[] = [];
  const unreached: CoverageTarget[] = [];
  let remaining = Math.max(0, Math.floor(input.totalBudget));

  // PASS 1 - täckning: en fråga per mål.
  for (const target of input.targets) {
    if (remaining <= 0) {
      unreached.push(target);
      continue;
    }
    budgets.push({
      target,
      queryBudget: 1,
      coverageQueries: 1,
      depthQueries: 0,
    });
    remaining -= 1;
  }
  const coverageUsed = budgets.length;

  // PASS 2 - djup: dela ut resten varv för varv, i prioritetsordning.
  let depthUsed = 0;
  while (remaining > 0 && budgets.length > 0) {
    let spentThisRound = 0;
    for (const b of budgets) {
      if (remaining <= 0) break;
      b.queryBudget += 1;
      b.depthQueries += 1;
      remaining -= 1;
      depthUsed += 1;
      spentThisRound += 1;
    }
    if (spentThisRound === 0) break;
  }

  return {
    budgets,
    unreachedTargets: unreached,
    coverageBudgetUsed: coverageUsed,
    depthBudgetUsed: depthUsed,
  };
}

export function sameTarget(a: CoverageTarget, b: CoverageTarget): boolean {
  return a.documentType === b.documentType && a.fiscalYear === b.fiscalYear;
}

/**
 * Filtrerar bort försök vars mål redan blivit uppfyllt.
 *
 * Anropas löpande under körningen: så snart ett verifierat dokument hittats
 * för en (typ, år) ska inga fler frågor läggas på just det målet - budgeten
 * går vidare till nästa. Detta är den befintliga early-stop-policyn,
 * uttryckt per mål i stället för per dokumenttyp.
 */
export function shouldSkipTarget(
  target: CoverageTarget,
  satisfied: ReadonlySet<string>,
): boolean {
  return satisfied.has(targetKey(target));
}

export function targetKey(target: CoverageTarget): string {
  return `${target.documentType}:${target.fiscalYear}`;
}

/** Per-år-telemetri (BRF-108 krav 23). */
export interface YearTelemetry {
  fiscalYear: number;
  documentType: DocumentType;
  /** Fick målet ett verkligt försök? Avgör om UI får säga att året kontrollerades. */
  coverageAttempted: boolean;
  searchRequests: number;
  resultsReceived: number;
  resultsFilteredPreFetch: number;
  resultsFetched: number;
  documentCandidates: number;
  verifiedDocuments: number;
  blockedDocuments: number;
}

export function emptyYearTelemetry(target: CoverageTarget): YearTelemetry {
  return {
    fiscalYear: target.fiscalYear,
    documentType: target.documentType,
    coverageAttempted: false,
    searchRequests: 0,
    resultsReceived: 0,
    resultsFilteredPreFetch: 0,
    resultsFetched: 0,
    documentCandidates: 0,
    verifiedDocuments: 0,
    blockedDocuments: 0,
  };
}

/**
 * De år som FAKTISKT kontrollerades.
 *
 * BRF-107/Dalen visade att aktivitetsloggen kunde säga "Söker årsredovisning
 * 2025, 2024, 2023, 2022" medan bara tre anrop gjordes - alltså fick två av
 * åren aldrig ett försök. Ett meddelande om vad som kontrollerats måste
 * byggas av denna funktion, aldrig av listan över saknade år.
 */
export function attemptedFiscalYears(
  telemetry: readonly YearTelemetry[],
): number[] {
  return [
    ...new Set(
      telemetry.filter((t) => t.coverageAttempted).map((t) => t.fiscalYear),
    ),
  ].sort((a, b) => b - a);
}
