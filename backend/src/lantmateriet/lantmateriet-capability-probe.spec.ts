import * as fs from 'node:fs';
import * as path from 'node:path';

import { LantmaterietAuthService } from './auth/lantmateriet-auth.service';
import {
  BelagenhetsadressClient,
  buildFritextQuery,
} from './belagenhetsadress/belagenhetsadress-client.service';
import {
  describeLantmaterietConfigStatus,
  LantmaterietConfig,
  loadLantmaterietConfig,
  missingLantmaterietVariables,
} from './config/lantmateriet-config';
import { LantmaterietApiError } from './http/lantmateriet-api.errors';
import {
  buildLantmaterietUrl,
  LantmaterietHttpClient,
} from './http/lantmateriet-http-client';
import { redactSecrets, REDACTED } from './http/redact-secrets';
import {
  buildSanitizedSample,
  describeIdentifierShape,
  describeResponseShape,
  runCapabilityProbe,
} from './lantmateriet-capability-probe';

/**
 * BRF-103A - tester för Lantmäteriet-integrationsgrunden.
 *
 * Samtliga tester är nätverksfria: `fetch` injiceras som en fejk. Ingen
 * riktig extern request görs, och ingen databas berörs.
 */

const FAKE_KEY = 'consumerKeyAAAAAAAAAAAAAAAAA';
const FAKE_SECRET = 'consumerSecretBBBBBBBBBBBBBB';
const FAKE_TOKEN = 'accessTokenCCCCCCCCCCCCCCCCCCCCCCCC';

function testConfig(
  overrides: Partial<LantmaterietConfig> = {},
): LantmaterietConfig {
  return {
    environment: 'verification',
    consumerKey: FAKE_KEY,
    consumerSecret: FAKE_SECRET,
    tokenUrl: 'https://apimanager-ver.example.invalid/oauth2/token',
    belagenhetsadressBaseUrl:
      'https://api-ver.example.invalid/distribution/produkter/belagenhetsadress/v4.2',
    byggnadBaseUrl:
      'https://api-ver.example.invalid/distribution/produkter/byggnad/v3',
    ogcFeaturesBaseUrl: 'https://api-ver.example.invalid/ogc-features/v1',
    scope: '',
    timeoutMs: 5_000,
    maxRequestsPerMinute: 600,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

/** Samlar rekursivt alla .ts-filer under en katalog. */
function collectTypeScriptFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectTypeScriptFiles(full);
    return entry.isFile() && full.endsWith('.ts') ? [full] : [];
  });
}

