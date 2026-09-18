import {
  BoardPersonIdentityEvidenceRow,
  computeBoardPersonIdentityFingerprint,
  computeBoardPersonIdentityReviewVersion,
} from './board-person-identity-review-fingerprint';

function row(
  overrides: Partial<BoardPersonIdentityEvidenceRow> & {
    boardMemberId: string;
  },
): BoardPersonIdentityEvidenceRow {
  return {
    name: 'Anna Andersson',
    role: 'LEDAMOT',
    roleSourceText: 'ledamot',
    reportingYear: 2024,
    termYear: null,
    startDate: null,
    endDate: null,
    note: null,
    verificationStatus: 'UNVERIFIED',
    personKey: null,
    phone: null,
    email: null,
    documentId: null,
    documentType: null,
    documentFiscalYear: null,
    documentFileName: null,
    sourceReferenceId: null,
    sourceReferencePage: null,
    sourceReferenceExcerpt: null,
    sourceType: null,
    ...overrides,
  };
}

describe('BRF-145 (Board Person Identity Review): board-person-identity-review-fingerprint', () => {
  describe('computeBoardPersonIdentityFingerprint()', () => {
    it('är oberoende av radernas ordning (sorterar deterministiskt på boardMemberId)', () => {
      const a = row({ boardMemberId: 'id-1' });
      const b = row({ boardMemberId: 'id-2', role: 'ORDFORANDE' });
      const fp1 = computeBoardPersonIdentityFingerprint([a, b]);
      const fp2 = computeBoardPersonIdentityFingerprint([b, a]);
      expect(fp1).toBe(fp2);
    });

    it('ändrar fingerprint om personKey ändras på en rad', () => {
      const a = row({ boardMemberId: 'id-1' });
      const fp1 = computeBoardPersonIdentityFingerprint([a]);
      const fp2 = computeBoardPersonIdentityFingerprint([
        { ...a, personKey: 'anna andersson' },
      ]);
      expect(fp1).not.toBe(fp2);
    });

    it('ändrar fingerprint om ett nytt BoardMember tillkommer i gruppen', () => {
      const a = row({ boardMemberId: 'id-1' });
      const b = row({ boardMemberId: 'id-2' });
      const fp1 = computeBoardPersonIdentityFingerprint([a]);
      const fp2 = computeBoardPersonIdentityFingerprint([a, b]);
      expect(fp1).not.toBe(fp2);
    });

    it('ändrar fingerprint om rollen ändras', () => {
      const a = row({ boardMemberId: 'id-1', role: 'LEDAMOT' });
      const fp1 = computeBoardPersonIdentityFingerprint([a]);
      const fp2 = computeBoardPersonIdentityFingerprint([
        { ...a, role: 'ORDFORANDE' },
      ]);
      expect(fp1).not.toBe(fp2);
    });

    it('samma indata ger samma fingerprint (determinism)', () => {
      const a = row({ boardMemberId: 'id-1' });
      const b = row({ boardMemberId: 'id-2' });
      expect(computeBoardPersonIdentityFingerprint([a, b])).toBe(
        computeBoardPersonIdentityFingerprint([a, b]),
      );
    });
  });

  describe('computeBoardPersonIdentityReviewVersion()', () => {
    it('ändras om fingerprint ändras', () => {
      const v1 = computeBoardPersonIdentityReviewVersion({
        fingerprint: 'abc',
        status: 'OPEN',
      });
      const v2 = computeBoardPersonIdentityReviewVersion({
        fingerprint: 'xyz',
        status: 'OPEN',
      });
      expect(v1).not.toBe(v2);
    });

    it('ändras om status ändras', () => {
      const v1 = computeBoardPersonIdentityReviewVersion({
        fingerprint: 'abc',
        status: 'OPEN',
      });
      const v2 = computeBoardPersonIdentityReviewVersion({
        fingerprint: 'abc',
        status: 'PENDING_APPLY',
      });
      expect(v1).not.toBe(v2);
    });

    it('är stabil för identisk indata', () => {
      const v1 = computeBoardPersonIdentityReviewVersion({
        fingerprint: 'abc',
        status: 'OPEN',
      });
      const v2 = computeBoardPersonIdentityReviewVersion({
        fingerprint: 'abc',
        status: 'OPEN',
      });
      expect(v1).toBe(v2);
    });
  });
});
