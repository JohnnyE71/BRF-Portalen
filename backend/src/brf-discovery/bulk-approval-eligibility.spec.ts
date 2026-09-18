import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
} from '../../generated/prisma/client';
import {
  BulkApprovalEligibilityInput,
  computeBulkApprovalEligibility,
} from './bulk-approval-eligibility';

function baseCandidate(
  overrides: Partial<BulkApprovalEligibilityInput> = {},
): BulkApprovalEligibilityInput {
  return {
    candidateStatus: BrfCandidateStatus.PENDING,
    organisationNumber: '7696123456',
    verificationOutcome: BrfCandidateVerificationOutcome.VERIFIED_BRF,
    nameConflict: false,
    identityConfidence: IdentityConfidence.VERY_HIGH,
    scbObservedAt: new Date('2026-08-27T10:00:00Z'),
    svenskBrfObservedAt: null,
    ...overrides,
  };
}

describe('BRF-054: computeBulkApprovalEligibility (ren funktion)', () => {
  const noExisting = new Set<string>();

  it('A: SCB + Bolagsverket-verifierad + ingen konflikt -> ELIGIBLE', () => {
    expect(computeBulkApprovalEligibility(baseCandidate(), noExisting)).toEqual(
      { eligible: true },
    );
  });

  it('A2: SCB + SvenskBrf tillsammans -> fortfarande ELIGIBLE (SCB observerad räcker)', () => {
    const c = baseCandidate({ svenskBrfObservedAt: new Date() });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: true,
    });
  });

  it('B: ogiltigt org.nr -> BLOCKED (INVALID_ORGANISATION_NUMBER)', () => {
    const c = baseCandidate({ organisationNumber: '123' });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'INVALID_ORGANISATION_NUMBER',
    });
  });

  it('B2: saknat org.nr -> BLOCKED (INVALID_ORGANISATION_NUMBER)', () => {
    const c = baseCandidate({ organisationNumber: null });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'INVALID_ORGANISATION_NUMBER',
    });
  });

  it('C: Bolagsverket = ej BRF -> BLOCKED (NEGATIVE_BOLAGSVERKET_VERIFICATION)', () => {
    const c = baseCandidate({
      verificationOutcome: BrfCandidateVerificationOutcome.NOT_BRF,
    });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'NEGATIVE_BOLAGSVERKET_VERIFICATION',
    });
  });

  it('C2: aldrig verifierad (LOOKUP_ERROR) -> BLOCKED (NOT_VERIFIED_AS_BRF)', () => {
    const c = baseCandidate({
      verificationOutcome: BrfCandidateVerificationOutcome.LOOKUP_ERROR,
    });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'NOT_VERIFIED_AS_BRF',
    });
  });

  it('C3: aldrig försökt verifierad (null) -> BLOCKED (NOT_VERIFIED_AS_BRF)', () => {
    const c = baseCandidate({ verificationOutcome: null });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'NOT_VERIFIED_AS_BRF',
    });
  });

  it('D: identitetskonflikt (Bolagsverket-nivå) -> BLOCKED (IDENTITY_CONFLICT)', () => {
    const c = baseCandidate({
      verificationOutcome: BrfCandidateVerificationOutcome.IDENTITY_CONFLICT,
    });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'IDENTITY_CONFLICT',
    });
  });

  it('D2: namnkonflikt (sekundär flagga) -> BLOCKED (IDENTITY_CONFLICT)', () => {
    const c = baseCandidate({ nameConflict: true });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'IDENTITY_CONFLICT',
    });
  });

  it('E: befintlig Brf med samma org.nr -> BLOCKED (EXISTING_BRF)', () => {
    const c = baseCandidate({ organisationNumber: '7696123456' });
    expect(computeBulkApprovalEligibility(c, new Set(['7696123456']))).toEqual({
      eligible: false,
      blockReason: 'EXISTING_BRF',
    });
  });

  it('F: låg identitetskonfidens -> BLOCKED (LOW_IDENTITY_CONFIDENCE)', () => {
    const c = baseCandidate({ identityConfidence: IdentityConfidence.MEDIUM });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'LOW_IDENTITY_CONFIDENCE',
    });
  });

  it('G: kandidatstatus inte längre PENDING (t.ex. DUPLICATE) -> BLOCKED (NOT_PENDING)', () => {
    const c = baseCandidate({ candidateStatus: BrfCandidateStatus.DUPLICATE });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'NOT_PENDING',
    });
  });

  it('H: SvenskBrf-only (aldrig sedd av SCB) -> BLOCKED (SVENSKBRF_ONLY_INSUFFICIENT), trots i övrigt starka signaler', () => {
    const c = baseCandidate({
      scbObservedAt: null,
      svenskBrfObservedAt: new Date(),
    });
    expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
      eligible: false,
      blockReason: 'SVENSKBRF_ONLY_INSUFFICIENT',
    });
  });

  // BRF-056 DEL 9-11: den nya, smala alternativa vägen för SvenskBRF-only +
  // explicit verifierad geografi (bokstäverna nedan följer BRF-056:s eget
  // DEL 11-schema, INTE samma bokstäver som A-H ovan).
  describe('BRF-056: SvenskBRF-only + geographicVerificationStatus', () => {
    function svenskBrfOnly(
      overrides: Partial<BulkApprovalEligibilityInput> = {},
    ): BulkApprovalEligibilityInput {
      return baseCandidate({
        scbObservedAt: null,
        svenskBrfObservedAt: new Date('2026-08-19T09:00:00Z'),
        ...overrides,
      });
    }

    it('BRF-056 A: en vanlig SCB-observerad kandidat förblir ELIGIBLE oavsett geographicVerificationStatus (geografisk väg påverkar ALDRIG SCB-vägen)', () => {
      const c = baseCandidate({
        scbObservedAt: new Date(),
        svenskBrfObservedAt: null,
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: true,
      });
    });

    it('BRF-056 B: SvenskBRF-only + CONFIRMED_TARGET_MUNICIPALITY -> ELIGIBLE', () => {
      const c = svenskBrfOnly({
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: true,
      });
    });

    it('BRF-056 C: SvenskBRF-only + CONFIRMED_OTHER_MUNICIPALITY -> BLOCKED (SVENSKBRF_ONLY_OTHER_MUNICIPALITY)', () => {
      const c = svenskBrfOnly({
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: false,
        blockReason: 'SVENSKBRF_ONLY_OTHER_MUNICIPALITY',
      });
    });

    it('BRF-056 D: SvenskBRF-only + INSUFFICIENT_EVIDENCE -> BLOCKED (SVENSKBRF_ONLY_INSUFFICIENT)', () => {
      const c = svenskBrfOnly({
        geographicVerificationStatus:
          GeographicVerificationStatus.INSUFFICIENT_EVIDENCE,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: false,
        blockReason: 'SVENSKBRF_ONLY_INSUFFICIENT',
      });
    });

    it('BRF-056 E: SvenskBRF-only + SOURCE_DATA_ERROR -> BLOCKED (SVENSKBRF_ONLY_SOURCE_DATA_ERROR)', () => {
      const c = svenskBrfOnly({
        geographicVerificationStatus:
          GeographicVerificationStatus.SOURCE_DATA_ERROR,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: false,
        blockReason: 'SVENSKBRF_ONLY_SOURCE_DATA_ERROR',
      });
    });

    it('BRF-056 F: SvenskBRF-only utan geografisk status alls (null/aldrig granskad) -> BLOCKED (SVENSKBRF_ONLY_INSUFFICIENT), samma som INSUFFICIENT_EVIDENCE', () => {
      const c = svenskBrfOnly({ geographicVerificationStatus: null });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: false,
        blockReason: 'SVENSKBRF_ONLY_INSUFFICIENT',
      });
      // Fältet helt utelämnat (undefined, t.ex. en äldre anropsplats) ska
      // ge exakt samma resultat - ingen skillnad mellan null och undefined.
      const cUndefined = svenskBrfOnly({
        geographicVerificationStatus: undefined,
      });
      expect(computeBulkApprovalEligibility(cUndefined, noExisting)).toEqual({
        eligible: false,
        blockReason: 'SVENSKBRF_ONLY_INSUFFICIENT',
      });
    });

    it('BRF-056 G: SvenskBRF-only + CONFIRMED_TARGET_MUNICIPALITY men LÅG identitetskonfidens -> fortfarande BLOCKED (LOW_IDENTITY_CONFIDENCE) - den geografiska vägen kringgår INTE tidigare kontroller', () => {
      const c = svenskBrfOnly({
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
        identityConfidence: IdentityConfidence.MEDIUM,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: false,
        blockReason: 'LOW_IDENTITY_CONFIDENCE',
      });
    });

    it('BRF-056 H: SvenskBRF-only + CONFIRMED_TARGET_MUNICIPALITY men EJ Bolagsverket-verifierad -> fortfarande BLOCKED (NOT_VERIFIED_AS_BRF)', () => {
      const c = svenskBrfOnly({
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
        verificationOutcome: BrfCandidateVerificationOutcome.LOOKUP_ERROR,
      });
      expect(computeBulkApprovalEligibility(c, noExisting)).toEqual({
        eligible: false,
        blockReason: 'NOT_VERIFIED_AS_BRF',
      });
    });
  });
});
