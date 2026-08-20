import {
  computeAgreementStatus,
  isExpiringWithinMonths,
} from './agreement-status';

const NOW = new Date('2026-06-15T12:00:00Z');
const PAST = new Date('2025-01-01');
const FUTURE = new Date('2027-01-01');
const SOON = new Date('2026-08-01'); // ~6 veckor efter NOW

describe('computeAgreementStatus', () => {
  it('TERMINATED vinner alltid, oavsett datum', () => {
    expect(
      computeAgreementStatus(
        { startDate: PAST, endDate: FUTURE, storedStatus: 'TERMINATED' },
        NOW,
      ),
    ).toBe('TERMINATED');
    expect(
      computeAgreementStatus(
        { startDate: null, endDate: null, storedStatus: 'TERMINATED' },
        NOW,
      ),
    ).toBe('TERMINATED');
  });

  it('UNKNOWN när inga datum finns (och inte TERMINATED)', () => {
    expect(
      computeAgreementStatus(
        { startDate: null, endDate: null, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('UNKNOWN');
  });

  it('UPCOMING när startdatum ligger i framtiden', () => {
    expect(
      computeAgreementStatus(
        { startDate: FUTURE, endDate: null, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('UPCOMING');
  });

  it('EXPIRED när slutdatum har passerat', () => {
    expect(
      computeAgreementStatus(
        { startDate: PAST, endDate: PAST, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('EXPIRED');
  });

  it('ACTIVE när avtalet pågår (start passerat, slut i framtiden)', () => {
    expect(
      computeAgreementStatus(
        { startDate: PAST, endDate: FUTURE, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('ACTIVE');
  });

  it('ACTIVE för ett löpande avtal utan känt slutdatum (start passerat)', () => {
    expect(
      computeAgreementStatus(
        { startDate: PAST, endDate: null, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('ACTIVE');
  });

  it('ignorerar ett lagrat ACTIVE/UPCOMING/EXPIRED som motsäger datumen', () => {
    // Lagrat status="ACTIVE" men datumen säger att avtalet redan gått ut -
    // beräkningen ska ALLTID vinna utom för TERMINATED.
    expect(
      computeAgreementStatus(
        { startDate: PAST, endDate: PAST, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('EXPIRED');
  });

  it('exakt på slutdatumet räknas som EXPIRED (inklusive)', () => {
    expect(
      computeAgreementStatus(
        { startDate: PAST, endDate: NOW, storedStatus: 'ACTIVE' },
        NOW,
      ),
    ).toBe('EXPIRED');
  });
});

describe('isExpiringWithinMonths', () => {
  it('false om inget slutdatum är känt', () => {
    expect(isExpiringWithinMonths(null, 3, NOW)).toBe(false);
  });

  it('false om slutdatumet redan har passerat', () => {
    expect(isExpiringWithinMonths(PAST, 12, NOW)).toBe(false);
  });

  it('true om slutdatumet infaller inom perioden', () => {
    expect(isExpiringWithinMonths(SOON, 3, NOW)).toBe(true);
  });

  it('false om slutdatumet ligger längre bort än perioden', () => {
    expect(isExpiringWithinMonths(FUTURE, 3, NOW)).toBe(false);
  });

  it('true precis på gränsen (inklusive)', () => {
    const exactlyThreeMonths = new Date(NOW);
    exactlyThreeMonths.setMonth(exactlyThreeMonths.getMonth() + 3);
    expect(isExpiringWithinMonths(exactlyThreeMonths, 3, NOW)).toBe(true);
  });
});
