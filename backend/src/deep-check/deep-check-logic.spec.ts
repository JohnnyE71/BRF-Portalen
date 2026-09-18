/**
 * BRF-100: regressionstester för Deep Checks rena logik (steg, indata,
 * förändringsdetektering, request-budget).
 *
 * Rena enhetstester - ingen databas, inget nätverk, inga delade fixturer.
 * BRF-092:s fixture-isolationsregel gäller trivialt: varje test bygger sin egen
 * indata och kan inte påverka något annat test.
 */

import {
  DEEP_CHECK_STEPS,
  TOTAL_DEEP_CHECK_STEPS,
  deepCheckStepNumber,
  classifyStepOutcome,
  shouldAbortRemainingSteps,
  aggregateRunOutcome,
  totalExternalRequests,
  StepResult,
  DeepCheckStep,
} from './deep-check-steps';
import {
  detectInputKind,
  normalizeNameForLookup,
  findNameMatches,
  resolveInput,
  BrfCandidateRow,
} from './deep-check-input';
import {
  effectiveObservationTime,
  classifyFieldChange,
  classifySourceObservation,
  classifyDocumentObservation,
  prioritizeMissingFiscalYears,
  summarizeChanges,
  hasAnythingNew,
  isIdempotentRerun,
  ChangeClassification,
} from './change-detection';
import {
  createBudget,
  canSpend,
  spend,
  remainingTotal,
  DEEP_CHECK_REQUEST_CAPS,
  DEEP_CHECK_TOTAL_CAP,
} from './request-budget';

// ---------------------------------------------------------------------------
// Stegmodell och felisolering (DEL 6/40)
// ---------------------------------------------------------------------------

describe('BRF-100: stegmodell', () => {
  it('har tolv steg i dokumenterad ordning', () => {
    expect(TOTAL_DEEP_CHECK_STEPS).toBe(12);
    expect(DEEP_CHECK_STEPS[0]).toBe('IDENTITY');
    expect(DEEP_CHECK_STEPS[TOTAL_DEEP_CHECK_STEPS - 1]).toBe('COMPARISON');
  });

  it('numrerar steg från 1 för visning', () => {
    expect(deepCheckStepNumber('IDENTITY')).toBe(1);
    expect(deepCheckStepNumber('BROKER')).toBe(7);
    expect(deepCheckStepNumber('COMPARISON')).toBe(12);
  });

  it('steg som aldrig kördes är SKIPPED', () => {
    expect(
      classifyStepOutcome({
        attempted: false,
        errors: [],
        producedAnyResult: false,
      }),
    ).toBe('SKIPPED');
  });

  it('steg utan fel är SUCCESS även när det inte gav några fynd', () => {
    // Att en förening bevisligen saknar mäklarannonser är ett giltigt resultat.
    expect(
      classifyStepOutcome({
        attempted: true,
        errors: [],
        producedAnyResult: false,
      }),
    ).toBe('SUCCESS');
  });

  it('fel MEN med resultat är PARTIAL, inte FAILED', () => {
    // DEL 40: en Bjurfors-timeout får inte kasta bort redan hämtade fynd.
    expect(
      classifyStepOutcome({
        attempted: true,
        errors: ['Bjurfors timeout'],
        producedAnyResult: true,
      }),
    ).toBe('PARTIAL');
  });

  it('fel utan något resultat alls är FAILED', () => {
    expect(
      classifyStepOutcome({
        attempted: true,
        errors: ['nätverksfel'],
        producedAnyResult: false,
      }),
    ).toBe('FAILED');
  });
});

function stepResult(
  step: DeepCheckStep,
  outcome: StepResult['outcome'],
  externalRequests = 0,
): StepResult {
  return {
    step,
    outcome,
    startedAt: new Date('2026-09-05T10:00:00Z'),
    completedAt: new Date('2026-09-05T10:00:01Z'),
    externalRequests,
    findings: 0,
    errors: [],
    warnings: [],
    note: null,
  };
}

