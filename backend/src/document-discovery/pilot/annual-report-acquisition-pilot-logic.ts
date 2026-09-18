/**
 * BRF-095: REN, testbar urvals-/klassificeringslogik för den riktade
 * årsredovisningspiloten. INGEN databas-/nätverksåtkomst i denna fil (samma
 * BRF-084A-separation som `annual-report-coverage-analysis.ts`, BRF-094) -
 * se `pilot/annual-report-acquisition-pilot.pilot.cli.ts` för I/O-delen.
 */

import { IdentityConfidence } from '../../../generated/prisma/client';

export const PRIORITY_YEARS = [2025, 2024, 2023, 2022] as const;
export type PriorityYear = (typeof PRIORITY_YEARS)[number];

// ---------------------------------------------------------------------------
// DEL 2: pilot-population-kriterier.
// ---------------------------------------------------------------------------

export interface EligibilityInput {
  isActive: boolean;
  hasVerifiedWebsite: boolean;
  websiteUrl: string | null;
  isBrowsableWebsiteUrl: boolean;
  has2025: boolean;
}

export type EligibilityResult =
  | { eligible: true }
  | {
      eligible: false;
      reason:
        | 'INACTIVE'
        | 'NO_VERIFIED_WEBSITE'
        | 'WEBSITE_NOT_BROWSABLE'
        | 'ALREADY_HAS_2025';
    };

/**
 * DEL 2: ACTIVE + MISSING_2025 + VERIFIED_BRF_WEBSITE + BROWSABLE_URL.
 * "VERIFIED_BRF_WEBSITE" betyder här specifikt en ExternalSourceCandidate
 * (kind=BRF_WEBSITE, status APPROVED/SAME_AS_CURRENT) - ALDRIG bara ett
 * satt men overifierat `Brf.website`-fält (se CLI-filens header för samma
 * definition som BRF-094 använde). SvenskBRF-only exkluderas AUTOMATISKT
 * genom denna definition (SvenskBRF är aldrig en `ExternalSourceCandidate`
 * av kind BRF_WEBSITE - det är en DiscoveryMethod för dokumentkandidater).
 */
export function classifyEligibility(
  input: EligibilityInput,
): EligibilityResult {
  if (!input.isActive) return { eligible: false, reason: 'INACTIVE' };
  if (!input.hasVerifiedWebsite || !input.websiteUrl) {
    return { eligible: false, reason: 'NO_VERIFIED_WEBSITE' };
  }
  if (!input.isBrowsableWebsiteUrl) {
    return { eligible: false, reason: 'WEBSITE_NOT_BROWSABLE' };
  }
  if (input.has2025) return { eligible: false, reason: 'ALREADY_HAS_2025' };
  return { eligible: true };
}

// ---------------------------------------------------------------------------
// DEL 3: deterministisk, reproducerbar frysning av EXAKT N targets.
// ---------------------------------------------------------------------------

/**
 * DEL 3: STOPPREGEL BRF-083 - aldrig ett offset mot en levande, krympande
 * lista. Denna funktion tar en REDAN HÄMTAD, fullständig lista av eligible
 * BRF-id:n (sorterad EN gång, av anroparen, på ett stabilt fält som `id`)
 * och skär ut de FÖRSTA `count` - ren, deterministisk, testbar utan DB.
 */
export function freezeTargets<T extends { brfId: string }>(
  sortedEligible: readonly T[],
  count: number,
): T[] {
  return [...sortedEligible]
    .sort((a, b) => (a.brfId < b.brfId ? -1 : a.brfId > b.brfId ? 1 : 0))
    .slice(0, count);
}

// ---------------------------------------------------------------------------
// DEL 4: target quality review (READ-ONLY, före crawl).
// ---------------------------------------------------------------------------

export type TargetQualityResult =
  | 'READY'
  | 'SKIP_ALREADY_COMPLETE'
  | 'SKIP_INVALID_URL'
  | 'SKIP_IDENTITY_CONFLICT'
  | 'SKIP_ACTIVITY'
  | 'OTHER_SKIP';

