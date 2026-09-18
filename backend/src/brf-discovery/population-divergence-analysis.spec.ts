import {
  normalizeCandidateOrgName,
  classifyNameMatch,
  classifyAddressMatch,
  isPossibleOrgNrReplacement,
  classifyLegalForm,
  classifyCurrentExistence,
  classifyDivergenceBucket,
  isSafeActiveNewBrf,
  DivergenceBucketInput,
  buildActiveTierAWhere,
  classifyCandidateDivergence,
  ExistingBrfLite,
  DivergenceCandidateInput,
} from './population-divergence-analysis';

/**
 * BRF-079 DEL 33: ren enhetstestning av analysmodulen - inget
 * databasberoende.
 */

describe('BRF-079: normalizeCandidateOrgName / classifyNameMatch', () => {
  it('#2: samma namn men olika org.nr -> klassas ALDRIG som en match "på egen hand" (namnmatch är bara en analyssignal)', () => {
    // Testar bara att funktionen returnerar en klassificering, inte att
    // den ensam avgör identitet - det ansvaret ligger hos anroparen
    // (DEL 5: "namnmatch är endast analyssignal").
    const result = classifyNameMatch('Brf Exempel', 'Brf Exempel');
    expect(result).toBe('EXACT_NORMALIZED_NAME');
  });

  it('stryker ENDAST Brf-prefix, skiljetecken, casing, mellanslag - behåller siffror/övriga ord', () => {
    expect(normalizeCandidateOrgName('Brf Exempelgatan 12')).toBe(
      'exempelgatan 12',
    );
    expect(
      normalizeCandidateOrgName('BOSTADSRÄTTSFÖRENINGEN Exempelgatan 12'),
    ).toBe('exempelgatan 12');
    expect(normalizeCandidateOrgName('Brf. Exempel (Göteborg)')).toBe(
      'exempel göteborg',
    );
  });

  it('EXACT_NORMALIZED_NAME efter normalisering av olika prefix/casing', () => {
    expect(
      classifyNameMatch(
        'Brf Exempelgatan 12',
        'Bostadsrättsföreningen Exempelgatan 12',
      ),
    ).toBe('EXACT_NORMALIZED_NAME');
  });

  it('STRONG_NAME_SIMILARITY vid delsträngsmatchning', () => {
    expect(
      classifyNameMatch(
        'Brf Exempelgatan 12',
        'Brf Exempelgatan 12 i Göteborg',
      ),
    ).toBe('STRONG_NAME_SIMILARITY');
  });

  it('NO_NAME_MATCH för genuint olika namn - ALDRIG en gissning', () => {
    expect(classifyNameMatch('Brf Aspen', 'Brf Björken')).toBe('NO_NAME_MATCH');
  });
});

describe('BRF-079: classifyAddressMatch', () => {
  it('#7: EXACT_ADDRESS_MATCH - samma gata och nummer', () => {
    expect(
      classifyAddressMatch('Storgatan 5', '41123', 'Storgatan 5', '41123'),
    ).toBe('EXACT_ADDRESS_MATCH');
  });

  it('#6: SAME_STREET_DIFFERENT_NUMBER', () => {
    expect(
      classifyAddressMatch('Storgatan 5', '41123', 'Storgatan 7', '41123'),
    ).toBe('SAME_STREET_DIFFERENT_NUMBER');
  });

  it('SAME_POSTAL_ADDRESS - olika gata men samma postnummer', () => {
    expect(
      classifyAddressMatch('Storgatan 5', '41123', 'Lillgatan 2', '41123'),
    ).toBe('SAME_POSTAL_ADDRESS');
  });

  it('NO_ADDRESS_MATCH - helt olika adress', () => {
    expect(
      classifyAddressMatch('Storgatan 5', '41123', 'Lillgatan 2', '58234'),
    ).toBe('NO_ADDRESS_MATCH');
  });

  it('ADDRESS_MISSING - en sida saknar adress', () => {
    expect(classifyAddressMatch(null, '41123', 'Storgatan 5', '41123')).toBe(
      'ADDRESS_MISSING',
    );
  });
});

