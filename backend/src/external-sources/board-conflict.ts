import { BoardRole, VerificationStatus } from '../../generated/prisma/client';

/**
 * Deterministisk konfliktmodell för styrelseobservationer (BRF-016 §13-14).
 * Ingen AI - en enda, dokumenterad regel:
 *
 * 1. Gruppera per (brfId, role) - men ENDAST för roller där en förening
 *    normalt har EN innehavare åt gången (se SINGLE_OCCUPANCY_ROLES nedan).
 *    Rader med status REJECTED räknas ALDRIG med (en avvisad observation
 *    är inte en legitim uppgift att jämföra mot).
 * 2. Inom en grupp: hitta den SENASTE `lastObservedAt` bland kvarvarande
 *    rader ("gruppens senaste observationstidpunkt").
 * 3. En rad är "AKTUELL" om den INTE är markerad OUTDATED OCH dess egen
 *    `lastObservedAt` ligger inom `CONFLICT_RECENCY_WINDOW_DAYS` dagar från
 *    gruppens senaste observationstidpunkt - dvs den har bekräftats
 *    ungefär samtidigt som den senaste kända uppgiften, inte bara en gång
 *    för länge sedan.
 * 4. KONFLIKT = 2 eller fler AKTUELLA rader i samma grupp. Eftersom samma
 *    (brfId, role, namn) alltid slås ihop till EN rad vid observation
 *    (se BoardContactService.upsertBoardMember) representerar flera rader
 *    i en grupp alltid OLIKA namngivna personer - ingen extra namnjämförelse
 *    behövs här.
 *
 * VARFÖR ett recency-fönster istället för en enkel "finns det >1 rad"-regel:
 * ett historiskt rollbyte (Anna 2024 -> Erik 2026) ska INTE flaggas som
 * konflikt (se §14: "två olika ordförande observerade flera år från
 * varandra är normalt historik") - fönstret gör detta automatiskt utan att
 * kräva att någon manuellt markerar den gamla raden OUTDATED. En AKTIV
 * OUTDATED-markering (människa säger uttryckligen "inte längre aktuell")
 * utesluter alltid raden, oavsett hur nyligen den observerades.
 *
 * VARFÖR SINGLE_OCCUPANCY_ROLES: BRF-016-piloten mot brf breitenfeld.se
 * visade en verklig, konkret brist i den ursprungliga modellen - en riktig
 * styrelse har NORMALT flera samtidiga Ledamöter och Suppleanter (t.ex. 3
 * ledamöter + 2 suppleanter, alla giltiga samtidigt). Utan denna spärr
 * flaggades ALLA dessa fullt legitima, samtidiga styrelsemedlemmar som
 * "konflikt", vilket urholkar signalens värde helt. Ordförande/vice
 * ordförande/kassör/sekreterare är däremot strukturellt enpersonsroller i en
 * svensk BRF-styrelse - två SAMTIDIGA innehavare av EN sådan roll är en
 * äkta, meningsfull avvikelse att flagga. Detta är en hård, dokumenterad
 * regel grundad i föreningsstruktur - ingen gissning/statistik.
 */

// BRF-049: exporterad (var tidigare privat) - board-apply-eligibility.ts
// behöver SAMMA regel för att avgöra om "en annan namngiven person har
// redan denna roll" är en äkta konflikt eller helt normalt (flera samtidiga
// ledamöter/suppleanter).
export const SINGLE_OCCUPANCY_ROLES: ReadonlySet<BoardRole> = new Set([
  BoardRole.ORDFORANDE,
  BoardRole.VICE_ORDFORANDE,
  BoardRole.KASSOR,
  BoardRole.SEKRETERARE,
]);

export const CONFLICT_RECENCY_WINDOW_DAYS = 30;
const CONFLICT_RECENCY_WINDOW_MS =
  CONFLICT_RECENCY_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export interface ConflictCheckInput {
  id: string;
  brfId: string;
  role: BoardRole;
  lastObservedAt: Date;
  verificationStatus: VerificationStatus;
}

/** Returnerar mängden av `id` som ingår i en aktiv konflikt (2+ aktuella, distinkta personer på samma roll/BRF). */
export function computeBoardMemberConflicts(
  members: ConflictCheckInput[],
): Set<string> {
  const conflictedIds = new Set<string>();
  const groups = new Map<string, ConflictCheckInput[]>();

  for (const member of members) {
    if (member.verificationStatus === 'REJECTED') continue;
    if (!SINGLE_OCCUPANCY_ROLES.has(member.role)) continue;
    const key = `${member.brfId}|${member.role}`;
    const list = groups.get(key) ?? [];
    list.push(member);
    groups.set(key, list);
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    const latestObservedAtMs = Math.max(
      ...group.map((m) => m.lastObservedAt.getTime()),
    );
    const active = group.filter(
      (m) =>
        m.verificationStatus !== 'OUTDATED' &&
        latestObservedAtMs - m.lastObservedAt.getTime() <=
          CONFLICT_RECENCY_WINDOW_MS,
    );

    if (active.length >= 2) {
      for (const m of active) conflictedIds.add(m.id);
    }
  }

  return conflictedIds;
}
