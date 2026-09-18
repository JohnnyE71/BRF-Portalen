import {
  BoardRole,
  BrfContactCategory,
  RecencyLevel,
  VerificationStatus,
} from '../../generated/prisma/client';
import { ApplyPreflightCategory } from './board-apply-preflight';
import { SINGLE_OCCUPANCY_ROLES } from './board-conflict';
import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
} from './contact-normalize';

/**
 * BRF-049 DEL 2/3/4: DEN faktiska apply-grinden - till skillnad från
 * board-apply-preflight.ts (BRF-047/048, en REN rapport som aldrig skrev
 * något) är detta den logik den riktiga apply-endpointen faktiskt frågar
 * INNAN den tillåter en skrivning. Återanvänder MEDVETET
 * `classifyApplyCandidate` (samma, redan tvåsprintstestade regelordning för
 * BoardMember) istället för att duplicera den - se DEL 2:s uttryckliga krav
 * "Använd BRF-047/048:s befintliga preflight-logik som grund".
 *
 * DEL 2: exakt vilka RecencyLevel-klasser blir APPLY_ELIGIBLE?
 *   CURRENT_STRONG    - JA (samma kalenderår som nu, samlokaliserad signal)
 *   CURRENT_PLAUSIBLE - JA (föregående kalenderår, samlokaliserad signal -
 *                       en svensk BRF-hemsida uppdateras sällan exakt vid
 *                       årsskiftet, se recency-signal-extractor.ts)
 *   UNKNOWN           - NEJ (ingen textbunden signal alls - att anta att en
 *                       sida är aktuell bara för att den nyss crawlats vore
 *                       exakt den "falska trygghet" BRF-047/048 varnade för)
 *   OUTDATED          - NEJ (ett äldre, samlokaliserat årtal - en uttrycklig
 *                       NEGATIV signal, starkare skäl att blockera än UNKNOWN)
 *   null (aldrig klassificerad, t.ex. en rad skapad före BRF-049)         - NEJ
 * UNKNOWN blir ALDRIG apply-eligible, per sprintens uttryckliga krav ("Var
 * konservativ").
 */
export const APPLY_ELIGIBLE_RECENCY_LEVELS: ReadonlySet<RecencyLevel> = new Set(
  [RecencyLevel.CURRENT_STRONG, RecencyLevel.CURRENT_PLAUSIBLE],
);

export function isRecencyApplyEligible(level: RecencyLevel | null): boolean {
  return level !== null && APPLY_ELIGIBLE_RECENCY_LEVELS.has(level);
}

// -------------------------------------------------------------------
// BoardMember
// -------------------------------------------------------------------

export interface BoardMemberApplyInput {
  id: string;
  brfId: string;
  name: string;
  role: BoardRole;
  documentId: string | null;
  verificationStatus: VerificationStatus;
  recencyLevel: RecencyLevel | null;
  appliedAt: Date | null;
}

export interface BoardMemberApplySibling {
  id: string;
  name: string;
  role: BoardRole;
}

export interface BoardMemberApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: Date | null;
  /** Samma kategorienum som preflight-rapporten (BRF-047/048) - SAFE_NEW är den ENDA eligible-kategorin. */
  category: ApplyPreflightCategory;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * `siblingsVerifiedForBrf` MÅSTE vara VERIFIED-rader för SAMMA brfId med
 * kandidatens EGNA id UTESLUTET av anroparen - annars matchar en redan
 * VERIFIED kandidat trivialt sig SJÄLV som "IDENTICAL" (se
 * BoardContactService.evaluateBoardMemberApply för den faktiska frågan).
 *
 * Återanvänder MEDVETET INTE `classifyApplyCandidate` (board-apply-
 * preflight.ts) rakt av för person-/rollkonflikten: den funktionen flaggar
 * "en ANNAN namngiven person har redan denna roll" som CONFLICTING_PERSON
 * OAVSETT roll - korrekt för en RAPPORT (BRF-047/048 mätte bara
 * "hur ofta uppstår detta mönster"), men skulle göra apply-grinden praktiskt
 * oanvändbar för flerpersonsroller (LEDAMOT/SUPPLEANT/REVISOR/VALBEREDNING/
 * OVRIG) - en BRF med tre ledamöter skulle bara kunna få EN av dem
 * applicerad. Se SINGLE_OCCUPANCY_ROLES (board-conflict.ts, samma
 * domängrundade regel som redan används för UI:ts "⚠ Konflikt"-flagga).
 */
