import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
} from '../../generated/prisma/client';
import { luhnCheck } from '../brf-import/parsers';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import {
  computeBulkApprovalEligibility,
  BulkApprovalEligibilityInput,
} from './bulk-approval-eligibility';

/**
 * BRF-076 DEL 13-18: read-only evidence-tier-klassificering av redan
 * insamlade, olösta `BrfCandidate`-rader (se `getCandidateMetrics()`,
 * BRF-075). Detta är ETT NYTT klassificeringslager OVANPÅ den redan
 * befintliga, testade `computeBulkApprovalEligibility()` (BRF-054/055/056)
 * - ALDRIG en parallell, egen tolkning av vad som är "säkert nog". Tier A
 * = EXAKT `computeBulkApprovalEligibility().eligible === true`, inga nya
 * eller sänkta gates (DEL 14: "Sänk inga gates för att öka antalet").
 * Tier B-E härleds från samma funktions redan existerande, strukturerade
 * `blockReason` - detta lager tolkar BARA om en blockering betyder "nästan
 * klar" (B), "saknar specifik evidens" (C), "aktiv konflikt" (D) eller
 * "ingen säker identitet alls" (E), det uppfinner ingen ny regel.
 */

export type EvidenceTier = 'A' | 'B' | 'C' | 'D' | 'E';

export type EvidenceTierLabel =
  | 'PROMOTION_READY'
  | 'STRONG_BUT_REVIEW'
  | 'NEEDS_VERIFICATION'
  | 'CONFLICT'
  | 'INSUFFICIENT_IDENTITY';

export const TIER_LABELS: Record<EvidenceTier, EvidenceTierLabel> = {
  A: 'PROMOTION_READY',
  B: 'STRONG_BUT_REVIEW',
  C: 'NEEDS_VERIFICATION',
  D: 'CONFLICT',
  E: 'INSUFFICIENT_IDENTITY',
};

export type MissingEvidenceReason =
  'GEOGRAPHY' | 'ADDRESS' | 'OFFICIAL_IDENTITY' | 'SOURCE_CONFIRMATION';

export type ConflictType =
  | 'ORGNR_CONFLICT'
  | 'NAME_CONFLICT'
  | 'MUNICIPALITY_CONFLICT'
  | 'ADDRESS_CONFLICT'
  | 'SOURCE_CONFLICT'
  // BRF-076 DEL 17: sprintuppdragets exempellista var uttryckligen inte
  // uttömmande ("Exempel") - Bolagsverkets EXPLICITA "detta är inte en
  // BRF"-svar är en verklig, observerad konflikttyp som inte naturligt
  // passar de fem exemplen ovan (det är varken en identitets-, namn-,
  // kommun-, adress- eller källkonflikt i strikt mening, men en lika hård
  // blockering).
  | 'VERIFICATION_NEGATIVE';

export interface EvidenceTierClassification {
  tier: EvidenceTier;
  tierLabel: EvidenceTierLabel;
  reason: string;
  missingEvidence?: MissingEvidenceReason[];
  conflictType?: ConflictType;
}

export interface UnresolvedCandidateTierInput extends BulkApprovalEligibilityInput {
  name: string;
}

const STRONG_IDENTITY_CONFIDENCE: ReadonlySet<IdentityConfidence> = new Set([
  IdentityConfidence.VERY_HIGH,
  IdentityConfidence.HIGH,
]);

/**
 * DEL 3: org.nr-klassificering - EN gemensam normalisering
 * (`normalizeOrgNumberDigits`, redan använd av Brf/BrfCandidate/
 * bulk-approval-eligibility.ts), ingen parallell logik.
 */
export type OrgNumberValidity =
  'VALID_ORGNR' | 'INVALID_ORGNR' | 'MISSING_ORGNR';

export function classifyOrgNumberValidity(
  organisationNumber: string | null,
): OrgNumberValidity {
  if (!organisationNumber) return 'MISSING_ORGNR';
  const normalized = normalizeOrgNumberDigits(organisationNumber);
  if (normalized.length !== 10 || !luhnCheck(normalized))
    return 'INVALID_ORGNR';
  return 'VALID_ORGNR';
}