describe('BRF-100: felisolering (DEL 40)', () => {
  it('ett misslyckat identitetssteg stoppar återstående externa steg', () => {
    expect(shouldAbortRemainingSteps(stepResult('IDENTITY', 'FAILED'))).toBe(
      true,
    );
  });

  it('ett misslyckat mäklarsteg stoppar INTE körningen', () => {
    expect(shouldAbortRemainingSteps(stepResult('BROKER', 'FAILED'))).toBe(
      false,
    );
    expect(shouldAbortRemainingSteps(stepResult('WEBSITE', 'FAILED'))).toBe(
      false,
    );
  });

  it('en körning med ett partiellt steg är PARTIAL, aldrig FAILED', () => {
    expect(
      aggregateRunOutcome([
        stepResult('IDENTITY', 'SUCCESS'),
        stepResult('BROKER', 'PARTIAL'),
        stepResult('COMPARISON', 'SUCCESS'),
      ]),
    ).toBe('PARTIAL');
  });

  it('en körning där identiteten föll är FAILED i sin helhet', () => {
    expect(
      aggregateRunOutcome([
        stepResult('IDENTITY', 'FAILED'),
        stepResult('BROKER', 'SKIPPED'),
      ]),
    ).toBe('FAILED');
  });

  it('en körning där allt gick igenom är SUCCESS', () => {
    expect(
      aggregateRunOutcome([
        stepResult('IDENTITY', 'SUCCESS'),
        stepResult('BOLAGSVERKET', 'SUCCESS'),
      ]),
    ).toBe('SUCCESS');
  });

  it('summerar externa anrop över samtliga steg', () => {
    expect(
      totalExternalRequests([
        stepResult('BOLAGSVERKET', 'SUCCESS', 1),
        stepResult('BROKER', 'PARTIAL', 7),
        stepResult('COMPARISON', 'SUCCESS', 0),
      ]),
    ).toBe(8);
  });
});

// ---------------------------------------------------------------------------
// Indata: organisationsnummer, namn, okänd BRF (DEL 2/3/5)
// ---------------------------------------------------------------------------

const REGISTER: BrfCandidateRow[] = [
  {
    brfId: 'b-kerstins',
    name: 'Bostadsrättsföreningen Kerstins Gård',
    organisationNumber: '7696375646',
    municipality: 'Partille',
    address: 'Helgas väg 15',
  },
  {
    brfId: 'b-gbgvagen43',
    name: 'Bostadsrättsföreningen Göteborgsvägen 43',
    organisationNumber: '7696233084',
    municipality: 'Partille',
    address: 'Göteborgsvägen 43',
  },
  {
    brfId: 'b-gbgvagen45',
    name: 'Bostadsrättsföreningen Göteborgsvägen 45',
    organisationNumber: '7696221998',
    municipality: 'Partille',
    address: 'Göteborgsvägen 45',
  },
  {
    brfId: 'b-ojersjo-kalla',
    name: 'Bostadsrättsföreningen Öjersjö Källa',
    organisationNumber: '7696383277',
    municipality: 'Partille',
    address: 'Tåbäcksvägen 4 B',
  },
  {
    brfId: 'b-ojersjo-centrum',
    name: 'Bostadsrättsföreningen Öjersjö Centrum',
    organisationNumber: '7696221642',
    municipality: 'Partille',
    address: 'Box 171',
  },
];

describe('BRF-100: indatatolkning (DEL 2/3)', () => {
  it('skiljer organisationsnummer från namn deterministiskt', () => {
    expect(detectInputKind('769637-5646')).toBe('ORGANISATION_NUMBER');
    expect(detectInputKind('7696375646')).toBe('ORGANISATION_NUMBER');
    expect(detectInputKind('Brf Kerstins Gård')).toBe('BRF_NAME');
    // Ett namn som INLEDS med en siffra är fortfarande ett namn.
    expect(detectInputKind('Brf 2-rumsstandard')).toBe('BRF_NAME');
    expect(detectInputKind('   ')).toBeNull();
  });

  it('normaliserar bort juridiska prefix men ALDRIG siffror', () => {
    expect(
      normalizeNameForLookup('Bostadsrättsföreningen Göteborgsvägen 43'),
    ).toBe('göteborgsvägen 43');
    expect(normalizeNameForLookup('HSB Brf Furumossen i Partille')).toBe(
      'furumossen i partille',
    );
    expect(
      normalizeNameForLookup('Bostadsrättsföreningen Göteborgsvägen 43'),
    ).not.toBe(
      normalizeNameForLookup('Bostadsrättsföreningen Göteborgsvägen 45'),
    );
  });
});

