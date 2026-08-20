import {
  describeBolagsverketConfigStatus,
  loadBolagsverketConfig,
} from './bolagsverket-config';

const FULL_TEST_ENV = {
  BOLAGSVERKET_TEST_CLIENT_ID: 'test-client-id',
  BOLAGSVERKET_TEST_CLIENT_SECRET: 'super-hemlig-test-secret',
  BOLAGSVERKET_TEST_TOKEN_URL: 'https://example.test/oauth2/token',
  BOLAGSVERKET_TEST_API_BASE_URL: 'https://example.test/api',
};

const FULL_PROD_ENV = {
  BOLAGSVERKET_ENVIRONMENT: 'production',
  BOLAGSVERKET_PROD_CLIENT_ID: 'prod-client-id',
  BOLAGSVERKET_PROD_CLIENT_SECRET: 'super-hemlig-prod-secret',
  BOLAGSVERKET_PROD_TOKEN_URL: 'https://example.prod/oauth2/token',
  BOLAGSVERKET_PROD_API_BASE_URL: 'https://example.prod/api',
};

describe('loadBolagsverketConfig', () => {
  it('returnerar null om ingen konfiguration alls finns', () => {
    expect(loadBolagsverketConfig({})).toBeNull();
  });

  it('returnerar null om endast NÅGRA av de obligatoriska TEST-variablerna finns', () => {
    expect(
      loadBolagsverketConfig({ BOLAGSVERKET_TEST_CLIENT_ID: 'x' }),
    ).toBeNull();
    expect(
      loadBolagsverketConfig({
        BOLAGSVERKET_TEST_CLIENT_ID: FULL_TEST_ENV.BOLAGSVERKET_TEST_CLIENT_ID,
        BOLAGSVERKET_TEST_TOKEN_URL: FULL_TEST_ENV.BOLAGSVERKET_TEST_TOKEN_URL,
        BOLAGSVERKET_TEST_API_BASE_URL:
          FULL_TEST_ENV.BOLAGSVERKET_TEST_API_BASE_URL,
      }),
    ).toBeNull();
  });

  it('default/fail-safe: utan BOLAGSVERKET_ENVIRONMENT används TEST-variablerna', () => {
    const config = loadBolagsverketConfig(FULL_TEST_ENV);
    expect(config).not.toBeNull();
    expect(config?.environment).toBe('test');
    expect(config?.clientId).toBe('test-client-id');
    expect(config?.timeoutMs).toBe(10_000);
    expect(config?.maxRequestsPerMinute).toBe(30);
    expect(config?.documentDiscoveryEnabled).toBe(false);
    expect(config?.scope).toBe('');
  });

  it.each(['', 'Production', 'PROD', 'prod', 'produktion', '  '])(
    'fail-safe: BOLAGSVERKET_ENVIRONMENT=%p väljer INTE produktion (måste vara exakt "production")',
    (value) => {
      const config = loadBolagsverketConfig({
        ...FULL_TEST_ENV,
        ...FULL_PROD_ENV,
        BOLAGSVERKET_ENVIRONMENT: value,
      });
      expect(config?.environment).toBe('test');
      expect(config?.clientId).toBe('test-client-id');
    },
  );

  it('väljer produktion ENDAST vid exakt BOLAGSVERKET_ENVIRONMENT=production, och läser PROD-variablerna', () => {
    const config = loadBolagsverketConfig({
      ...FULL_TEST_ENV,
      ...FULL_PROD_ENV,
    });
    expect(config?.environment).toBe('production');
    expect(config?.clientId).toBe('prod-client-id');
    expect(config?.apiBaseUrl).toBe('https://example.prod/api');
  });

  it('faller ALDRIG tillbaka till TEST-credentials när production är valt men PROD-variabler saknas', () => {
    const config = loadBolagsverketConfig({
      ...FULL_TEST_ENV,
      BOLAGSVERKET_ENVIRONMENT: 'production',
      // Inga BOLAGSVERKET_PROD_*-variabler satta.
    });
    expect(config).toBeNull();
  });

  it('respekterar explicit satta valfria variabler (delade mellan miljöer)', () => {
    const config = loadBolagsverketConfig({
      ...FULL_TEST_ENV,
      BOLAGSVERKET_TEST_SCOPE: 'vardefulla-datamangder:read',
      BOLAGSVERKET_TIMEOUT_MS: '5000',
      BOLAGSVERKET_MAX_REQUESTS_PER_MINUTE: '10',
      BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED: 'true',
    });
    expect(config?.scope).toBe('vardefulla-datamangder:read');
    expect(config?.timeoutMs).toBe(5000);
    expect(config?.maxRequestsPerMinute).toBe(10);
    expect(config?.documentDiscoveryEnabled).toBe(true);
  });

  it('faller tillbaka på default vid ogiltiga numeriska värden', () => {
    const config = loadBolagsverketConfig({
      ...FULL_TEST_ENV,
      BOLAGSVERKET_TIMEOUT_MS: 'inte-ett-tal',
    });
    expect(config?.timeoutMs).toBe(10_000);
  });
});

describe('describeBolagsverketConfigStatus', () => {
  it('nämner ALDRIG client secret-värdet', () => {
    const config = loadBolagsverketConfig(FULL_TEST_ENV);
    const status = describeBolagsverketConfigStatus(config);
    expect(status).not.toContain('super-hemlig-test-secret');
  });

  it('ger ett tydligt meddelande med rätt variabelnamn för TEST när config saknas', () => {
    const status = describeBolagsverketConfigStatus(null, {});
    expect(status).toMatch(/INTE konfigurerat/);
    expect(status).toContain('BOLAGSVERKET_TEST_CLIENT_ID');
    expect(status).not.toContain('BOLAGSVERKET_PROD_CLIENT_ID');
  });

  it('ger ett tydligt meddelande med rätt variabelnamn för PRODUCTION när config saknas', () => {
    const status = describeBolagsverketConfigStatus(null, {
      BOLAGSVERKET_ENVIRONMENT: 'production',
    });
    expect(status).toContain('BOLAGSVERKET_PROD_CLIENT_ID');
    expect(status).not.toContain('BOLAGSVERKET_TEST_CLIENT_ID');
  });
});
