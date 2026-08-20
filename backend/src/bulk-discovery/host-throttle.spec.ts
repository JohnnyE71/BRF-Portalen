import { HostThrottle, relevantHostnames } from './host-throttle';

describe('relevantHostnames', () => {
  it('extraherar hostnamnet ur en giltig webbplats-URL', () => {
    expect(
      relevantHostnames({
        website: 'https://www.example.se/start',
        existingCandidateDomains: [],
      }),
    ).toEqual(['www.example.se']);
  });

  it('lägger till domäner från befintliga externa kandidater', () => {
    expect(
      relevantHostnames({
        website: 'https://www.example.se',
        existingCandidateDomains: ['allabrf.se'],
      }),
    ).toEqual(['www.example.se', 'allabrf.se']);
  });

  it('dedupar identiska hostnamn (case-insensitive)', () => {
    expect(
      relevantHostnames({
        website: 'https://Allabrf.se/brf-exempel',
        existingCandidateDomains: ['allabrf.se'],
      }),
    ).toEqual(['allabrf.se']);
  });

  it('hanterar null-webbplats utan att kasta', () => {
    expect(
      relevantHostnames({ website: null, existingCandidateDomains: [] }),
    ).toEqual([]);
  });

  it('hanterar en ogiltig webbplats-URL utan att kasta', () => {
    expect(
      relevantHostnames({
        website: 'inte-en-url',
        existingCandidateDomains: [],
      }),
    ).toEqual([]);
  });
});

describe('HostThrottle', () => {
  it('tillåter omedelbar bearbetning av olika hostnamn parallellt', async () => {
    const throttle = new HostThrottle(1000);
    const start = Date.now();
    await Promise.all([
      throttle.acquireAll(['a.se']),
      throttle.acquireAll(['b.se']),
    ]);
    expect(Date.now() - start).toBeLessThan(200);
  });

  it('en andra acquireAll för SAMMA host väntar tills den första släppt', async () => {
    const throttle = new HostThrottle(0);
    const order: string[] = [];

    const release1 = await throttle.acquireAll(['a.se']);
    order.push('first-acquired');

    const secondAcquire = throttle.acquireAll(['a.se']).then((release2) => {
      order.push('second-acquired');
      release2();
    });

    // Ge event loopen en chans - den andra ska INTE ha fått access ännu.
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['first-acquired']);

    release1();
    await secondAcquire;
    expect(order).toEqual(['first-acquired', 'second-acquired']);
  });

  it('respekterar minsta mellanrum (minSpacingMs) mellan två innehavare av samma host', async () => {
    const throttle = new HostThrottle(150);
    const release1 = await throttle.acquireAll(['a.se']);
    const releasedAt = Date.now();
    release1();

    const release2 = await throttle.acquireAll(['a.se']);
    const secondAcquiredAt = Date.now();
    release2();

    expect(secondAcquiredAt - releasedAt).toBeGreaterThanOrEqual(140);
  });

  it('acquireAll med flera hostnamn reserverar samtliga - en delad host blockerar', async () => {
    const throttle = new HostThrottle(0);
    const order: string[] = [];

    const release1 = await throttle.acquireAll(['a.se', 'shared.se']);
    order.push('first');

    const second = throttle.acquireAll(['b.se', 'shared.se']).then((r) => {
      order.push('second');
      r();
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['first']);

    release1();
    await second;
    expect(order).toEqual(['first', 'second']);
  });

  it('release() är säker att anropa flera gånger (no-op andra gången)', async () => {
    const throttle = new HostThrottle(0);
    const release = await throttle.acquireAll(['a.se']);
    expect(() => {
      release();
      release();
    }).not.toThrow();
  });
});