describe('BRF-100 DEL 2: organisationsnummer', () => {
  it('giltigt org.nr som finns i registret löses direkt', () => {
    const result = resolveInput({ raw: '769637-5646', register: REGISTER });
    expect(result.resolution).toBe('RESOLVED_EXISTING_BRF');
    expect(result.brfId).toBe('b-kerstins');
    expect(result.externalCallsAllowed).toBe(true);
  });

  it('matchar oavsett bindestreck', () => {
    expect(resolveInput({ raw: '7696375646', register: REGISTER }).brfId).toBe(
      'b-kerstins',
    );
  });

  it('ogiltigt org.nr ger fel och TILLÅTER INGA externa anrop', () => {
    const result = resolveInput({ raw: '123456-7890', register: REGISTER });
    expect(result.resolution).toBe('INVALID_ORGANISATION_NUMBER');
    expect(result.externalCallsAllowed).toBe(false);
    expect(result.message).toContain('inte ett giltigt organisationsnummer');
  });

  it('giltigt org.nr som saknas i registret får slås upp externt utan att skapa Brf', () => {
    // DEL 5: okänd BRF - Bolagsverket/SCB får frågas, men ingen rad skapas.
    const result = resolveInput({ raw: '556016-0680', register: REGISTER });
    expect(result.resolution).toBe('RESOLVED_UNKNOWN_ORGANISATION');
    expect(result.brfId).toBeNull();
    expect(result.externalCallsAllowed).toBe(true);
    expect(result.message).toBe('BRF finns inte i portalen.');
  });

  it('tom indata ger EMPTY_INPUT utan externa anrop', () => {
    const result = resolveInput({ raw: '   ', register: REGISTER });
    expect(result.resolution).toBe('EMPTY_INPUT');
    expect(result.externalCallsAllowed).toBe(false);
  });
});

