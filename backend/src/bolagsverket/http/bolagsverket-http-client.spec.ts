import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketAuthService } from '../auth/bolagsverket-auth.service';
import { BolagsverketHttpClient } from './bolagsverket-http-client';
import { Clock } from './rate-limiter';

const CONFIG: BolagsverketConfig = {
  environment: 'test',
  clientId: 'client-123',
  clientSecret: 'hemlig-secret-xyz',
  tokenUrl: 'https://example.test/oauth2/token',
  apiBaseUrl: 'https://example.test/api',
  scope: '',
  timeoutMs: 1000,
  maxRequestsPerMinute: 6000, // praktiskt taget obegränsad i dessa tester
  documentDiscoveryEnabled: false,
};

function fakeClock(): Clock {
  let now = 0;
  return {
    now: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

function makeAuth(fetchFn: jest.Mock): BolagsverketAuthService {
  fetchFn.mockResolvedValueOnce(
    jsonResponse({ access_token: 'tok-abc', expires_in: 3600 }),
  );
  return new BolagsverketAuthService(CONFIG, fetchFn);
}

describe('BolagsverketHttpClient', () => {
  it('gör en lyckad GET och returnerar tolkad JSON', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn.mockResolvedValueOnce(jsonResponse({ hello: 'world' }));
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    const result = await client.getJson('/organisationer/1234567890');
    expect(result).toEqual({ hello: 'world' });

    const [, dataInit] = fetchFn.mock.calls[1] as [string, RequestInit];
    expect((dataInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer tok-abc',
    );
  });

  it('kastar NOT_FOUND vid HTTP 404 (okänt organisationsnummer)', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn.mockResolvedValueOnce(jsonResponse({}, 404));
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    await expect(
      client.getJson('/organisationer/0000000000'),
    ).rejects.toMatchObject({
      reason: 'NOT_FOUND',
    });
  });

  it('försöker igen EN gång med ny token vid HTTP 401, sedan lyckas', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'tok-2', expires_in: 3600 }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    const result = await client.getJson('/organisationer/1234567890');
    expect(result).toEqual({ ok: true });
  });

  it('försöker igen vid HTTP 429 och respekterar Retry-After, ger sedan upp', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '2' }));
    const clock = fakeClock();
    const client = new BolagsverketHttpClient(CONFIG, auth, fetchFn, clock);

    await expect(
      client.getJson('/organisationer/1234567890'),
    ).rejects.toMatchObject({
      reason: 'RATE_LIMITED',
    });
    // 3 dataanrop (1 initialt + 2 retries) utöver det inledande tokenanropet
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it('försöker igen vid HTTP 500 och lyckas på andra försöket', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn
      .mockResolvedValueOnce(jsonResponse({}, 500))
      .mockResolvedValueOnce(jsonResponse({ recovered: true }));
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    const result = await client.getJson('/organisationer/1234567890');
    expect(result).toEqual({ recovered: true });
  });

  it('kastar TIMEOUT om anropet avbryts av tidsgränsen', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn.mockImplementationOnce((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    const client = new BolagsverketHttpClient(
      { ...CONFIG, timeoutMs: 5 },
      auth,
      fetchFn,
      fakeClock(),
    );

    await expect(
      client.getJson('/organisationer/1234567890'),
    ).rejects.toMatchObject({
      reason: 'TIMEOUT',
    });
  });

  it('kastar UNEXPECTED_RESPONSE vid trasig JSON', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => Promise.reject(new Error('inte json')),
    });
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    await expect(
      client.getJson('/organisationer/1234567890'),
    ).rejects.toMatchObject({
      reason: 'UNEXPECTED_RESPONSE',
    });
  });

  it('bevarar ett path-prefix i apiBaseUrl vid URL-sammanfogning (regression: new URL() tappar det tyst)', async () => {
    const fetchFn = jest.fn();
    const configWithPrefix: BolagsverketConfig = {
      ...CONFIG,
      apiBaseUrl: 'https://example.test/vardefulla-datamangder/v1',
    };
    const auth = new BolagsverketAuthService(configWithPrefix, fetchFn);
    fetchFn.mockResolvedValueOnce(
      jsonResponse({ access_token: 'tok-abc', expires_in: 3600 }),
    );
    fetchFn.mockResolvedValueOnce(jsonResponse({ organisationer: [] }));
    const client = new BolagsverketHttpClient(
      configWithPrefix,
      auth,
      fetchFn,
      fakeClock(),
    );

    await client.postJson('/organisationer', {
      identitetsbeteckning: '1234567890',
    });

    const [url] = fetchFn.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(
      'https://example.test/vardefulla-datamangder/v1/organisationer',
    );
  });

  it('gör ett POST med JSON-kropp (organisationsuppslaget) och returnerar tolkad JSON', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn.mockResolvedValueOnce(jsonResponse({ organisationer: [] }));
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    const result = await client.postJson('/organisationer', {
      identitetsbeteckning: '1234567890',
    });
    expect(result).toEqual({ organisationer: [] });

    const [, dataInit] = fetchFn.mock.calls[1] as [string, RequestInit];
    expect(dataInit.method).toBe('POST');
    expect(dataInit.body).toBe(
      JSON.stringify({ identitetsbeteckning: '1234567890' }),
    );
    expect((dataInit.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json',
    );
    expect((dataInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer tok-abc',
    );
  });

  it('kastar INVALID_REQUEST vid HTTP 400 (bekräftat verkligt beteende för ogiltig identitetsbeteckning)', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn.mockResolvedValueOnce(
      jsonResponse({ detail: 'Ogiltig identitetsbeteckning i begäran.' }, 400),
    );
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    await expect(
      client.postJson('/organisationer', {
        identitetsbeteckning: '0000000000',
      }),
    ).rejects.toMatchObject({ reason: 'INVALID_REQUEST', httpStatus: 400 });
  });

  it('loggar/exponerar ALDRIG Authorization-headern eller client secret i ett felmeddelande', async () => {
    const fetchFn = jest.fn();
    const auth = makeAuth(fetchFn);
    fetchFn
      .mockResolvedValueOnce(jsonResponse({}, 500))
      .mockResolvedValueOnce(jsonResponse({}, 500))
      .mockResolvedValueOnce(jsonResponse({}, 500));
    const client = new BolagsverketHttpClient(
      CONFIG,
      auth,
      fetchFn,
      fakeClock(),
    );

    try {
      await client.getJson('/organisationer/1234567890');
      fail('skulle ha kastat');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).not.toContain(CONFIG.clientSecret);
      expect(message).not.toContain('tok-abc');
    }
  });
});
