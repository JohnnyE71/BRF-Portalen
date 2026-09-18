import { VerificationStatus } from '../../../generated/prisma/client';
import {
  ManagementCompanyProposedFields,
  ManagementType,
} from '../management-company-extractor';

/**
 * BRF-041B DEL 7-13: apply-eligibilitet för
 * `MANAGEMENT_COMPANY_MENTION` → `Brf.managingAgentId`. En EGEN, dedikerad
 * väg vid sidan av apply-target-registry.ts (som BRF-040 byggde för ett
 * enkelt skalärfält, `apartmentCountTotal`) - se den filens kommentar för
 * varför managingAgentId INTE bara lades till där:
 *
 * 1. Värdet som ska skrivas är INTE ett fält i proposedFields/
 *    correctedFields - det är den redan upplösta FK:n
 *    `ExtractedFinding.identifiedManagingAgentId` (satt vid extraktion,
 *    se management-company-extractor.ts/annual-report-extraction.service.ts
 *    - ALDRIG en ny ManagingAgent-rad skapad här).
 * 2. Endast ECONOMIC/BOTH/UNKNOWN är relevanta för `Brf.managingAgentId`
 *    (DEL 9: fältet är en typ-agnostisk "TYP"-klassificering från
 *    Excel-grundimporten - se import-excel.service.ts/
 *    managing-agent-normalizer.ts - INTE specifikt ekonomisk). Ett RENT
 *    tekniskt fynd (t.ex. "Nabo sköter teknisk förvaltning" när HSB är
 *    ekonomisk förvaltare) representerar en SMALARE, kompletterande
 *    relation som inte ska skriva över detta fält.
 * 3. Flera legitima förvaltare (t.ex. Nabo=ekonomisk, HSB=teknisk) är INTE
 *    en konflikt att lösa via "senaste vinner" - se DEL 10.
 *    `MULTIPLE_MANAGING_AGENTS` uppstår ENDAST när TVÅ ELLER FLER
 *    ECONOMIC/BOTH/UNKNOWN-fynd för SAMMA Brf pekar på OLIKA
 *    ManagingAgent-rader (en verklig, olöst motstridighet om VILKEN som är
 *    den primära).
 *
 * Denna fil exponerar EN enda, ren funktion som är den GEMENSAMMA sanningen
 * för både (a) vad review-UI:t visar som "Applicera"-berättigat
 * (AnnualReportFindingsService.getSummary) och (b) vad apply-endpointen
 * faktiskt tillåter (AnnualReportFindingsService.applyManagingAgentFinding)
 * - de två får ALDRIG kunna driva isär.
 */

export const MANAGING_AGENT_TARGET_FIELD = 'managingAgentId';

export type ManagingAgentApplyBlockReason =
  | 'NOT_APPROVED'
  | 'TYPE_NOT_RELEVANT'
  | 'UNMATCHED_MANAGING_AGENT'
  | 'MULTIPLE_MANAGING_AGENTS'
  | 'DIFFERENT_AGENT_ALREADY_SET';

export interface ManagingAgentApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: Date | null;
  blockReason?: ManagingAgentApplyBlockReason;
  targetManagingAgentId?: string;
  targetManagingAgentName?: string;
}

/** Det minimala fyndformat funktionerna nedan behöver - matchar en delmängd av Prisma.ExtractedFinding. */
export interface ManagingAgentFindingLike {
  id: string;
  verificationStatus: VerificationStatus;
  proposedFields: unknown;
  correctedFields: unknown;
  identifiedManagingAgentId: string | null;
}

/**
 * Sammanslaget "vad tror vi just nu" för ett fynd - korrigerade fält (om
 * status=CORRECTED) vinner över det ursprungliga maskinella förslaget,
 * exakt samma princip som applyFinding() redan använder för andra
 * fyndtyper (DEL 4 i BRF-040s kommentar).
 */
export function effectiveManagementFields(
  f: Pick<
    ManagingAgentFindingLike,
    'verificationStatus' | 'proposedFields' | 'correctedFields'
  >,
): ManagementCompanyProposedFields | undefined {
  const base = f.proposedFields as ManagementCompanyProposedFields | null;
  if (!base) return undefined;
  if (f.verificationStatus !== VerificationStatus.CORRECTED) return base;
  const corrected = f.correctedFields as Partial<
    Pick<ManagementCompanyProposedFields, 'normalizedName' | 'managementType'>
  > | null;
  return corrected ? { ...base, ...corrected } : base;
}

/** ECONOMIC/BOTH/UNKNOWN är relevanta för Brf.managingAgentId - se DEL 9. TECHNICAL är det ALDRIG. */
function isTypeRelevant(managementType: ManagementType | undefined): boolean {
  return managementType !== undefined && managementType !== 'TECHNICAL';
}

export function evaluateManagingAgentApplyState(
  finding: ManagingAgentFindingLike,
  applyRow: { appliedAt: Date } | undefined,
  allSiblingsForBrf: ManagingAgentFindingLike[],
  currentBrfManagingAgentId: string | null,
  agentNameById: Map<string, string>,
): ManagingAgentApplyState {
  const applied = applyRow !== undefined;
  const appliedAt = applyRow?.appliedAt ?? null;

  if (
    finding.verificationStatus !== VerificationStatus.VERIFIED &&
    finding.verificationStatus !== VerificationStatus.CORRECTED
  ) {
    return { eligible: false, applied, appliedAt, blockReason: 'NOT_APPROVED' };
  }

  const effective = effectiveManagementFields(finding);
  if (!isTypeRelevant(effective?.managementType)) {
    return {
      eligible: false,
      applied,
      appliedAt,
      blockReason: 'TYPE_NOT_RELEVANT',
    };
  }

  const targetId = finding.identifiedManagingAgentId;
  if (!targetId) {
    return {
      eligible: false,
      applied,
      appliedAt,
      blockReason: 'UNMATCHED_MANAGING_AGENT',
    };
  }
  const targetName = agentNameById.get(targetId);

  const conflictingSibling = allSiblingsForBrf.find((s) => {
    if (s.id === finding.id) return false;
    if (
      s.verificationStatus !== VerificationStatus.VERIFIED &&
      s.verificationStatus !== VerificationStatus.CORRECTED
    ) {
      return false;
    }
    const sEffective = effectiveManagementFields(s);
    if (!isTypeRelevant(sEffective?.managementType)) return false;
    if (!s.identifiedManagingAgentId) return false;
    return s.identifiedManagingAgentId !== targetId;
  });
  if (conflictingSibling) {
    return {
      eligible: false,
      applied,
      appliedAt,
      blockReason: 'MULTIPLE_MANAGING_AGENTS',
      targetManagingAgentId: targetId,
      targetManagingAgentName: targetName,
    };
  }

  if (
    currentBrfManagingAgentId !== null &&
    currentBrfManagingAgentId !== targetId
  ) {
    return {
      eligible: false,
      applied,
      appliedAt,
      blockReason: 'DIFFERENT_AGENT_ALREADY_SET',
      targetManagingAgentId: targetId,
      targetManagingAgentName: targetName,
    };
  }

  return {
    eligible: true,
    applied,
    appliedAt,
    targetManagingAgentId: targetId,
    targetManagingAgentName: targetName,
  };
}