/**
 * DEL 11: geografisk säkerhet. Återanvänder EXAKT samma princip som
 * `computeBulkApprovalEligibility()` redan bygger på (BRF-054/056): en
 * SCB-observation är i sig en kommun-scopad källa (SCB frågas per kommun)
 * och räknas därför som verifierad geografi UTAN ett separat
 * `geographicVerificationStatus`-beslut - det fältet finns specifikt för
 * SvenskBRF-only-fallet (BRF-056 DEL 1). Ingen ny extern geografisk
 * discovery körs - detta läser ENDAST redan persisterad data.
 */
export type GeographicConfidence =
  | 'VERIFIED_MUNICIPALITY'
  | 'SOURCE_MUNICIPALITY_ONLY'
  | 'CONFLICTING_MUNICIPALITY'
  | 'UNKNOWN_MUNICIPALITY';

export function classifyGeographicConfidence(candidate: {
  municipality: string | null;
  scbObservedAt: Date | null;
  svenskBrfObservedAt: Date | null;
  geographicVerificationStatus?: GeographicVerificationStatus | null;
}): GeographicConfidence {
  if (
    candidate.geographicVerificationStatus ===
      GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY ||
    candidate.geographicVerificationStatus ===
      GeographicVerificationStatus.SOURCE_DATA_ERROR
  ) {
    return 'CONFLICTING_MUNICIPALITY';
  }
  if (
    candidate.scbObservedAt ||
    candidate.geographicVerificationStatus ===
      GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY
  ) {
    return 'VERIFIED_MUNICIPALITY';
  }
  if (candidate.svenskBrfObservedAt && candidate.municipality) {
    return 'SOURCE_MUNICIPALITY_ONLY';
  }
  return 'UNKNOWN_MUNICIPALITY';
}

/**
 * DEL 13-18: huvudklassificeraren. `existingBrfOrgNumbers` ska vara EXAKT
 * samma batchade, normaliserade uppslagning som redan används av
 * `BrfCandidateService.getCandidateMetrics()`/`computeBulkEligibility()` -
 * anroparen ansvarar för att skicka in en färsk mängd (denna funktion gör
 * inga egna databasanrop, ren klassificering).
 */