describe('BRF-079 #3: isPossibleOrgNrReplacement (stark namn + exakt adress + annat org.nr)', () => {
  it('stark namnmatch + exakt adressmatch -> POSSIBLE_ORGNR_REPLACEMENT', () => {
    expect(
      isPossibleOrgNrReplacement(
        'EXACT_NORMALIZED_NAME',
        'EXACT_ADDRESS_MATCH',
      ),
    ).toBe(true);
    expect(
      isPossibleOrgNrReplacement(
        'STRONG_NAME_SIMILARITY',
        'EXACT_ADDRESS_MATCH',
      ),
    ).toBe(true);
  });

  it('stark namnmatch men BARA samma gata (olika nummer) -> INTE tillräckligt starkt för replacement-signal ensamt', () => {
    expect(
      isPossibleOrgNrReplacement(
        'EXACT_NORMALIZED_NAME',
        'SAME_STREET_DIFFERENT_NUMBER',
      ),
    ).toBe(false);
  });

  it('exakt adress men inget namnmatch -> INTE tillräckligt (produces duplicate signal only när BÅDA är starka)', () => {
    expect(
      isPossibleOrgNrReplacement('NO_NAME_MATCH', 'EXACT_ADDRESS_MATCH'),
    ).toBe(false);
  });
});

describe('BRF-079 #4: classifyLegalForm - blockerar Tier F/safe subset vid annan organisationsform', () => {
  it('"Bostadsrättsförening" -> CONFIRMED_BRF_LEGAL_FORM', () => {
    expect(classifyLegalForm('Bostadsrättsförening')).toBe(
      'CONFIRMED_BRF_LEGAL_FORM',
    );
  });

  it('en annan organisationsform -> OTHER_LEGAL_FORM', () => {
    expect(classifyLegalForm('Ekonomisk förening')).toBe('OTHER_LEGAL_FORM');
  });

  it('saknad uppgift -> UNKNOWN_LEGAL_FORM, ALDRIG en gissning på CONFIRMED', () => {
    expect(classifyLegalForm(null)).toBe('UNKNOWN_LEGAL_FORM');
  });
});

describe('BRF-079 #7/#8: classifyCurrentExistence', () => {
  it('#8: SCB-observation -> STRONG_CURRENT', () => {
    expect(
      classifyCurrentExistence({
        hasScbObservation: true,
        registrationDate: null,
        hasPossibleOrgNrReplacementSignal: false,
      }),
    ).toBe('STRONG_CURRENT');
  });

  it('#7: gammalt registreringsdatum (>50 år) utan annan signal -> STALE', () => {
    expect(
      classifyCurrentExistence({
        hasScbObservation: false,
        registrationDate: new Date('1960-01-01'),
        hasPossibleOrgNrReplacementSignal: false,
      }),
    ).toBe('STALE');
  });

  it('registreringsdatum <50 år, ingen SCB -> WEAK_CURRENT (ålder allena är ingen stark stale-signal)', () => {
    expect(
      classifyCurrentExistence({
        hasScbObservation: false,
        registrationDate: new Date('2010-01-01'),
        hasPossibleOrgNrReplacementSignal: false,
      }),
    ).toBe('WEAK_CURRENT');
  });

  it('saknat registreringsdatum -> UNKNOWN', () => {
    expect(
      classifyCurrentExistence({
        hasScbObservation: false,
        registrationDate: null,
        hasPossibleOrgNrReplacementSignal: false,
      }),
    ).toBe('UNKNOWN');
  });
});

