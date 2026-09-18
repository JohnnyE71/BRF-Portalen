/**
 * BRF-080: ren, deterministisk klassificering av EN kandidats faktiska
 * SCB-medlemskap - "finns detta organisationsnummer i den SCB-population
 * som portalens Göteborg-täckning jämförs mot, och om inte, varför?".
 *
 * Bygger MEDVETET OVANPÅ, aldrig vid sidan av, den redan etablerade och
 * produktionsverifierade `classifyPopulationDiscrepancy()` (BRF-023C2) -
 * SAMMA fyra filterkriterier (Företagsstatus=1, Registreringsstatus=1,
 * Juridisk form=53, SätesKommun=vald kommun), SAMMA prioritetsordning.
 * Detta lägger bara till EN sak `classifyPopulationDiscrepancy()` inte
 * själv uttrycker: en explicit "INCLUDED"-bucket för fallet att samtliga
 * fyra kriterier faktiskt är uppfyllda (det fallet `classifyPopulationDiscrepancy`
 * själv klassificerar som `SOURCE_DATA_CONFLICT`, eftersom DEN funktionen
 * förutsätter att posten INTE ingick i en separat kommun-hämtning - ett
 * antagande som inte gäller här, en riktad per-org.nr-uppslagning).
 *
 * Se CLAUDE.md/ARCHITECTURE.md (BRF-072A) - en delad urvals-/
 * klassificeringsfunktion återanvänds, ingen parallell omimplementation.
 */

import {
  classifyPopulationDiscrepancy,
  PopulationDiscrepancyClassification,
  ScbOrgLookupResult,
} from './population-discrepancy';

export type ScbMembershipBucket =
  | 'SCB_GOTEBORG_INCLUDED' // A
  | 'SCB_OTHER_MUNICIPALITY' // B
  | 'SCB_STATUS_POPULATION_EXCLUDED' // C - INACTIVE eller NOT_REGISTERED
  | 'SCB_OTHER_FILTER_EXCLUDED' // D - WRONG_LEGAL_FORM
  | 'SCB_NOT_PRESENT' // E
  | 'SCB_UNKNOWN'; // F - ORG_NUMBER_MISMATCH/SOURCE_DATA_CONFLICT/UNKNOWN

export interface ScbMembershipResult {
  bucket: ScbMembershipBucket;
  /** null ENDAST för SCB_GOTEBORG_INCLUDED - annars den underliggande, redan etablerade diskrepansklassificeringen. */
  discrepancy: PopulationDiscrepancyClassification | null;
}

const REQUIRED_JURIDISK_FORM_KOD = '53';
const REQUIRED_FORETAGSSTATUS_KOD = '1';
const REQUIRED_REGISTRERINGSSTATUS_KOD = '1';

function isFullScbMatch(
  requestedOrganisationNumber: string,
  expectedMunicipalityCode: string,
  scbResult: ScbOrgLookupResult | null,
): boolean {
  if (!scbResult) return false;
  return (
    scbResult.scbOrganisationNumber === requestedOrganisationNumber &&
    scbResult.juridiskFormKod === REQUIRED_JURIDISK_FORM_KOD &&
    scbResult.sateskommunKod === expectedMunicipalityCode &&
    scbResult.registreringsstatusKod === REQUIRED_REGISTRERINGSSTATUS_KOD &&
    scbResult.foretagsstatusKod === REQUIRED_FORETAGSSTATUS_KOD
  );
}

function mapReasonCodeToBucket(
  reasonCode: PopulationDiscrepancyClassification['reasonCode'],
): ScbMembershipBucket {
  switch (reasonCode) {
    case 'DIFFERENT_MUNICIPALITY':
      return 'SCB_OTHER_MUNICIPALITY';
    case 'INACTIVE':
    case 'NOT_REGISTERED':
      return 'SCB_STATUS_POPULATION_EXCLUDED';
    case 'WRONG_LEGAL_FORM':
      return 'SCB_OTHER_FILTER_EXCLUDED';
    case 'NOT_FOUND_IN_SCB':
      return 'SCB_NOT_PRESENT';
    // ORG_NUMBER_MISMATCH, SOURCE_DATA_CONFLICT, UNKNOWN: genuint
    // oförklarade/motstridiga svar - kräver manuell utredning, klassas
    // ALDRIG som en av de förklarade buckets ovan.
    default:
      return 'SCB_UNKNOWN';
  }
}