export function classifyEvidenceTier(
  candidate: UnresolvedCandidateTierInput,
  existingBrfOrgNumbers: ReadonlySet<string>,
): EvidenceTierClassification {
  const orgValidity = classifyOrgNumberValidity(candidate.organisationNumber);
  if (orgValidity !== 'VALID_ORGNR') {
    return {
      tier: 'E',
      tierLabel: 'INSUFFICIENT_IDENTITY',
      reason:
        orgValidity === 'MISSING_ORGNR'
          ? 'Saknar organisationsnummer helt.'
          : 'Organisationsnumret är inte giltigt (fel format eller Luhn-kontroll misslyckades).',
    };
  }

  const eligibility = computeBulkApprovalEligibility(
    candidate,
    existingBrfOrgNumbers,
  );
  if (eligibility.eligible) {
    return {
      tier: 'A',
      tierLabel: 'PROMOTION_READY',
      reason:
        'Klarar samtliga befintliga BRF-054/055/056-krav för bulk-godkännande (giltigt org.nr, ingen befintlig Brf, Bolagsverket-verifierad, ingen konflikt, tillräcklig identitetskonfidens).',
    };
  }

  const strongIdentity =
    STRONG_IDENTITY_CONFIDENCE.has(candidate.identityConfidence) &&
    !candidate.nameConflict;

  switch (eligibility.blockReason) {
    case 'EXISTING_BRF':
      // DEL 4: detta SKA vara strukturellt omöjligt för en rad som redan
      // passerat getCandidateMetrics()s "unresolved"-filter (samma
      // normaliserade org.nr-jämförelse mot LIVE Brf). Om detta ändå
      // inträffar är det en genuin, oväntad diskrepans - flaggas explicit
      // som CONFLICT/ORGNR_CONFLICT så den syns i rapporten, aldrig tyst.
      return {
        tier: 'D',
        tierLabel: 'CONFLICT',
        reason:
          'INKONSISTENT: org.nr matchar redan en Brf enligt bulk-approval-eligibility, men klassades ändå som "unresolved" - utred getCandidateMetrics()-urvalet.',
        conflictType: 'ORGNR_CONFLICT',
      };

    case 'NOT_PENDING':
      switch (candidate.candidateStatus) {
        case BrfCandidateStatus.REJECTED:
          return {
            tier: 'D',
            tierLabel: 'CONFLICT',
            reason: 'Redan avvisad av en människa (candidateStatus=REJECTED).',
            conflictType: 'SOURCE_CONFLICT',
          };
        case BrfCandidateStatus.DUPLICATE:
          return {
            tier: 'D',
            tierLabel: 'CONFLICT',
            reason:
              'Redan markerad som dubblett av en befintlig förening (candidateStatus=DUPLICATE) - trots att linkedBrfId saknas.',
            conflictType: 'ORGNR_CONFLICT',
          };
        case BrfCandidateStatus.IDENTITY_CONFLICT:
          return {
            tier: 'D',
            tierLabel: 'CONFLICT',
            reason:
              'Redan flaggad som identitetskonflikt (candidateStatus=IDENTITY_CONFLICT).',
            conflictType: 'ORGNR_CONFLICT',
          };
        case BrfCandidateStatus.NOT_BRF:
          return {
            tier: 'D',
            tierLabel: 'CONFLICT',
            reason:
              'Bolagsverket har bekräftat att detta INTE är en bostadsrättsförening.',
            conflictType: 'VERIFICATION_NEGATIVE',
          };
        case BrfCandidateStatus.IMPORTED:
          // linkedBrfId borde vara satt för IMPORTED - om vi ändå ser detta
          // (linkedBrfId null men status IMPORTED) är det en egen avvikelse.
          return {
            tier: 'D',
            tierLabel: 'CONFLICT',
            reason:
              'INKONSISTENT: candidateStatus=IMPORTED men linkedBrfId saknas - utred separat.',
            conflictType: 'ORGNR_CONFLICT',
          };
        default:
          return {
            tier: 'C',
            tierLabel: 'NEEDS_VERIFICATION',
            reason: `Status ${candidate.candidateStatus}, inte längre PENDING.`,
            missingEvidence: ['SOURCE_CONFIRMATION'],
          };
      }

    case 'NEGATIVE_BOLAGSVERKET_VERIFICATION':
      return {
        tier: 'D',
        tierLabel: 'CONFLICT',
        reason:
          'Bolagsverket har bekräftat att detta INTE är en bostadsrättsförening.',
        conflictType: 'VERIFICATION_NEGATIVE',
      };

    case 'IDENTITY_CONFLICT':
      return {
        tier: 'D',
        tierLabel: 'CONFLICT',
        reason: candidate.nameConflict
          ? 'Namnkonflikt upptäckt (nameConflict=true).'
          : 'Bolagsverket-svaret gav en identitetskonflikt (annat org.nr hittades).',
        conflictType: candidate.nameConflict
          ? 'NAME_CONFLICT'
          : 'ORGNR_CONFLICT',
      };

    case 'LOW_IDENTITY_CONFIDENCE':
      return {
        tier: 'C',
        tierLabel: 'NEEDS_VERIFICATION',
        reason: `Identitetskonfidens ${candidate.identityConfidence} - under tröskeln (HIGH/VERY_HIGH krävs) för promotion.`,
        missingEvidence: ['OFFICIAL_IDENTITY'],
      };

    case 'SVENSKBRF_ONLY_INSUFFICIENT':
      // DEL 15: "stark org.nr + namn men endast source municipality" är
      // uttryckligen ETT av Tier B:s egna exempel - men BARA om identiteten
      // i övrigt är stark (DEL 20: SvenskBRF-only får ALDRIG bli
      // promotion-ready UTAN geografisk verifiering - detta är fortsatt
      // Tier B, inte A, oavsett hur stark identiteten är).
      return strongIdentity
        ? {
            tier: 'B',
            tierLabel: 'STRONG_BUT_REVIEW',
            reason:
              'SvenskBRF-only med stark identitetskonfidens, men aldrig geografiskt granskad (BRF-055B/056 krävs innan promotion).',
            missingEvidence: ['GEOGRAPHY'],
          }
        : {
            tier: 'C',
            tierLabel: 'NEEDS_VERIFICATION',
            reason:
              'SvenskBRF-only, aldrig geografiskt granskad, och identiteten är inte stark nog att kompensera.',
            missingEvidence: ['GEOGRAPHY', 'OFFICIAL_IDENTITY'],
          };

    case 'SVENSKBRF_ONLY_OTHER_MUNICIPALITY':
      return {
        tier: 'D',
        tierLabel: 'CONFLICT',
        reason:
          'En riktad geografisk granskning (BRF-055B) visade att kandidaten hör hemma i en ANNAN kommun.',
        conflictType: 'MUNICIPALITY_CONFLICT',
      };

    case 'SVENSKBRF_ONLY_SOURCE_DATA_ERROR':
      return {
        tier: 'D',
        tierLabel: 'CONFLICT',
        reason:
          'En riktad geografisk granskning (BRF-055B) hittade ett källdatafel.',
        conflictType: 'SOURCE_CONFLICT',
      };

    case 'NOT_VERIFIED_AS_BRF':
      // DEL 15: "en stark kandidat men Bolagsverket-steget saknas/
      // misslyckades" är procedurellt, inte ett tecken på tvivelaktig
      // identitet, OM identiteten i övrigt redan är stark.
      return strongIdentity
        ? {
            tier: 'B',
            tierLabel: 'STRONG_BUT_REVIEW',
            reason:
              'Stark identitetskonfidens och giltigt org.nr, men Bolagsverket-verifiering saknas eller misslyckades (NOT_FOUND/LOOKUP_ERROR/NOT_VERIFIABLE/aldrig körd).',
            missingEvidence: ['SOURCE_CONFIRMATION'],
          }
        : {
            tier: 'C',
            tierLabel: 'NEEDS_VERIFICATION',
            reason:
              'Bolagsverket-verifiering saknas eller misslyckades, och identitetskonfidensen är inte stark nog att kompensera.',
            missingEvidence: ['SOURCE_CONFIRMATION', 'OFFICIAL_IDENTITY'],
          };

    case 'INVALID_ORGANISATION_NUMBER':
      // Redan hanterat via orgValidity-kontrollen ovan - denna gren är
      // defensiv/oåtkomlig i praktiken, men täcks för TypeScript-fullständighet.
      return {
        tier: 'E',
        tierLabel: 'INSUFFICIENT_IDENTITY',
        reason: 'Organisationsnumret är inte giltigt.',
      };
  }
}

