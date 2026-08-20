import { Clock, RateLimiter } from './rate-limiter';

function fakeClock(): Clock & {
  advance: (ms: number) => void;
  sleeps: number[];
} {
  let now = 0;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: (ms: number) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    advance: (ms: number) => {
      now += ms;
    },
    sleeps,
  };
}

describe('RateLimiter', () => {
  it('väntar INTE inför det första anropet', async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(30, clock); // 2000ms mellanrum
    await limiter.waitForSlot();
    expect(clock.sleeps).toEqual([]);
  });

  it('väntar tillräckligt länge om nästa anrop kommer för tidigt', async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(30, clock); // 60000/30 = 2000ms
    await limiter.waitForSlot();
    clock.advance(500); // bara 500ms har gått
    await limiter.waitForSlot();
    expect(clock.sleeps).toEqual([1500]);
  });

  it('väntar INTE om tillräckligt lång tid redan gått', async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(30, clock);
    await limiter.waitForSlot();
    clock.advance(5000);
    await limiter.waitForSlot();
    expect(clock.sleeps).toEqual([]);
  });

  it('respekterar maxRequestsPerMinute=1 (60000ms mellanrum)', async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(1, clock);
    await limiter.waitForSlot();
    await limiter.waitForSlot();
    expect(clock.sleeps).toEqual([60_000]);
  });
});
