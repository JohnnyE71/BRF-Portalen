import type { BoardRole } from '../../generated/prisma/client';

/**
 * BRF-114 §17 - jämförelse mellan extraherade styrelseobservationer och
 * befintliga BoardMember-rader. Ren funktion, inga sidoeffekter.
 *
 * NO_LONGER_OBSERVED betyder ENDAST "personen återfinns inte i den valda
 * nyare källan" - aldrig "har lämnat styrelsen", och leder aldrig till
 * radering.
 */

export type BoardChangeStatus =
  | 'NEW_PERSON'
  | 'SAME_PERSON_SAME_ROLE'
  | 'SAME_PERSON_CHANGED_ROLE'
  | 'ROLE_CONFLICT'
  | 'NAME_CONFLICT';

export interface ObservedForComparison {
  key: string;
  name: string;
  role: BoardRole;
}

export interface ExistingForComparison {
  id: string;
  name: string;
  role: BoardRole;
  /** Källa: dokument (documentId) eller aktuell webb-/manuell rad. */
  source: 'CURRENT' | 'DOCUMENT';
  reportingYear: number | null;
}

export interface ComparisonRow {
  key: string;
  status: BoardChangeStatus;
  /** Befintlig rad som jämförelsen gjordes mot (om någon). */
  matchedExistingId: string | null;
  matchedExistingRole: BoardRole | null;
  detail: string | null;
}

export interface ComparisonResult {
  rows: ComparisonRow[];
  noLongerObserved: { existingId: string; name: string; role: BoardRole }[];
  summary: {
    newPersons: number;
    unchanged: number;
    changedRole: number;
    conflicts: number;
    noLongerObserved: number;
  };
}

const SINGLE_OCCUPANCY: BoardRole[] = [
  'ORDFORANDE',
  'VICE_ORDFORANDE',
  'KASSOR',
  'SEKRETERARE',
];

function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function compareBoardObservations(
  observed: ObservedForComparison[],
  existing: ExistingForComparison[],
): ComparisonResult {
  const rows: ComparisonRow[] = [];
  const existingByName = new Map<string, ExistingForComparison[]>();
  for (const e of existing) {
    const n = norm(e.name);
    existingByName.set(n, [...(existingByName.get(n) ?? []), e]);
  }
  const observedNames = new Set(observed.map((o) => norm(o.name)));

  // Samma namn med två olika observerade roller -> NAME_CONFLICT (kan vara
  // två personer med samma namn, eller en person med två roller).
  const rolesByObservedName = new Map<string, Set<BoardRole>>();
  for (const o of observed) {
    const n = norm(o.name);
    rolesByObservedName.set(
      n,
      new Set([...(rolesByObservedName.get(n) ?? []), o.role]),
    );
  }

  for (const o of observed) {
    const n = norm(o.name);
    const roles = rolesByObservedName.get(n) ?? new Set();
    const selfConflict = [...roles].filter(
      (r) =>
        r !== o.role &&
        SINGLE_OCCUPANCY.includes(r) &&
        SINGLE_OCCUPANCY.includes(o.role),
    );
    if (selfConflict.length > 0) {
      rows.push({
        key: o.key,
        status: 'NAME_CONFLICT',
        matchedExistingId: null,
        matchedExistingRole: null,
        detail: 'Samma namn anges med flera specifika roller i källan.',
      });
      continue;
    }
    const matches = existingByName.get(n) ?? [];
    if (matches.length === 0) {
      // Enpersonsroll som en ANNAN befintlig person innehar -> ROLE_CONFLICT.
      const holder = SINGLE_OCCUPANCY.includes(o.role)
        ? existing.find(
            (e) =>
              e.role === o.role && norm(e.name) !== n && e.source === 'CURRENT',
          )
        : undefined;
      if (holder) {
        rows.push({
          key: o.key,
          status: 'ROLE_CONFLICT',
          matchedExistingId: holder.id,
          matchedExistingRole: holder.role,
          detail: `${holder.name} innehar redan rollen i befintlig styrelse.`,
        });
      } else {
        rows.push({
          key: o.key,
          status: 'NEW_PERSON',
          matchedExistingId: null,
          matchedExistingRole: null,
          detail: null,
        });
      }
      continue;
    }
    const sameRole = matches.find((e) => e.role === o.role);
    if (sameRole) {
      rows.push({
        key: o.key,
        status: 'SAME_PERSON_SAME_ROLE',
        matchedExistingId: sameRole.id,
        matchedExistingRole: sameRole.role,
        detail: null,
      });
    } else {
      const m = matches[0];
      rows.push({
        key: o.key,
        status: 'SAME_PERSON_CHANGED_ROLE',
        matchedExistingId: m.id,
        matchedExistingRole: m.role,
        detail: `Befintlig rad anger ${m.role}.`,
      });
    }
  }

  const noLongerObserved = existing
    .filter((e) => !observedNames.has(norm(e.name)))
    .map((e) => ({ existingId: e.id, name: e.name, role: e.role }));

  return {
    rows,
    noLongerObserved,
    summary: {
      newPersons: rows.filter((r) => r.status === 'NEW_PERSON').length,
      unchanged: rows.filter((r) => r.status === 'SAME_PERSON_SAME_ROLE')
        .length,
      changedRole: rows.filter((r) => r.status === 'SAME_PERSON_CHANGED_ROLE')
        .length,
      conflicts: rows.filter(
        (r) => r.status === 'ROLE_CONFLICT' || r.status === 'NAME_CONFLICT',
      ).length,
      noLongerObserved: noLongerObserved.length,
    },
  };
}

export function boardFingerprint(
  items: { name: string; role: BoardRole }[],
): string {
  return items
    .map((i) => `${norm(i.name)}|${i.role}`)
    .sort()
    .join(';');
}
