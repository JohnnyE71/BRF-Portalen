import { SafeFetchError } from '../document-discovery/safe-fetch/safe-http-client';

/**
 * BRF-017 §13-14: begränsad retry/backoff för rate-limitering, ALDRIG
 * oändlig. Omfattning: detta gäller anrop till HELA en BRF-items
 * discovery-körning (t.ex. DocumentDiscoveryService.runDiscovery), inte
 * enskilda HTTP-anrop inuti den - de tre befintliga tjänsterna fångar redan
 * enskilda providers/kandidaters fel internt och fortsätter (se
 * DocumentDiscoveryService.runDiscovery), så ett fel som når HIT är
 * antingen ett oväntat/allvarligare fel eller en 429 som läckt igenom en
 * kedja av interna fetch-anrop.
 */
const MAX_ATTEMPTS = 3;
const DEFAULT_BACKOFF_MS = 3000;
const MAX_RETRY_DELAY_MS = 30_000;

export interface RetryDecision {
  retry: boolean;
  delayMs: number;
}

function isRateLimitError(error: unknown): error is SafeFetchError {
  return (
    error instanceof SafeFetchError &&
    error.reason === 'HTTP_ERROR' &&
    /HTTP 429\b/.test(error.message)
  );
}

/**
 * `attempt` är numret på försöket som NYSS misslyckades (1 = det första).
 * Ger ALDRIG `retry: true` för något annat än en identifierad 429 - andra
 * fel (DNS, timeout, 403, ...) ska hanteras av felisolering
 * (item markeras FAILED/SKIPPED), inte av denna retry-policy.
 */
export function decideRetry(attempt: number, error: unknown): RetryDecision {
  if (!isRateLimitError(error)) return { retry: false, delayMs: 0 };
  if (attempt >= MAX_ATTEMPTS) return { retry: false, delayMs: 0 };

  const delayMs = Math.min(
    error.retryAfterMs ?? DEFAULT_BACKOFF_MS * attempt,
    MAX_RETRY_DELAY_MS,
  );
  return { retry: true, delayMs };
}

/**
 * Kör `fn` med `decideRetry`s policy. `fn` MÅSTE vara säker att köra om
 * (samma idempotensregler som gäller den underliggande discovery-metoden -
 * se BulkDiscoveryOrchestrator).
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      const decision = decideRetry(attempt, err);
      if (!decision.retry) throw err;
      await sleep(decision.delayMs);
    }
  }
}
