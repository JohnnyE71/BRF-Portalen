import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
} from '../../generated/prisma/client';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';

/**
 * BRF-054 DEL 1-2: serverstyrd klassificering av vilka BrfCandidate som är
 * "uppenbart säkra" nog att bulk-godkännas utan individuell mänsklig
 * granskning. Samma princip som `board-apply-eligibility.ts` (BRF-049):
 * frontend litar ALDRIG på sitt eget urval, backend beräknar detta på nytt
 * varje gång - både när "Markera säkra kandidater" visas OCH direkt innan
 * varje faktisk approve()+promote() i `startBulkApproval()`.
 *
 * Denna lista får INTE tunnas ut utan ett uttryckligt, nytt sprintbeslut
 * (samma regel som §1 i board-apply-eligibility.ts).
 */
export type BulkApprovalBlockReason =
  | 'NOT_PENDING'
  | 'INVALID_ORGANISATION_NUMBER'
  | 'NEGATIVE_BOLAGSVERKET_VERIFICATION'
  | 'NOT_VERIFIED_AS_BRF'
  | 'IDENTITY_CONFLICT'
  | 'LOW_IDENTITY_CONFIDENCE'
  | 'SVENSKBRF_ONLY_INSUFFICIENT'
  // BRF-056 DEL 3: två nya, mer specifika underorsaker för SvenskBRF-only -
  // ersätter INTE SVENSKBRF_ONLY_INSUFFICIENT (som nu betyder specifikt
  // "aldrig geografiskt granskad, eller granskad utan säkert resultat"),
  // utan särskiljer de fall där en riktad geografisk kontroll (BRF-055B)
  // gav ett annat, konkret utfall.
  | 'SVENSKBRF_ONLY_OTHER_MUNICIPALITY'
  | 'SVENSKBRF_ONLY_SOURCE_DATA_ERROR'
  | 'EXISTING_BRF';

export type BulkApprovalEligibility =
  | { eligible: true }
  | { eligible: false; blockReason: BulkApprovalBlockReason };

const ELIGIBLE_IDENTITY_CONFIDENCE: ReadonlySet<IdentityConfidence> = new Set([
  IdentityConfidence.VERY_HIGH,
  IdentityConfidence.HIGH,
]);

export interface BulkApprovalEligibilityInput {
  candidateStatus: BrfCandidateStatus;
  organisationNumber: string | null;
  verificationOutcome: BrfCandidateVerificationOutcome | null;
  nameConflict: boolean;
  identityConfidence: IdentityConfidence;
  scbObservedAt: Date | null;
  svenskBrfObservedAt: Date | null;
  // BRF-056 DEL 1/3: mänskligt/verifierat geografiskt beslut (BRF-055B) -
  // `null` = aldrig geografiskt granskad, behandlas identiskt med
  // INSUFFICIENT_EVIDENCE nedan (§1 - ingen fuzzy-slutsats från frånvaro av
  // data). Optional (inte bara `| null`) så att äldre anropsplatser/tester
  // som ännu inte känner till fältet fortsätter kompilera oförändrat.
  geographicVerificationStatus?: GeographicVerificationStatus | null;
}

/**
 * `existingBrfOrgNumbers` - normaliserade org.nr som REDAN finns som en
 * riktig `Brf`-rad (batchad uppslagning av anroparen, se
 * `BrfCandidateService.computeBulkEligibility()` - EN fråga för hela
 * urvalet, inte en fråga per kandidat).
 */
