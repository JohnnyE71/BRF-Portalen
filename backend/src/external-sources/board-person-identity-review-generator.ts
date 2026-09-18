import {
  buildPersonKeyBackfillPlan,
  PersonKeyPlannerInputRow,
} from './board-person-key-backfill-planner';
import { computePersonKey } from './board-member-identity';
import {
  analyzeRoleConflicts,
  RoleConflictCategory,
} from './board-person-identity-role-analysis';
import {
  BoardPersonIdentityEvidenceRow,
  computeBoardPersonIdentityFingerprint,
} from './board-person-identity-review-fingerprint';
import { BoardRole } from '../../generated/prisma/client';

/**
 * BRF-145 (Board Person Identity Review) STEG 9 — REN, testbar,
 * READ-ONLY generator. Tar en redan hämtad, riklig radmängd (ingen
 * databas/nätverk här) och producerar deterministiska review-kandidater för
 * EXAKT de grupper BRF-144:s oförändrade planner (buildPersonKeyBackfillPlan,
 * återanvänd rakt av - STEG 4: "bygg inte ett parallellt ramverk", och
 * "ingen försvagning av computePersonKey/identity policy" - denna modul
 * lägger ALDRIG till eller tar bort en blockerare) fortfarande klassificerar
 * REVIEW_REQUIRED. AMBIGUOUS/INSUFFICIENT_IDENTITY hanteras INTE här (se
 * modulens STEG 1-baseline: 0 idag - en framtida icke-noll siffra ska
 * rapporteras, inte tystas in i denna kö).
 *
 * Körs deterministiskt: SAMMA indata -> SAMMA utdata (inkl. fingerprint) -
 * verifierat genom att köra generatorn två gånger i följd mot samma rader
 * (se STEG 9-testerna).
 */

export interface BoardPersonIdentityGeneratorInputRow {
  id: string;
  brfId: string;
  name: string;
  personKey: string | null;
  verificationStatus: string;
  role: BoardRole;
  roleSourceText: string | null;
  reportingYear: number | null;
  termYear: string | null;
  startDate: Date | string | null;
  endDate: Date | string | null;
  note: string | null;
  phone: string | null;
  email: string | null;
  documentId: string | null;
  document: {
    documentType: string;
    fiscalYear: number | null;
    originalFileName: string;
  } | null;
  sourceReferenceId: string | null;
  sourceReference: {
    pageNumber: number | null;
    excerpt: string | null;
    source: { type: string } | null;
  } | null;
}

export interface BoardPersonIdentityReviewCandidate {
  brfId: string;
  /** = normaliserat namn (computePersonKey) - se schemakommentaren för varför detta ENDA fält räcker. */
  candidatePersonKey: string;
  /** Sorterade BoardMember.id - den frusna gruppen. */
  boardMemberIds: string[];
  evidenceSnapshot: BoardPersonIdentityEvidenceRow[];
  /** Råa planner-blockerarkoder, oförändrade från BRF-144. */
  blockers: string[];
  roleConflictCategory: RoleConflictCategory;
  reason: string;
  fingerprint: string;
}

export interface GeneratorSummary {
  totalCandidateGroups: number;
  totalBrf: number;
  reasonCategoryCounts: Record<RoleConflictCategory, number>;
  /** SHA-256 över hela, sorterade kandidatpopulationen (STEG 9). */
  populationFingerprint: string;
}

export interface GeneratorResult {
  candidates: BoardPersonIdentityReviewCandidate[];
  summary: GeneratorSummary;
}

