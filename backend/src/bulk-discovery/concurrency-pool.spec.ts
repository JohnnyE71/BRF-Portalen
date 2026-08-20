import { runWithConcurrency } from './concurrency-pool';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('runWithConcurrency', () => {
  it('kör alla objekt exakt en gång', async () => {
    const seen: number[] = [];
    await runWithConcurrency([1, 2, 3, 4, 5], 2, (item) => {
      seen.push(item);
      return Promise.resolve();
    });
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('kör aldrig fler än `concurrency` samtidigt', async () => {
    let active = 0;
    let maxActive = 0;
    const gates = Array.from({ length: 6 }, () => deferred<void>());

    const run = runWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await gates[item].promise;
      active -= 1;
    });

    // Släpp objekten en i taget - om poolen respekterar gränsen ska aldrig
    // fler än 2 vara "active" oavsett i vilken ordning vi släpper.
    for (const gate of gates) {
      await Promise.resolve(); // låt mikrotasks hinna starta nästa arbetare
      gate.resolve();
    }
    await run;

    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('en tom lista är en no-op', async () => {
    let called = false;
    await runWithConcurrency([], 3, () => {
      called = true;
      return Promise.resolve();
    });
    expect(called).toBe(false);
  });

  it('concurrency större än listlängden begränsas till listlängden (ingen krasch)', async () => {
    const seen: number[] = [];
    await runWithConcurrency([1, 2], 10, (item) => {
      seen.push(item);
      return Promise.resolve();
    });
    expect(seen.sort()).toEqual([1, 2]);
  });

  it('ett kastat fel i en arbetare propagerar men stoppar inte redan startade arbetare i förtid', async () => {
    const completed: number[] = [];
    await expect(
      runWithConcurrency([1, 2, 3], 3, (item) => {
        if (item === 2) throw new Error('boom');
        completed.push(item);
        return Promise.resolve();
      }),
    ).rejects.toThrow('boom');
    // De andra två (som inte kastar) hann köras eftersom alla tre startade
    // samtidigt (concurrency=3, tre objekt).
    expect(completed.sort()).toEqual([1, 3]);
  });
});