/**
 * EXAKT en bucket per anrop (aldrig dubbelräkning) - `isFullScbMatch()`
 * körs FÖRST; endast om den är false delegeras till
 * `classifyPopulationDiscrepancy()` (som annars, för ett fullt matchande
 * svar, hade gett den missvisande `SOURCE_DATA_CONFLICT`).
 */
export function classifyScbMembership(params: {
  requestedOrganisationNumber: string;
  expectedMunicipalityCode: string;
  expectedMunicipalityName: string;
  scbResult: ScbOrgLookupResult | null;
}): ScbMembershipResult {
  const {
    requestedOrganisationNumber,
    expectedMunicipalityCode,
    expectedMunicipalityName,
    scbResult,
  } = params;

  if (
    isFullScbMatch(
      requestedOrganisationNumber,
      expectedMunicipalityCode,
      scbResult,
    )
  ) {
    return { bucket: 'SCB_GOTEBORG_INCLUDED', discrepancy: null };
  }

  const discrepancy = classifyPopulationDiscrepancy({
    requestedOrganisationNumber,
    expectedMunicipalityCode,
    expectedMunicipalityName,
    scbResult,
  });
  return { bucket: mapReasonCodeToBucket(discrepancy.reasonCode), discrepancy };
}

// ---------------------------------------------------------------------------
// DEL 22-23: policyalternativ + hypotetisk täckningssimulering.
// ---------------------------------------------------------------------------

export type PromotionPolicy =
  'A_STRICT_SCB_MEMBERSHIP' | 'B_OFFICIAL_ACTIVE_BRF' | 'C_HYBRID';

export interface PolicySimulationInput {
  /** Antal kandidater som klarar SAMTLIGA interna kontroller (BRF-079 SAFE_ACTIVE_NEW_BRF). */
  safeInternalCount: number;
  /** Delmängd av safeInternalCount vars org.nr SCB SJÄLV bekräftar som Göteborg-BRF (SCB_GOTEBORG_INCLUDED). */
  scbGoteborgIncludedCount: number;
  currentRegisteredGoteborg: number;
  scbOfficialPopulation: number;
}

export interface PolicySimulationResult {
  policy: PromotionPolicy;
  eligibleCandidates: number;
  /** Endast för C: hur många av de eligible som kvalar in automatiskt (SCB-bekräftade) resp. kräver manuell granskning. */
  autoReadyCandidates: number | null;
  manualReviewCandidates: number | null;
  hypotheticalTotal: number;
  hypotheticalCoveragePercent: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * DEL 22/23: rena beräkningar, INGEN databasåtkomst, INGEN skrivning -
 * ren simulering av "om policy X tillämpades fullt ut, vad skulle hända".
 */
export function simulatePromotionPolicies(
  input: PolicySimulationInput,
): PolicySimulationResult[] {
  const {
    safeInternalCount,
    scbGoteborgIncludedCount,
    currentRegisteredGoteborg,
    scbOfficialPopulation,
  } = input;

  function toResult(
    policy: PromotionPolicy,
    eligibleCandidates: number,
    autoReadyCandidates: number | null,
    manualReviewCandidates: number | null,
  ): PolicySimulationResult {
    const hypotheticalTotal = currentRegisteredGoteborg + eligibleCandidates;
    return {
      policy,
      eligibleCandidates,
      autoReadyCandidates,
      manualReviewCandidates,
      hypotheticalTotal,
      hypotheticalCoveragePercent:
        scbOfficialPopulation > 0
          ? round1((hypotheticalTotal / scbOfficialPopulation) * 100)
          : 0,
    };
  }

  return [
    toResult('A_STRICT_SCB_MEMBERSHIP', scbGoteborgIncludedCount, null, null),
    toResult('B_OFFICIAL_ACTIVE_BRF', safeInternalCount, null, null),
    toResult(
      'C_HYBRID',
      safeInternalCount,
      scbGoteborgIncludedCount,
      safeInternalCount - scbGoteborgIncludedCount,
    ),
  ];
}
