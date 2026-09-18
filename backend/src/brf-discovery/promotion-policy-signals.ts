/**
 * BRF-081 DEL 1: EN delad funktion som härleder ett `PromotionPolicyInput`
 * (promotion-policy.ts) från REDAN LAGRAD `BrfCandidate`-data + REDAN
 * LAGRADE `ScbPopulationDiscrepancyCheck`-rader (BRF-080) - INGEN ny extern
 * hämtning, se STOPPREGEL. Detta är den ENDA platsen som mappar råa
 * databasfält till policy-indata - återanvänds av BÅDE
 * `promotion-review.service.ts` (backend-kön) OCH
 * `promotion-policy-report.pilot.cli.ts` (DEL 6/17/18/23-28-rapporterna),
 * så ingen av dem kan tysta driva isär (samma princip som BRF-072A).
 */

import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { classifyLegalForm } from './population-divergence-analysis';
import { isKnownScbOriginStatusText } from '../bolagsverket/scb-origin-status-guard';
import {
  ActivityStatusForPolicy,
  GeographicStatusForPolicy,
  PromotionPolicyInput,
  ScbCandidateMembershipStatus,
} from './promotion-policy';

/** Minsta nödvändiga fältdelmängd av `BrfCandidate` - matchar en typisk `select`. */
export interface PromotionSignalCandidateRow {
  organisationNumber: string | null;
  linkedBrfId: string | null;
  bolagsverketOrganisationForm: string | null;
  geographicVerificationStatus: string | null;
  sourceStatus: string | null;
  verifiedAt: Date | null;
  verificationOutcome: string | null;
}

/** Minsta nödvändiga fältdelmängd av `ScbPopulationDiscrepancyCheck`. */
export interface StoredScbCheckRow {
  reasonCode: string;
}

/**
 * DEL 26: `SOURCE_DATA_CONFLICT` betyder (se `population-discrepancy.ts`s
 * egen DEL 4-dokumentation) att SAMTLIGA fyra SCB-kriterier FAKTISKT var
 * uppfyllda vid uppslagstillfället - `classifyPopulationDiscrepancy()`
 * kallar detta missvisande så EFTERSOM den funktionen förutsätter att
 * posten INTE ingick i en kommun-hämtning (se scb-membership-
 * verification.ts, BRF-080, för samma korrigering vid själva
 * uppslagstillfället). Vid ÅTERLÄSNING av en redan lagrad rad måste samma
 * korrigering göras här.
 */
function mapStoredReasonCodeToMembership(
  reasonCode: string,
): ScbCandidateMembershipStatus {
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
    case 'SOURCE_DATA_CONFLICT':
      return 'SCB_INCLUDED_TARGET_MUNICIPALITY';
    // ORG_NUMBER_MISMATCH, UNKNOWN.
    default:
      return 'SCB_UNKNOWN';
  }
}

/**
 * DEL 26/BRF-078: `verifiedAt===null` täcker BÅDE "aldrig kontrollerad" OCH
 * ett tidigare FETCH_ERROR (som medvetet INTE skriver något, se
 * `applyActivityVerification()`s `case 'FETCH_ERROR'`) - de två är INTE
 * urskiljbara i lagrad data utan en ny kontroll (utanför denna sprints
 * mandat). Båda mappas till `NOT_YET_CHECKED` - ALDRIG implicit ACTIVE.
 * `verificationOutcome==='NOT_FOUND'` (satt vid `STATUS_MISSING`) särskiljs
 * som `UNCERTAIN`, inte ACTIVE.
 *
 * BRF-086 DEL A5/A8: `sourceStatus` delas mellan Bolagsverket och SCB (se
 * `scb-origin-status-guard.ts`s header för den fullständiga analysen) - ett
 * KÄNT SCB-ursprungsvärde (t.ex. "Är verksam") är INTE tillförlitlig
 * Bolagsverket-aktivitetsevidens och får ALDRIG tolkas som vare sig ACTIVE
 * eller INACTIVE. Ett sådant värde mappas till `NOT_YET_CHECKED` - SAMMA
 * konservativa bucket som "aldrig kontrollerad", eftersom det ur ett
 * Bolagsverket-aktivitetsperspektiv FAKTISKT ÄR just det (endast SCB har
 * yttrat sig, inte Bolagsverket).
 */
