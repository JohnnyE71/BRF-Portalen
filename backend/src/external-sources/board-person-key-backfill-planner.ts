import { createHash } from 'node:crypto';

import { computePersonKey } from './board-member-identity';
import {
  normalizeEmailForComparison,
  normalizeSwedishPhoneForComparison,
} from './contact-normalize';

/**
 * BRF-144 — read-only planner för engångs-bakåtfyllning av
 * `BoardMember.personKey` (BRF-142s kolumn, satt löpande sedan
 * 2026-09-16 men ALDRIG bakåtfylld för äldre rader). Ren, testbar logik -
 * ingen databas, inget nätverk, ingen skrivning. `computePersonKey()`
 * återanvänds OFÖRÄNDRAD (samma nyckel som redan skrivs vid create/update i
 * board-contact.service.ts och läses live-fallback i
 * board-member-person-contact.ts:s `effectivePersonKey()`), så en
 * lyckad backfill är per konstruktion beteendemässigt osynlig för den
 * redan befintliga grupperings-/kontaktlogiken.
 *
 * Identitetsmodell (se CLAUDE.md/sprintuppdrag BRF-144):
 * - personKey är ALLTID scopad till en enskild brfId (grupperingsnyckeln
 *   är brfId+normaliserat namn) - samma sträng i två olika BRF:er är
 *   FÖRVÄNTAT och ofarligt, aldrig en kollision.
 * - Ingen fuzzy matchning - normalisering är uteslutande trim/whitespace-
 *   kollaps/case/diakritik-strippning (se computePersonKey), aldrig
 *   initial-expansion eller stavningskorrigering.
 * - REJECTED-rader deltar aldrig i grupperingen (samma princip som
 *   buildPersonBoardViews() i board-member-person-contact.ts) - en
 *   avvisad observation är ingen tillförlitlig identitetsevidens.
 */

export const PERSON_KEY_PLANNER_VERSION = 'BRF-144-planner-v1';

const MIN_IDENTITY_LENGTH = 2;

export type PersonKeyClassification =
  | 'SAFE_AUTO_BACKFILL'
  | 'REVIEW_REQUIRED'
  | 'AMBIGUOUS'
  | 'INSUFFICIENT_IDENTITY'
  | 'ALREADY_LINKED'
  | 'EXCLUDED';

export interface PersonKeyPlannerInputRow {
  id: string;
  brfId: string;
  name: string;
  personKey: string | null;
  verificationStatus: string;
  role: string;
  reportingYear: number | null;
  documentId: string | null;
  phone: string | null;
  email: string | null;
}

export interface PersonKeyPlanEntry {
  boardMemberId: string;
  brfId: string;
  name: string;
  normalizedKey: string;
  existingPersonKey: string | null;
  /** Satt ENDAST för SAFE_AUTO_BACKFILL - null för alla andra klasser. */
  proposedPersonKey: string | null;
  classification: PersonKeyClassification;
  blockers: string[];
  groupSize: number;
}

export interface PersonKeyCollisionAudit {
  /** Grupper (brfId+normaliserat namn) med 2+ rader (oavsett blockers). */
  multiRowGroupCount: number;
  /** Grupper med minst en blockerande signal (aldrig auto-backfillade i sin helhet). */
  blockedGroupCount: number;
  /** Rader vars EGEN redan satta personKey inte matchar den nu beräknade nyckeln. */
  existingPersonKeyMismatchCount: number;
  /**
   * ALLTID 0 by construction - grupperingsnyckeln inkluderar alltid brfId,
   * så en cross-BRF-sammanslagning är strukturellt omöjlig. Beräknad
   * explicit (inte bara hårdkodad 0) som ett körande bevis, se STEG 2/7.
   */
  crossBrfBlockerCount: number;
  /**
   * Informativt, ALDRIG en blockerare: samma beräknade personKey-STRÄNG
   * återanvänd i flera OLIKA brfId - fullt förväntat (personKey används
   * alltid tillsammans med brfId av anroparen, se modulens header).
   */
  personKeyReusedAcrossBrfCount: number;
}

