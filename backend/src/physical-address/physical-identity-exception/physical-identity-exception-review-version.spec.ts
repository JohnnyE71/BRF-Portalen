import { computeExceptionReviewVersion } from './physical-identity-exception-review-version';

describe('BRF-129 STEG 6: computeExceptionReviewVersion()', () => {
  const base = {
    lookupId: 'lookup-1',
    outcome: 'AMBIGUOUS',
    lantmaterietObjectId: null,
    currentPhysicalIdentityStatus: 'UNRESOLVED',
    existingPropertyObjectIds: [],
    priorReviewCount: 0,
  };

  it('är deterministisk - samma indata ger samma version', () => {
    expect(computeExceptionReviewVersion(base)).toBe(
      computeExceptionReviewVersion({ ...base }),
    );
  });

  it('ändras när utfallet ändras (t.ex. en ny klassificeringskörning)', () => {
    expect(computeExceptionReviewVersion(base)).not.toBe(
      computeExceptionReviewVersion({ ...base, outcome: 'NO_MATCH' }),
    );
  });

  it('ändras när fysisk identitetsstatus ändras', () => {
    expect(computeExceptionReviewVersion(base)).not.toBe(
      computeExceptionReviewVersion({
        ...base,
        currentPhysicalIdentityStatus: 'VERIFIED',
      }),
    );
  });

  it('ändras när ett samtidigt beslut redan hunnit registreras (priorReviewCount)', () => {
    expect(computeExceptionReviewVersion(base)).not.toBe(
      computeExceptionReviewVersion({ ...base, priorReviewCount: 1 }),
    );
  });

  it('ordningen av existingPropertyObjectIds spelar ingen roll (sorteras internt)', () => {
    expect(
      computeExceptionReviewVersion({
        ...base,
        existingPropertyObjectIds: ['b', 'a'],
      }),
    ).toBe(
      computeExceptionReviewVersion({
        ...base,
        existingPropertyObjectIds: ['a', 'b'],
      }),
    );
  });
});
