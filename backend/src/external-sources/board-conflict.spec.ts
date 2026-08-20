import {
  computeBoardMemberConflicts,
  ConflictCheckInput,
} from './board-conflict';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-08-18T12:00:00Z');

function member(
  overrides: Partial<ConflictCheckInput> & { id: string },
): ConflictCheckInput {
  return {
    brfId: 'brf-1',
    role: 'ORDFORANDE',
    lastObservedAt: NOW,
    verificationStatus: 'UNVERIFIED',
    ...overrides,
  };
}

describe('computeBoardMemberConflicts', () => {
  it('flaggar två olika AKTUELLA ordförande (båda nyligen observerade) som konflikt', () => {
    const members = [
      member({ id: 'a', lastObservedAt: NOW }),
      member({ id: 'b', lastObservedAt: new Date(NOW.getTime() - 2 * DAY_MS) }),
    ];
    const conflicts = computeBoardMemberConflicts(members);
    expect(conflicts).toEqual(new Set(['a', 'b']));
  });

  it('flaggar INTE ett historiskt rollbyte (observerade långt ifrån varandra i tiden)', () => {
    const members = [
      member({ id: 'old', lastObservedAt: new Date('2024-06-01T00:00:00Z') }),
      member({ id: 'new', lastObservedAt: new Date('2026-08-01T00:00:00Z') }),
    ];
    const conflicts = computeBoardMemberConflicts(members);
    expect(conflicts.size).toBe(0);
  });

  it('samma person från två källor slås redan ihop till en rad innan denna funktion (endast en rad i gruppen) -> ingen konflikt', () => {
    const members = [member({ id: 'a', lastObservedAt: NOW })];
    expect(computeBoardMemberConflicts(members).size).toBe(0);
  });

  it('olika roller för samma BRF jämförs aldrig mot varandra', () => {
    const members = [
      member({ id: 'a', role: 'ORDFORANDE', lastObservedAt: NOW }),
      member({ id: 'b', role: 'KASSOR', lastObservedAt: NOW }),
    ];
    expect(computeBoardMemberConflicts(members).size).toBe(0);
  });

  it('en OUTDATED-markerad observation räknas aldrig som aktuell, även om den är färsk', () => {
    const members = [
      member({
        id: 'active',
        lastObservedAt: NOW,
        verificationStatus: 'VERIFIED',
      }),
      member({
        id: 'outdated',
        lastObservedAt: NOW,
        verificationStatus: 'OUTDATED',
      }),
    ];
    const conflicts = computeBoardMemberConflicts(members);
    expect(conflicts.size).toBe(0);
  });

  it('en AVVISAD (REJECTED) observation räknas aldrig med, oavsett övriga rader', () => {
    const members = [
      member({ id: 'active', lastObservedAt: NOW }),
      member({
        id: 'rejected',
        lastObservedAt: NOW,
        verificationStatus: 'REJECTED',
      }),
    ];
    const conflicts = computeBoardMemberConflicts(members);
    expect(conflicts.size).toBe(0);
  });

  it('olika BRF:er jämförs aldrig mot varandra', () => {
    const members = [
      member({ id: 'a', brfId: 'brf-1', lastObservedAt: NOW }),
      member({ id: 'b', brfId: 'brf-2', lastObservedAt: NOW }),
    ];
    expect(computeBoardMemberConflicts(members).size).toBe(0);
  });

  it('tre aktuella personer på samma roll flaggar alla tre', () => {
    const members = [
      member({ id: 'a', lastObservedAt: NOW }),
      member({ id: 'b', lastObservedAt: NOW }),
      member({ id: 'c', lastObservedAt: new Date(NOW.getTime() - 1 * DAY_MS) }),
    ];
    expect(computeBoardMemberConflicts(members)).toEqual(
      new Set(['a', 'b', 'c']),
    );
  });

  it('gränsfall: exakt på fönsterkanten (30 dagar) räknas fortfarande som aktuell', () => {
    const members = [
      member({ id: 'a', lastObservedAt: NOW }),
      member({
        id: 'b',
        lastObservedAt: new Date(NOW.getTime() - 30 * DAY_MS),
      }),
    ];
    expect(computeBoardMemberConflicts(members)).toEqual(new Set(['a', 'b']));
  });

  it('gränsfall: strax utanför fönstret (31 dagar) räknas inte längre som aktuell', () => {
    const members = [
      member({ id: 'a', lastObservedAt: NOW }),
      member({
        id: 'b',
        lastObservedAt: new Date(NOW.getTime() - 31 * DAY_MS),
      }),
    ];
    expect(computeBoardMemberConflicts(members).size).toBe(0);
  });

  it('flaggar INTE flera samtidiga Ledamöter (normal flerpersonsroll) - BRF-016-piloten mot brf breitenfeld.se', () => {
    const members = [
      member({ id: 'a', role: 'LEDAMOT', lastObservedAt: NOW }),
      member({ id: 'b', role: 'LEDAMOT', lastObservedAt: NOW }),
      member({ id: 'c', role: 'LEDAMOT', lastObservedAt: NOW }),
    ];
    expect(computeBoardMemberConflicts(members).size).toBe(0);
  });

  it('flaggar INTE flera samtidiga Suppleanter (normal flerpersonsroll)', () => {
    const members = [
      member({ id: 'a', role: 'SUPPLEANT', lastObservedAt: NOW }),
      member({ id: 'b', role: 'SUPPLEANT', lastObservedAt: NOW }),
    ];
    expect(computeBoardMemberConflicts(members).size).toBe(0);
  });

  it('flaggar fortfarande två samtidiga Vice ordförande/Kassör/Sekreterare (enpersonsroller)', () => {
    for (const role of ['VICE_ORDFORANDE', 'KASSOR', 'SEKRETERARE'] as const) {
      const members = [
        member({ id: 'a', role, lastObservedAt: NOW }),
        member({ id: 'b', role, lastObservedAt: NOW }),
      ];
      expect(computeBoardMemberConflicts(members)).toEqual(new Set(['a', 'b']));
    }
  });
});