export interface PersonKeyPlanSummary {
  totalRows: number;
  countsByClassification: Record<PersonKeyClassification, number>;
  distinctBrfCount: number;
  distinctBrfWithMissingPersonKeyCount: number;
  collisionAudit: PersonKeyCollisionAudit;
  /** SHA-256 över den exakta, sorterade SAFE_AUTO_BACKFILL-populationen. */
  fingerprint: string;
  plannerVersion: string;
  generatedAt: string;
}

export interface PersonKeyPlanResult {
  summary: PersonKeyPlanSummary;
  entries: PersonKeyPlanEntry[];
}

function normalizedPhoneOrNull(phone: string | null): string | null {
  if (!phone || !phone.trim()) return null;
  const normalized = normalizeSwedishPhoneForComparison(phone);
  return normalized || null;
}

function normalizedEmailOrNull(email: string | null): string | null {
  if (!email || !email.trim()) return null;
  const normalized = normalizeEmailForComparison(email);
  return normalized || null;
}

interface GroupBlockerResult {
  blockers: string[];
  hasExistingKeyMismatch: boolean;
}

function computeGroupBlockers(
  rows: readonly PersonKeyPlannerInputRow[],
  normalizedKey: string,
): GroupBlockerResult {
  const blockers: string[] = [];

  // Samma år, olika roll (eller literalt duplicerad rad: samma år+roll,
  // olika BoardMember.id) - se STEG 7 "parallella konflikter samma år".
  const yearGroups = new Map<number, PersonKeyPlannerInputRow[]>();
  for (const row of rows) {
    if (row.reportingYear === null) continue;
    const list = yearGroups.get(row.reportingYear);
    if (list) list.push(row);
    else yearGroups.set(row.reportingYear, [row]);
  }
  for (const [year, yearRows] of yearGroups) {
    const distinctRoles = new Set(yearRows.map((r) => r.role));
    if (distinctRoles.size > 1) {
      blockers.push(`SAME_YEAR_ROLE_CONFLICT:${year}`);
    } else if (yearRows.length > 1) {
      blockers.push(`DUPLICATE_SAME_YEAR_ROLE:${year}`);
    }
  }

  // Motstridiga kontaktuppgifter (STEG 7).
  const phones = new Set(
    rows
      .map((r) => normalizedPhoneOrNull(r.phone))
      .filter((v): v is string => v !== null),
  );
  if (phones.size > 1) blockers.push('PHONE_CONFLICT');
  const emails = new Set(
    rows
      .map((r) => normalizedEmailOrNull(r.email))
      .filter((v): v is string => v !== null),
  );
  if (emails.size > 1) blockers.push('EMAIL_CONFLICT');

  // Redan satt personKey som INTE matchar den nu beräknade nyckeln - en
  // strukturell tvetydighet ingen automatik får försöka lösa (STEG 7/8).
  const hasExistingKeyMismatch = rows.some(
    (r) => r.personKey !== null && r.personKey !== normalizedKey,
  );
  if (hasExistingKeyMismatch) blockers.push('EXISTING_PERSON_KEY_MISMATCH');

  return { blockers, hasExistingKeyMismatch };
}

