import { loadSearchCostConfig, roundToOre } from './search-cost-config';

describe('search-cost-config (BRF-024E0 DEL 6)', () => {
  it('standardvärden när inga miljövariabler är satta', () => {
    const config = loadSearchCostConfig({});
    expect(config.costPer1000RequestsSek).toBe(50);
    expect(config.costPerRequestSek).toBe(0.05);
    expect(config.monthlyCostWarningSek).toBe(100);
    expect(config.largeRunRequestThreshold).toBe(1000);
    expect(config.largeRunCostWarningSek).toBe(50);
  });

  it('läser SEARCH_COST_PER_1000_REQUESTS_SEK och härleder costPerRequestSek', () => {
    const config = loadSearchCostConfig({
      SEARCH_COST_PER_1000_REQUESTS_SEK: '80',
    });
    expect(config.costPer1000RequestsSek).toBe(80);
    expect(config.costPerRequestSek).toBe(0.08);
  });

  it('faller tillbaka till standardvärde vid ogiltigt värde - kastar aldrig', () => {
    const config = loadSearchCostConfig({
      SEARCH_COST_PER_1000_REQUESTS_SEK: 'inte-ett-tal',
    });
    expect(config.costPer1000RequestsSek).toBe(50);
  });

  it('läser samtliga varningströsklar oberoende av varandra', () => {
    const config = loadSearchCostConfig({
      SEARCH_MONTHLY_COST_WARNING_SEK: '250',
      SEARCH_LARGE_RUN_REQUEST_THRESHOLD: '2000',
      SEARCH_LARGE_RUN_COST_WARNING_SEK: '75',
    });
    expect(config.monthlyCostWarningSek).toBe(250);
    expect(config.largeRunRequestThreshold).toBe(2000);
    expect(config.largeRunCostWarningSek).toBe(75);
  });

  it('roundToOre avrundar korrekt till 2 decimaler', () => {
    expect(roundToOre(468 * 0.05)).toBe(23.4);
    expect(roundToOre(0.146)).toBeCloseTo(0.15, 2);
    expect(roundToOre(15.6)).toBe(15.6);
  });
});
