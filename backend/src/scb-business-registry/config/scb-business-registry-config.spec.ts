import {
  describeScbBusinessRegistryConfigStatus,
  loadScbBusinessRegistryConfig,
} from './scb-business-registry-config';

/**
 * BRF-023A DEL 12: helt mockade tester - inget riktigt certifikat, inget
 * riktigt lösenord, ingen internetåtkomst. Verifierar särskilt att
 * `describeScbBusinessRegistryConfigStatus()` ALDRIG läcker
 * certifikatsökväg/-innehåll eller lösenord.
 */
describe('loadScbBusinessRegistryConfig', () => {
  it('returnerar null om certifikatsökväg saknas', () => {
    const config = loadScbBusinessRegistryConfig({
      SCB_FORETAGSREGISTER_CERT_PASSWORD: 'hemligt-testlosenord-xyz',
    });
    expect(config).toBeNull();
  });

  it('returnerar null om lösenord saknas', () => {
    const config = loadScbBusinessRegistryConfig({
      SCB_FORETAGSREGISTER_CERT_PATH: '/tmp/test.pfx',
    });
    expect(config).toBeNull();
  });

  it('returnerar null om båda saknas (tom miljö)', () => {
    const config = loadScbBusinessRegistryConfig({});
    expect(config).toBeNull();
  });

  it('returnerar en giltig konfiguration med defaultvärden när cert+lösenord finns', () => {
    const config = loadScbBusinessRegistryConfig({
      SCB_FORETAGSREGISTER_CERT_PATH: '/tmp/test.pfx',
      SCB_FORETAGSREGISTER_CERT_PASSWORD: 'hemligt-testlosenord-xyz',
    });
    expect(config).not.toBeNull();
    expect(config?.certPath).toBe('/tmp/test.pfx');
    expect(config?.certPassword).toBe('hemligt-testlosenord-xyz');
    expect(config?.baseUrl).toBe(
      'https://privateapi.scb.se/nv0101/v1/sokpavar',
    );
    expect(config?.timeoutMs).toBe(15000);
    expect(config?.maxRequestsPerMinute).toBe(60);
  });

  it('respekterar overrides för bas-URL/timeout/maxRequestsPerMinute', () => {
    const config = loadScbBusinessRegistryConfig({
      SCB_FORETAGSREGISTER_CERT_PATH: '/tmp/test.pfx',
      SCB_FORETAGSREGISTER_CERT_PASSWORD: 'x',
      SCB_FORETAGSREGISTER_BASE_URL: 'https://example-test.invalid/api',
      SCB_FORETAGSREGISTER_TIMEOUT_MS: '5000',
      SCB_FORETAGSREGISTER_MAX_REQUESTS_PER_MINUTE: '12',
    });
    expect(config?.baseUrl).toBe('https://example-test.invalid/api');
    expect(config?.timeoutMs).toBe(5000);
    expect(config?.maxRequestsPerMinute).toBe(12);
  });

  it('faller tillbaka till default vid ogiltiga numeriska overrides', () => {
    const config = loadScbBusinessRegistryConfig({
      SCB_FORETAGSREGISTER_CERT_PATH: '/tmp/test.pfx',
      SCB_FORETAGSREGISTER_CERT_PASSWORD: 'x',
      SCB_FORETAGSREGISTER_TIMEOUT_MS: 'inte-ett-tal',
    });
    expect(config?.timeoutMs).toBe(15000);
  });
});

describe('describeScbBusinessRegistryConfigStatus - BRF-023A DEL 1/2 säkerhet', () => {
  it('anger tydligt när integrationen inte är konfigurerad, utan att nämna varken sökväg eller lösenord', () => {
    const status = describeScbBusinessRegistryConfigStatus(null);
    expect(status).toContain('INTE konfigurerat');
    expect(status).not.toContain('.pfx');
  });

  it('visar bas-URL men ALDRIG certifikatsökväg/-filnamn eller lösenord', () => {
    const secretPassword = 'super-hemligt-cert-losenord-12345';
    const secretCertPath =
      '../secrets/scb/Certifikat_SokPaVar_A01696_hemligt.pfx';
    const config = loadScbBusinessRegistryConfig({
      SCB_FORETAGSREGISTER_CERT_PATH: secretCertPath,
      SCB_FORETAGSREGISTER_CERT_PASSWORD: secretPassword,
    });

    const status = describeScbBusinessRegistryConfigStatus(config);

    expect(status).toContain('konfigurerat');
    expect(status).toContain('https://privateapi.scb.se');
    expect(status).not.toContain(secretPassword);
    expect(status).not.toContain(secretCertPath);
    expect(status).not.toContain('A01696');
    expect(status).not.toContain('.pfx');
  });
});
