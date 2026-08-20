import { SafeFetchError } from '../document-discovery/safe-fetch/safe-http-client';
import { decideRetry, withRetry } from './retry-policy';

function http429(retryAfterMs?: number): SafeFetchError {
  return new SafeFetchError(
    'HTTP_ERROR',
    'HTTP 429 för https://example.se/sida',
    retryAfterMs,
  );
}

describe('decideRetry', () => {
  it('rekommenderar retry för en 429 med Retry-After', () => {
    expect(decideRetry(1, http429(5000))).toEqual({
      retry: true,
      delayMs: 5000,
    });
  });

  it('rekommenderar retry för en 429 UTAN Retry-After, med ett konservativt default', () => {
    const decision = decideRetry(1, http429(undefined));
    expect(decision.retry).toBe(true);
    expect(decision.delayMs).toBeGreaterThan(0);
  });

  it('ger ALDRIG retry för andra HTTP-fel (t.ex. 403/500)', () => {
    const err = new SafeFetchError('HTTP_ERROR', 'HTTP 403 för https://x.se');
    expect(decideRetry(1, err)).toEqual({ retry: false, delayMs: 0 });
  });

  it('ger ALDRIG retry för DNS-fel/timeout/andra SafeFetchError-orsaker', () => {
    expect(
      decideRetry(1, new SafeFetchError('DNS_RESOLUTION_FAILED', 'DNS')),
    ).toEqual({ retry: false, delayMs: 0 });
    expect(decideRetry(1, new SafeFetchError('TIMEOUT', 'timeout'))).toEqual({
      retry: false,
      delayMs: 0,
    });
  });

  it('ger ALDRIG retry för icke-SafeFetchError-fel', () => {
    expect(decideRetry(1, new Error('något annat'))).toEqual({
      retry: false,
      delayMs: 0,
    });
  });

  it('slutar rekommendera retry efter max antal försök (ingen oändlig retry)', () => {
    expect(decideRetry(3, http429(1000)).retry).toBe(false);
    expect(decideRetry(10, http429(1000)).retry).toBe(false);
  });

  it('begränsar delayMs till ett tak även om Retry-After bad om längre', () => {
    const decision = decideRetry(1, http429(120_000));
    expect(decision.delayMs).toBeLessThanOrEqual(30_000);
  });
});

describe('withRetry', () => {
  it('försöker igen efter en 429 och lyckas på andra försöket', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const result = await withRetry(
      () => {
        calls += 1;
        if (calls === 1) throw http429(10);
        return Promise.resolve('ok');
      },
      (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    );

    expect(result).toBe('ok');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([10]);
  });

  it('kastar vidare ett icke-retrybart fel direkt, utan att vänta', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    await expect(
      withRetry(
        () => {
          calls += 1;
          throw new Error('permanent fel');
        },
        (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      ),
    ).rejects.toThrow('permanent fel');
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('ger till slut upp och kastar det sista felet efter max antal 429-försök', async () => {
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls += 1;
          throw http429(1);
        },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow('HTTP 429');
    expect(calls).toBe(3);
  });
});
