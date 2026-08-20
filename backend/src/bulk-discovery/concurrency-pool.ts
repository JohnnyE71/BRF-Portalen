/**
 * Kör `worker` för varje objekt i `items`, som mest `concurrency` samtidigt
 * (BRF-017 §11 - "kontrollerad concurrency", inget nytt npm-beroende).
 *
 * Ett klassiskt "N arbetare drar från ett delat index"-mönster: varje
 * arbetare tar nästa lediga index tills listan är slut. Enklare och mer
 * förutsägbart än ett generellt kö-baserat API, och tillräckligt eftersom
 * anroparen alltid har HELA listan av objekt i förväg (en bulk-run vet redan
 * vilka BRF:er som ingår).
 *
 * `worker` FÅR kasta - ett enskilt objekts fel stoppar aldrig de andra
 * arbetarna (felisolering, §14). Anroparen ansvarar för att fånga/logga fel
 * INUTI `worker` om den vill fortsätta trots dem; annars avbryts HELA
 * `runWithConcurrency`-anropet vid första kastade felet (matchar normal
 * `Promise.all`-semantik, men bara för hela poolen - redan pågående
 * arbetare får slutföra sitt EGET varv innan avbrottet propagerar).
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const effectiveConcurrency = Math.max(1, Math.min(concurrency, items.length));

  let nextIndex = 0;
  async function runOneWorker(): Promise<void> {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  }

  const workers = Array.from({ length: effectiveConcurrency }, () =>
    runOneWorker(),
  );
  await Promise.all(workers);
}
