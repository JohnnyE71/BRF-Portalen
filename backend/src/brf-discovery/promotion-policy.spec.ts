import {
  classifyPromotionPolicy,
  PromotionPolicyInput,
  TERMINAL_BLOCKED_REASONS,
  ACTIONABLE_BLOCKED_REASONS,
} from './promotion-policy';

function baseInput(
  overrides: Partial<PromotionPolicyInput> = {},
): PromotionPolicyInput {
  return {
    hasValidOrgNumber: true,
    hasExistingBrfOrgNrMatch: false,
    isAlreadyLinked: false,
    legalForm: 'CONFIRMED_BRF_LEGAL_FORM',
    geographicStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
    activityStatus: 'ACTIVE',
    hasIdentityConflict: false,
    verifiedNotBrf: false,
    scbMembership: 'SCB_INCLUDED_TARGET_MUNICIPALITY',
    sourceConfirmationRequired: false,
    ...overrides,
  };
}

describe('classifyPromotionPolicy', () => {
  // DEL 32 #1
  it('samtliga starka gates gröna + SCB bekräftar målkommunen -> AUTO_READY', () => {
    const result = classifyPromotionPolicy(baseInput());
    expect(result.result).toBe('AUTO_READY');
    expect(result.blockedReason).toBeNull();
    expect(result.manualReviewReason).toBeNull();
  });

  // DEL 32 #2
  it('SCB_STATUS_POPULATION_EXCLUDED + ACTIVE + övriga gates gröna -> MANUAL_REVIEW (HIGH_CONFIDENCE_MANUAL)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ scbMembership: 'SCB_STATUS_POPULATION_EXCLUDED' }),
    );
    expect(result.result).toBe('MANUAL_REVIEW');
    expect(result.manualReviewReason).toBe('SCB_STATUS_POPULATION_EXCLUDED');
    expect(result.manualReviewTier).toBe('HIGH_CONFIDENCE_MANUAL');
  });

  // DEL 32 #3
  it('SCB_NOT_PRESENT + stark evidens i övrigt -> MANUAL_REVIEW (STANDARD_MANUAL)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ scbMembership: 'SCB_NOT_PRESENT' }),
    );
    expect(result.result).toBe('MANUAL_REVIEW');
    expect(result.manualReviewReason).toBe('SCB_NOT_PRESENT');
    expect(result.manualReviewTier).toBe('STANDARD_MANUAL');
  });

  it('SCB_NOT_YET_CHECKED + stark evidens i övrigt -> MANUAL_REVIEW (STANDARD_MANUAL), ALDRIG en gissning', () => {
    const result = classifyPromotionPolicy(
      baseInput({ scbMembership: 'SCB_NOT_YET_CHECKED' }),
    );
    expect(result.result).toBe('MANUAL_REVIEW');
    expect(result.manualReviewReason).toBe('SCB_NOT_YET_CHECKED');
    expect(result.manualReviewTier).toBe('STANDARD_MANUAL');
  });

  // DEL 32 #4
  it('SCB anger annan säteskommun -> BLOCKED_MUNICIPALITY_MISMATCH', () => {
    const result = classifyPromotionPolicy(
      baseInput({ scbMembership: 'SCB_OTHER_MUNICIPALITY' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('BLOCKED_MUNICIPALITY_MISMATCH');
  });

  // DEL 32 #5
  it('INACTIVE (Bolagsverket) -> BLOCKED, oavsett övriga gates', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'INACTIVE' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INACTIVE');
  });

  // DEL 32 #6
  it('FETCH_ERROR (Bolagsverket) -> BLOCKED_VERIFICATION_ERROR, ALDRIG implicit ACTIVE', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'FETCH_ERROR' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('BLOCKED_VERIFICATION_ERROR');
  });

  // DEL 32 #7
  it('identitetskonflikt -> BLOCKED (IDENTITY_CONFLICT), går FÖRE alla andra kontroller', () => {
    const result = classifyPromotionPolicy(
      baseInput({
        hasIdentityConflict: true,
        scbMembership: 'SCB_INCLUDED_TARGET_MUNICIPALITY',
      }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('IDENTITY_CONFLICT');
  });

  it('identitetskonflikt vid Bolagsverket-uppslag (activityStatus=IDENTITY_CONFLICT) -> BLOCKED', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'IDENTITY_CONFLICT' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('IDENTITY_CONFLICT');
  });

  // DEL 32 #8
  it('saknad Bolagsverket-identitetsverifiering (sourceConfirmationRequired) -> BLOCKED (SOURCE_CONFIRMATION_REQUIRED)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ sourceConfirmationRequired: true }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('SOURCE_CONFIRMATION_REQUIRED');
  });

  // BRF-082 DEL 31: regression - sourceConfirmationRequired MÅSTE avgöras
  // FÖRE activityStatus==='NOT_YET_CHECKED' (samma underliggande
  // verifiedAt-fält, se promotion-policy-signals.ts) - annars döljs SOURCE_
  // CONFIRMATION_REQUIRED bakom den mer generella INSUFFICIENT_EVIDENCE.
  it('BRF-082 DEL 31: sourceConfirmationRequired + activityStatus=NOT_YET_CHECKED -> SOURCE_CONFIRMATION_REQUIRED (INTE INSUFFICIENT_EVIDENCE)', () => {
    const result = classifyPromotionPolicy(
      baseInput({
        sourceConfirmationRequired: true,
        activityStatus: 'NOT_YET_CHECKED',
      }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('SOURCE_CONFIRMATION_REQUIRED');
  });

  // BRF-084 DEL 1/2/31: regression för huvudfixen - ett REDAN, DEFINITIVT
  // NOT_BRF-utfall ska ALLTID klassas BLOCKED/NOT_BRF, ALDRIG falla vidare
  // till SOURCE_CONFIRMATION_REQUIRED (som skulle antyda att ytterligare
  // verifiering krävs/hjälper - felaktigt för ett redan avgjort resultat).
  it('BRF-084 DEL 31 #1/#2: verifiedNotBrf=true -> BLOCKED (NOT_BRF), ALDRIG SOURCE_CONFIRMATION_REQUIRED', () => {
    const result = classifyPromotionPolicy(
      baseInput({ verifiedNotBrf: true, sourceConfirmationRequired: false }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('NOT_BRF');
  });

  it('BRF-084 DEL 31 #2: verifiedNotBrf=true körs FÖRE sourceConfirmationRequired, oavsett dess värde', () => {
    const result = classifyPromotionPolicy(
      baseInput({ verifiedNotBrf: true, sourceConfirmationRequired: true }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('NOT_BRF');
  });

  it('BRF-084 DEL 31 #3: genuint olöst identitet (verifiedNotBrf=false, sourceConfirmationRequired=true) förblir SOURCE_CONFIRMATION_REQUIRED - fixen begränsar sig till NOT_BRF', () => {
    const result = classifyPromotionPolicy(
      baseInput({ verifiedNotBrf: false, sourceConfirmationRequired: true }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('SOURCE_CONFIRMATION_REQUIRED');
  });

  it('BRF-084 DEL 31 #4/#5/#6/#7: NOT_BRF prioriteras korrekt även när andra, senare gates skulle blockera av andra skäl (INACTIVE/WRONG_LEGAL_FORM/municipality)', () => {
    const result = classifyPromotionPolicy(
      baseInput({
        verifiedNotBrf: true,
        sourceConfirmationRequired: false,
        activityStatus: 'INACTIVE',
        legalForm: 'OTHER_LEGAL_FORM',
        geographicStatus: 'CONFIRMED_OTHER_MUNICIPALITY',
      }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('NOT_BRF');
  });

  it('BRF-084 DEL 31 #4: INACTIVE prioriteras korrekt framför senare gates när verifiedNotBrf=false', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'INACTIVE', legalForm: 'OTHER_LEGAL_FORM' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INACTIVE');
  });

  it('BRF-084 DEL 31 #5: WRONG_LEGAL_FORM (legalForm, ej verifiedNotBrf) prioriteras korrekt', () => {
    const result = classifyPromotionPolicy(
      baseInput({ legalForm: 'OTHER_LEGAL_FORM' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('WRONG_LEGAL_FORM');
  });

  it('BRF-084 DEL 31 #6: IDENTITY_CONFLICT prioriteras korrekt FÖRE verifiedNotBrf (mer grundläggande brist)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ hasIdentityConflict: true, verifiedNotBrf: true }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('IDENTITY_CONFLICT');
  });

  it('BRF-084 DEL 31 #7: municipality mismatch prioriteras korrekt när verifiedNotBrf=false', () => {
    const result = classifyPromotionPolicy(
      baseInput({ geographicStatus: 'CONFIRMED_OTHER_MUNICIPALITY' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('BLOCKED_MUNICIPALITY_MISMATCH');
  });

  it('BRF-084 DEL 31 #8: en BLOCKED-kandidat har exakt EN primary blocker reason (invariant)', () => {
    const scenarios: Partial<PromotionPolicyInput>[] = [
      { hasExistingBrfOrgNrMatch: true },
      { hasValidOrgNumber: false },
      { hasIdentityConflict: true },
      { verifiedNotBrf: true },
      { sourceConfirmationRequired: true },
      { activityStatus: 'INACTIVE' },
      { legalForm: 'OTHER_LEGAL_FORM' },
      { geographicStatus: 'CONFIRMED_OTHER_MUNICIPALITY' },
    ];
    for (const s of scenarios) {
      const result = classifyPromotionPolicy(baseInput(s));
      expect(result.result).toBe('BLOCKED');
      expect(typeof result.blockedReason).toBe('string');
      expect(result.manualReviewReason).toBeNull();
      expect(result.manualReviewTier).toBeNull();
    }
  });

  it('BRF-084 DEL 31 #9: explain-why facts innehåller ett NOT_BRF-specifikt faktum, skilt från source-confirmation-fallet', () => {
    const notBrfResult = classifyPromotionPolicy(
      baseInput({ verifiedNotBrf: true }),
    );
    const sourceConfirmResult = classifyPromotionPolicy(
      baseInput({ sourceConfirmationRequired: true }),
    );
    expect(notBrfResult.facts.some((f) => f.code === 'VERIFIED_NOT_BRF')).toBe(
      true,
    );
    expect(
      sourceConfirmResult.facts.some(
        (f) => f.code === 'SOURCE_CONFIRMATION_REQUIRED',
      ),
    ).toBe(true);
  });

  it('BRF-084 DEL 31 #10: terminal blocker (NOT_BRF) är strukturellt skild från actionable blocker (SOURCE_CONFIRMATION_REQUIRED) - olika blockedReason-värden', () => {
    const terminal = classifyPromotionPolicy(
      baseInput({ verifiedNotBrf: true }),
    );
    const actionable = classifyPromotionPolicy(
      baseInput({ sourceConfirmationRequired: true }),
    );
    expect(terminal.blockedReason).not.toBe(actionable.blockedReason);
    expect(TERMINAL_BLOCKED_REASONS.has(terminal.blockedReason!)).toBe(true);
    expect(ACTIONABLE_BLOCKED_REASONS.has(actionable.blockedReason!)).toBe(
      true,
    );
  });

  it('redan registrerad (org.nr matchar en befintlig Brf) -> BLOCKED (ALREADY_REGISTERED), går FÖRE allt annat', () => {
    const result = classifyPromotionPolicy(
      baseInput({ hasExistingBrfOrgNrMatch: true }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('ALREADY_REGISTERED');
  });

  it('redan länkad (linkedBrfId satt) -> BLOCKED (ALREADY_REGISTERED)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ isAlreadyLinked: true }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('ALREADY_REGISTERED');
  });

  it('ogiltigt organisationsnummer -> BLOCKED (INVALID_ORGNR)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ hasValidOrgNumber: false }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INVALID_ORGNR');
  });

  it('fel juridisk form -> BLOCKED (WRONG_LEGAL_FORM)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ legalForm: 'OTHER_LEGAL_FORM' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('WRONG_LEGAL_FORM');
  });

  it('okänd juridisk form (ingen gissning på CONFIRMED) -> BLOCKED (INSUFFICIENT_EVIDENCE)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ legalForm: 'UNKNOWN_LEGAL_FORM' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('SCB anger annan juridisk form än Bolagsverket -> BLOCKED (WRONG_LEGAL_FORM)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ scbMembership: 'SCB_OTHER_FILTER_EXCLUDED' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('WRONG_LEGAL_FORM');
  });

  it('motstridigt SCB-svar (SCB_UNKNOWN) -> BLOCKED (INSUFFICIENT_EVIDENCE)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ scbMembership: 'SCB_UNKNOWN' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('geografiskt ej verifierad (INSUFFICIENT_EVIDENCE) -> BLOCKED (INSUFFICIENT_EVIDENCE)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ geographicStatus: 'INSUFFICIENT_EVIDENCE' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('geografiskt bekräftad ANNAN kommun -> BLOCKED (BLOCKED_MUNICIPALITY_MISMATCH)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ geographicStatus: 'CONFIRMED_OTHER_MUNICIPALITY' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('BLOCKED_MUNICIPALITY_MISMATCH');
  });

  it('aktivitet aldrig kontrollerad (NOT_YET_CHECKED) -> BLOCKED (INSUFFICIENT_EVIDENCE), ALDRIG implicit ACTIVE', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'NOT_YET_CHECKED' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('osäker aktivitetsstatus (UNCERTAIN) -> BLOCKED (INSUFFICIENT_EVIDENCE)', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'UNCERTAIN' }),
    );
    expect(result.result).toBe('BLOCKED');
    expect(result.blockedReason).toBe('INSUFFICIENT_EVIDENCE');
  });

  // DEL 32 #11/#12: deterministisk, exakt en klassificering.
  it('är deterministisk - samma indata ger alltid samma utdata', () => {
    const input = baseInput({ scbMembership: 'SCB_NOT_PRESENT' });
    const a = classifyPromotionPolicy(input);
    const b = classifyPromotionPolicy(input);
    expect(a).toEqual(b);
  });

  it('ger EXAKT ett resultat (AUTO_READY/MANUAL_REVIEW/BLOCKED) - aldrig flera samtidigt', () => {
    const scenarios: PromotionPolicyInput[] = [
      baseInput(),
      baseInput({ scbMembership: 'SCB_STATUS_POPULATION_EXCLUDED' }),
      baseInput({ activityStatus: 'INACTIVE' }),
      baseInput({ hasIdentityConflict: true }),
    ];
    for (const s of scenarios) {
      const result = classifyPromotionPolicy(s);
      const flags = [
        result.result === 'AUTO_READY',
        result.result === 'MANUAL_REVIEW',
        result.result === 'BLOCKED',
      ].filter(Boolean);
      expect(flags.length).toBe(1);
    }
  });

  it('facts-listan är alltid fullständig (samtliga huvudsignaler), oavsett resultat', () => {
    const result = classifyPromotionPolicy(
      baseInput({ activityStatus: 'INACTIVE' }),
    );
    const codes = result.facts.map((f) => f.code);
    expect(codes.some((c) => c.startsWith('ACTIVITY_'))).toBe(true);
    expect(codes.some((c) => c.startsWith('LEGAL_FORM_'))).toBe(true);
    expect(codes.some((c) => c.startsWith('GEOGRAPHY_'))).toBe(true);
    expect(codes.some((c) => c.startsWith('SCB_'))).toBe(true);
    expect(result.facts.length).toBeGreaterThanOrEqual(6);
  });
});