function deriveActivityStatus(
  candidate: PromotionSignalCandidateRow,
): ActivityStatusForPolicy {
  if (candidate.verificationOutcome === 'IDENTITY_CONFLICT')
    return 'IDENTITY_CONFLICT';
  if (candidate.verificationOutcome === 'NOT_FOUND') return 'UNCERTAIN';
  if (candidate.verifiedAt === null) return 'NOT_YET_CHECKED';
  if (isKnownScbOriginStatusText(candidate.sourceStatus))
    return 'NOT_YET_CHECKED';
  return candidate.sourceStatus === null ? 'ACTIVE' : 'INACTIVE';
}

function deriveGeographicStatus(
  candidate: PromotionSignalCandidateRow,
): GeographicStatusForPolicy {
  switch (candidate.geographicVerificationStatus) {
    case 'CONFIRMED_TARGET_MUNICIPALITY':
      return 'CONFIRMED_TARGET_MUNICIPALITY';
    case 'CONFIRMED_OTHER_MUNICIPALITY':
      return 'CONFIRMED_OTHER_MUNICIPALITY';
    case 'INSUFFICIENT_EVIDENCE':
      return 'INSUFFICIENT_EVIDENCE';
    case 'SOURCE_DATA_ERROR':
      return 'SOURCE_DATA_ERROR';
    default:
      return 'NOT_YET_CHECKED';
  }
}

export function derivePromotionPolicyInput(
  candidate: PromotionSignalCandidateRow,
  existingBrfOrgNumbers: ReadonlySet<string>,
  latestScbCheck: StoredScbCheckRow | null,
): PromotionPolicyInput {
  const normalizedOrgNumber = candidate.organisationNumber
    ? normalizeOrgNumberDigits(candidate.organisationNumber)
    : '';
  const hasValidOrgNumber = normalizedOrgNumber.length === 10;

  return {
    hasValidOrgNumber,
    hasExistingBrfOrgNrMatch:
      hasValidOrgNumber && existingBrfOrgNumbers.has(normalizedOrgNumber),
    isAlreadyLinked: candidate.linkedBrfId !== null,
    legalForm: classifyLegalForm(candidate.bolagsverketOrganisationForm),
    geographicStatus: deriveGeographicStatus(candidate),
    activityStatus: deriveActivityStatus(candidate),
    hasIdentityConflict: candidate.verificationOutcome === 'IDENTITY_CONFLICT',
    // BRF-084 DEL 1/2: NOT_BRF är ett REDAN, DEFINITIVT avgjort resultat -
    // kontrolleras som en EGEN, explicit signal (se `verifiedNotBrf` i
    // promotion-policy.ts), aldrig via en indirekt slutsats från `legalForm`
    // (en separat, text-baserad klassificering som INTE är en pålitlig
    // proxy för detta specifika Bolagsverket-utfall).
    verifiedNotBrf: candidate.verificationOutcome === 'NOT_BRF',
    scbMembership: latestScbCheck
      ? mapStoredReasonCodeToMembership(latestScbCheck.reasonCode)
      : 'SCB_NOT_YET_CHECKED',
    // BRF-084 DEL 1/3: `sourceConfirmationRequired` ska ENDAST vara true för
    // ett GENUINT olöst identitetsläge (aldrig kontrollerat, tekniskt fel,
    // eller "hittades inte") - ALDRIG för ett redan definitivt utfall åt
    // NÅGOTDERA hållet (`VERIFIED_BRF` ELLER `NOT_BRF`). Innan denna fix
    // fångade `!== 'VERIFIED_BRF'` felaktigt även `NOT_BRF` - se CLAUDE.md
    // för den permanenta regeln och DOKUMENTATION.md/BRF-084 för fallet.
    sourceConfirmationRequired:
      candidate.verificationOutcome !== 'VERIFIED_BRF' &&
      candidate.verificationOutcome !== 'NOT_BRF',
  };
}