describe('BRF-079 #9: classifyDivergenceBucket - exakt EN primär bucket, tydlig prioritetsordning', () => {
  function baseInput(
    overrides: Partial<DivergenceBucketInput> = {},
  ): DivergenceBucketInput {
    return {
      possibleOrgNrReplacement: false,
      legalForm: 'CONFIRMED_BRF_LEGAL_FORM',
      municipalityMismatch: false,
      recentlyRegistered: false,
      currentExistence: 'WEAK_CURRENT',
      ...overrides,
    };
  }

  it('duplicate/successor-signal går FÖRE allt annat -> bucket A', () => {
    expect(
      classifyDivergenceBucket(
        baseInput({
          possibleOrgNrReplacement: true,
          legalForm: 'OTHER_LEGAL_FORM',
        }),
      ),
    ).toBe('A_EXISTING_BRF_DUPLICATE_OR_SUCCESSOR');
  });

  it('#4: fel/okänd organisationsform (och ingen duplicate-signal) -> bucket B', () => {
    expect(
      classifyDivergenceBucket(baseInput({ legalForm: 'OTHER_LEGAL_FORM' })),
    ).toBe('B_NOT_CONFIRMED_BRF_LEGAL_FORM');
    expect(
      classifyDivergenceBucket(baseInput({ legalForm: 'UNKNOWN_LEGAL_FORM' })),
    ).toBe('B_NOT_CONFIRMED_BRF_LEGAL_FORM');
  });

  it('#6: kommunkonflikt (och legal form OK) -> bucket C', () => {
    expect(
      classifyDivergenceBucket(baseInput({ municipalityMismatch: true })),
    ).toBe('C_MUNICIPALITY_CLASSIFICATION_DIFFERENCE');
  });

  it('nyligen registrerad (och inget av ovanstående) -> bucket D', () => {
    expect(
      classifyDivergenceBucket(baseInput({ recentlyRegistered: true })),
    ).toBe('D_SCB_SNAPSHOT_TIMING');
  });

  it('STALE current-existence (och inget av ovanstående) -> bucket E', () => {
    expect(
      classifyDivergenceBucket(baseInput({ currentExistence: 'STALE' })),
    ).toBe('E_STALE_ACTIVE_STATUS');
  });

  it('WEAK_CURRENT/STRONG_CURRENT och inget blockerande -> bucket F (stark, ny aktiv BRF)', () => {
    expect(
      classifyDivergenceBucket(baseInput({ currentExistence: 'WEAK_CURRENT' })),
    ).toBe('F_STRONG_NEW_ACTIVE_BRF');
    expect(
      classifyDivergenceBucket(
        baseInput({ currentExistence: 'STRONG_CURRENT' }),
      ),
    ).toBe('F_STRONG_NEW_ACTIVE_BRF');
  });

  it('UNKNOWN current-existence och inget annat facit -> bucket G (aldrig gissad in i F)', () => {
    expect(
      classifyDivergenceBucket(baseInput({ currentExistence: 'UNKNOWN' })),
    ).toBe('G_UNKNOWN');
  });
});

describe('BRF-079 #10: isSafeActiveNewBrf - MYCKET konservativ gate', () => {
  function safeInput(
    overrides: Partial<Parameters<typeof isSafeActiveNewBrf>[0]> = {},
  ) {
    return {
      bucket: 'F_STRONG_NEW_ACTIVE_BRF' as const,
      legalForm: 'CONFIRMED_BRF_LEGAL_FORM' as const,
      hasValidOrgNumber: true,
      hasExistingBrfOrgNrMatch: false,
      geographicVerified: true,
      hasIdentityConflict: false,
      ...overrides,
    };
  }

  it('samtliga krav uppfyllda -> safe', () => {
    expect(isSafeActiveNewBrf(safeInput())).toBe(true);
  });

  it('#4: fel bucket (t.ex. A/duplicate) -> ALDRIG safe oavsett övriga fält', () => {
    expect(
      isSafeActiveNewBrf(
        safeInput({ bucket: 'A_EXISTING_BRF_DUPLICATE_OR_SUCCESSOR' }),
      ),
    ).toBe(false);
  });

  it('redan matchande org.nr mot en befintlig Brf -> ALDRIG safe', () => {
    expect(
      isSafeActiveNewBrf(safeInput({ hasExistingBrfOrgNrMatch: true })),
    ).toBe(false);
  });

  it('identitetskonflikt -> ALDRIG safe', () => {
    expect(isSafeActiveNewBrf(safeInput({ hasIdentityConflict: true }))).toBe(
      false,
    );
  });

  it('ej geografiskt verifierad -> ALDRIG safe', () => {
    expect(isSafeActiveNewBrf(safeInput({ geographicVerified: false }))).toBe(
      false,
    );
  });

  it('ogiltigt org.nr -> ALDRIG safe', () => {
    expect(isSafeActiveNewBrf(safeInput({ hasValidOrgNumber: false }))).toBe(
      false,
    );
  });
});