export function computeBulkApprovalEligibility(
  candidate: BulkApprovalEligibilityInput,
  existingBrfOrgNumbers: ReadonlySet<string>,
): BulkApprovalEligibility {
  // DEL 1: "kandidaten är fortfarande i ett godkännbart statusläge" -
  // täcker samtidigt DUPLICATE/IMPORTED/REJECTED/IDENTITY_CONFLICT-status
  // (samtliga ANDRA värden än PENDING är per definition inte längre
  // väntande på ett förstagångsbeslut).
  if (candidate.candidateStatus !== BrfCandidateStatus.PENDING) {
    return { eligible: false, blockReason: 'NOT_PENDING' };
  }

  const normalizedOrgNumber = candidate.organisationNumber
    ? normalizeOrgNumberDigits(candidate.organisationNumber)
    : null;
  if (!normalizedOrgNumber || normalizedOrgNumber.length !== 10) {
    return { eligible: false, blockReason: 'INVALID_ORGANISATION_NUMBER' };
  }

  // DEL 1: "ingen befintlig Brf med samma organisationsnummer" - promote()
  // hanterar redan detta säkert (länkar istället för att skapa en
  // dubblett), men en TRÄFF här betyder att detta inte längre är en NY
  // förening - hör hemma i manuell granskning, inte i en tyst bulk-länkning.
  if (existingBrfOrgNumbers.has(normalizedOrgNumber)) {
    return { eligible: false, blockReason: 'EXISTING_BRF' };
  }

  if (
    candidate.verificationOutcome === BrfCandidateVerificationOutcome.NOT_BRF
  ) {
    return {
      eligible: false,
      blockReason: 'NEGATIVE_BOLAGSVERKET_VERIFICATION',
    };
  }
  if (
    candidate.verificationOutcome ===
    BrfCandidateVerificationOutcome.IDENTITY_CONFLICT
  ) {
    return { eligible: false, blockReason: 'IDENTITY_CONFLICT' };
  }
  if (
    candidate.verificationOutcome !==
    BrfCandidateVerificationOutcome.VERIFIED_BRF
  ) {
    // NOT_FOUND / LOOKUP_ERROR / NOT_VERIFIABLE / null (aldrig verifierad).
    return { eligible: false, blockReason: 'NOT_VERIFIED_AS_BRF' };
  }

  // §6: sekundär, ALDRIG identitetsavgörande i vanlig granskning - men i
  // BULK-sammanhang (ingen människa tittar på varje rad) är en olöst
  // namnkonflikt exakt den typen av avvikelse som ska stoppa i kön.
  if (candidate.nameConflict) {
    return { eligible: false, blockReason: 'IDENTITY_CONFLICT' };
  }

  if (!ELIGIBLE_IDENTITY_CONFIDENCE.has(candidate.identityConfidence)) {
    return { eligible: false, blockReason: 'LOW_IDENTITY_CONFIDENCE' };
  }

  // BRF-054 DEL 1 / BRF-056 DEL 3: "SVENSKBRF-ONLY ska INTE automatiskt
  // betraktas som lika säker som SCB + Bolagsverket" - en kandidat som
  // ALDRIG observerats av SCB saknar den starkaste, officiella
  // populationskällan (se KÄLLSTRATEGI/BRF-052). BRF-055B/BRF-056 lägger nu
  // till EN smal, säker alternativ väg: om en riktad geografisk kontroll
  // (BRF-055B DEL 3-4) explicit har bekräftat att kandidaten hör hemma i
  // den sökta kommunen, väger det upp avsaknaden av en SCB-observation.
  // Ingen fuzzy kommunmatchning, ingen slutsats enbart från postnummer eller
  // SvenskBRF:s egen katalogkommun - ENDAST ett redan persisterat,
  // explicit `CONFIRMED_TARGET_MUNICIPALITY`-beslut räcker.
  if (!candidate.scbObservedAt && candidate.svenskBrfObservedAt) {
    switch (candidate.geographicVerificationStatus) {
      case GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY:
        break; // faller igenom - eligible, förutsatt att inget ovanstående villkor redan blockerat
      case GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY:
        return {
          eligible: false,
          blockReason: 'SVENSKBRF_ONLY_OTHER_MUNICIPALITY',
        };
      case GeographicVerificationStatus.SOURCE_DATA_ERROR:
        return {
          eligible: false,
          blockReason: 'SVENSKBRF_ONLY_SOURCE_DATA_ERROR',
        };
      case GeographicVerificationStatus.INSUFFICIENT_EVIDENCE:
      default:
        // `default` täcker `null`/`undefined` - "aldrig geografiskt
        // granskad" behandlas identiskt med "granskad men oklart utfall".
        return { eligible: false, blockReason: 'SVENSKBRF_ONLY_INSUFFICIENT' };
    }
  }

  return { eligible: true };
}