export interface TargetQualityInput {
  isActive: boolean;
  websiteUrlBrowsable: boolean;
  has2025Now: boolean;
  /** True om en tidigare känd identitetskonflikt (CONFLICT) redan finns registrerad för denna BRF:s webbkälla. */
  hasKnownIdentityConflict: boolean;
}

export function classifyTargetQuality(
  input: TargetQualityInput,
): TargetQualityResult {
  if (!input.isActive) return 'SKIP_ACTIVITY';
  if (!input.websiteUrlBrowsable) return 'SKIP_INVALID_URL';
  if (input.has2025Now) return 'SKIP_ALREADY_COMPLETE';
  if (input.hasKnownIdentityConflict) return 'SKIP_IDENTITY_CONFLICT';
  return 'READY';
}

// ---------------------------------------------------------------------------
// DEL 9/10: LATEST_ONLY-urval - 2025 → 2024 → 2023 → 2022, högst EN kandidat.
// ---------------------------------------------------------------------------

export interface YearCandidate {
  candidateId: string;
  fiscalYear: PriorityYear;
  identityConfidence: IdentityConfidence;
  relevanceScore: number;
}

const CONFIDENCE_RANK: Record<IdentityConfidence, number> = {
  VERY_HIGH: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
  CONFLICT: -1,
};

export interface LatestOnlySelection {
  selected: YearCandidate | null;
  reason: 'SELECTED' | 'NO_TARGET_DOCUMENT';
}

/**
 * DEL 9/10: väljer den NYASTE prioriterade årgången som har minst en
 * kandidat, och bland flera kandidater för SAMMA år den med högst
 * identitetsconfidence (sedan högst relevansscore som tiebreak - helt
 * deterministiskt, ingen slump). En kandidat med `CONFLICT`-confidence
 * väljs ALDRIG (samma "precision > recall"-princip som identity.ts).
 * Kandidater med UNKNOWN år ingår aldrig här överhuvudtaget - anroparen
 * skickar bara in kandidater med ett redan deterministiskt känt
 * `fiscalYear` (se DEL 8: "UNKNOWN year får inte användas som träff").
 */
export function selectLatestOnlyCandidate(
  candidates: readonly YearCandidate[],
): LatestOnlySelection {
  const eligible = candidates.filter(
    (c) => c.identityConfidence !== 'CONFLICT',
  );
  for (const year of PRIORITY_YEARS) {
    const forYear = eligible.filter((c) => c.fiscalYear === year);
    if (forYear.length === 0) continue;
    const best = [...forYear].sort(
      (a, b) =>
        CONFIDENCE_RANK[b.identityConfidence] -
          CONFIDENCE_RANK[a.identityConfidence] ||
        b.relevanceScore - a.relevanceScore ||
        (a.candidateId < b.candidateId ? -1 : 1),
    )[0];
    return { selected: best, reason: 'SELECTED' };
  }
  return { selected: null, reason: 'NO_TARGET_DOCUMENT' };
}

// ---------------------------------------------------------------------------
// DEL 12: identity safety-grind - körs INNAN approveAndImport() anropas.
// ---------------------------------------------------------------------------

export type IdentitySafetyDecision =
  'IMPORT' | 'MANUAL_REVIEW' | 'DO_NOT_IMPORT';

export interface IdentitySafetyInput {
  identityConfidence: IdentityConfidence;
  /** True om `DocumentsService.createDocumentFromBuffer()` skulle rapportera (eller redan har rapporterat) att samma filhash finns hos en ANNAN BRF - BRF-094s konkreta duplicate-fynd. */
  crossBrfHashDuplicateSuspected: boolean;
}

