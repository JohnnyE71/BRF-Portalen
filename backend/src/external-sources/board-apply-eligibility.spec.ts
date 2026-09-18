import {
  BoardRole,
  RecencyLevel,
  VerificationStatus,
} from '../../generated/prisma/client';
import {
  BoardMemberApplyInput,
  BoardMemberApplySibling,
  ContactApplyInput,
  ExistingVerifiedContact,
  evaluateBoardMemberApplyState,
  evaluateContactApplyState,
  isRecencyApplyEligible,
} from './board-apply-eligibility';

function member(
  overrides: Partial<BoardMemberApplyInput> = {},
): BoardMemberApplyInput {
  return {
    id: 'm1',
    brfId: 'brf1',
    name: 'Anna Andersson',
    role: BoardRole.ORDFORANDE,
    documentId: null,
    verificationStatus: VerificationStatus.VERIFIED,
    recencyLevel: RecencyLevel.CURRENT_STRONG,
    appliedAt: null,
    ...overrides,
  };
}

describe('BRF-049 DEL 2: isRecencyApplyEligible', () => {
  it('CURRENT_STRONG är eligible', () => {
    expect(isRecencyApplyEligible(RecencyLevel.CURRENT_STRONG)).toBe(true);
  });
  it('CURRENT_PLAUSIBLE är eligible', () => {
    expect(isRecencyApplyEligible(RecencyLevel.CURRENT_PLAUSIBLE)).toBe(true);
  });
  it('UNKNOWN är INTE eligible - var konservativ', () => {
    expect(isRecencyApplyEligible(RecencyLevel.UNKNOWN)).toBe(false);
  });
  it('OUTDATED är INTE eligible', () => {
    expect(isRecencyApplyEligible(RecencyLevel.OUTDATED)).toBe(false);
  });
  it('null (aldrig klassificerad) är INTE eligible', () => {
    expect(isRecencyApplyEligible(null)).toBe(false);
  });
});

