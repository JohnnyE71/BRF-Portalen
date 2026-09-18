import {
  classifyDuplicateGuard,
  classifyEligibility,
  classifyFailure,
  classifyIdentitySafety,
  classifyTargetQuality,
  freezeTargets,
  selectLatestOnlyCandidate,
} from './annual-report-acquisition-pilot-logic';

describe('classifyEligibility (DEL 2)', () => {
  const base = {
    isActive: true,
    hasVerifiedWebsite: true,
    websiteUrl: 'https://example-brf.se',
    isBrowsableWebsiteUrl: true,
    has2025: false,
  };

  it('eligible när samtliga fyra krav uppfylls', () => {
    expect(classifyEligibility(base)).toEqual({ eligible: true });
  });

  it('exkluderar inaktiva BRF:er (ACTIVE-only)', () => {
    expect(classifyEligibility({ ...base, isActive: false })).toEqual({
      eligible: false,
      reason: 'INACTIVE',
    });
  });

  it('exkluderar BRF utan verifierad webbplats', () => {
    expect(
      classifyEligibility({
        ...base,
        hasVerifiedWebsite: false,
        websiteUrl: null,
      }),
    ).toEqual({ eligible: false, reason: 'NO_VERIFIED_WEBSITE' });
  });

  it('exkluderar en pseudo-URL/icke-klickbar webbadress (scb://... etc.)', () => {
    expect(
      classifyEligibility({ ...base, isBrowsableWebsiteUrl: false }),
    ).toEqual({ eligible: false, reason: 'WEBSITE_NOT_BROWSABLE' });
  });

  it('exkluderar en BRF som redan fått 2025 (live, inte en gammal snapshot)', () => {
    expect(classifyEligibility({ ...base, has2025: true })).toEqual({
      eligible: false,
      reason: 'ALREADY_HAS_2025',
    });
  });
});

describe('freezeTargets (DEL 3)', () => {
  it('väljer deterministiskt de FÖRSTA N efter stabil sortering, oavsett indataordning', () => {
    const input = [{ brfId: 'c' }, { brfId: 'a' }, { brfId: 'b' }];
    expect(freezeTargets(input, 2).map((t) => t.brfId)).toEqual(['a', 'b']);
  });

  it('samma indata ger alltid samma resultat (reproducerbart)', () => {
    const input = [{ brfId: 'z' }, { brfId: 'y' }, { brfId: 'x' }];
    const first = freezeTargets(input, 2);
    const second = freezeTargets([...input].reverse(), 2);
    expect(first).toEqual(second);
  });
});

describe('classifyTargetQuality (DEL 4)', () => {
  const base = {
    isActive: true,
    websiteUrlBrowsable: true,
    has2025Now: false,
    hasKnownIdentityConflict: false,
  };

  it('READY när allt är i sin ordning', () => {
    expect(classifyTargetQuality(base)).toBe('READY');
  });
  it('SKIP_ACTIVITY vinner först', () => {
    expect(
      classifyTargetQuality({
        ...base,
        isActive: false,
        websiteUrlBrowsable: false,
      }),
    ).toBe('SKIP_ACTIVITY');
  });
  it('SKIP_INVALID_URL', () => {
    expect(classifyTargetQuality({ ...base, websiteUrlBrowsable: false })).toBe(
      'SKIP_INVALID_URL',
    );
  });
  it('SKIP_ALREADY_COMPLETE', () => {
    expect(classifyTargetQuality({ ...base, has2025Now: true })).toBe(
      'SKIP_ALREADY_COMPLETE',
    );
  });
  it('SKIP_IDENTITY_CONFLICT', () => {
    expect(
      classifyTargetQuality({ ...base, hasKnownIdentityConflict: true }),
    ).toBe('SKIP_IDENTITY_CONFLICT');
  });
});

describe('selectLatestOnlyCandidate (DEL 9/10)', () => {
  it('väljer 2025 om en 2025-kandidat finns, oavsett vad annat finns', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: '1',
        fiscalYear: 2022,
        identityConfidence: 'HIGH',
        relevanceScore: 90,
      },
      {
        candidateId: '2',
        fiscalYear: 2025,
        identityConfidence: 'MEDIUM',
        relevanceScore: 10,
      },
    ]);
    expect(result.selected?.candidateId).toBe('2');
    expect(result.reason).toBe('SELECTED');
  });

  it('faller tillbaka till 2024 när 2025 saknas', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: '1',
        fiscalYear: 2024,
        identityConfidence: 'HIGH',
        relevanceScore: 50,
      },
      {
        candidateId: '2',
        fiscalYear: 2022,
        identityConfidence: 'HIGH',
        relevanceScore: 50,
      },
    ]);
    expect(result.selected?.fiscalYear).toBe(2024);
  });

  it('faller tillbaka till 2023 när 2025/2024 saknas', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: '1',
        fiscalYear: 2023,
        identityConfidence: 'MEDIUM',
        relevanceScore: 50,
      },
    ]);
    expect(result.selected?.fiscalYear).toBe(2023);
  });

  it('faller tillbaka till 2022 som sista prioriterade år', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: '1',
        fiscalYear: 2022,
        identityConfidence: 'LOW',
        relevanceScore: 5,
      },
    ]);
    expect(result.selected?.fiscalYear).toBe(2022);
  });

  it('NO_TARGET_DOCUMENT när inga kandidater finns alls', () => {
    expect(selectLatestOnlyCandidate([]).reason).toBe('NO_TARGET_DOCUMENT');
  });

  it('väljer ALDRIG mer än EN kandidat (LATEST_ONLY, max en per BRF)', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: '1',
        fiscalYear: 2025,
        identityConfidence: 'HIGH',
        relevanceScore: 50,
      },
      {
        candidateId: '2',
        fiscalYear: 2024,
        identityConfidence: 'HIGH',
        relevanceScore: 90,
      },
      {
        candidateId: '3',
        fiscalYear: 2023,
        identityConfidence: 'HIGH',
        relevanceScore: 90,
      },
    ]);
    expect(result.selected?.fiscalYear).toBe(2025);
    // Endast ETT objekt returneras (aldrig en array/flera valda).
    expect(typeof result.selected).toBe('object');
  });

  it('bland flera kandidater för SAMMA år vinner högst identitetsconfidence', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: 'low',
        fiscalYear: 2025,
        identityConfidence: 'LOW',
        relevanceScore: 99,
      },
      {
        candidateId: 'high',
        fiscalYear: 2025,
        identityConfidence: 'HIGH',
        relevanceScore: 1,
      },
    ]);
    expect(result.selected?.candidateId).toBe('high');
  });

  it('en CONFLICT-kandidat väljs aldrig, även om det är den enda för sitt år', () => {
    const result = selectLatestOnlyCandidate([
      {
        candidateId: '1',
        fiscalYear: 2025,
        identityConfidence: 'CONFLICT',
        relevanceScore: 99,
      },
      {
        candidateId: '2',
        fiscalYear: 2024,
        identityConfidence: 'MEDIUM',
        relevanceScore: 10,
      },
    ]);
    expect(result.selected?.candidateId).toBe('2');
  });
});

