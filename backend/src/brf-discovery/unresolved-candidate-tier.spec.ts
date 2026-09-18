import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
} from '../../generated/prisma/client';
import {
  classifyEvidenceTier,
  classifyGeographicConfidence,
  classifyOrgNumberValidity,
  simulateTierAPromotion,
  UnresolvedCandidateTierInput,
} from './unresolved-candidate-tier';

/**
 * BRF-076 DEL 31: regressionstester för den nya evidence-tier-
 * klassificeraren. Bygger uttryckligen OVANPÅ redan testad
 * bulk-approval-eligibility.spec.ts-logik - dessa tester verifierar BARA
 * tolkningslagret (Tier A-E), inte om reglerna i sig är rätt (det täcks
 * redan av det andra testfilen).
 */

// Ett riktigt, Luhn-giltigt org.nr (hämtat från en verklig, live BRF-rad) -
// den ursprungliga bulk-approval-eligibility.spec.ts-fixturen
// ("7696123456") klarar INTE Luhn-kontrollen, vilket aldrig spelade någon
// roll där (den funktionen Luhn-kontrollerar inte) men SKULLE ge fel
// klassificering här (denna modul lägger MEDVETET till en striktare
// Luhn-kontroll, se DEL 3/modulens egen kommentar).
const VALID_ORGNR = '7696076442';

function baseCandidate(
  overrides: Partial<UnresolvedCandidateTierInput> = {},
): UnresolvedCandidateTierInput {
  return {
    candidateStatus: BrfCandidateStatus.PENDING,
    organisationNumber: VALID_ORGNR,
    verificationOutcome: BrfCandidateVerificationOutcome.VERIFIED_BRF,
    nameConflict: false,
    identityConfidence: IdentityConfidence.VERY_HIGH,
    scbObservedAt: new Date('2026-08-27T10:00:00Z'),
    svenskBrfObservedAt: null,
    name: 'Brf Exempel',
    ...overrides,
  };
}

describe('BRF-076: classifyOrgNumberValidity', () => {
  it('#5: giltigt, Luhn-korrekt org.nr -> VALID_ORGNR', () => {
    expect(classifyOrgNumberValidity(VALID_ORGNR)).toBe('VALID_ORGNR');
  });

  it('#5: saknat org.nr -> MISSING_ORGNR', () => {
    expect(classifyOrgNumberValidity(null)).toBe('MISSING_ORGNR');
  });

  it('#5: fel Luhn-checksumma (rätt format, fel sista siffra) -> INVALID_ORGNR', () => {
    expect(classifyOrgNumberValidity('7696123456')).toBe('INVALID_ORGNR');
  });

  it('#5: fel format (för kort) -> INVALID_ORGNR', () => {
    expect(classifyOrgNumberValidity('12345')).toBe('INVALID_ORGNR');
  });
});

describe('BRF-076: classifyGeographicConfidence', () => {
  it('#11: SCB-observerad -> VERIFIED_MUNICIPALITY (SCB är i sig kommun-scopad)', () => {
    expect(
      classifyGeographicConfidence({
        municipality: 'Göteborg',
        scbObservedAt: new Date(),
        svenskBrfObservedAt: null,
      }),
    ).toBe('VERIFIED_MUNICIPALITY');
  });

  it('#11: explicit CONFIRMED_TARGET_MUNICIPALITY -> VERIFIED_MUNICIPALITY även utan SCB', () => {
    expect(
      classifyGeographicConfidence({
        municipality: 'Mölndal',
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      }),
    ).toBe('VERIFIED_MUNICIPALITY');
  });

  it('#11: SvenskBRF-only, aldrig granskad -> SOURCE_MUNICIPALITY_ONLY', () => {
    expect(
      classifyGeographicConfidence({
        municipality: 'Partille',
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus: null,
      }),
    ).toBe('SOURCE_MUNICIPALITY_ONLY');
  });

  it('#6/#11: CONFIRMED_OTHER_MUNICIPALITY -> CONFLICTING_MUNICIPALITY', () => {
    expect(
      classifyGeographicConfidence({
        municipality: 'Partille',
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY,
      }),
    ).toBe('CONFLICTING_MUNICIPALITY');
  });

  it('#11: ingen källa alls -> UNKNOWN_MUNICIPALITY', () => {
    expect(
      classifyGeographicConfidence({
        municipality: null,
        scbObservedAt: null,
        svenskBrfObservedAt: null,
      }),
    ).toBe('UNKNOWN_MUNICIPALITY');
  });
});