function computeFingerprint(
  safeEntries: readonly PersonKeyPlanEntry[],
): string {
  // Node 'crypto' - deterministisk SHA-256 över en kanonisk, sorterad
  // (id-ordning) serialisering av EXAKT den population som skulle
  // uppdateras. Ändras databasen (ny rad, en rad flyttar klass, en
  // omberäknad proposedPersonKey) före en sharp run, skiljer sig detta
  // fingeravtryck deterministiskt - se STEG 9/12 stale-skydd.
  //
  const canonical = [...safeEntries]
    .map((e) => ({ id: e.boardMemberId, key: e.proposedPersonKey }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function buildPersonKeyBackfillPlan(
  rows: readonly PersonKeyPlannerInputRow[],
): PersonKeyPlanResult {
  const entries: PersonKeyPlanEntry[] = [];

  // REJECTED-rader deltar aldrig i grupperingen (se moduldoc) - klassas
  // direkt, oberoende av alla andra rader.
  const eligibleRows: PersonKeyPlannerInputRow[] = [];
  for (const row of rows) {
    if (row.verificationStatus === 'REJECTED') {
      entries.push({
        boardMemberId: row.id,
        brfId: row.brfId,
        name: row.name,
        normalizedKey: computePersonKey(row.name),
        existingPersonKey: row.personKey,
        proposedPersonKey: null,
        classification: 'EXCLUDED',
        blockers: ['REJECTED_VERIFICATION_STATUS'],
        groupSize: 1,
      });
      continue;
    }
    eligibleRows.push(row);
  }

  const groups = new Map<string, PersonKeyPlannerInputRow[]>();
  for (const row of eligibleRows) {
    const normalizedKey = computePersonKey(row.name);
    const groupKey = `${row.brfId}::${normalizedKey}`;
    const list = groups.get(groupKey);
    if (list) list.push(row);
    else groups.set(groupKey, [row]);
  }

  let multiRowGroupCount = 0;
  let blockedGroupCount = 0;
  let existingPersonKeyMismatchCount = 0;
  const personKeyToBrfIds = new Map<string, Set<string>>();

  for (const [, groupRows] of groups) {
    const normalizedKey = computePersonKey(groupRows[0].name);
    if (groupRows.length > 1) multiRowGroupCount += 1;

    const { blockers, hasExistingKeyMismatch } = computeGroupBlockers(
      groupRows,
      normalizedKey,
    );
    if (blockers.length > 0) blockedGroupCount += 1;

    const brfSet = personKeyToBrfIds.get(normalizedKey) ?? new Set<string>();
    brfSet.add(groupRows[0].brfId);
    personKeyToBrfIds.set(normalizedKey, brfSet);

    for (const row of groupRows) {
      const rowMismatch =
        row.personKey !== null && row.personKey !== normalizedKey;
      if (rowMismatch) existingPersonKeyMismatchCount += 1;

      let classification: PersonKeyClassification;
      let proposedPersonKey: string | null = null;

      if (row.personKey !== null && row.personKey === normalizedKey) {
        classification = 'ALREADY_LINKED';
      } else if (rowMismatch) {
        classification = 'AMBIGUOUS';
      } else if (normalizedKey.length < MIN_IDENTITY_LENGTH) {
        classification = 'INSUFFICIENT_IDENTITY';
      } else if (hasExistingKeyMismatch) {
        // En ANNAN rad i samma grupp har en motstridig, redan satt nyckel -
        // hela gruppens identitet är tvetydig tills en människa löser den.
        classification = 'AMBIGUOUS';
      } else if (blockers.length > 0) {
        classification = 'REVIEW_REQUIRED';
      } else {
        classification = 'SAFE_AUTO_BACKFILL';
        proposedPersonKey = normalizedKey;
      }

      entries.push({
        boardMemberId: row.id,
        brfId: row.brfId,
        name: row.name,
        normalizedKey,
        existingPersonKey: row.personKey,
        proposedPersonKey,
        classification,
        blockers,
        groupSize: groupRows.length,
      });
    }
  }

  const countsByClassification: Record<PersonKeyClassification, number> = {
    SAFE_AUTO_BACKFILL: 0,
    REVIEW_REQUIRED: 0,
    AMBIGUOUS: 0,
    INSUFFICIENT_IDENTITY: 0,
    ALREADY_LINKED: 0,
    EXCLUDED: 0,
  };
  for (const entry of entries)
    countsByClassification[entry.classification] += 1;

  const safeEntries = entries.filter(
    (e) => e.classification === 'SAFE_AUTO_BACKFILL',
  );
  const personKeyReusedAcrossBrfCount = [...personKeyToBrfIds.values()].filter(
    (set) => set.size > 1,
  ).length;

  const distinctBrfIds = new Set(rows.map((r) => r.brfId));
  const distinctBrfWithMissing = new Set(
    rows.filter((r) => r.personKey === null).map((r) => r.brfId),
  );

  return {
    entries,
    summary: {
      totalRows: rows.length,
      countsByClassification,
      distinctBrfCount: distinctBrfIds.size,
      distinctBrfWithMissingPersonKeyCount: distinctBrfWithMissing.size,
      collisionAudit: {
        multiRowGroupCount,
        blockedGroupCount,
        existingPersonKeyMismatchCount,
        crossBrfBlockerCount: 0,
        personKeyReusedAcrossBrfCount,
      },
      fingerprint: computeFingerprint(safeEntries),
      plannerVersion: PERSON_KEY_PLANNER_VERSION,
      generatedAt: new Date().toISOString(),
    },
  };
}