/**
 * DEL 12: en konflikt (annat org.nr hittat) blockerar ALLTID, oavsett andra
 * signaler. En misstänkt filhash-delning med en ANNAN BRF (samma risk som
 * BRF-094s "Göteborgshus nr 1 vs nr 11"-fynd) sänks till MANUAL_REVIEW om
 * inte confidence redan är VERY_HIGH/HIGH (då är identiteten oberoende
 * redan starkt bekräftad, och en delad fil kan vara en legitim omdirigering/
 * dubbellänk enligt schemakommentaren på DocumentCandidate.importedDocumentId).
 * LOW confidence importeras aldrig automatiskt - för svagt underlag.
 */
export function classifyIdentitySafety(
  input: IdentitySafetyInput,
): IdentitySafetyDecision {
  if (input.identityConfidence === 'CONFLICT') return 'DO_NOT_IMPORT';
  if (input.identityConfidence === 'LOW') return 'MANUAL_REVIEW';
  if (
    input.crossBrfHashDuplicateSuspected &&
    input.identityConfidence !== 'VERY_HIGH' &&
    input.identityConfidence !== 'HIGH'
  ) {
    return 'MANUAL_REVIEW';
  }
  return 'IMPORT';
}

// ---------------------------------------------------------------------------
// DEL 13: duplicate guard (READ-ONLY, mot redan lagrad data, före import).
// ---------------------------------------------------------------------------

export type DuplicateGuardResult =
  'NEW_DOCUMENT' | 'ALREADY_IMPORTED_SAME_URL' | 'ALREADY_HAVE_YEAR';

export interface DuplicateGuardInput {
  candidateAlreadyImported: boolean;
  brfAlreadyHasDocumentForYear: boolean;
}

export function classifyDuplicateGuard(
  input: DuplicateGuardInput,
): DuplicateGuardResult {
  if (input.candidateAlreadyImported) return 'ALREADY_IMPORTED_SAME_URL';
  if (input.brfAlreadyHasDocumentForYear) return 'ALREADY_HAVE_YEAR';
  return 'NEW_DOCUMENT';
}

// ---------------------------------------------------------------------------
// DEL 29: failure pattern-klassificering.
// ---------------------------------------------------------------------------

export type FailurePattern =
  | 'NO_DOCUMENT_SECTION'
  | 'NO_PRIORITY_YEAR'
  | 'BROKEN_URL'
  | 'HTTP_ERROR'
  | 'ROBOT_BLOCKED'
  | 'IDENTITY_UNCERTAIN'
  | 'DOCUMENT_INVALID'
  | 'OTHER';

export interface FailureClassificationInput {
  pageCandidatesFound: number;
  annualReportCandidatesFound: number;
  errorReason?: string | null;
}

/**
 * DEL 29: bästa möjliga READ-ONLY-klassificering av VARFÖR en BRF inte gav
 * ett importerat dokument, given vad orkestreringen redan vet. `errorReason`
 * (om satt) är alltid en redan existerande SafeFetchError.reason eller
 * motsvarande textkod (ROBOTS_DISALLOWED, TIMEOUT, HTTP_ERROR, osv.) från
 * den underliggande, redan etablerade pipelinen - denna funktion GISSAR
 * aldrig en ny kategori, bara mappar redan kända koder.
 */
export function classifyFailure(
  input: FailureClassificationInput,
): FailurePattern {
  const reason = (input.errorReason ?? '').toUpperCase();
  if (reason.includes('ROBOTS') || reason.includes('FORBIDDEN_URL'))
    return 'ROBOT_BLOCKED';
  if (reason.includes('TIMEOUT') || reason.includes('DNS')) return 'BROKEN_URL';
  if (reason.includes('HTTP_ERROR')) return 'HTTP_ERROR';
  if (reason.includes('INVALID_PDF') || reason.includes('WRONG_CONTENT_TYPE'))
    return 'DOCUMENT_INVALID';
  if (reason.length > 0) return 'OTHER';

  if (input.pageCandidatesFound === 0) return 'NO_DOCUMENT_SECTION';
  if (input.annualReportCandidatesFound === 0) return 'NO_DOCUMENT_SECTION';
  return 'NO_PRIORITY_YEAR';
}
