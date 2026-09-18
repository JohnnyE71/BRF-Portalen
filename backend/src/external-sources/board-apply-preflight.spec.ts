import {
  BoardApplyCandidate,
  ExistingVerifiedBoardMember,
  classifyApplyCandidate,
  classifyApplyCandidates,
  flagAmbiguousContactOwners,
} from './board-apply-preflight';

function candidate(
  overrides: Partial<BoardApplyCandidate>,
): BoardApplyCandidate {
  return {
    id: 'cand-1',
    brfId: 'brf-1',
    name: 'Anna Andersson',
    role: 'ORDFORANDE',
    documentId: null,
    verificationStatus: 'UNVERIFIED',
    hasRecencySignal: true,
    normalizedContact: null,
    ...overrides,
  };
}

describe('BRF-047 DEL 9: classifyApplyCandidate', () => {
  it('HISTORICAL_ONLY: en kandidat med documentId !== null räknas ALDRIG som "nu", oavsett övriga signaler', () => {
    const c = candidate({
      documentId: 'doc-1',
      verificationStatus: 'VERIFIED',
    });
    expect(classifyApplyCandidate(c, [], false)).toBe('HISTORICAL_ONLY');
  });

  it('CONFLICTING_PERSON: en ANNAN redan VERIFIED person innehar samma roll', () => {
    const existing: ExistingVerifiedBoardMember[] = [
      { brfId: 'brf-1', name: 'Erik Eriksson', role: 'ORDFORANDE' },
    ];
    const c = candidate({ name: 'Anna Andersson', role: 'ORDFORANDE' });
    expect(classifyApplyCandidate(c, existing, false)).toBe(
      'CONFLICTING_PERSON',
    );
  });

  it('CONFLICTING_ROLE: SAMMA person redan VERIFIED med en ANNAN roll', () => {
    const existing: ExistingVerifiedBoardMember[] = [
      { brfId: 'brf-1', name: 'Anna Andersson', role: 'LEDAMOT' },
    ];
    const c = candidate({ name: 'Anna Andersson', role: 'ORDFORANDE' });
    expect(classifyApplyCandidate(c, existing, false)).toBe('CONFLICTING_ROLE');
  });

  it('CONFLICTING_ROLE-jämförelsen är skiftlägesokänslig (samma person, olika kapitalisering)', () => {
    const existing: ExistingVerifiedBoardMember[] = [
      { brfId: 'brf-1', name: 'ANNA ANDERSSON', role: 'LEDAMOT' },
    ];
    const c = candidate({ name: 'anna andersson', role: 'ORDFORANDE' });
    expect(classifyApplyCandidate(c, existing, false)).toBe('CONFLICTING_ROLE');
  });

  it('IDENTICAL: exakt (namn, roll) redan VERIFIED - inget att applicera', () => {
    const existing: ExistingVerifiedBoardMember[] = [
      { brfId: 'brf-1', name: 'Anna Andersson', role: 'ORDFORANDE' },
    ];
    const c = candidate({ name: 'Anna Andersson', role: 'ORDFORANDE' });
    expect(classifyApplyCandidate(c, existing, false)).toBe('IDENTICAL');
  });

  it('INSUFFICIENT_RECENCY: ingen aktualitetssignal, trots webbcrawl-källa', () => {
    const c = candidate({ hasRecencySignal: false });
    expect(classifyApplyCandidate(c, [], false)).toBe('INSUFFICIENT_RECENCY');
  });

  it('INSUFFICIENT_VERIFICATION: inga konflikter, aktualitet stöder fyndet, men fortfarande UNVERIFIED', () => {
    const c = candidate({
      hasRecencySignal: true,
      verificationStatus: 'UNVERIFIED',
    });
    expect(classifyApplyCandidate(c, [], false)).toBe(
      'INSUFFICIENT_VERIFICATION',
    );
  });

  it('SAFE_NEW: inga konflikter, aktualitet stöder fyndet, redan VERIFIED', () => {
    const c = candidate({
      hasRecencySignal: true,
      verificationStatus: 'VERIFIED',
    });
    expect(classifyApplyCandidate(c, [], false)).toBe('SAFE_NEW');
  });

  it('SAFE_NEW: en annan BRF:s VERIFIED-rader påverkar aldrig klassificeringen (brf-scopat)', () => {
    const existing: ExistingVerifiedBoardMember[] = [
      { brfId: 'brf-OTHER', name: 'Anna Andersson', role: 'LEDAMOT' },
    ];
    const c = candidate({
      brfId: 'brf-1',
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      verificationStatus: 'VERIFIED',
    });
    expect(classifyApplyCandidate(c, existing, false)).toBe('SAFE_NEW');
  });

  it('AMBIGUOUS_CONTACT_OWNER vinner ÖVER allt annat när flaggad', () => {
    const c = candidate({
      documentId: 'doc-1',
      verificationStatus: 'VERIFIED',
    });
    expect(classifyApplyCandidate(c, [], true)).toBe('AMBIGUOUS_CONTACT_OWNER');
  });

  it('prioritetsordning: CONFLICTING_PERSON vinner över CONFLICTING_ROLE när båda skulle kunna gälla', () => {
    // Två existerande VERIFIED-rader: en ANNAN person har samma roll,
    // OCH samma person (kandidaten) har en ANNAN roll sedan tidigare.
    const existing: ExistingVerifiedBoardMember[] = [
      { brfId: 'brf-1', name: 'Erik Eriksson', role: 'ORDFORANDE' },
      { brfId: 'brf-1', name: 'Anna Andersson', role: 'LEDAMOT' },
    ];
    const c = candidate({ name: 'Anna Andersson', role: 'ORDFORANDE' });
    expect(classifyApplyCandidate(c, existing, false)).toBe(
      'CONFLICTING_PERSON',
    );
  });
});