function toIsoOrNull(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toEvidenceRow(
  row: BoardPersonIdentityGeneratorInputRow,
): BoardPersonIdentityEvidenceRow {
  return {
    boardMemberId: row.id,
    name: row.name,
    role: row.role,
    roleSourceText: row.roleSourceText,
    reportingYear: row.reportingYear,
    termYear: row.termYear,
    startDate: toIsoOrNull(row.startDate),
    endDate: toIsoOrNull(row.endDate),
    note: row.note,
    verificationStatus: row.verificationStatus,
    personKey: row.personKey,
    phone: row.phone,
    email: row.email,
    documentId: row.documentId,
    documentType: row.document?.documentType ?? null,
    documentFiscalYear: row.document?.fiscalYear ?? null,
    documentFileName: row.document?.originalFileName ?? null,
    sourceReferenceId: row.sourceReferenceId,
    sourceReferencePage: row.sourceReference?.pageNumber ?? null,
    sourceReferenceExcerpt: row.sourceReference?.excerpt ?? null,
    sourceType: row.sourceReference?.source?.type ?? null,
  };
}

/** Extraherar de år en SAME_YEAR_ROLE_CONFLICT/DUPLICATE_SAME_YEAR_ROLE-blockerare pekar på. */
function extractYearBlockers(blockers: readonly string[]): Set<number> {
  const years = new Set<number>();
  for (const b of blockers) {
    const match =
      /^(?:SAME_YEAR_ROLE_CONFLICT|DUPLICATE_SAME_YEAR_ROLE):(\d+)$/.exec(b);
    if (match) years.add(Number(match[1]));
  }
  return years;
}

function describeOtherBlockers(blockers: readonly string[]): string | null {
  const parts: string[] = [];
  if (blockers.includes('PHONE_CONFLICT')) {
    parts.push(
      'Gruppens rader har motstridiga telefonnummer - ytterligare ett skäl att inte anta att de automatiskt avser samma person.',
    );
  }
  if (blockers.includes('EMAIL_CONFLICT')) {
    parts.push(
      'Gruppens rader har motstridiga e-postadresser - ytterligare ett skäl att inte anta att de automatiskt avser samma person.',
    );
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

export function buildBoardPersonIdentityReviewCandidates(
  rows: readonly BoardPersonIdentityGeneratorInputRow[],
): GeneratorResult {
  const plannerInput: PersonKeyPlannerInputRow[] = rows.map((r) => ({
    id: r.id,
    brfId: r.brfId,
    name: r.name,
    personKey: r.personKey,
    verificationStatus: r.verificationStatus,
    role: r.role,
    reportingYear: r.reportingYear,
    documentId: r.documentId,
    phone: r.phone,
    email: r.email,
  }));
  const plan = buildPersonKeyBackfillPlan(plannerInput);

  const rowById = new Map(rows.map((r) => [r.id, r]));

  // Gruppera de REVIEW_REQUIRED-klassade entries per (brfId, normaliserad
  // identitet) - EXAKT samma gruppnyckel som plannern använder internt.
  const groups = new Map<
    string,
    {
      brfId: string;
      candidatePersonKey: string;
      blockers: Set<string>;
      boardMemberIds: string[];
    }
  >();
  for (const entry of plan.entries) {
    if (entry.classification !== 'REVIEW_REQUIRED') continue;
    const groupKey = `${entry.brfId}::${entry.normalizedKey}`;
    const existing = groups.get(groupKey);
    if (existing) {
      existing.boardMemberIds.push(entry.boardMemberId);
      for (const b of entry.blockers) existing.blockers.add(b);
    } else {
      groups.set(groupKey, {
        brfId: entry.brfId,
        candidatePersonKey: entry.normalizedKey,
        blockers: new Set(entry.blockers),
        boardMemberIds: [entry.boardMemberId],
      });
    }
  }

  const candidates: BoardPersonIdentityReviewCandidate[] = [];
  for (const group of groups.values()) {
    const sortedIds = [...group.boardMemberIds].sort((a, b) =>
      a.localeCompare(b),
    );
    const groupRows = sortedIds.map((id) => rowById.get(id)!);
    const evidenceSnapshot = groupRows.map(toEvidenceRow);

    const yearBlockers = extractYearBlockers([...group.blockers]);
    const rolesByYear = new Map<number, BoardRole[]>();
    for (const row of groupRows) {
      if (row.reportingYear === null || !yearBlockers.has(row.reportingYear))
        continue;
      const list = rolesByYear.get(row.reportingYear);
      if (list) list.push(row.role);
      else rolesByYear.set(row.reportingYear, [row.role]);
    }
    const roleAnalysis = analyzeRoleConflicts(rolesByYear);
    const otherReason = describeOtherBlockers([...group.blockers]);
    const reason = otherReason
      ? `${roleAnalysis.reason} ${otherReason}`
      : roleAnalysis.reason;

    const fingerprint = computeBoardPersonIdentityFingerprint(evidenceSnapshot);

    candidates.push({
      brfId: group.brfId,
      candidatePersonKey: group.candidatePersonKey,
      boardMemberIds: sortedIds,
      evidenceSnapshot,
      blockers: [...group.blockers].sort(),
      roleConflictCategory: roleAnalysis.category,
      reason,
      fingerprint,
    });
  }

  // Deterministisk ordning: brfId, sedan candidatePersonKey.
  candidates.sort(
    (a, b) =>
      a.brfId.localeCompare(b.brfId) ||
      a.candidatePersonKey.localeCompare(b.candidatePersonKey),
  );

  const reasonCategoryCounts: Record<RoleConflictCategory, number> = {
    COMPATIBLE_ROLE_COMBINATION: 0,
    POSSIBLE_DUPLICATE_EXTRACTION: 0,
    TRUE_ROLE_CONFLICT: 0,
    INSUFFICIENT_EVIDENCE: 0,
  };
  for (const c of candidates) reasonCategoryCounts[c.roleConflictCategory] += 1;

  const populationFingerprint = computeBoardPersonIdentityFingerprint(
    candidates.flatMap((c) => c.evidenceSnapshot),
  );

  return {
    candidates,
    summary: {
      totalCandidateGroups: candidates.length,
      totalBrf: new Set(candidates.map((c) => c.brfId)).size,
      reasonCategoryCounts,
      populationFingerprint,
    },
  };
}

/** Re-export för anropare som bara behöver normaliseringen (t.ex. CLI-utskrift). */
export { computePersonKey };
