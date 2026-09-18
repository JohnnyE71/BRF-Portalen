import {
  DEFAULT_POPULATION_SAFETY_THRESHOLDS,
  evaluatePopulationSafety,
  PopulationSafetyCounts,
} from './population-safety';

function counts(
  overrides: Partial<PopulationSafetyCounts> = {},
): PopulationSafetyCounts {
  return {
    targetCount: 25,
    enrichmentCount: 16,
    structuralCount: 8,
    conflictCount: 1,
    noChangeCount: 0,
    unavailableCount: 0,
    errorCount: 0,
    skippedCount: 0,
    ...overrides,
  };
}

describe('BRF-134: evaluatePopulationSafety()', () => {
  it('en normal, historiskt observerad fördelning (16/8/1/0) ⇒ PASS', () => {
    const result = evaluatePopulationSafety(counts());
    expect(result.pass).toBe(true);
    expect(result.reasons).toHaveLength(0);
  });

  it('0 mål ⇒ aldrig PASS, oavsett räknare', () => {
    const result = evaluatePopulationSafety(
      counts({
        targetCount: 0,
        enrichmentCount: 0,
        structuralCount: 0,
        conflictCount: 0,
      }),
    );
    expect(result.pass).toBe(false);
  });

  it('IDENTITY_CONFLICT-andel över tröskeln (>20%) ⇒ BLOCK', () => {
    const result = evaluatePopulationSafety(
      counts({ conflictCount: 10, enrichmentCount: 10, structuralCount: 5 }),
    );
    expect(result.pass).toBe(false);
    expect(result.reasons.some((r) => r.includes('IDENTITY_CONFLICT'))).toBe(
      true,
    );
  });

  it('ERROR-andel över tröskeln ⇒ BLOCK', () => {
    const result = evaluatePopulationSafety(
      counts({
        errorCount: 10,
        enrichmentCount: 10,
        structuralCount: 4,
        conflictCount: 1,
      }),
    );
    expect(result.pass).toBe(false);
    expect(result.reasons.some((r) => r.includes('ERROR'))).toBe(true);
  });

  it('SOURCE_UNAVAILABLE-andel över tröskeln (>50%) ⇒ BLOCK', () => {
    const result = evaluatePopulationSafety(
      counts({
        unavailableCount: 20,
        enrichmentCount: 5,
        structuralCount: 0,
        conflictCount: 0,
      }),
    );
    expect(result.pass).toBe(false);
    expect(result.reasons.some((r) => r.includes('SOURCE_UNAVAILABLE'))).toBe(
      true,
    );
  });

  it('exakt vid tröskeln (inte över) ⇒ PASS', () => {
    // 5/25 = 20% = maxConflictRatio exakt - "överskrider" (>) inte träffat.
    const result = evaluatePopulationSafety(
      counts({ conflictCount: 5, enrichmentCount: 15, structuralCount: 5 }),
    );
    expect(result.pass).toBe(true);
  });

  it('en klassificering som inte summerar till targetCount ⇒ BLOCK (oväntat tillstånd)', () => {
    const result = evaluatePopulationSafety(
      counts({
        targetCount: 25,
        enrichmentCount: 16,
        structuralCount: 8,
        conflictCount: 0,
      }), // summerar till 24, inte 25
    );
    expect(result.pass).toBe(false);
    expect(
      result.reasons.some((r) => r.includes('Målantal stämmer inte')),
    ).toBe(true);
  });

  it('anpassade, strängare trösklar respekteras', () => {
    const result = evaluatePopulationSafety(
      counts({ conflictCount: 2, enrichmentCount: 14, structuralCount: 9 }),
      {
        ...DEFAULT_POPULATION_SAFETY_THRESHOLDS,
        maxConflictRatio: 0.05,
      },
    );
    expect(result.pass).toBe(false);
  });

  it('evaluation-resultatet bär med sig de faktiska räknarna och trösklarna (spårbarhet)', () => {
    const c = counts();
    const result = evaluatePopulationSafety(c);
    expect(result.counts).toEqual(c);
    expect(result.thresholds).toEqual(DEFAULT_POPULATION_SAFETY_THRESHOLDS);
  });
});