describe('BRF-047 DEL 9: flagAmbiguousContactOwners', () => {
  it('flaggar en kontakt som delas av TVÅ OLIKA namn inom samma BRF', () => {
    const candidates: BoardApplyCandidate[] = [
      candidate({
        id: 'c1',
        name: 'Anna Andersson',
        normalizedContact: 'info@brf.se',
      }),
      candidate({
        id: 'c2',
        name: 'Erik Eriksson',
        normalizedContact: 'info@brf.se',
      }),
    ];
    const flagged = flagAmbiguousContactOwners(candidates);
    expect(flagged.has('c1')).toBe(true);
    expect(flagged.has('c2')).toBe(true);
  });

  it('flaggar INTE en kontakt som bara nämns för SAMMA person flera gånger', () => {
    const candidates: BoardApplyCandidate[] = [
      candidate({
        id: 'c1',
        name: 'Anna Andersson',
        normalizedContact: 'anna@brf.se',
      }),
      candidate({
        id: 'c2',
        name: 'Anna Andersson',
        normalizedContact: 'anna@brf.se',
      }),
    ];
    const flagged = flagAmbiguousContactOwners(candidates);
    expect(flagged.size).toBe(0);
  });

  it('flaggar INTE kandidater utan någon kontakt alls', () => {
    const candidates: BoardApplyCandidate[] = [
      candidate({ id: 'c1', normalizedContact: null }),
      candidate({ id: 'c2', normalizedContact: null }),
    ];
    expect(flagAmbiguousContactOwners(candidates).size).toBe(0);
  });

  it('delad kontakt mellan OLIKA BRF:er flaggas inte (brf-scopat)', () => {
    const candidates: BoardApplyCandidate[] = [
      candidate({
        id: 'c1',
        brfId: 'brf-1',
        name: 'Anna',
        normalizedContact: 'x@x.se',
      }),
      candidate({
        id: 'c2',
        brfId: 'brf-2',
        name: 'Erik',
        normalizedContact: 'x@x.se',
      }),
    ];
    expect(flagAmbiguousContactOwners(candidates).size).toBe(0);
  });
});

describe('BRF-047 DEL 9: classifyApplyCandidates (helhet)', () => {
  it('klassificerar en hel population i ett svep, inkl. AMBIGUOUS_CONTACT_OWNER-interaktion', () => {
    const candidates: BoardApplyCandidate[] = [
      candidate({ id: 'safe', verificationStatus: 'VERIFIED' }),
      candidate({
        id: 'ambiguous-a',
        name: 'Anna',
        normalizedContact: 'delad@brf.se',
      }),
      candidate({
        id: 'ambiguous-b',
        name: 'Erik',
        normalizedContact: 'delad@brf.se',
      }),
    ];
    const results = classifyApplyCandidates(candidates, new Map());
    const byId = Object.fromEntries(
      results.map((r) => [r.candidateId, r.category]),
    );
    expect(byId['safe']).toBe('SAFE_NEW');
    expect(byId['ambiguous-a']).toBe('AMBIGUOUS_CONTACT_OWNER');
    expect(byId['ambiguous-b']).toBe('AMBIGUOUS_CONTACT_OWNER');
  });
});