// BRF-080 DEL 1: den delade where-klausulen och den sammansatta
// per-kandidat-klassificeraren - reusability-testet BRF-080 DEL 30 kräver
// ("shared target criteria reuse").
describe('buildActiveTierAWhere', () => {
  it('bygger EXAKT samma where-villkor som BRF-079s ursprungliga tierACriteria()', () => {
    expect(buildActiveTierAWhere('Göteborg')).toEqual({
      linkedBrfId: null,
      organisationNumber: { not: null },
      municipality: 'Göteborg',
      candidateStatus: 'PENDING',
      identityConfidence: { in: ['HIGH', 'VERY_HIGH'] },
      nameConflict: false,
      svenskBrfObservedAt: { not: null },
      scbObservedAt: null,
      geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
      verifiedAt: { not: null },
    });
  });

  it('parametriserar municipality - Mölndal ger ett annat scope, oförändrad struktur i övrigt', () => {
    expect(buildActiveTierAWhere('Mölndal').municipality).toBe('Mölndal');
  });
});

describe('classifyCandidateDivergence', () => {
  function candidate(
    overrides: Partial<DivergenceCandidateInput> = {},
  ): DivergenceCandidateInput {
    return {
      id: 'c1',
      organisationNumber: '5566778899',
      name: 'Brf Nykomling',
      address: null,
      postalCode: null,
      bolagsverketStreet: 'Nygatan 5',
      bolagsverketPostalCode: '41103',
      bolagsverketOrganisationForm: 'Bostadsrättsförening',
      scbObservedAt: null,
      registrationDate: new Date('2018-01-01T00:00:00Z'),
      geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
      verificationOutcome: null,
      ...overrides,
    };
  }
  const existing: ExistingBrfLite[] = [];
  const byOrgNr = new Map<string, ExistingBrfLite>();
  const now = new Date('2026-09-03T00:00:00Z').getTime();

  it('en genuint ny, ren kandidat hamnar i F_STRONG_NEW_ACTIVE_BRF och klassas safe', () => {
    const result = classifyCandidateDivergence(
      candidate(),
      byOrgNr,
      existing,
      now,
    );
    expect(result.bucket).toBe('F_STRONG_NEW_ACTIVE_BRF');
    expect(result.safe).toBe(true);
  });

  it('en stark namn+adressmatchning mot en befintlig Göteborg-Brf ger bucket A och ALDRIG safe', () => {
    const matchingBrf: ExistingBrfLite = {
      id: 'brf1',
      organisationNumber: '1111111111',
      name: 'Brf Nykomling',
      correspondenceStreet: 'Nygatan 5',
      correspondencePostalCode: '41103',
    };
    const result = classifyCandidateDivergence(
      candidate(),
      byOrgNr,
      [matchingBrf],
      now,
    );
    expect(result.bucket).toBe('A_EXISTING_BRF_DUPLICATE_OR_SUCCESSOR');
    expect(result.safe).toBe(false);
    expect(result.matchedBrf).toBe(matchingBrf);
  });

  it('ett org.nr som redan finns bland befintliga Brf gör kandidaten ALDRIG safe, oavsett bucket', () => {
    const orgMap = new Map<string, ExistingBrfLite>([
      [
        '5566778899',
        {
          id: 'brf2',
          organisationNumber: '5566778899',
          name: 'Annat namn',
          correspondenceStreet: null,
          correspondencePostalCode: null,
        },
      ],
    ]);
    const result = classifyCandidateDivergence(
      candidate(),
      orgMap,
      existing,
      now,
    );
    expect(result.bucket).toBe('F_STRONG_NEW_ACTIVE_BRF');
    expect(result.safe).toBe(false);
  });

  it('en 60 år gammal registrering utan förstärkande signal hamnar i E_STALE_ACTIVE_STATUS', () => {
    const old = candidate({
      registrationDate: new Date('1960-01-01T00:00:00Z'),
    });
    const result = classifyCandidateDivergence(old, byOrgNr, existing, now);
    expect(result.bucket).toBe('E_STALE_ACTIVE_STATUS');
    expect(result.safe).toBe(false);
  });

  it('fel juridisk form hamnar i B_NOT_CONFIRMED_BRF_LEGAL_FORM och är ALDRIG safe', () => {
    const wrongForm = candidate({ bolagsverketOrganisationForm: 'Aktiebolag' });
    const result = classifyCandidateDivergence(
      wrongForm,
      byOrgNr,
      existing,
      now,
    );
    expect(result.bucket).toBe('B_NOT_CONFIRMED_BRF_LEGAL_FORM');
    expect(result.safe).toBe(false);
  });
});
