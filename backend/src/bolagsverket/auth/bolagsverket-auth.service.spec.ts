import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketAuthService } from './bolagsverket-auth.service';

const CONFIG: BolagsverketConfig = {
  environment: 'test',
  clientId: 'client-123',
  clientSecret: 'hemlig-secret-xyz',
  tokenUrl: 'https://example.test/oauth2/token',
  apiBaseUrl: 'https://example.test/api',
  scope: 'vardefulla-datamangder:read',
  timeoutMs: 1000,
  maxRequestsPerMinute: 30,
  documentDiscoveryEnabled: false,
};

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

describe('BolagsverketAuthService', () => {
  it('hämtar en token och cachar den (andra anropet gör INGET nytt HTTP-anrop)', async () => {
    let now = 1_000_000;
    const fetchFn = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ access_token: 'tok-1', expires_in: 3600 }),
      );
    const auth = new BolagsverketAuthService(CONFIG, fetchFn, () => now);

    const token1 = await auth.getAccessToken();
    now += 1000;
    const token2 = await auth.getAccessToken();

    expect(token1).toBe('tok-1');
    expect(token2).toBe('tok-1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('hämtar en NY token när den gamla har gått ut', async () => {
    let now = 1_000_000;
    const fetchFn = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'tok-1', expires_in: 60 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'tok-2', expires_in: 60 }),
      );
    const auth = new BolagsverketAuthService(CONFIG, fetchFn, () => now);

    const token1 = await auth.getAccessToken();
    now += 61_000; // förbi utgång + säkerhetsmarginal
    const token2 = await auth.getAccessToken();

    expect(token1).toBe('tok-1');
    expect(token2).toBe('tok-2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('single-flight: samtidiga anrop delar EN pågående token-begäran', async () => {
    let resolveFetch!: (v: Response) => void;
    const fetchFn = jest.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const auth = new BolagsverketAuthService(CONFIG, fetchFn);

    const p1 = auth.getAccessToken();
    const p2 = auth.getAccessToken();
    resolveFetch(
      jsonResponse({ access_token: 'tok-shared', expires_in: 3600 }),
    );
    const [a, b] = await Promise.all([p1, p2]);

    expect(a).toBe('tok-shared');
    expect(b).toBe('tok-shared');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('kastar AUTH_FAILED vid icke-OK-svar, utan att exponera client secret', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ error: 'invalid_client' }, false, 401));
    const auth = new BolagsverketAuthService(CONFIG, fetchFn);

    await expect(auth.getAccessToken()).rejects.toMatchObject({
      reason: 'AUTH_FAILED',
    });
    try {
      await auth.getAccessToken();
    } catch (err) {
      expect((err as Error).message).not.toContain(CONFIG.clientSecret);
    }
  });

  it('kastar UNEXPECTED_RESPONSE om access_token saknas i svaret', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ token_type: 'Bearer' }));
    const auth = new BolagsverketAuthService(CONFIG, fetchFn);
    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(
      BolagsverketApiError,
    );
    await expect(auth.getAccessToken()).rejects.toMatchObject({
      reason: 'UNEXPECTED_RESPONSE',
    });
  });

  it('kastar TIMEOUT om begäran avbryts', async () => {
    const fetchFn = jest
      .fn()
      .mockImplementation((_url: string, init: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });
    const auth = new BolagsverketAuthService(
      { ...CONFIG, timeoutMs: 5 },
      fetchFn,
    );
    await expect(auth.getAccessToken()).rejects.toMatchObject({
      reason: 'TIMEOUT',
    });
  });

  it('invalidate() tvingar fram en ny token-hämtning', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'tok-1', expires_in: 3600 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'tok-2', expires_in: 3600 }),
      );
    const auth = new BolagsverketAuthService(CONFIG, fetchFn);

    await auth.getAccessToken();
    auth.invalidate();
    const token2 = await auth.getAccessToken();

    expect(token2).toBe('tok-2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('skickar client_id/client_secret/scope som form-encoded body, aldrig i URL:en', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ access_token: 'tok', expires_in: 3600 }),
      );
    const auth = new BolagsverketAuthService(CONFIG, fetchFn);
    await auth.getAccessToken();

    const [calledUrl, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(CONFIG.tokenUrl);
    expect(calledUrl).not.toContain(CONFIG.clientSecret);
    expect(init.body as string).toContain('client_secret=hemlig-secret-xyz');
  });
});