/**
 * DEL 22-23: en helt READ-ONLY, matematisk hypotessimulering - beräknar
 * ALDRIG någon skrivning, ändrar aldrig `registeredBrf`. Samma
 * "aldrig capa ett genuint avvikande tal"-princip som BRF-075 DEL 14
 * etablerade: om `registered + tierACount > officialPopulation` returneras
 * `divergence: true` OCH den råa, okapade hypotetiska täckningsgraden -
 * ALDRIG `Math.min(100, ...)`.
 */
export interface PromotionSimulationResult {
  hypotheticalTotal: number;
  hypotheticalCoveragePercent: number | null;
  /** true om registered+tierA överstiger officialPopulation - en käll-avvikelsesignal (DEL 23), inte automatiskt ett fel. */
  divergence: boolean;
}

export function simulateTierAPromotion(
  registeredBrf: number,
  tierACount: number,
  officialPopulation: number | null,
): PromotionSimulationResult {
  const hypotheticalTotal = registeredBrf + tierACount;
  return {
    hypotheticalTotal,
    hypotheticalCoveragePercent:
      officialPopulation !== null && officialPopulation > 0
        ? Math.round((hypotheticalTotal / officialPopulation) * 1000) / 10
        : null,
    divergence:
      officialPopulation !== null && hypotheticalTotal > officialPopulation,
  };
}
