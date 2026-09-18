import { BraveSearchProvider } from './brave-search.provider';
import { SearchProviderError } from '../search-provider.interface';
import { SearchProviderConfig } from '../config/search-provider-config';

const CONFIG: SearchProviderConfig = {
  providerName: 'brave',
  apiKey: 'test-secret-key-should-never-leak',
  timeoutMs: 1000,
  maxResultsPerQuery: 10,
};

const BASE_QUERY = {
  query: '"Brf Exempelgatan"',
  intent: 'OFFICIAL_WEBSITE' as const,
  maxResults: 10,
};

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
}

describe('BraveSearchProvider (BRF-024E)', () => {
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('isConfigured() är alltid true (instansieras endast med giltig config)', () => {
    expect(new BraveSearchProvider(CONFIG).isConfigured()).toBe(true);
  });

  it('skickar API-nyckeln ENDAST som header, aldrig i URL:en', async () => {
    fetchSpy.mockImplementation((url) => {
      expect((url as URL).toString()).not.toContain(CONFIG.apiKey);
      return jsonResponse({ web: { results: [] } });
    });
    await new BraveSearchProvider(CONFIG).search(BASE_QUERY);
    const [, options] = fetchSpy.mock.calls[0];
    const headers = (options as RequestInit).headers as Record<string, string>;
    expect(headers['X-Subscription-Token']).toBe(CONFIG.apiKey);
  });

  it('mappar Brave web.results till SearchResultItem (title/url/snippet/rank)', async () => {
    fetchSpy.mockImplementation(() =>
      jsonResponse({
        web: {
          results: [
            {
              title: 'Brf Exempelgatan',
              url: 'https://example.invalid/',
              description: 'En förening.',
            },
            {
              title: 'Sida 2',
              url: 'https://example.invalid/2',
              description: 'Andra sidan.',
            },
          ],
        },
      }),
    );
    const response = await new BraveSearchProvider(CONFIG).search(BASE_QUERY);
    expect(response.provider).toBe('brave');
    expect(response.results).toEqual([
      {
        title: 'Brf Exempelgatan',
        url: 'https://example.invalid/',
        snippet: 'En förening.',
        rank: 1,
      },
      {
        title: 'Sida 2',
        url: 'https://example.invalid/2',
        snippet: 'Andra sidan.',
        rank: 2,
      },
    ]);
  });

  it('tom träfflista tolkas som 0 resultat - INTE ett fel', async () => {
    fetchSpy.mockImplementation(() => jsonResponse({ web: { results: [] } }));
    const response = await new BraveSearchProvider(CONFIG).search(BASE_QUERY);
    expect(response.results).toEqual([]);
  });

  it('malformat svar (saknar web.results helt) tolkas som 0 resultat, kastar inte', async () => {
    fetchSpy.mockImplementation(() => jsonResponse({ unexpected: 'shape' }));
    const response = await new BraveSearchProvider(CONFIG).search(BASE_QUERY);
    expect(response.results).toEqual([]);
  });

  it('hoppar tyst över ett enskilt resultat med ogiltig/saknad URL istället för att krascha', async () => {
    fetchSpy.mockImplementation(() =>
      jsonResponse({
        web: {
          results: [
            { title: 'Trasig post', url: 'inte-en-giltig-url' },
            {
              title: 'Giltig post',
              url: 'https://example.invalid/ok',
              description: 'ok',
            },
          ],
        },
      }),
    );
    const response = await new BraveSearchProvider(CONFIG).search(BASE_QUERY);
    expect(response.results).toHaveLength(1);
    expect(response.results[0].url).toBe('https://example.invalid/ok');
  });

  it('ogiltig JSON i svaret ger PROVIDER_ERROR', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(new Response('inte json', { status: 200 })),
    );
    await expect(
      new BraveSearchProvider(CONFIG).search(BASE_QUERY),
    ).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
  });

  async function expectRejection(
    query = BASE_QUERY,
  ): Promise<SearchProviderError> {
    try {
      await new BraveSearchProvider(CONFIG).search(query);
    } catch (err) {
      return err as SearchProviderError;
    }
    throw new Error(
      'Förväntade att search() skulle avvisas, men den lyckades.',
    );
  }

  it('HTTP 429 ger PROVIDER_RATE_LIMITED med retryAfterMs från Retry-After-headern', async () => {
    fetchSpy.mockImplementation(() =>
      jsonResponse({}, 429, { 'retry-after': '2' }),
    );
    const err = await expectRejection();
    expect(err).toBeInstanceOf(SearchProviderError);
    expect(err.code).toBe('PROVIDER_RATE_LIMITED');
    expect(err.retryAfterMs).toBe(2000);
  });

  it('HTTP 401/403 ger PROVIDER_ERROR - felmeddelandet innehåller ALDRIG API-nyckeln', async () => {
    fetchSpy.mockImplementation(() => jsonResponse({}, 401));
    const err = await expectRejection();
    expect(err.code).toBe('PROVIDER_ERROR');
    expect(err.message).not.toContain(CONFIG.apiKey);
  });

  it('BRF-064: HTTP 402 ger den DEDIKERADE koden PROVIDER_PAYMENT_REQUIRED, inte den generiska PROVIDER_ERROR - så en BraveCircuitBreaker kan räkna just denna kod specifikt', async () => {
    fetchSpy.mockImplementation(() => jsonResponse({}, 402));
    const err = await expectRejection();
    expect(err.code).toBe('PROVIDER_PAYMENT_REQUIRED');
    expect(err.message).toContain('402');
  });

  it('övriga HTTP-fel (5xx) ger PROVIDER_ERROR', async () => {
    fetchSpy.mockImplementation(() => jsonResponse({}, 503));
    await expect(
      new BraveSearchProvider(CONFIG).search(BASE_QUERY),
    ).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
  });

  it('timeout (AbortError) ger PROVIDER_TIMEOUT - felmeddelandet innehåller ALDRIG API-nyckeln', async () => {
    fetchSpy.mockImplementation(() => {
      const abortError = new Error('The operation was aborted.');
      abortError.name = 'AbortError';
      return Promise.reject(abortError);
    });
    const err = await expectRejection();
    expect(err.code).toBe('PROVIDER_TIMEOUT');
    expect(err.message).not.toContain(CONFIG.apiKey);
  });

  it('ett generellt nätverksfel ger PROVIDER_ERROR - felmeddelandet innehåller ALDRIG API-nyckeln eller det råa felet', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.reject(
        new Error(`connect ECONNREFUSED - key was ${CONFIG.apiKey}`),
      ),
    );
    const err = await expectRejection();
    expect(err.code).toBe('PROVIDER_ERROR');
    expect(err.message).not.toContain(CONFIG.apiKey);
  });

  it('ett orimligt stort svar avvisas istället för att parsas', async () => {
    const huge = 'x'.repeat(3 * 1024 * 1024);
    fetchSpy.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ web: { results: [] }, padding: huge }), {
          status: 200,
        }),
      ),
    );
    await expect(
      new BraveSearchProvider(CONFIG).search(BASE_QUERY),
    ).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
    });
  });

  it('respekterar count-taket (max 20) oavsett hur högt maxResults sätts', async () => {
    fetchSpy.mockImplementation((url) => {
      const parsed = new URL((url as URL).toString());
      expect(parsed.searchParams.get('count')).toBe('20');
      return jsonResponse({ web: { results: [] } });
    });
    await new BraveSearchProvider(CONFIG).search({
      ...BASE_QUERY,
      maxResults: 999,
    });
  });

  it('använder svensk targeting (country=SE/search_lang=sv) som default', async () => {
    fetchSpy.mockImplementation((url) => {
      const parsed = new URL((url as URL).toString());
      expect(parsed.searchParams.get('country')).toBe('SE');
      expect(parsed.searchParams.get('search_lang')).toBe('sv');
      return jsonResponse({ web: { results: [] } });
    });
    await new BraveSearchProvider(CONFIG).search(BASE_QUERY);
  });
});
