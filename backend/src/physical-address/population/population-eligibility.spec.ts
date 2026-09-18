import {
  classifyPopulationEligibility,
  summarize,
} from './population-eligibility';

describe('BRF-136: classifyPopulationEligibility()', () => {
  it('inget OPEN review-item ⇒ ELIGIBLE (normal population-target)', () => {
    const result = classifyPopulationEligibility({
      openReviewFingerprint: null,
      currentFingerprint: 'abc123',
    });
    expect(result).toEqual({ eligible: true, reason: 'ELIGIBLE' });
  });

  it('OPEN review + fingerprinten matchar aktuell canonical identity ⇒ REVIEW_PENDING (exkluderad)', () => {
    const result = classifyPopulationEligibility({
      openReviewFingerprint: 'abc123',
      currentFingerprint: 'abc123',
    });
    expect(result).toEqual({ eligible: false, reason: 'REVIEW_PENDING' });
  });

  it('OPEN review men fingerprinten är inaktuell (canonical data har ändrats sedan objektet skapades) ⇒ ELIGIBLE, blockerar INTE blint', () => {
    const result = classifyPopulationEligibility({
      openReviewFingerprint: 'gammal-fingerprint',
      currentFingerprint: 'ny-fingerprint',
    });
    expect(result).toEqual({ eligible: true, reason: 'ELIGIBLE' });
  });

  it('APPROVED/REJECTED/STALE/SUPERSEDED representeras aldrig som en "OPEN review" av anroparen - null-fingerprint ger alltid ELIGIBLE', () => {
    // Anroparens egen status='OPEN'-scopade fråga garanterar att denna
    // funktion aldrig ser ett icke-OPEN objekts fingerprint - detta test
    // dokumenterar den kontraktsmässiga effekten: null ⇒ alltid ELIGIBLE,
    // oavsett VARFÖR det inte finns något OPEN-objekt (aldrig funnits,
    // godkänt, avvisat, markerat inaktuellt, eller ersatt).
    const result = classifyPopulationEligibility({
      openReviewFingerprint: null,
      currentFingerprint: 'vilken-som-helst',
    });
    expect(result.eligible).toBe(true);
  });
});

describe('BRF-136: summarize()', () => {
  it('beräknar effektiv eligibility som raw minus exkluderade', () => {
    const result = summarize(1200, ['a', 'b', 'c']);
    expect(result).toEqual({
      rawEligibleCount: 1200,
      reviewPendingExcludedCount: 3,
      effectiveEligibleCount: 1197,
    });
  });

  it('0 exkluderade ⇒ effektiv = raw', () => {
    const result = summarize(17, []);
    expect(result).toEqual({
      rawEligibleCount: 17,
      reviewPendingExcludedCount: 0,
      effectiveEligibleCount: 17,
    });
  });
});