describe('BRF-100 DEL 3: BRF-namn', () => {
  it('unikt namn löses direkt', () => {
    const result = resolveInput({
      raw: 'Kerstins Gård',
      register: REGISTER,
    });
    expect(result.resolution).toBe('RESOLVED_EXISTING_BRF');
    expect(result.brfId).toBe('b-kerstins');
    expect(result.externalCallsAllowed).toBe(true);
  });

  it('unikt namn matchar oavsett juridiskt prefix', () => {
    expect(
      resolveInput({ raw: 'Brf Kerstins Gård', register: REGISTER }).brfId,
    ).toBe('b-kerstins');
  });

  it('tvetydigt namn KRÄVER val och gör INGA externa anrop', () => {
    // "Öjersjö" matchar både Öjersjö Källa och Öjersjö Centrum.
    const result = resolveInput({ raw: 'Öjersjö', register: REGISTER });
    expect(result.resolution).toBe('AMBIGUOUS_REQUIRES_SELECTION');
    expect(result.externalCallsAllowed).toBe(false);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((c) => c.brfId).sort()).toEqual([
      'b-ojersjo-centrum',
      'b-ojersjo-kalla',
    ]);
  });

  it('valjlistan innehåller namn, orgnr, kommun och adress', () => {
    const [candidate] = resolveInput({
      raw: 'Öjersjö',
      register: REGISTER,
    }).candidates;
    expect(candidate.name).toBeTruthy();
    expect(candidate.organisationNumber).toBeTruthy();
    expect(candidate.municipality).toBe('Partille');
    expect(candidate.address).toBeTruthy();
  });

  it('gatunummer i namnet gör INTE två föreningar tvetydiga', () => {
    // "Göteborgsvägen 43" får aldrig också matcha "Göteborgsvägen 45".
    const result = resolveInput({
      raw: 'Göteborgsvägen 43',
      register: REGISTER,
    });
    expect(result.resolution).toBe('RESOLVED_EXISTING_BRF');
    expect(result.brfId).toBe('b-gbgvagen43');
  });

  it('namn utan träff ger NOT_FOUND utan externa anrop', () => {
    const result = resolveInput({
      raw: 'Brf Finns Inte Alls',
      register: REGISTER,
    });
    expect(result.resolution).toBe('NOT_FOUND');
    expect(result.externalCallsAllowed).toBe(false);
  });

  it('exakt namnmatchning vinner över delsträngsmatchning', () => {
    // Utan denna regel hade "Öjersjö Källa" också fångat andra Öjersjö-rader.
    const result = resolveInput({
      raw: 'Öjersjö Källa',
      register: REGISTER,
    });
    expect(result.resolution).toBe('RESOLVED_EXISTING_BRF');
    expect(result.brfId).toBe('b-ojersjo-kalla');
  });

  it('findNameMatches returnerar tomt för tom fråga', () => {
    expect(findNameMatches('   ', REGISTER)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Förändringsdetektering (DEL 30/31/32)
// ---------------------------------------------------------------------------

const NO_TIME = {
  explicitValidFrom: null,
  listingDate: null,
  fiscalYear: null,
};

describe('BRF-100 DEL 31: tidpunkt för en observation', () => {
  it('uttryckligt validFrom väger tyngst', () => {
    const t = effectiveObservationTime({
      explicitValidFrom: new Date('2026-04-01T00:00:00Z'),
      listingDate: new Date('2026-09-01T00:00:00Z'),
      fiscalYear: 2024,
    });
    expect(t?.toISOString()).toBe('2026-04-01T00:00:00.000Z');
  });

  it('annonsdatum används när uttryckligt datum saknas', () => {
    const t = effectiveObservationTime({
      explicitValidFrom: null,
      listingDate: new Date('2026-09-01T00:00:00Z'),
      fiscalYear: 2024,
    });
    expect(t?.toISOString()).toBe('2026-09-01T00:00:00.000Z');
  });

  it('räkenskapsår jämförs som årets slut', () => {
    const t = effectiveObservationTime({
      explicitValidFrom: null,
      listingDate: null,
      fiscalYear: 2024,
    });
    expect(t?.toISOString()).toBe('2024-12-31T00:00:00.000Z');
  });

  it('en otidsbestämd observation ger null - ingen temporal slutsats får dras', () => {
    expect(effectiveObservationTime(NO_TIME)).toBeNull();
  });
});

describe('BRF-100 DEL 30: fältförändring', () => {
  it('portalen saknar värdet - allt är ny information', () => {
    expect(
      classifyFieldChange({
        current: null,
        incoming: { value: 'Bahnhof', time: NO_TIME },
      }),
    ).toBe('NEW_INFORMATION');
  });

  it('samma värde är UNCHANGED oavsett tidsstämplar', () => {
    expect(
      classifyFieldChange({
        current: {
          value: 'Tele2',
          time: { ...NO_TIME, fiscalYear: 2024 },
        },
        incoming: {
          value: 'Tele2',
          time: { ...NO_TIME, listingDate: new Date('2026-09-01T00:00:00Z') },
        },
      }),
    ).toBe('UNCHANGED');
  });

  it('leverantörsbyte över tid är POSSIBLE_TEMPORAL_CHANGE, inte en konflikt', () => {
    // DEL 31:s egna exempel: 2024 års årsredovisning säger Tele2, en
    // Bjurfors-annons 2026 säger Bahnhof.
    expect(
      classifyFieldChange({
        current: { value: 'Tele2', time: { ...NO_TIME, fiscalYear: 2024 } },
        incoming: {
          value: 'Bahnhof',
          time: { ...NO_TIME, listingDate: new Date('2026-09-01T00:00:00Z') },
        },
      }),
    ).toBe('POSSIBLE_TEMPORAL_CHANGE');
  });

  it('olika värden vid SAMMA tidpunkt är en äkta konflikt', () => {
    const sameDay = new Date('2026-09-05T00:00:00Z');
    expect(
      classifyFieldChange({
        current: { value: '184', time: { ...NO_TIME, listingDate: sameDay } },
        incoming: { value: '169', time: { ...NO_TIME, listingDate: sameDay } },
      }),
    ).toBe('CONFLICT');
  });

  it('olika värden utan tidsinformation kan inte avgöras - UPDATED_INFORMATION', () => {
    expect(
      classifyFieldChange({
        current: { value: 'ComHem', time: NO_TIME },
        incoming: { value: 'Tele2', time: NO_TIME },
      }),
    ).toBe('UPDATED_INFORMATION');
  });

  it('en observation utan värde ger UNKNOWN, aldrig en förändring', () => {
    expect(
      classifyFieldChange({
        current: { value: 'Tele2', time: NO_TIME },
        incoming: { value: null, time: NO_TIME },
      }),
    ).toBe('UNKNOWN');
  });
});

describe('BRF-100 DEL 32: källor som hittas igen', () => {
  const base = {
    url: 'https://example-brf.invalid/',
    previousRetrievedAt: new Date('2026-01-01T00:00:00Z'),
    newRetrievedAt: new Date('2026-09-05T00:00:00Z'),
    reachable: true,
    contentChanged: false,
  };

  it('känd källa som svarar oförändrat är SOURCE_RECONFIRMED', () => {
    expect(classifySourceObservation(base)).toBe('SOURCE_RECONFIRMED');
  });

  it('känd källa med ändrat innehåll är CONTENT_CHANGED', () => {
    expect(classifySourceObservation({ ...base, contentChanged: true })).toBe(
      'CONTENT_CHANGED',
    );
  });

  it('okänd källa är NEW_SOURCE', () => {
    expect(
      classifySourceObservation({ ...base, previousRetrievedAt: null }),
    ).toBe('NEW_SOURCE');
  });

  it('onåbar källa betyder inte att gammal information är fel', () => {
    expect(classifySourceObservation({ ...base, reachable: false })).toBe(
      'SOURCE_NOT_REACHABLE',
    );
  });
});

describe('BRF-100 DEL 18/19: dokument', () => {
  it('okänt dokument är NEW_DOCUMENT', () => {
    expect(
      classifyDocumentObservation({
        url: 'https://x.invalid/ar-2024.pdf',
        fiscalYear: 2024,
        knownFileHash: false,
        knownUrl: false,
      }),
    ).toBe('NEW_DOCUMENT');
  });

  it('samma fil från en NY källa skapar aldrig ett andra Document', () => {
    expect(
      classifyDocumentObservation({
        url: 'https://ny-maklare.invalid/ar-2024.pdf',
        fiscalYear: 2024,
        knownFileHash: true,
        knownUrl: false,
      }),
    ).toBe('ALREADY_KNOWN_DOCUMENT');
  });

  it('redan känd URL är också ALREADY_KNOWN_DOCUMENT', () => {
    expect(
      classifyDocumentObservation({
        url: 'https://x.invalid/ar-2024.pdf',
        fiscalYear: 2024,
        knownFileHash: false,
        knownUrl: true,
      }),
    ).toBe('ALREADY_KNOWN_DOCUMENT');
  });
});

describe('BRF-100 DEL 17: prioritering av saknade räkenskapsår', () => {
  it('prioriterar nyare år och hoppar över de portalen redan har', () => {
    expect(
      prioritizeMissingFiscalYears({
        knownFiscalYears: [2023, 2022],
        configuredPriorityYears: [2025, 2024, 2023, 2022],
      }),
    ).toEqual([2025, 2024]);
  });

  it('inget att leta efter när alla prioriterade år redan finns', () => {
    expect(
      prioritizeMissingFiscalYears({
        knownFiscalYears: [2025, 2024, 2023, 2022],
        configuredPriorityYears: [2025, 2024, 2023, 2022],
      }),
    ).toEqual([]);
  });

  it('en BRF utan dokument alls får hela den konfigurerade listan', () => {
    expect(
      prioritizeMissingFiscalYears({
        knownFiscalYears: [],
        configuredPriorityYears: [2025, 2024],
      }),
    ).toEqual([2025, 2024]);
  });
});

describe('BRF-100 DEL 34/41: "Vad är nytt?" och idempotens', () => {
  it('räknar bekräftelser separat från förändringar', () => {
    const summary = summarizeChanges([
      'NEW_SOURCE',
      'NEW_SOURCE',
      'NEW_BROKER_LISTING',
      'NEW_DOCUMENT',
      'NEW_INFORMATION',
      'NEW_INFORMATION',
      'POSSIBLE_TEMPORAL_CHANGE',
      'SOURCE_RECONFIRMED',
      'ALREADY_KNOWN_DOCUMENT',
      'UNCHANGED',
    ]);
    expect(summary.newSources).toBe(2);
    expect(summary.newBrokerListings).toBe(1);
    expect(summary.newDocuments).toBe(1);
    expect(summary.newInformation).toBe(2);
    expect(summary.possibleTemporalChanges).toBe(1);
    expect(summary.reconfirmedSources).toBe(1);
    expect(summary.alreadyKnownDocuments).toBe(1);
    expect(summary.unchanged).toBe(1);
    // Bekräftelser räknas ALDRIG som förändringar.
    expect(summary.totalChanges).toBe(7);
    expect(hasAnythingNew(summary)).toBe(true);
  });

  it('en omkörning utan externa förändringar rapporterar ingenting nytt', () => {
    // DEL 41: andra körningen ska bestå av bekräftelser.
    const summary = summarizeChanges([
      'UNCHANGED',
      'UNCHANGED',
      'SOURCE_RECONFIRMED',
      'SOURCE_RECONFIRMED',
      'ALREADY_KNOWN_DOCUMENT',
    ]);
    expect(summary.totalChanges).toBe(0);
    expect(hasAnythingNew(summary)).toBe(false);
    expect(isIdempotentRerun(summary)).toBe(true);
  });

  it('en enda konflikt gör körningen icke-idempotent', () => {
    const summary = summarizeChanges([
      'UNCHANGED',
      'SOURCE_RECONFIRMED',
      'CONFLICT',
    ]);
    expect(summary.conflicts).toBe(1);
    expect(isIdempotentRerun(summary)).toBe(false);
  });

  it('en onåbar källa räknas inte som en förändring av innehållet', () => {
    const summary = summarizeChanges(['SOURCE_NOT_REACHABLE']);
    expect(summary.unreachableSources).toBe(1);
    expect(summary.totalChanges).toBe(0);
  });

  it('tom lista ger en tom sammanfattning', () => {
    const summary = summarizeChanges([] as ChangeClassification[]);
    expect(summary.totalChanges).toBe(0);
    expect(hasAnythingNew(summary)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Request-budget (DEL 39)
// ---------------------------------------------------------------------------

describe('BRF-100 DEL 39: request-budget', () => {
  it('en ny budget är tom', () => {
    const budget = createBudget();
    expect(budget.total).toBe(0);
    expect(remainingTotal(budget)).toBe(DEEP_CHECK_TOTAL_CAP);
  });

  it('tillåter anrop inom kategoritaket', () => {
    expect(canSpend(createBudget(), 'BOLAGSVERKET')).toBe('ALLOWED');
  });

  it('stoppar när kategoritaket är nått', () => {
    let budget = createBudget();
    for (let i = 0; i < DEEP_CHECK_REQUEST_CAPS.BOLAGSVERKET; i++) {
      expect(canSpend(budget, 'BOLAGSVERKET')).toBe('ALLOWED');
      budget = spend(budget, 'BOLAGSVERKET');
    }
    expect(canSpend(budget, 'BOLAGSVERKET')).toBe('CATEGORY_CAP_REACHED');
    // En ANNAN kategori påverkas inte.
    expect(canSpend(budget, 'BROKER')).toBe('ALLOWED');
  });

  it('totaltaket väger tyngre än ett ledigt kategoritak', () => {
    let budget = createBudget();
    // Fyll upp totalen via flera kategorier.
    const categories = [
      'SEARCH',
      'BROKER',
      'WEBSITE',
      'DOCUMENT',
      'BOOLI',
      'MANAGER',
      'SCB',
      'BOLAGSVERKET',
    ] as const;
    outer: for (const c of categories) {
      for (let i = 0; i < DEEP_CHECK_REQUEST_CAPS[c]; i++) {
        if (budget.total >= DEEP_CHECK_TOTAL_CAP) break outer;
        budget = spend(budget, c);
      }
    }
    expect(budget.total).toBe(DEEP_CHECK_TOTAL_CAP);
    expect(canSpend(budget, 'BOLAGSVERKET')).toBe('TOTAL_CAP_REACHED');
    expect(remainingTotal(budget)).toBe(0);
  });

  it('spend muterar aldrig den ursprungliga budgeten', () => {
    const budget = createBudget();
    const after = spend(budget, 'SEARCH');
    expect(budget.total).toBe(0);
    expect(budget.used.SEARCH).toBe(0);
    expect(after.total).toBe(1);
    expect(after.used.SEARCH).toBe(1);
  });
});