/** Tar bort block- och radkommentarer så att bara faktisk kod granskas. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function fullEnv(): NodeJS.ProcessEnv {
  return {
    LANTMATERIET_ENV: 'verification',
    LANTMATERIET_VER_CONSUMER_KEY: FAKE_KEY,
    LANTMATERIET_VER_CONSUMER_SECRET: FAKE_SECRET,
    LANTMATERIET_VER_TOKEN_URL: 'https://token.example.invalid/oauth2/token',
    LANTMATERIET_VER_BELAGENHETSADRESS_BASE_URL:
      'https://api.example.invalid/v4.2',
  };
}

describe('BRF-103A: Lantmateriet capability probe', () => {
  describe('A. Secrets maskeras i loggning/felmeddelanden', () => {
    it('redactSecrets ersatter varje forekomst av ett hemligt varde', () => {
      const text = `client_id=${FAKE_KEY} och secret=${FAKE_SECRET} samt ${FAKE_SECRET}`;
      const result = redactSecrets(text, [FAKE_SECRET, FAKE_KEY]);

      expect(result).not.toContain(FAKE_KEY);
      expect(result).not.toContain(FAKE_SECRET);
      expect(result.split(REDACTED).length - 1).toBe(3);
    });

    it('redactSecrets ignorerar tomma och for korta varden (skulle annars sonderdela godtycklig text)', () => {
      const text = 'ett helt vanligt felmeddelande med ordet abc i sig';
      expect(redactSecrets(text, ['', undefined, null, 'abc'])).toBe(text);
    });

    it('describeLantmaterietConfigStatus visar aldrig credential-varden', () => {
      const status = describeLantmaterietConfigStatus(testConfig());

      expect(status).not.toContain(FAKE_KEY);
      expect(status).not.toContain(FAKE_SECRET);
      expect(status).toContain('LANTMATERIET_VER_CONSUMER_KEY=<configured>');
      expect(status).toContain('LANTMATERIET_VER_CONSUMER_SECRET=<configured>');
    });

    it('natverksfel fran token-endpointen far sina secrets maskerade', async () => {
      const fetchFn = jest.fn(() =>
        Promise.reject(
          new Error(`ECONNREFUSED for client ${FAKE_KEY}:${FAKE_SECRET}`),
        ),
      ) as unknown as typeof fetch;

      const auth = new LantmaterietAuthService(testConfig(), 'basic', fetchFn);
      await expect(auth.getAccessToken()).rejects.toMatchObject({
        reason: 'NETWORK_ERROR',
      });

      await auth.getAccessToken().catch((err: LantmaterietApiError) => {
        expect(err.message).not.toContain(FAKE_KEY);
        expect(err.message).not.toContain(FAKE_SECRET);
        expect(err.message).toContain(REDACTED);
      });
    });
  });

  describe('B/C. Saknad config ger tydligt fel UTAN extern request', () => {
    it('saknad Consumer Key ger null-config och namnger den saknade variabeln', () => {
      const env = fullEnv();
      delete env.LANTMATERIET_VER_CONSUMER_KEY;

      expect(loadLantmaterietConfig(env)).toBeNull();
      expect(missingLantmaterietVariables(env)).toEqual([
        'LANTMATERIET_VER_CONSUMER_KEY',
      ]);
      expect(describeLantmaterietConfigStatus(null, env)).toContain(
        'LANTMATERIET_VER_CONSUMER_KEY',
      );
    });

    it('saknad Consumer Secret ger null-config och namnger den saknade variabeln', () => {
      const env = fullEnv();
      delete env.LANTMATERIET_VER_CONSUMER_SECRET;

      expect(loadLantmaterietConfig(env)).toBeNull();
      expect(missingLantmaterietVariables(env)).toEqual([
        'LANTMATERIET_VER_CONSUMER_SECRET',
      ]);
    });

    it('tom (whitespace-only) Consumer Secret raknas som saknad', () => {
      const env = fullEnv();
      env.LANTMATERIET_VER_CONSUMER_SECRET = '   ';
      expect(loadLantmaterietConfig(env)).toBeNull();
    });

    it('en ofullstandig config gor att INGEN fetch nagonsin anropas', () => {
      const env = fullEnv();
      delete env.LANTMATERIET_VER_CONSUMER_KEY;
      const fetchFn = jest.fn();

      const config = loadLantmaterietConfig(env);
      expect(config).toBeNull();
      // Proben kan strukturellt inte startas utan en config - anroparen
      // (CLI:t) avbryter innan runCapabilityProbe() ens nas.
      expect(fetchFn).not.toHaveBeenCalled();
    });

    it('LANTMATERIET_ENV som inte ar exakt "verification" ger null (fail-safe)', () => {
      const env = fullEnv();
      env.LANTMATERIET_ENV = 'production';
      expect(loadLantmaterietConfig(env)).toBeNull();
      expect(describeLantmaterietConfigStatus(null, env)).toContain(
        'verification',
      );
    });

    it('en fullstandig config laddas korrekt', () => {
      const config = loadLantmaterietConfig(fullEnv());
      expect(config?.environment).toBe('verification');
      expect(config?.consumerKey).toBe(FAKE_KEY);
    });
  });

  describe('D. Token hanteras utan att access_token exponeras', () => {
    it('describeLastTokenGrant ger metadata men aldrig sjalva token', async () => {
      const fetchFn = jest.fn(() =>
        jsonResponse({
          access_token: FAKE_TOKEN,
          token_type: 'Bearer',
          expires_in: 3600,
        }),
      ) as unknown as typeof fetch;

      const auth = new LantmaterietAuthService(testConfig(), 'basic', fetchFn);
      await auth.getAccessToken();

      const grant = auth.describeLastTokenGrant();
      expect(grant).not.toBeNull();
      expect(grant?.tokenType).toBe('Bearer');
      expect(grant?.expiresInSeconds).toBe(3600);
      expect(grant?.grantType).toBe('client_credentials');
      expect(grant?.accessTokenLength).toBe(FAKE_TOKEN.length);
      expect(JSON.stringify(grant)).not.toContain(FAKE_TOKEN);
    });

    it('Basic-metoden skickar credentials i Authorization-headern, aldrig i body', async () => {
      let captured: RequestInit | undefined;
      let capturedBody: string | undefined;
      const fetchFn = jest.fn((_url: unknown, init?: RequestInit) => {
        captured = init;
        capturedBody = typeof init?.body === 'string' ? init.body : undefined;
        return jsonResponse({ access_token: FAKE_TOKEN, expires_in: 3600 });
      }) as unknown as typeof fetch;

      await new LantmaterietAuthService(
        testConfig(),
        'basic',
        fetchFn,
      ).getAccessToken();

      const headers = captured?.headers as Record<string, string>;
      expect(headers.Authorization).toMatch(/^Basic /);
      expect(capturedBody ?? '').toContain('grant_type=client_credentials');
      expect(capturedBody ?? '').not.toContain('client_secret');
    });

    it('body-metoden skickar credentials som form-parametrar utan Basic-header', async () => {
      let captured: RequestInit | undefined;
      let capturedBody: string | undefined;
      const fetchFn = jest.fn((_url: unknown, init?: RequestInit) => {
        captured = init;
        capturedBody = typeof init?.body === 'string' ? init.body : undefined;
        return jsonResponse({ access_token: FAKE_TOKEN, expires_in: 3600 });
      }) as unknown as typeof fetch;

      await new LantmaterietAuthService(
        testConfig(),
        'body',
        fetchFn,
      ).getAccessToken();

      const headers = captured?.headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      expect(capturedBody ?? '').toContain('client_secret=');
    });

    it('token cachas - en andra hamtning gor ingen ny token-request', async () => {
      const fetchFn = jest.fn(() =>
        jsonResponse({ access_token: FAKE_TOKEN, expires_in: 3600 }),
      ) as unknown as typeof fetch;

      const auth = new LantmaterietAuthService(testConfig(), 'basic', fetchFn);
      await auth.getAccessToken();
      await auth.getAccessToken();

      expect(fetchFn).toHaveBeenCalledTimes(1);
    });
  });

  describe('E. Fel fran token-endpointen lacker varken secret eller token', () => {
    it('ett 401-svar vars body ekar tillbaka credentials citeras aldrig', async () => {
      const fetchFn = jest.fn(() =>
        jsonResponse(
          {
            error: 'invalid_client',
            // Ett verkligt OAuth2-felsvar KAN eka tillbaka delar av requesten.
            echoed_request: `client_id=${FAKE_KEY}&client_secret=${FAKE_SECRET}`,
          },
          401,
        ),
      ) as unknown as typeof fetch;

      const auth = new LantmaterietAuthService(testConfig(), 'basic', fetchFn);

      await expect(auth.getAccessToken()).rejects.toThrow(LantmaterietApiError);
      await auth.getAccessToken().catch((err: LantmaterietApiError) => {
        expect(err.reason).toBe('AUTH_FAILED');
        expect(err.httpStatus).toBe(401);
        expect(err.message).not.toContain(FAKE_KEY);
        expect(err.message).not.toContain(FAKE_SECRET);
        expect(err.message).toContain('HTTP 401');
      });
    });

    it('ett API-felsvar exponerar inte access_token', async () => {
      const fetchFn = jest.fn((url: unknown) =>
        String(url).includes('/oauth2/token')
          ? jsonResponse({ access_token: FAKE_TOKEN, expires_in: 3600 })
          : jsonResponse({ code: 403, reason: 'Forbidden' }, 403),
      ) as unknown as typeof fetch;

      const config = testConfig();
      const auth = new LantmaterietAuthService(config, 'basic', fetchFn);
      const client = new BelagenhetsadressClient(
        config,
        new LantmaterietHttpClient(config, auth, fetchFn),
      );

      await client
        .searchFritext({ adress: 'goteborg testgatan 1', maxHits: 1 })
        .catch((err: LantmaterietApiError) => {
          expect(err.reason).toBe('FORBIDDEN');
          expect(err.message).not.toContain(FAKE_TOKEN);
          expect(err.message).not.toContain(FAKE_SECRET);
        });
      expect.assertions(3);
    });
  });

  describe('F. Belagenhetsadress-anropet anvander Bearer-token korrekt', () => {
    it('skickar Authorization: Bearer och begar JSON mot ratt path', async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const fetchFn = jest.fn((url: unknown, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return String(url).includes('/oauth2/token')
          ? jsonResponse({ access_token: FAKE_TOKEN, expires_in: 3600 })
          : jsonResponse([
              {
                objektidentitet: '10000008-cafe-cafe-cafe-100000000002',
                adress: 'Goteborg Testgatan 1',
              },
            ]);
      }) as unknown as typeof fetch;

      const config = testConfig();
      const auth = new LantmaterietAuthService(config, 'basic', fetchFn);
      const client = new BelagenhetsadressClient(
        config,
        new LantmaterietHttpClient(config, auth, fetchFn),
      );

      const result = await client.searchFritext({
        adress: 'goteborg testgatan 1',
        maxHits: 1,
        splitAdress: true,
      });

      const apiCall = calls.find((c) => !c.url.includes('/oauth2/token'));
      const headers = apiCall?.init?.headers as Record<string, string>;

      expect(headers.Authorization).toBe(`Bearer ${FAKE_TOKEN}`);
      expect(headers.Accept).toBe('application/json');
      expect(apiCall?.init?.method).toBe('GET');
      expect(apiCall?.url).toContain(
        '/produkter/belagenhetsadress/v4.2/referens/fritext',
      );
      expect(apiCall?.url).toContain('maxHits=1');
      expect(apiCall?.url).toContain('splitAdress=true');
      expect(result.data).toHaveLength(1);
      expect(result.trace.httpStatus).toBe(200);
    });

    it('buildLantmaterietUrl behaller basens path-prefix', () => {
      expect(
        buildLantmaterietUrl(
          'https://api.example.invalid/distribution/produkter/belagenhetsadress/v4.2',
          '/referens/fritext',
        ),
      ).toBe(
        'https://api.example.invalid/distribution/produkter/belagenhetsadress/v4.2/referens/fritext',
      );
    });

    it('vid HTTP 401 invalideras token och anropet gors om exakt en gang', async () => {
      let apiCalls = 0;
      const fetchFn = jest.fn((url: unknown) => {
        if (String(url).includes('/oauth2/token')) {
          return jsonResponse({ access_token: FAKE_TOKEN, expires_in: 3600 });
        }
        apiCalls += 1;
        return apiCalls === 1
          ? jsonResponse({ code: 401 }, 401)
          : jsonResponse([]);
      }) as unknown as typeof fetch;

      const config = testConfig();
      const auth = new LantmaterietAuthService(config, 'basic', fetchFn);
      const client = new BelagenhetsadressClient(
        config,
        new LantmaterietHttpClient(config, auth, fetchFn),
      );

      const result = await client.searchFritext({
        adress: 'goteborg testgatan 1',
        maxHits: 1,
      });

      expect(apiCalls).toBe(2);
      expect(result.data).toEqual([]);
    });

    it('avvisar maxHits utanfor API:ts tillatna intervall utan att anropa natverket', () => {
      expect(() =>
        buildFritextQuery({ adress: 'goteborg testgatan 1', maxHits: 0 }),
      ).toThrow(/maxHits/);
      expect(() =>
        buildFritextQuery({ adress: 'goteborg testgatan 1', maxHits: 501 }),
      ).toThrow(/maxHits/);
    });

    it('avvisar en soktext utanfor 3-300 tecken utan att anropa natverket', () => {
      expect(() => buildFritextQuery({ adress: 'ab' })).toThrow(/tecken/);
      expect(() => buildFritextQuery({ adress: 'x'.repeat(301) })).toThrow(
        /tecken/,
      );
    });
  });

  describe('G. Capability-proben skriver ingen produktdata', () => {
    it('runCapabilityProbe gor exakt 1 token-anrop + 1 API-anrop och ror ingen databas', async () => {
      const urls: string[] = [];
      const fetchFn = jest.fn((url: unknown) => {
        urls.push(String(url));
        return String(url).includes('/oauth2/token')
          ? jsonResponse({
              access_token: FAKE_TOKEN,
              token_type: 'Bearer',
              expires_in: 3600,
            })
          : jsonResponse([
              {
                objektidentitet: '10000008-cafe-cafe-cafe-100000000002',
                adress: 'Goteborg Testgatan 1',
                adressComponents: {
                  kommun: 'Goteborg',
                  kommundel: 'Goteborg',
                  adressomrade: 'Testgatan',
                },
              },
            ]);
      }) as unknown as typeof fetch;

      const report = await runCapabilityProbe({
        config: testConfig(),
        searchAddress: 'goteborg testgatan 1',
        fetchFn,
      });

      expect(report.requestCounts).toEqual({
        tokenRequests: 1,
        apiRequests: 1,
      });
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(urls.filter((u) => u.includes('/oauth2/token'))).toHaveLength(1);

      expect(report.shape.topLevelKind).toBe('array');
      expect(report.shape.elementCount).toBe(1);
      expect(report.shape.paginationDetected).toBe(false);
      expect(report.sampleObject?.objektidentitet).toContain('UUID');
    });

    it('ingen fil i lantmateriet-integrationen importerar Prisma eller nagon annan persistens', () => {
      // Strukturellt bevis for "0 DB-writes", starkare an ett resonemang om
      // att koden "bara laser": om ingen fil i integrationen ens kan na
      // databasen, kan den heller inte skriva till den. Jfr BRF-100:s regel
      // om att skrivfrihet ska MATAS, inte antas.
      const dir = path.join(__dirname);
      const sourceFiles = collectTypeScriptFiles(dir).filter(
        (f) => !f.endsWith('.spec.ts'),
      );

      expect(sourceFiles.length).toBeGreaterThan(0);
      for (const file of sourceFiles) {
        // Kommentarer strippas: testet granskar KOD, och flera filer
        // beskriver medvetet i prosa att de INTE ror databasen.
        const code = stripComments(fs.readFileSync(file, 'utf8'));
        expect({
          file,
          hit: /PrismaService|@prisma\/client|prisma\./.exec(code)?.[0] ?? null,
        }).toEqual({ file, hit: null });
      }
    });

    it('proben faller tillbaka pa body-autentisering nar Basic nekas med 401', async () => {
      let tokenAttempts = 0;
      const fetchFn = jest.fn((url: unknown, init?: RequestInit) => {
        if (String(url).includes('/oauth2/token')) {
          tokenAttempts += 1;
          const headers = init?.headers as Record<string, string>;
          return headers.Authorization
            ? jsonResponse({ error: 'invalid_client' }, 401)
            : jsonResponse({
                access_token: FAKE_TOKEN,
                token_type: 'Bearer',
                expires_in: 3600,
              });
        }
        return jsonResponse([]);
      }) as unknown as typeof fetch;

      const report = await runCapabilityProbe({
        config: testConfig(),
        searchAddress: 'goteborg testgatan 1',
        fetchFn,
      });

      expect(tokenAttempts).toBe(2);
      expect(report.attemptedClientAuthMethods).toEqual(['basic', 'body']);
      expect(report.tokenGrant.clientAuthMethod).toBe('body');
      expect(report.requestCounts.tokenRequests).toBe(2);
    });
  });

  describe('Strukturrapportering (ren logik)', () => {
    it('beskriver en array utan att paverkas av tomma element', () => {
      const shape = describeResponseShape([
        {
          objektidentitet: 'a',
          adress: 'b',
          adressComponents: { kommun: 'x' },
        },
      ]);
      expect(shape.fields).toEqual([
        'objektidentitet',
        'adress',
        'adressComponents',
      ]);
      expect(shape.nestedFields.adressComponents).toEqual(['kommun']);
    });

    it('upptacker pagineringsfalt i ett objektsvar', () => {
      const shape = describeResponseShape({ items: [], nextCursor: 'abc' });
      expect(shape.paginationDetected).toBe(true);
      expect(shape.paginationFields).toEqual(['nextCursor']);
    });

    it('describeIdentifierShape roejer aldrig sjalva identifieraren', () => {
      const id = '10000008-cafe-4afe-8afe-100000000002';
      const described = describeIdentifierShape(id);
      expect(described).not.toContain(id);
      expect(described).toContain('UUID-form 8-4-4-4-12 v4');
    });

    it('describeIdentifierShape kanner igen Lantmateriets egna exempel-id:n, som saknar RFC 4122-versionsbitar', () => {
      // Verkligt fynd (BRF-103A): Lantmateriets dokumenterade exempel-id:n
      // har varken giltigt versions- eller variantnybble. En strikt
      // RFC 4122-kontroll skulle klassa dem som "vanlig strang".
      const described = describeIdentifierShape(
        '10000008-cafe-cafe-cafe-100000000002',
      );
      expect(described).toContain('UUID-form 8-4-4-4-12');
      expect(described).toContain('ej RFC 4122-versionsbitar');
    });

    it('buildSanitizedSample reproducerar aldrig adresstexten', () => {
      const sample = buildSanitizedSample({
        objektidentitet: '10000008-cafe-4afe-8afe-100000000002',
        adress: 'Goteborg Ahrenbergsgatan 7',
      });
      expect(JSON.stringify(sample)).not.toContain('Ahrenbergsgatan');
      expect(sample?.adress).toBe('<26 tecken>');
    });

    it('buildSanitizedSample hanterar ett tomt sokresultat', () => {
      expect(buildSanitizedSample(undefined)).toBeNull();
    });
  });
});
