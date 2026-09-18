import {
  classifyExceptionReason,
  findLikelyVariant,
} from './physical-identity-exception-reason';

describe('BRF-129 STEG 3: classifyExceptionReason()', () => {
  it('AMBIGUOUS -> MULTIPLE_LANTMATERIET_MATCHES', () => {
    expect(
      classifyExceptionReason({
        outcome: 'AMBIGUOUS',
        normalizedDesignation: 'OLIVEDAL 5:24',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
      }),
    ).toBe('MULTIPLE_LANTMATERIET_MATCHES');
  });

  it('MUNICIPALITY_MISMATCH -> MUNICIPALITY_MISMATCH', () => {
    expect(
      classifyExceptionReason({
        outcome: 'MUNICIPALITY_MISMATCH',
        normalizedDesignation: 'MÖLNDAL DALÉN 26',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
      }),
    ).toBe('MUNICIPALITY_MISMATCH');
  });

  it('CONFLICT utan "redan VERIFIED"-text -> SOURCE_CONFLICT', () => {
    expect(
      classifyExceptionReason({
        outcome: 'CONFLICT',
        normalizedDesignation: 'SKANSTORGET 4C',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
        lookupReasonText: 'BRF:en har redan en olöst CONFLICT-status.',
      }),
    ).toBe('SOURCE_CONFLICT');
  });

  it('CONFLICT med "redan ... VERIFIED"-text -> PROPERTY_COLLISION', () => {
    expect(
      classifyExceptionReason({
        outcome: 'CONFLICT',
        normalizedDesignation: 'POSTMÄSTAREN 1',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
        lookupReasonText:
          'Denna fastighet är redan VERIFIED för en annan förening.',
      }),
    ).toBe('PROPERTY_COLLISION');
  });

  it('NO_MATCH utan trolig variant -> NO_LANTMATERIET_MATCH', () => {
    expect(
      classifyExceptionReason({
        outcome: 'NO_MATCH',
        normalizedDesignation: 'JOHANNEBERG 1:83',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
      }),
    ).toBe('NO_LANTMATERIET_MATCH');
  });

  it('NO_MATCH med trolig OCR-/typo-variant, litet textavstånd (BRF ej VERIFIED) -> TYPO_VARIANT', () => {
    // "Å"↔"A" - samma block:enhet, Levenshtein-avstånd 1 på traktnamnet.
    expect(
      classifyExceptionReason({
        outcome: 'NO_MATCH',
        normalizedDesignation: 'VALLGRÅVEN 62:13',
        otherKnownDesignationsForBrf: ['VALLGRAVEN 62:13'],
        brfAlreadyVerified: false,
      }),
    ).toBe('TYPO_VARIANT');
  });

  it('NO_MATCH med trolig variant och BRF redan VERIFIED -> ALREADY_VERIFIED_VARIANT', () => {
    expect(
      classifyExceptionReason({
        outcome: 'NO_MATCH',
        normalizedDesignation: 'VALLGRÅVEN 37:11',
        otherKnownDesignationsForBrf: ['VALLGRAVEN 37:11'],
        brfAlreadyVerified: true,
      }),
    ).toBe('ALREADY_VERIFIED_VARIANT');
  });

  it('PARSE_FAILED/SOURCE_INVALID -> INSUFFICIENT_EVIDENCE', () => {
    expect(
      classifyExceptionReason({
        outcome: 'PARSE_FAILED',
        normalizedDesignation: 'NÅGOT UTAN TAL',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
      }),
    ).toBe('INSUFFICIENT_EVIDENCE');
    expect(
      classifyExceptionReason({
        outcome: 'SOURCE_INVALID',
        normalizedDesignation: 'X 1:1',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
      }),
    ).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('ERROR -> OTHER (ingen mer specifik klassificering görs)', () => {
    expect(
      classifyExceptionReason({
        outcome: 'ERROR',
        normalizedDesignation: 'X 1:1',
        otherKnownDesignationsForBrf: [],
        brfAlreadyVerified: false,
      }),
    ).toBe('OTHER');
  });
});

describe('BRF-129 STEG 3: findLikelyVariant()', () => {
  it('hittar en variant med samma block:enhet och litet textavstånd (OCR/typo)', () => {
    expect(findLikelyVariant('VALLGRÅVEN 62:13', ['VALLGRAVEN 62:13'])).toBe(
      'VALLGRAVEN 62:13',
    );
  });

  it('kräver EXAKT block:enhet - en annan enhet räknas aldrig som en variant', () => {
    expect(
      findLikelyVariant('VALLGRAVEN 62:13', ['VALLGRAVEN 62:14']),
    ).toBeNull();
  });

  it('en helt annan trakt räknas aldrig som en variant, oavsett samma enhet', () => {
    expect(findLikelyVariant('JOHANNEBERG 1:83', ['OLIVEDAL 1:83'])).toBeNull();
  });

  it('returnerar null när det inte finns några kandidater', () => {
    expect(findLikelyVariant('JOHANNEBERG 1:83', [])).toBeNull();
  });
});
