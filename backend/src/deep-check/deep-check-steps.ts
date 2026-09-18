/**
 * BRF-100: stegmodellen för Deep Check.
 *
 * Deep Check är en ORKESTRERING av redan befintliga tjänster - denna fil äger
 * bara stegens ORDNING, deras utfallsklassificering och reglerna för när ett
 * fel får stoppa körningen. Ingen datainsamlingslogik bor här.
 *
 * Skillnaden mot `BrfEnrichmentRun` (BRF-059/060) är avsiktlig och strukturell:
 * enrichment-motorn är STEG-MAJOR över MÅNGA BRF (kör steg 1 för alla, sedan
 * steg 2 för alla), medan Deep Check är BRF-MAJOR över ETT ENDA objekt (kör
 * samtliga steg för en förening, i ordning). De två kan därför inte dela
 * körningsmodell utan att den ena förvanskar den andras semantik.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

export const DEEP_CHECK_STEPS = [
  'IDENTITY',
  'BOLAGSVERKET',
  'SCB',
  'EXISTING_SOURCES',
  'WEBSITE',
  'MANAGER',
  'BROKER',
  'ANNUAL_REPORTS',
  'BOARD',
  'CONTACT',
  'TELECOM',
  'COMPARISON',
] as const;

export type DeepCheckStep = (typeof DEEP_CHECK_STEPS)[number];

export const DEEP_CHECK_STEP_LABELS: Record<DeepCheckStep, string> = {
  IDENTITY: 'Identitet',
  BOLAGSVERKET: 'Bolagsverket',
  SCB: 'SCB',
  EXISTING_SOURCES: 'Befintliga källor',
  WEBSITE: 'BRF-webbplats',
  MANAGER: 'Förvaltare',
  BROKER: 'Mäklarsidor',
  ANNUAL_REPORTS: 'Årsredovisningar',
  BOARD: 'Styrelse',
  CONTACT: 'Kontaktuppgifter',
  TELECOM: 'TV/bredband',
  COMPARISON: 'Jämförelse och sammanställning',
};

export const TOTAL_DEEP_CHECK_STEPS = DEEP_CHECK_STEPS.length;

export function deepCheckStepNumber(step: DeepCheckStep): number {
  return DEEP_CHECK_STEPS.indexOf(step) + 1;
}

// ---------------------------------------------------------------------------
// DEL 40 — utfall per steg och felisolering.
// ---------------------------------------------------------------------------

export type StepOutcome = 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'SKIPPED';

export interface StepResult {
  step: DeepCheckStep;
  outcome: StepOutcome;
  startedAt: Date;
  completedAt: Date;
  externalRequests: number;
  findings: number;
  errors: string[];
  warnings: string[];
  note: string | null;
}

/**
 * DEL 40. Ett steg som gjorde en del av sitt arbete men stötte på ett fel är
 * PARTIAL, inte FAILED - poängen är att en enskild källas timeout aldrig får
 * kasta bort de fynd som redan hämtats från andra källor.
 *
 * Ett steg utan fel men också utan fynd är SUCCESS, inte SKIPPED: att en
 * förening bevisligen saknar mäklarannonser är ett giltigt, informativt
 * resultat. SKIPPED är reserverat för steg som aldrig kördes.
 */
export function classifyStepOutcome(params: {
  attempted: boolean;
  errors: readonly string[];
  producedAnyResult: boolean;
}): StepOutcome {
  if (!params.attempted) return 'SKIPPED';
  if (params.errors.length === 0) return 'SUCCESS';
  return params.producedAnyResult ? 'PARTIAL' : 'FAILED';
}

/**
 * DEL 40. Identitetskritiska fel stoppar alla EXTERNA steg - att fortsätta
 * hämta från externa källor utan att veta vilken förening det gäller kan bara
 * producera felattribuerade fynd (exakt den risk BRF-099B mätte konkret).
 *
 * Övriga fel isoleras: körningen fortsätter till nästa steg.
 */
export function isIdentityCriticalStep(step: DeepCheckStep): boolean {
  return step === 'IDENTITY';
}

export function shouldAbortRemainingSteps(result: StepResult): boolean {
  return (
    isIdentityCriticalStep(result.step) &&
    (result.outcome === 'FAILED' || result.outcome === 'SKIPPED')
  );
}

/**
 * Sammanvägt körningsutfall. En körning där ETT steg misslyckats men övriga
 * gått igenom är PARTIAL - aldrig FAILED, eftersom resultatet fortfarande
 * innehåller användbar information. FAILED reserveras för det fall där
 * identiteten inte kunde fastställas och därmed inget externt steg kördes.
 */
export function aggregateRunOutcome(
  results: readonly StepResult[],
): StepOutcome {
  if (results.length === 0) return 'SKIPPED';
  const identity = results.find((r) => r.step === 'IDENTITY');
  if (
    identity &&
    (identity.outcome === 'FAILED' || identity.outcome === 'SKIPPED')
  ) {
    return 'FAILED';
  }
  if (results.some((r) => r.outcome === 'FAILED' || r.outcome === 'PARTIAL')) {
    return 'PARTIAL';
  }
  return 'SUCCESS';
}

export function totalExternalRequests(results: readonly StepResult[]): number {
  return results.reduce((n, r) => n + r.externalRequests, 0);
}