describe('BRF-049 DEL 2/3: evaluateBoardMemberApplyState', () => {
  it('SAFE_NEW: VERIFIED, aktuell, ingen konflikt -> eligible', () => {
    const result = evaluateBoardMemberApplyState(member(), []);
    expect(result.eligible).toBe(true);
    expect(result.category).toBe('SAFE_NEW');
    expect(result.applied).toBe(false);
  });

  it('HISTORICAL_ONLY: documentId satt -> ALDRIG eligible, oavsett övriga signaler', () => {
    const result = evaluateBoardMemberApplyState(
      member({ documentId: 'doc1' }),
      [],
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('HISTORICAL_ONLY');
  });

  it('INSUFFICIENT_VERIFICATION: UNVERIFIED trots aktualitet -> blockerad', () => {
    const result = evaluateBoardMemberApplyState(
      member({ verificationStatus: VerificationStatus.UNVERIFIED }),
      [],
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('INSUFFICIENT_VERIFICATION');
  });

  it('INSUFFICIENT_RECENCY: VERIFIED men UNKNOWN aktualitet -> blockerad', () => {
    const result = evaluateBoardMemberApplyState(
      member({ recencyLevel: RecencyLevel.UNKNOWN }),
      [],
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('INSUFFICIENT_RECENCY');
  });

  it('CONFLICTING_PERSON: en ANNAN VERIFIED person har redan samma (enpersons-)roll -> ingen automatisk vinnare', () => {
    const siblings: BoardMemberApplySibling[] = [
      { id: 'other', name: 'Erik Eriksson', role: BoardRole.ORDFORANDE },
    ];
    const result = evaluateBoardMemberApplyState(member(), siblings);
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('CONFLICTING_PERSON');
  });

  it('CONFLICTING_ROLE: samma person redan VERIFIED med annan roll -> blockerad', () => {
    const siblings: BoardMemberApplySibling[] = [
      { id: 'other', name: 'Anna Andersson', role: BoardRole.SEKRETERARE },
    ];
    const result = evaluateBoardMemberApplyState(member(), siblings);
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('CONFLICTING_ROLE');
  });

  it('IDENTICAL: exakt (namn, roll) redan VERIFIED -> no-op, inte eligible', () => {
    const siblings: BoardMemberApplySibling[] = [
      { id: 'other', name: 'Anna Andersson', role: BoardRole.ORDFORANDE },
    ];
    const result = evaluateBoardMemberApplyState(member(), siblings);
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('IDENTICAL');
  });

  it('applied=true när appliedAt redan är satt (idempotens-underlag)', () => {
    const result = evaluateBoardMemberApplyState(
      member({ appliedAt: new Date('2026-08-01') }),
      [],
    );
    expect(result.applied).toBe(true);
    expect(result.appliedAt).toEqual(new Date('2026-08-01'));
  });

  it('en flerpersonsroll (LEDAMOT) blockeras INTE av en annan samtidig VERIFIED ledamot - flera ledamöter är normal styrelsestruktur (SINGLE_OCCUPANCY_ROLES, board-conflict.ts)', () => {
    const siblings: BoardMemberApplySibling[] = [
      { id: 'other', name: 'Bertil Bengtsson', role: BoardRole.LEDAMOT },
    ];
    const result = evaluateBoardMemberApplyState(
      member({ role: BoardRole.LEDAMOT, name: 'Cecilia Carlsson' }),
      siblings,
    );
    expect(result.eligible).toBe(true);
    expect(result.category).toBe('SAFE_NEW');
  });

  it('en enpersonsroll (KASSOR) BLOCKERAS av en annan samtidig VERIFIED person i samma roll - två kassörer kan inte båda vara "aktuella"', () => {
    const siblings: BoardMemberApplySibling[] = [
      { id: 'other', name: 'Bertil Bengtsson', role: BoardRole.KASSOR },
    ];
    const result = evaluateBoardMemberApplyState(
      member({ role: BoardRole.KASSOR, name: 'Cecilia Carlsson' }),
      siblings,
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('CONFLICTING_PERSON');
  });
});

function contact(
  overrides: Partial<ContactApplyInput> = {},
): ContactApplyInput {
  return {
    id: 'c1',
    brfId: 'brf1',
    category: 'BOARD_ROLE',
    role: BoardRole.ORDFORANDE,
    managingAgentId: null,
    email: 'ordforande@brf.se',
    phone: null,
    documentId: null,
    verificationStatus: VerificationStatus.VERIFIED,
    recencyLevel: RecencyLevel.CURRENT_STRONG,
    appliedAt: null,
    ...overrides,
  };
}

describe('BRF-049 DEL 2/4: evaluateContactApplyState', () => {
  it('SAFE_NEW: VERIFIED, aktuell, ingen konflikt -> eligible', () => {
    const result = evaluateContactApplyState(contact(), []);
    expect(result.eligible).toBe(true);
    expect(result.category).toBe('SAFE_NEW');
  });

  it('HISTORICAL_ONLY: documentId satt -> ALDRIG eligible', () => {
    const result = evaluateContactApplyState(
      contact({ documentId: 'doc1' }),
      [],
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('HISTORICAL_ONLY');
  });

  it('IDENTICAL: samma roll + samma e-post redan VERIFIED -> no-op', () => {
    const siblings: ExistingVerifiedContact[] = [
      {
        id: 'other',
        category: 'BOARD_ROLE',
        role: BoardRole.ORDFORANDE,
        managingAgentId: null,
        email: 'ordforande@brf.se',
        phone: null,
      },
    ];
    const result = evaluateContactApplyState(contact(), siblings);
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('IDENTICAL');
  });

  it('CONFLICTING_VALUE: samma roll men ANNAN e-post redan VERIFIED -> ingen automatisk vinnare', () => {
    const siblings: ExistingVerifiedContact[] = [
      {
        id: 'other',
        category: 'BOARD_ROLE',
        role: BoardRole.ORDFORANDE,
        managingAgentId: null,
        email: 'gammal-ordforande@brf.se',
        phone: null,
      },
    ];
    const result = evaluateContactApplyState(contact(), siblings);
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('CONFLICTING_VALUE');
  });

  it('en BRF_GENERAL-kontakt med samma e-post är ALDRIG en konflikt mot en BOARD_ROLE-kontakt (olika kategori = olika grupp)', () => {
    const siblings: ExistingVerifiedContact[] = [
      {
        id: 'other',
        category: 'BRF_GENERAL',
        role: null,
        managingAgentId: null,
        email: 'ordforande@brf.se',
        phone: null,
      },
    ];
    const result = evaluateContactApplyState(contact(), siblings);
    expect(result.eligible).toBe(true);
    expect(result.category).toBe('SAFE_NEW');
  });

  it('MANAGING_AGENT-kontakter grupperas per managingAgentId - olika förvaltare konfliktar inte', () => {
    const candidate = contact({
      category: 'MANAGING_AGENT',
      role: null,
      managingAgentId: 'agent-a',
      email: 'kontakt@agenta.se',
    });
    const siblings: ExistingVerifiedContact[] = [
      {
        id: 'other',
        category: 'MANAGING_AGENT',
        role: null,
        managingAgentId: 'agent-b',
        email: 'kontakt@agentb.se',
        phone: null,
      },
    ];
    const result = evaluateContactApplyState(candidate, siblings);
    expect(result.eligible).toBe(true);
  });

  it('INSUFFICIENT_RECENCY: VERIFIED men OUTDATED -> blockerad', () => {
    const result = evaluateContactApplyState(
      contact({ recencyLevel: RecencyLevel.OUTDATED }),
      [],
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('INSUFFICIENT_RECENCY');
  });

  it('INSUFFICIENT_VERIFICATION: UNVERIFIED trots aktualitet -> blockerad', () => {
    const result = evaluateContactApplyState(
      contact({ verificationStatus: VerificationStatus.UNVERIFIED }),
      [],
    );
    expect(result.eligible).toBe(false);
    expect(result.category).toBe('INSUFFICIENT_VERIFICATION');
  });
});
