import {
  describeSearchProviderConfigStatus,
  loadSearchProviderConfig,
} from './search-provider-config';

describe('loadSearchProviderConfig (BRF-024D DEL 6)', () => {
  it('returnerar null när SEARCH_PROVIDER saknas', () => {
    expect(loadSearchProviderConfig({})).toBeNull();
  });

  it('returnerar null när SEARCH_PROVIDER="disabled"', () => {
    expect(
      loadSearchProviderConfig({ SEARCH_PROVIDER: 'disabled' }),
    ).toBeNull();
  });

  it('returnerar null när SEARCH_PROVIDER är satt men SEARCH_API_KEY saknas', () => {
    expect(
      loadSearchProviderConfig({ SEARCH_PROVIDER: 'framtida-provider' }),
    ).toBeNull();
  });

  it('kastar ALDRIG - även med skräpvärden i miljön', () => {
    expect(() =>
      loadSearchProviderConfig({
        SEARCH_PROVIDER: 'framtida-provider',
        SEARCH_API_KEY: 'x',
        SEARCH_TIMEOUT_MS: 'inte-ett-tal',
      }),
    ).not.toThrow();
  });

  it('returnerar en giltig config med defaultvärden när provider+nyckel finns', () => {
    const config = loadSearchProviderConfig({
      SEARCH_PROVIDER: 'framtida-provider',
      SEARCH_API_KEY: 'hemlig-nyckel',
    });
    expect(config).toEqual({
      providerName: 'framtida-provider',
      apiKey: 'hemlig-nyckel',
      timeoutMs: 10_000,
      maxResultsPerQuery: 10,
    });
  });

  it('respekterar SEARCH_TIMEOUT_MS/SEARCH_MAX_RESULTS när satta till giltiga positiva heltal', () => {
    const config = loadSearchProviderConfig({
      SEARCH_PROVIDER: 'framtida-provider',
      SEARCH_API_KEY: 'hemlig-nyckel',
      SEARCH_TIMEOUT_MS: '5000',
      SEARCH_MAX_RESULTS: '3',
    });
    expect(config?.timeoutMs).toBe(5000);
    expect(config?.maxResultsPerQuery).toBe(3);
  });
});

describe('describeSearchProviderConfigStatus', () => {
  it('skriver ALDRIG ut apiKey', () => {
    const status = describeSearchProviderConfigStatus({
      providerName: 'framtida-provider',
      apiKey: 'HEMLIG-HÄR-FÅR-DEN-ALDRIG-STÅ',
      timeoutMs: 10_000,
      maxResultsPerQuery: 10,
    });
    expect(status).not.toContain('HEMLIG-HÄR-FÅR-DEN-ALDRIG-STÅ');
  });

  it('anger tydligt när ingen provider är konfigurerad', () => {
    expect(describeSearchProviderConfigStatus(null)).toContain(
      'PROVIDER_NOT_CONFIGURED',
    );
  });
});
