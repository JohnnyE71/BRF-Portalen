import {
  clampQueriesPerBrf,
  computeSearchCostEstimate,
  DEFAULT_QUERIES_PER_BRF,
} from './search-cost-estimate';
import { loadSearchCostConfig } from './search-cost-config';

const BASE_CONFIG = loadSearchCostConfig({});

describe('search-cost-estimate (BRF-024E0)', () => {
  it('50 kr/1000 requests blir 0,05 kr/request i konfigurationen', () => {
    expect(BASE_CONFIG.costPer1000RequestsSek).toBe(50);
    expect(BASE_CONFIG.costPerRequestSek).toBe(0.05);
  });

  it('3 queries/BRF ger 0,15 kr/BRF', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: 1,
      totalBrfCount: 1,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.maxRequests).toBe(3);
    expect(estimate.estimatedMaxCostSek).toBe(0.15);
  });

  it('Mölndal: 156 BRF × 3 queries → 468 requests → 23,40 kr', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: 156,
      totalBrfCount: 156,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.maxRequests).toBe(468);
    expect(estimate.estimatedMaxCostSek).toBe(23.4);
  });

  it('målgruppen (targetBrfCount) kan vara mindre än totalBrfCount - kostnaden baseras på målgruppen', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: 104,
      totalBrfCount: 156,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.maxRequests).toBe(312);
    expect(estimate.estimatedMaxCostSek).toBe(15.6);
    expect(estimate.totalBrfCount).toBe(156);
  });

  it('1/2/3 queries per BRF ger proportionellt olika maxRequests', () => {
    for (const q of [1, 2, 3]) {
      const estimate = computeSearchCostEstimate({
        searchMethod: 'BRAVE_API',
        targetBrfCount: 10,
        totalBrfCount: 10,
        queriesPerBrf: q,
        costConfig: BASE_CONFIG,
      });
      expect(estimate.maxRequests).toBe(10 * q);
    }
  });

  it('GOOGLE_MANUAL kostar alltid 0 oavsett målgrupp', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'GOOGLE_MANUAL',
      targetBrfCount: 500,
      totalBrfCount: 500,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.maxRequests).toBe(0);
    expect(estimate.estimatedMaxCostSek).toBe(0);
    expect(estimate.hasApiCost).toBe(false);
  });

  it('KNOWN_SOURCES_ONLY kostar alltid 0', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'KNOWN_SOURCES_ONLY',
      targetBrfCount: 500,
      totalBrfCount: 500,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.maxRequests).toBe(0);
    expect(estimate.estimatedMaxCostSek).toBe(0);
    expect(estimate.hasApiCost).toBe(false);
  });

  it('isLargeRun flaggas när antalet requests passerar tröskeln', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: 400,
      totalBrfCount: 400,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.maxRequests).toBe(1200);
    expect(estimate.isLargeRun).toBe(true);
  });

  it('isLargeRun flaggas när kostnaden passerar tröskeln även om antalet requests inte gör det', () => {
    const highCostConfig = {
      ...BASE_CONFIG,
      costPer1000RequestsSek: 1000,
      costPerRequestSek: 1,
    };
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: 60,
      totalBrfCount: 60,
      queriesPerBrf: 1,
      costConfig: highCostConfig,
    });
    expect(estimate.maxRequests).toBe(60);
    expect(estimate.estimatedMaxCostSek).toBe(60);
    expect(estimate.isLargeRun).toBe(true);
  });

  it('isLargeRun är false för en liten körning', () => {
    const estimate = computeSearchCostEstimate({
      searchMethod: 'BRAVE_API',
      targetBrfCount: 17,
      totalBrfCount: 17,
      queriesPerBrf: 3,
      costConfig: BASE_CONFIG,
    });
    expect(estimate.isLargeRun).toBe(false);
  });

  describe('clampQueriesPerBrf', () => {
    it('default är 3 om inget värde ges', () => {
      expect(clampQueriesPerBrf(undefined)).toBe(DEFAULT_QUERIES_PER_BRF);
      expect(clampQueriesPerBrf(undefined)).toBe(3);
    });

    it('tillåter 1, 2 och 3', () => {
      expect(clampQueriesPerBrf(1)).toBe(1);
      expect(clampQueriesPerBrf(2)).toBe(2);
      expect(clampQueriesPerBrf(3)).toBe(3);
    });

    it('kapar värden över 3 (UI-taket) och under 1', () => {
      expect(clampQueriesPerBrf(10)).toBe(3);
      expect(clampQueriesPerBrf(0)).toBe(1);
      expect(clampQueriesPerBrf(-5)).toBe(1);
    });
  });
});
