import { BraveCircuitBreaker } from './brave-circuit-breaker';

/**
 * BRF-064 DEL 5: rent enhetstest - INGEN riktig Brave-request görs här,
 * bara brytarens egen räknelogik. Se DEL 5:s fyra krav (A-D) i sprintbrevet.
 */
describe('BraveCircuitBreaker (BRF-064 DEL 5/I)', () => {
  it('A: 3 konsekutiva HTTP 402 öppnar brytaren - nästa anrop ska INTE göras', () => {
    const breaker = new BraveCircuitBreaker(3);
    expect(breaker.isOpen()).toBe(false);
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(false);
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(false);
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(true);
  });

  it('B: 402 följt av SUCCESS återställer räknaren - kräver 3 NYA konsekutiva 402 för att öppna', () => {
    const breaker = new BraveCircuitBreaker(3);
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('SUCCESS');
    expect(breaker.consecutiveFailureCount).toBe(0);
    expect(breaker.isOpen()).toBe(false);
    // Ska nu kräva 3 HELA nya 402 i rad - 2 räcker INTE.
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(false);
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(true);
  });

  it('C: en ny körning (ny instans) börjar alltid CLOSED, oavsett tidigare körningars slutresultat', () => {
    const previousRun = new BraveCircuitBreaker(3);
    previousRun.recordOutcome('HTTP_402');
    previousRun.recordOutcome('HTTP_402');
    previousRun.recordOutcome('HTTP_402');
    expect(previousRun.isOpen()).toBe(true);

    const newRun = new BraveCircuitBreaker(3);
    expect(newRun.isOpen()).toBe(false);
    expect(newRun.consecutiveFailureCount).toBe(0);
  });

  it('D: NO_RESULT räknas ALDRIG som ett 402-fel - varken höjer räknaren eller öppnar brytaren, och återställer en pågående 402-svit precis som SUCCESS', () => {
    const breaker = new BraveCircuitBreaker(3);
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('NO_RESULT');
    expect(breaker.consecutiveFailureCount).toBe(0);
    expect(breaker.isOpen()).toBe(false);
  });

  it('en annan sorts fel (t.ex. timeout/nätverksfel) räknas INTE som 402 och återställer räknaren - endast STRIKT konsekutiva 402 ska öppna brytaren', () => {
    const breaker = new BraveCircuitBreaker(3);
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('OTHER_FAILURE');
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(false); // aldrig 3 i rad utan avbrott
  });

  it('när brytaren väl är öppen ändras inget mer - stannar öppen och räknaren rör sig inte', () => {
    const breaker = new BraveCircuitBreaker(3);
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    breaker.recordOutcome('HTTP_402');
    expect(breaker.isOpen()).toBe(true);
    breaker.recordOutcome('SUCCESS');
    expect(breaker.isOpen()).toBe(true); // öppen förblir öppen för resten av körningen
  });
});
