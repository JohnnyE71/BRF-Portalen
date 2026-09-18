/**
 * BRF-134 STEG 5 — ren, testbar safety-utvärdering (inga Prisma-/Nest-
 * beroenden) körd efter varje dry-run, innan en operatör tillåts fortsätta
 * med apply. Trösklarna är MEDVETET satta utifrån redan observerad,
 * verklig projektdata (BRF-131/132s Pilot C-batchar, 25 mål vardera):
 * IDENTITY_CONFLICT låg på 0-4 %, ERROR/SOURCE_UNAVAILABLE låg på 0 % i
 * samtliga hittills körda kontrollerade batchar. Ett hopp långt över detta
 * mönster är ett tecken på något systematiskt fel (t.ex. ett Lantmäteriet-
 * avbrott som ger falska UNRESOLVED-svar), inte bara "otur" - se
 * docs/ARCHITECTURE.md BRF-134 för den fullständiga motiveringen.
 */

export interface PopulationSafetyCounts {
  targetCount: number;
  enrichmentCount: number;
  structuralCount: number;
  conflictCount: number;
  noChangeCount: number;
  unavailableCount: number;
  errorCount: number;
  skippedCount: number;
}

export interface PopulationSafetyThresholds {
  /** IDENTITY_CONFLICT är historiskt 0-4 % av en batch - en hög andel tyder på ett systematiskt fel, inte enskilda, förväntade konflikter. */
  maxConflictRatio: number;
  /** ERROR har historiskt varit 0 % - ett tekniskt genombrottsfel i flera mål samtidigt är ett driftsproblem, inte tur. */
  maxErrorRatio: number;
  /** SOURCE_UNAVAILABLE > hälften av en batch tyder på att Lantmäteriet-kedjan är nere, inte enskilda, transienta missar. */
  maxUnavailableRatio: number;
}

/** BRF-134 STEG 5 — dokumenterat vald baseline, se moduldoc ovan. */
export const DEFAULT_POPULATION_SAFETY_THRESHOLDS: PopulationSafetyThresholds =
  {
    maxConflictRatio: 0.2,
    maxErrorRatio: 0.2,
    maxUnavailableRatio: 0.5,
  };

export interface PopulationSafetyEvaluation {
  pass: boolean;
  reasons: string[];
  thresholds: PopulationSafetyThresholds;
  counts: PopulationSafetyCounts;
}

/**
 * STEG 5/16 — ren utvärderingsfunktion. Räknar ALDRIG om något själv - tar
 * emot de redan aggregerade räknarna (som i sin tur alltid är en summa av
 * `PopulationRunTarget`-radernas faktiska klassificering, aldrig ett
 * fristående räknat värde - se `PopulationRun`s moduldoc i schema.prisma).
 */
export function evaluatePopulationSafety(
  counts: PopulationSafetyCounts,
  thresholds: PopulationSafetyThresholds = DEFAULT_POPULATION_SAFETY_THRESHOLDS,
): PopulationSafetyEvaluation {
  const reasons: string[] = [];

  if (counts.targetCount === 0) {
    reasons.push('Batchen har inga mål - inget att utvärdera.');
    return { pass: false, reasons, thresholds, counts };
  }

  const conflictRatio = counts.conflictCount / counts.targetCount;
  if (conflictRatio > thresholds.maxConflictRatio) {
    reasons.push(
      `IDENTITY_CONFLICT-andelen (${counts.conflictCount}/${counts.targetCount} = ${(conflictRatio * 100).toFixed(0)} %) överskrider tröskeln (${(thresholds.maxConflictRatio * 100).toFixed(0)} %) - tyder på ett systematiskt fel, inte enskilda, förväntade konflikter.`,
    );
  }

  const errorRatio = counts.errorCount / counts.targetCount;
  if (errorRatio > thresholds.maxErrorRatio) {
    reasons.push(
      `ERROR-andelen (${counts.errorCount}/${counts.targetCount} = ${(errorRatio * 100).toFixed(0)} %) överskrider tröskeln (${(thresholds.maxErrorRatio * 100).toFixed(0)} %) - tyder på ett tekniskt driftsproblem.`,
    );
  }

  const unavailableRatio = counts.unavailableCount / counts.targetCount;
  if (unavailableRatio > thresholds.maxUnavailableRatio) {
    reasons.push(
      `SOURCE_UNAVAILABLE-andelen (${counts.unavailableCount}/${counts.targetCount} = ${(unavailableRatio * 100).toFixed(0)} %) överskrider tröskeln (${(thresholds.maxUnavailableRatio * 100).toFixed(0)} %) - tyder på att Lantmäteriet-kedjan är otillgänglig.`,
    );
  }

  const accountedFor =
    counts.enrichmentCount +
    counts.structuralCount +
    counts.conflictCount +
    counts.noChangeCount +
    counts.unavailableCount +
    counts.errorCount +
    counts.skippedCount;
  if (accountedFor !== counts.targetCount) {
    reasons.push(
      `Målantal stämmer inte: ${counts.targetCount} mål men klassificeringarna summerar till ${accountedFor} - en okänd/oväntad klassificering förekom.`,
    );
  }

  return { pass: reasons.length === 0, reasons, thresholds, counts };
}