export function evaluateBoardMemberApplyState(
  candidate: BoardMemberApplyInput,
  siblingsVerifiedForBrf: BoardMemberApplySibling[],
): BoardMemberApplyState {
  const applied = candidate.appliedAt !== null;
  const result = (category: ApplyPreflightCategory): BoardMemberApplyState => ({
    eligible: category === 'SAFE_NEW',
    applied,
    appliedAt: candidate.appliedAt,
    category,
  });

  if (candidate.documentId !== null) return result('HISTORICAL_ONLY');

  const sameBrfSiblings = siblingsVerifiedForBrf;

  const samePersonOtherRole = sameBrfSiblings.find(
    (s) => sameName(s.name, candidate.name) && s.role !== candidate.role,
  );
  if (samePersonOtherRole) return result('CONFLICTING_ROLE');

  const identical = sameBrfSiblings.some(
    (s) => sameName(s.name, candidate.name) && s.role === candidate.role,
  );
  if (identical) return result('IDENTICAL');

  // Endast enpersonsroller: en ANNAN namngiven, redan VERIFIED person i
  // SAMMA roll är en äkta konflikt (två ordförande kan inte båda vara
  // "aktuella"). Flerpersonsroller (ledamot/suppleant m.fl.) tillåter fritt
  // flera samtidiga, olika namngivna personer - det är normal styrelsestruktur.
  if (SINGLE_OCCUPANCY_ROLES.has(candidate.role)) {
    const sameRoleOtherPerson = sameBrfSiblings.find(
      (s) => s.role === candidate.role && !sameName(s.name, candidate.name),
    );
    if (sameRoleOtherPerson) return result('CONFLICTING_PERSON');
  }

  if (!isRecencyApplyEligible(candidate.recencyLevel)) {
    return result('INSUFFICIENT_RECENCY');
  }

  if (candidate.verificationStatus !== VerificationStatus.VERIFIED) {
    return result('INSUFFICIENT_VERIFICATION');
  }

  return result('SAFE_NEW');
}

// -------------------------------------------------------------------
// BrfContact
// -------------------------------------------------------------------

export type ContactApplyCategory =
  | 'SAFE_NEW'
  | 'IDENTICAL'
  | 'CONFLICTING_VALUE'
  | 'HISTORICAL_ONLY'
  | 'INSUFFICIENT_RECENCY'
  | 'INSUFFICIENT_VERIFICATION';

export interface ContactApplyInput {
  id: string;
  brfId: string;
  category: BrfContactCategory;
  role: BoardRole | null;
  managingAgentId: string | null;
  email: string | null;
  phone: string | null;
  documentId: string | null;
  verificationStatus: VerificationStatus;
  recencyLevel: RecencyLevel | null;
  appliedAt: Date | null;
}

export interface ExistingVerifiedContact {
  id: string;
  category: BrfContactCategory;
  role: BoardRole | null;
  managingAgentId: string | null;
  email: string | null;
  phone: string | null;
}

export interface ContactApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: Date | null;
  category: ContactApplyCategory;
}

function sameContactGroup(
  a: Pick<ContactApplyInput, 'category' | 'role' | 'managingAgentId'>,
  b: Pick<ExistingVerifiedContact, 'category' | 'role' | 'managingAgentId'>,
): boolean {
  if (a.category !== b.category) return false;
  if (a.category === 'BOARD_ROLE') return a.role === b.role;
  if (a.category === 'MANAGING_AGENT') {
    return a.managingAgentId === b.managingAgentId;
  }
  return true;
}

function sameContactValue(
  a: { email: string | null; phone: string | null },
  b: { email: string | null; phone: string | null },
): boolean {
  const aEmail = a.email ? normalizeEmailForComparison(a.email) : null;
  const bEmail = b.email ? normalizeEmailForComparison(b.email) : null;
  const aPhone = a.phone ? normalizePhoneForComparison(a.phone) : null;
  const bPhone = b.phone ? normalizePhoneForComparison(b.phone) : null;
  return aEmail === bEmail && aPhone === bPhone;
}

/**
 * `siblingsVerifiedForBrf`: samma krav som ovan - VERIFIED BrfContact-rader
 * för SAMMA brfId, kandidatens EGNA id uteslutet av anroparen. En "grupp" är
 * SAMMA category (+ role för BOARD_ROLE, + managingAgentId för
 * MANAGING_AGENT) - en BRF_GENERAL- och en BOARD_ROLE-kontakt med samma
 * e-post är ALDRIG en konflikt (se BrfContactCategory-kommentaren i
 * schema.prisma, DEL 28 "ingen dataförväxling").
 */
export function evaluateContactApplyState(
  candidate: ContactApplyInput,
  siblingsVerifiedForBrf: ExistingVerifiedContact[],
): ContactApplyState {
  if (candidate.documentId !== null) {
    return applyResult(candidate, 'HISTORICAL_ONLY');
  }

  const sameGroup = siblingsVerifiedForBrf.filter((s) =>
    sameContactGroup(candidate, s),
  );
  const identical = sameGroup.some((s) => sameContactValue(candidate, s));
  if (identical) return applyResult(candidate, 'IDENTICAL');

  const conflicting = sameGroup.some((s) => !sameContactValue(candidate, s));
  if (conflicting) return applyResult(candidate, 'CONFLICTING_VALUE');

  if (!isRecencyApplyEligible(candidate.recencyLevel)) {
    return applyResult(candidate, 'INSUFFICIENT_RECENCY');
  }

  if (candidate.verificationStatus !== VerificationStatus.VERIFIED) {
    return applyResult(candidate, 'INSUFFICIENT_VERIFICATION');
  }

  return applyResult(candidate, 'SAFE_NEW');
}

function applyResult(
  candidate: Pick<ContactApplyInput, 'appliedAt'>,
  category: ContactApplyCategory,
): ContactApplyState {
  return {
    eligible: category === 'SAFE_NEW',
    applied: candidate.appliedAt !== null,
    appliedAt: candidate.appliedAt,
    category,
  };
}
