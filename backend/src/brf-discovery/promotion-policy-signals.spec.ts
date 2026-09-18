import {
  derivePromotionPolicyInput,
  PromotionSignalCandidateRow,
} from './promotion-policy-signals';

function candidate(
  overrides: Partial<PromotionSignalCandidateRow> = {},
): PromotionSignalCandidateRow {
  return {
    organisationNumber: '5566778899',
    linkedBrfId: null,
    bolagsverketOrganisationForm: 'Bostadsrättsförening',
    geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
    sourceStatus: null,
    verifiedAt: new Date('2026-08-29T00:00:00Z'),
    verificationOutcome: 'VERIFIED_BRF',
    ...overrides,
  };
}

describe('derivePromotionPolicyInput', () => {
  const noExisting = new Set<string>();

  it('en fullt grön kandidat + SCB_STATUS_POPULATION_EXCLUDED-check -> korrekt policy-indata', () => {
    const input = derivePromotionPolicyInput(candidate(), noExisting, {
      reasonCode: 'INACTIVE',
    });
    expect(input).toMatchObject({
      hasValidOrgNumber: true,
      hasExistingBrfOrgNrMatch: false,
      isAlreadyLinked: false,
      legalForm: 'CONFIRMED_BRF_LEGAL_FORM',
      geographicStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
      activityStatus: 'ACTIVE',
      hasIdentityConflict: false,
      scbMembership: 'SCB_STATUS_POPULATION_EXCLUDED',
      sourceConfirmationRequired: false,
    });
  });

  it('ingen lagrad SCB-kontroll alls -> SCB_NOT_YET_CHECKED, ALDRIG en gissning', () => {
    const input = derivePromotionPolicyInput(candidate(), noExisting, null);
    expect(input.scbMembership).toBe('SCB_NOT_YET_CHECKED');
  });

  it('SOURCE_DATA_CONFLICT återläses korrekt som SCB_INCLUDED_TARGET_MUNICIPALITY', () => {
    const input = derivePromotionPolicyInput(candidate(), noExisting, {
      reasonCode: 'SOURCE_DATA_CONFLICT',
    });
    expect(input.scbMembership).toBe('SCB_INCLUDED_TARGET_MUNICIPALITY');
  });

  it('NOT_FOUND_IN_SCB -> SCB_NOT_PRESENT', () => {
    const input = derivePromotionPolicyInput(candidate(), noExisting, {
      reasonCode: 'NOT_FOUND_IN_SCB',
    });
    expect(input.scbMembership).toBe('SCB_NOT_PRESENT');
  });

  it('DIFFERENT_MUNICIPALITY -> SCB_OTHER_MUNICIPALITY', () => {
    const input = derivePromotionPolicyInput(candidate(), noExisting, {
      reasonCode: 'DIFFERENT_MUNICIPALITY',
    });
    expect(input.scbMembership).toBe('SCB_OTHER_MUNICIPALITY');
  });

  it('verifiedAt=null (aldrig kontrollerad ELLER tidigare FETCH_ERROR) -> NOT_YET_CHECKED, ALDRIG ACTIVE', () => {
    const input = derivePromotionPolicyInput(
      candidate({ verifiedAt: null, sourceStatus: null }),
      noExisting,
      null,
    );
    expect(input.activityStatus).toBe('NOT_YET_CHECKED');
  });

  it('sourceStatus satt + verifiedAt satt -> INACTIVE', () => {
    const input = derivePromotionPolicyInput(
      candidate({ sourceStatus: 'Avregistrerad' }),
      noExisting,
      null,
    );
    expect(input.activityStatus).toBe('INACTIVE');
  });

  // BRF-086 DEL A5/A8: huvudfixens regressionstest - ett KÄNT SCB-
  // ursprungsvärde ("Är verksam") får ALDRIG tolkas som Bolagsverket
  // INACTIVE (den ursprungliga buggen, BRF-085) - INTE HELLER som ACTIVE
  // (SCB:s status säger fortfarande INGENTING om Bolagsverkets uppfattning).
  // Korrekt: NOT_YET_CHECKED, samma konservativa bucket som "aldrig kontrollerad".
  it('BRF-086: sourceStatus="Är verksam" (känt SCB-ursprung) -> NOT_YET_CHECKED, ALDRIG INACTIVE, ALDRIG ACTIVE', () => {
    const input = derivePromotionPolicyInput(
      candidate({ sourceStatus: 'Är verksam' }),
      noExisting,
      null,
    );
    expect(input.activityStatus).toBe('NOT_YET_CHECKED');
    expect(input.activityStatus).not.toBe('INACTIVE');
    expect(input.activityStatus).not.toBe('ACTIVE');
  });

  it('BRF-086: en genuin, okänd Bolagsverket-avregistreringstext (INTE i SCB-allowlistan) förblir INACTIVE (regression, inte påverkad av hardeningen)', () => {
    const input = derivePromotionPolicyInput(
      candidate({ sourceStatus: 'Konkurs' }),
      noExisting,
      null,
    );
    expect(input.activityStatus).toBe('INACTIVE');
  });

  it('verificationOutcome=IDENTITY_CONFLICT -> activityStatus IDENTITY_CONFLICT + hasIdentityConflict', () => {
    const input = derivePromotionPolicyInput(
      candidate({ verificationOutcome: 'IDENTITY_CONFLICT' }),
      noExisting,
      null,
    );
    expect(input.activityStatus).toBe('IDENTITY_CONFLICT');
    expect(input.hasIdentityConflict).toBe(true);
  });

  it('verificationOutcome=NOT_FOUND -> UNCERTAIN, INTE ACTIVE', () => {
    const input = derivePromotionPolicyInput(
      candidate({ verificationOutcome: 'NOT_FOUND' }),
      noExisting,
      null,
    );
    expect(input.activityStatus).toBe('UNCERTAIN');
  });

  it('verificationOutcome=null (aldrig kontrollerad) -> sourceConfirmationRequired=true', () => {
    const input = derivePromotionPolicyInput(
      candidate({ verificationOutcome: null }),
      noExisting,
      null,
    );
    expect(input.sourceConfirmationRequired).toBe(true);
    expect(input.verifiedNotBrf).toBe(false);
  });

  it('verificationOutcome=LOOKUP_ERROR -> sourceConfirmationRequired=true (genuint retry-värt)', () => {
    const input = derivePromotionPolicyInput(
      candidate({ verificationOutcome: 'LOOKUP_ERROR' }),
      noExisting,
      null,
    );
    expect(input.sourceConfirmationRequired).toBe(true);
    expect(input.verifiedNotBrf).toBe(false);
  });

  // BRF-084 DEL 1/2: huvudfixens regressionstest - ett REDAN, DEFINITIVT
  // NOT_BRF-utfall är INTE "kräver bekräftelse", det ÄR redan bekräftat
  // (negativt). Innan denna fix gav `!== 'VERIFIED_BRF'`-jämförelsen
  // felaktigt sourceConfirmationRequired=true även för NOT_BRF.
  it('BRF-084: verificationOutcome=NOT_BRF -> verifiedNotBrf=true OCH sourceConfirmationRequired=false (INTE längre felaktigt true)', () => {
    const input = derivePromotionPolicyInput(
      candidate({ verificationOutcome: 'NOT_BRF' }),
      noExisting,
      null,
    );
    expect(input.verifiedNotBrf).toBe(true);
    expect(input.sourceConfirmationRequired).toBe(false);
  });

  it('BRF-084: verificationOutcome=VERIFIED_BRF -> verifiedNotBrf=false OCH sourceConfirmationRequired=false', () => {
    const input = derivePromotionPolicyInput(candidate(), noExisting, null);
    expect(input.verifiedNotBrf).toBe(false);
    expect(input.sourceConfirmationRequired).toBe(false);
  });

  it('org.nr matchar en befintlig, live Brf -> hasExistingBrfOrgNrMatch=true', () => {
    const existing = new Set(['5566778899']);
    const input = derivePromotionPolicyInput(candidate(), existing, null);
    expect(input.hasExistingBrfOrgNrMatch).toBe(true);
  });

  it('ogiltigt/saknat org.nr -> hasValidOrgNumber=false, hasExistingBrfOrgNrMatch alltid false', () => {
    const input = derivePromotionPolicyInput(
      candidate({ organisationNumber: null }),
      noExisting,
      null,
    );
    expect(input.hasValidOrgNumber).toBe(false);
    expect(input.hasExistingBrfOrgNrMatch).toBe(false);
  });

  it('geographicVerificationStatus=null -> NOT_YET_CHECKED', () => {
    const input = derivePromotionPolicyInput(
      candidate({ geographicVerificationStatus: null }),
      noExisting,
      null,
    );
    expect(input.geographicStatus).toBe('NOT_YET_CHECKED');
  });
});