describe('classifyIdentitySafety (DEL 12)', () => {
  it('CONFLICT blockerar alltid', () => {
    expect(
      classifyIdentitySafety({
        identityConfidence: 'CONFLICT',
        crossBrfHashDuplicateSuspected: false,
      }),
    ).toBe('DO_NOT_IMPORT');
  });

  it('LOW confidence går aldrig direkt till import', () => {
    expect(
      classifyIdentitySafety({
        identityConfidence: 'LOW',
        crossBrfHashDuplicateSuspected: false,
      }),
    ).toBe('MANUAL_REVIEW');
  });

  it('en misstänkt cross-BRF-hashdubblett (BRF-094-mönstret) sänker MEDIUM till MANUAL_REVIEW', () => {
    expect(
      classifyIdentitySafety({
        identityConfidence: 'MEDIUM',
        crossBrfHashDuplicateSuspected: true,
      }),
    ).toBe('MANUAL_REVIEW');
  });

  it('VERY_HIGH/HIGH confidence importeras trots en misstänkt cross-BRF-dublett', () => {
    expect(
      classifyIdentitySafety({
        identityConfidence: 'VERY_HIGH',
        crossBrfHashDuplicateSuspected: true,
      }),
    ).toBe('IMPORT');
    expect(
      classifyIdentitySafety({
        identityConfidence: 'HIGH',
        crossBrfHashDuplicateSuspected: true,
      }),
    ).toBe('IMPORT');
  });

  it('HIGH/VERY_HIGH utan misstänkt dublett importeras direkt', () => {
    expect(
      classifyIdentitySafety({
        identityConfidence: 'HIGH',
        crossBrfHashDuplicateSuspected: false,
      }),
    ).toBe('IMPORT');
  });
});

describe('classifyDuplicateGuard (DEL 13)', () => {
  it('NEW_DOCUMENT som normalfall', () => {
    expect(
      classifyDuplicateGuard({
        candidateAlreadyImported: false,
        brfAlreadyHasDocumentForYear: false,
      }),
    ).toBe('NEW_DOCUMENT');
  });

  it('ALREADY_IMPORTED_SAME_URL (idempotence, DEL 33)', () => {
    expect(
      classifyDuplicateGuard({
        candidateAlreadyImported: true,
        brfAlreadyHasDocumentForYear: false,
      }),
    ).toBe('ALREADY_IMPORTED_SAME_URL');
  });

  it('ALREADY_HAVE_YEAR', () => {
    expect(
      classifyDuplicateGuard({
        candidateAlreadyImported: false,
        brfAlreadyHasDocumentForYear: true,
      }),
    ).toBe('ALREADY_HAVE_YEAR');
  });
});

describe('classifyFailure (DEL 29)', () => {
  it('ROBOT_BLOCKED från en känd ROBOTS_DISALLOWED-textkod', () => {
    expect(
      classifyFailure({
        pageCandidatesFound: 0,
        annualReportCandidatesFound: 0,
        errorReason: 'ROBOTS_DISALLOWED: ...',
      }),
    ).toBe('ROBOT_BLOCKED');
  });

  it('BROKEN_URL från TIMEOUT/DNS', () => {
    expect(
      classifyFailure({
        pageCandidatesFound: 0,
        annualReportCandidatesFound: 0,
        errorReason: 'TIMEOUT',
      }),
    ).toBe('BROKEN_URL');
  });

  it('NO_DOCUMENT_SECTION när inga sidkandidater alls hittades', () => {
    expect(
      classifyFailure({
        pageCandidatesFound: 0,
        annualReportCandidatesFound: 0,
      }),
    ).toBe('NO_DOCUMENT_SECTION');
  });

  it('NO_PRIORITY_YEAR när årsredovisningar hittades men inget prioriterat år', () => {
    expect(
      classifyFailure({
        pageCandidatesFound: 3,
        annualReportCandidatesFound: 2,
      }),
    ).toBe('NO_PRIORITY_YEAR');
  });
});
