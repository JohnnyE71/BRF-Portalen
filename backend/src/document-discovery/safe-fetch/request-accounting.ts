import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * BRF-112 - exakt räkning av FAKTISKT sända HTTP-requests.
 *
 * Bakgrund: BRF-109/110 etablerade att en budget måste räknas ned av
 * verkligt utförda anrop, inte av reservationer eller antaganden. Men
 * webbplatscrawlen (`BrfWebsiteProvider`) gör ett okänt antal anrop per
 * körning (robots.txt, startsida, uppföljda sidor, PDF-inspektioner), och
 * ingenting räknade dem - Deep Check bokförde hela crawlen som "1".
 *
 * Lösningen är en AsyncLocalStorage-scope runt orkestreringen: allt som
 * `SafeHttpClient.fetch()` sänder inom scopet räknas, oavsett hur många lager
 * av providers/inspektörer som ligger emellan. Inga signaturer behöver ändras
 * och parallella körningar stör inte varandra.
 *
 * Semantik:
 *   attempted  - en socket-förfrågan påbörjades (räknas som externt request,
 *                även om den sedan får timeout/nätverksfel)
 *   completed  - svar (statusrad) togs emot
 *   redirects  - antal hopp som följdes (varje hopp är ett eget attempted)
 *   Cache-träffar, dedup och avvisning före hämtning passerar aldrig hit
 *   och kostar därför per konstruktion 0.
 */
export interface RequestAccounting {
  attempted: number;
  completed: number;
  redirects: number;
  /** Värdnamn -> antal attempted, för rapportering per domän. */
  byHost: Record<string, number>;
}

const storage = new AsyncLocalStorage<RequestAccounting>();

export function newRequestAccounting(): RequestAccounting {
  return { attempted: 0, completed: 0, redirects: 0, byHost: {} };
}

/** Det aktiva räkneverket, eller null utanför ett scope. */
export function currentRequestAccounting(): RequestAccounting | null {
  return storage.getStore() ?? null;
}

/**
 * Kör `fn` i ett räknescope och returnerar både resultat och räkning.
 * Nästlade scopes räknar var för sig (det innersta gäller).
 */
export async function runWithRequestAccounting<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; accounting: RequestAccounting }> {
  const accounting = newRequestAccounting();
  const result = await storage.run(accounting, fn);
  return { result, accounting };
}

/**
 * Som `runWithRequestAccounting`, men i ett räkneverk anroparen själv äger -
 * så att räkningen finns kvar även om `fn` kastar (timeout, nätverksfel).
 */
export async function runInRequestAccounting<T>(
  accounting: RequestAccounting,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(accounting, fn);
}

/** Anropas av SafeHttpClient omedelbart innan en förfrågan sänds. */
export function noteRequestAttempted(hostname: string): void {
  const acc = storage.getStore();
  if (!acc) return;
  acc.attempted += 1;
  acc.byHost[hostname] = (acc.byHost[hostname] ?? 0) + 1;
}

export function noteRequestCompleted(): void {
  const acc = storage.getStore();
  if (acc) acc.completed += 1;
}

export function noteRedirectFollowed(): void {
  const acc = storage.getStore();
  if (acc) acc.redirects += 1;
}

/** Skillnaden mellan två ögonblicksbilder - för att dela upp en körning i faser. */
export function diffAccounting(
  before: RequestAccounting,
  after: RequestAccounting,
): Omit<RequestAccounting, 'byHost'> {
  return {
    attempted: after.attempted - before.attempted,
    completed: after.completed - before.completed,
    redirects: after.redirects - before.redirects,
  };
}

export function snapshotAccounting(
  acc: RequestAccounting | null,
): RequestAccounting {
  return acc ? { ...acc, byHost: { ...acc.byHost } } : newRequestAccounting();
}