describe('BRF-076: classifyEvidenceTier', () => {
  const noExisting = new Set<string>();

  it('#2/#9: en genuint ny, stark kandidat (SCB+Bolagsverket, ingen konflikt) -> TIER A', () => {
    const result = classifyEvidenceTier(baseCandidate(), noExisting);
    expect(result.tier).toBe('A');
    expect(result.tierLabel).toBe('PROMOTION_READY');
  });

  it('#5: saknat org.nr -> TIER E, når ALDRIG bulk-approval-eligibility', () => {
    const c = baseCandidate({ organisationNumber: null });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('E');
    expect(result.tierLabel).toBe('INSUFFICIENT_IDENTITY');
  });

  it('#4/#10: EXISTING_BRF-fallet (getCandidateMetrics borde redan uteslutit detta) klassas som en explicit, flaggad CONFLICT - aldrig tyst Tier A', () => {
    const c = baseCandidate();
    const existing = new Set([VALID_ORGNR]);
    const result = classifyEvidenceTier(c, existing);
    expect(result.tier).toBe('D');
    expect(result.conflictType).toBe('ORGNR_CONFLICT');
    expect(result.reason).toMatch(/INKONSISTENT/);
  });

  it('#1: redan REJECTED (status inte längre PENDING) -> TIER D, aldrig A', () => {
    const c = baseCandidate({ candidateStatus: BrfCandidateStatus.REJECTED });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('D');
  });

  it('#6: municipality conflict (SvenskBRF-only, geografiskt bekräftad ANNAN kommun) -> TIER D, ALDRIG Tier A oavsett hur stark identiteten annars är', () => {
    const c = baseCandidate({
      scbObservedAt: null,
      svenskBrfObservedAt: new Date(),
      geographicVerificationStatus:
        GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY,
    });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('D');
    expect(result.conflictType).toBe('MUNICIPALITY_CONFLICT');
  });

  it('#7: SCB + SvenskBRF tillsammans, allt i övrigt korrekt -> TIER A (SCB räcker, ingen extra geografisk granskning krävs)', () => {
    const c = baseCandidate({ svenskBrfObservedAt: new Date() });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('A');
  });

  it('#8: SvenskBRF-only, stark identitet, ALDRIG geografiskt granskad -> TIER B (starkt men kräver granskning), ALDRIG A', () => {
    const c = baseCandidate({
      scbObservedAt: null,
      svenskBrfObservedAt: new Date(),
      geographicVerificationStatus: null,
    });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('B');
    expect(result.missingEvidence).toContain('GEOGRAPHY');
  });

  it('SvenskBRF-only, SVAG identitet, aldrig granskad -> TIER C (inte tillräckligt stark för B)', () => {
    const c = baseCandidate({
      scbObservedAt: null,
      svenskBrfObservedAt: new Date(),
      geographicVerificationStatus: null,
      identityConfidence: IdentityConfidence.LOW,
    });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('C');
  });

  it('#9: konflikt (nameConflict) -> TIER D, ALDRIG Tier A oavsett övriga starka signaler', () => {
    // OBS: verificationOutcome måste vara VERIFIED_BRF (basfixturen) för att
    // nameConflict-kontrollen ska nås - computeBulkApprovalEligibility()
    // kontrollerar verificationOutcome FÖRE nameConflict (se dess egen
    // stegordning), ett null-värde hade fångats som NOT_VERIFIED_AS_BRF
    // innan nameConflict ens hann utvärderas.
    const c = baseCandidate({ nameConflict: true });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('D');
    expect(result.conflictType).toBe('NAME_CONFLICT');
  });

  it('Bolagsverket NOT_BRF -> TIER D, conflictType VERIFICATION_NEGATIVE', () => {
    const c = baseCandidate({
      verificationOutcome: BrfCandidateVerificationOutcome.NOT_BRF,
    });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('D');
    expect(result.conflictType).toBe('VERIFICATION_NEGATIVE');
  });

  it('stark identitet men Bolagsverket-verifiering aldrig körd (NOT_VERIFIED_AS_BRF) -> TIER B', () => {
    const c = baseCandidate({ verificationOutcome: null });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('B');
    expect(result.missingEvidence).toContain('SOURCE_CONFIRMATION');
  });

  it('svag identitet OCH Bolagsverket-verifiering saknas -> TIER C, inte B', () => {
    const c = baseCandidate({
      verificationOutcome: null,
      identityConfidence: IdentityConfidence.MEDIUM,
    });
    const result = classifyEvidenceTier(c, noExisting);
    expect(result.tier).toBe('C');
  });
});

describe('BRF-076: simulateTierAPromotion (DEL 22-23, ren matematik - aldrig capad)', () => {
  it('#12: registered+tierA överstiger SCB-population -> divergence=true, RÅ (okapad) hypotetisk %', () => {
    // Mölndal-liknande fall: 179 redan registrerade, SCB=156.
    const result = simulateTierAPromotion(179, 10, 156);
    expect(result.hypotheticalTotal).toBe(189);
    expect(result.divergence).toBe(true);
    expect(result.hypotheticalCoveragePercent).toBeCloseTo(121.2, 1);
    expect(result.hypotheticalCoveragePercent).toBeGreaterThan(100); // aldrig capad vid 100
  });

  it('normalt fall (under 100 %) -> divergence=false', () => {
    const result = simulateTierAPromotion(56, 5, 65);
    expect(result.hypotheticalTotal).toBe(61);
    expect(result.divergence).toBe(false);
    expect(result.hypotheticalCoveragePercent).toBeCloseTo(93.8, 1);
  });

  it('officialPopulation=null (ingen SCB-count känd) -> hypotheticalCoveragePercent=null, divergence=false', () => {
    const result = simulateTierAPromotion(10, 5, null);
    expect(result.hypotheticalTotal).toBe(15);
    expect(result.hypotheticalCoveragePercent).toBeNull();
    expect(result.divergence).toBe(false);
  });

  it('tierACount=0 -> hypotheticalTotal oförändrat lika med registeredBrf (simuleringen i sig skriver aldrig något)', () => {
    const result = simulateTierAPromotion(1845, 0, 24911);
    expect(result.hypotheticalTotal).toBe(1845);
  });
});
