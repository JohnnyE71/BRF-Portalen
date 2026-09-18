import {
  reclassifyContactReach,
  hasBoardContactReach,
} from './board-contactability';

describe('reclassifyContactReach (BRF-047 DEL 5)', () => {
  it('MANAGING_AGENT räknas alltid som OTHER (förvaltaren är inte styrelsen)', () => {
    expect(
      reclassifyContactReach({ category: 'MANAGING_AGENT', email: null }),
    ).toBe('OTHER');
  });

  it('BOARD_ROLE förblir BOARD_ROLE', () => {
    expect(
      reclassifyContactReach({
        category: 'BOARD_ROLE',
        email: 'ordforande@brf.se',
      }),
    ).toBe('BOARD_ROLE');
  });

  it('BRF_GENERAL med en bekräftat allmän e-post förblir BRF_GENERAL', () => {
    expect(
      reclassifyContactReach({ category: 'BRF_GENERAL', email: 'info@brf.se' }),
    ).toBe('BRF_GENERAL');
  });

  it('BRF_GENERAL med en OKLASSIFICERAD e-post (bara lagringsdefault) blir OTHER', () => {
    expect(
      reclassifyContactReach({
        category: 'BRF_GENERAL',
        email: 'anna.andersson@brf.se',
      }),
    ).toBe('OTHER');
  });

  it('BRF_GENERAL utan e-post (bara telefon) kan inte omklassificeras - förblir BRF_GENERAL', () => {
    expect(
      reclassifyContactReach({ category: 'BRF_GENERAL', email: null }),
    ).toBe('BRF_GENERAL');
  });
});

describe('hasBoardContactReach (BRF-047 DEL 6)', () => {
  it('SANT när en AKTUELL styrelsemedlem har en personbunden e-post', () => {
    expect(
      hasBoardContactReach({
        boardMembers: [
          {
            verificationStatus: 'UNVERIFIED',
            email: 'anna@brf.se',
            phone: null,
          },
        ],
        brfContacts: [],
      }),
    ).toBe(true);
  });

  it('SANT när en AKTUELL BrfContact är BOARD_ROLE, även utan någon personbunden kontakt', () => {
    expect(
      hasBoardContactReach({
        boardMembers: [],
        brfContacts: [
          {
            verificationStatus: 'VERIFIED',
            category: 'BOARD_ROLE',
            email: 'ordforande@brf.se',
          },
        ],
      }),
    ).toBe(true);
  });

  it('FALSKT när det enda som finns är en bekräftat allmän BRF_GENERAL-kontakt (aldrig ogrundat BRF_GENERAL)', () => {
    expect(
      hasBoardContactReach({
        boardMembers: [],
        brfContacts: [
          {
            verificationStatus: 'VERIFIED',
            category: 'BRF_GENERAL',
            email: 'info@brf.se',
          },
        ],
      }),
    ).toBe(false);
  });

  it('FALSKT när den enda styrelsemedlemmen är REJECTED', () => {
    expect(
      hasBoardContactReach({
        boardMembers: [
          { verificationStatus: 'REJECTED', email: 'anna@brf.se', phone: null },
        ],
        brfContacts: [],
      }),
    ).toBe(false);
  });

  it('FALSKT när den enda styrelsemedlemmen är OUTDATED (inte längre aktuell)', () => {
    expect(
      hasBoardContactReach({
        boardMembers: [
          { verificationStatus: 'OUTDATED', email: 'anna@brf.se', phone: null },
        ],
        brfContacts: [],
      }),
    ).toBe(false);
  });

  it('FALSKT när inget alls finns', () => {
    expect(hasBoardContactReach({ boardMembers: [], brfContacts: [] })).toBe(
      false,
    );
  });

  it('SANT när styrelsemedlemmen bara har telefon (ingen e-post krävs)', () => {
    expect(
      hasBoardContactReach({
        boardMembers: [
          {
            verificationStatus: 'UNVERIFIED',
            email: null,
            phone: '0701234567',
          },
        ],
        brfContacts: [],
      }),
    ).toBe(true);
  });
});
