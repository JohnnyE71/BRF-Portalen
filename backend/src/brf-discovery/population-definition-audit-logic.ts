/**
 * BRF-096A: REN, testbar logik för populationsdefinitions-auditen (SCB-
 * referenspopulation vs juridiskt aktiva BRF:er vs BRF-Portalens egen
 * population). INGEN databas-/nätverksåtkomst i denna fil - se
 * `pilot/population-definition-audit.pilot.cli.ts` för I/O-delen (samma
 * BRF-084A/BRF-094-separation).
 */

/** DEL 8: de tre (plus två) begrepp sprintuppdraget kräver att vi håller isär. */
export type PopulationConcept =
  | 'SCB_REFERENCE_POPULATION'
  | 'LEGAL_ACTIVE_BRF_POPULATION'
  | 'BRF_PORTAL_REGISTERED_POPULATION';

/** DEL 31: säker kvotberäkning - null vid nämnare=0, aldrig NaN/Infinity, aldrig gissad precision. */
export function safeRatioPercent(
  numerator: number,
  denominator: number,
): number | null {
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

export interface MunicipalityComparisonInput {
  municipality: string;
  portalTotal: number;
  verifiedActive: number;
  scbReference: number | null;
}

export interface MunicipalityComparisonResult extends MunicipalityComparisonInput {
  portalToScbPercent: number | null;
  activeToScbPercent: number | null;
}

/** DEL 10: EN delad beräkning istället för att varje anropsställe (rapport, framtida UI) räknar om kvoterna själv. */
export function computeMunicipalityComparison(
  input: MunicipalityComparisonInput,
): MunicipalityComparisonResult {
  const denom = input.scbReference ?? 0;
  return {
    ...input,
    portalToScbPercent: safeRatioPercent(input.portalTotal, denom),
    activeToScbPercent: safeRatioPercent(input.verifiedActive, denom),
  };
}

// ---------------------------------------------------------------------------
// DEL 13: OUTSIDE-SCB-klassificering - ENDAST från redan lagrad evidens
// (ScbPopulationDiscrepancyCheck.reasonCode m.fl.), ALDRIG en ny SCB-
// uppslagning. Se STOPPREGEL: "Inga nya SCB-lookups per BRF i denna sprint."
// ---------------------------------------------------------------------------

export type OutsideScbReason =
  | 'SCB_STATUS_POPULATION_EXCLUDED'
  | 'SCB_OTHER_MUNICIPALITY'
  | 'SCB_NOT_PRESENT'
  | 'OTHER_EXPLAINED'
  | 'UNEXPLAINED';

/**
 * DEL 13: mappar `ScbPopulationDiscrepancyCheck.reasonCode` (redan
 * existerande, av BRF-023C2/BRF-079/080 satta koder) till sprintuppdragets
 * begreppsvokabulär - INGEN ny bedömning görs, bara en namnöversättning.
 * En okänd/ej tidigare observerad reasonCode mappas ALDRIG gissningsvis -
 * UNEXPLAINED är den enda säkra defaulten.
 */
export function classifyOutsideScbReason(
  storedReasonCode: string | null,
): OutsideScbReason {
  switch (storedReasonCode) {
    case 'INACTIVE':
      return 'SCB_STATUS_POPULATION_EXCLUDED';
    case 'DIFFERENT_MUNICIPALITY':
      return 'SCB_OTHER_MUNICIPALITY';
    case 'NOT_FOUND_IN_SCB':
      return 'SCB_NOT_PRESENT';
    case null:
      return 'UNEXPLAINED';
    default:
      return 'OTHER_EXPLAINED';
  }
}

export function computeExplanationRate(reasons: readonly OutsideScbReason[]): {
  explained: number;
  unexplained: number;
  total: number;
  explainedPercent: number | null;
} {
  const unexplained = reasons.filter((r) => r === 'UNEXPLAINED').length;
  const explained = reasons.length - unexplained;
  return {
    explained,
    unexplained,
    total: reasons.length,
    explainedPercent: safeRatioPercent(explained, reasons.length),
  };
}

// ---------------------------------------------------------------------------
// DEL 19: illustrativ nationell extrapolering - MÅSTE alltid vara explicit
// märkt, ALDRIG presenterad som ett facit.
// ---------------------------------------------------------------------------

export interface IllustrativeExtrapolation {
  label: 'ILLUSTRATIVE_EXTRAPOLATION';
  value: number;
  basis: string;
}

export function computeIllustrativeExtrapolation(
  scbNationalReference: number,
  sampleRatioPercent: number,
  basisDescription: string,
): IllustrativeExtrapolation {
  return {
    label: 'ILLUSTRATIVE_EXTRAPOLATION',
    value: Math.round(scbNationalReference * (sampleRatioPercent / 100)),
    basis: basisDescription,
  };
}

// ---------------------------------------------------------------------------
// DEL 22/23: UI-textaudit - klassificerar om en etikett/beräkning riskerar
// att blanda ihop två olika populationsbegrepp.
// ---------------------------------------------------------------------------

export function isLabelMisleading(labelText: string): boolean {
  const lower = labelText.toLowerCase();
  // "alla brf i sverige" / "samtliga brf" påstår en fullständighet ingen av
  // våra tre begrepp (SCB-referens/juridiskt aktiva/portal-registrerade)
  // faktiskt kan garantera ensamt.
  return (
    lower.includes('alla brf i sverige') ||
    lower.includes('samtliga brf i sverige') ||
    lower.includes('alla bostadsrättsföreningar i sverige')
  );
}
