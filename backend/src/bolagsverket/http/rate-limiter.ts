/**
 * Enkel, testbar hastighetsbegränsare (BRF-004D krav #6: framtida
 * batchkörningar mot 199+ BRF:er ska inte oavsiktligt överskrida
 * Bolagsverkets gräns, och vi undviker aggressiv parallellisering).
 *
 * Implementerad som ett fast minimiintervall mellan anrop (härlett från
 * `maxRequestsPerMinute`) snarare än en token-bucket - enklare att resonera
 * om och tillräckligt för en sekventiell klient som aldrig kör flera
 * Bolagsverket-anrop parallellt (se BolagsverketHttpClient, som ALDRIG
 * initierar överlappande anrop).
 *
 * Klockan injiceras (`clock`) så testerna kan styra tiden deterministiskt
 * utan riktiga `setTimeout`-väntetider.
 */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export class RateLimiter {
  private readonly minIntervalMs: number;
  private lastCallAtMs: number | null = null;

  constructor(
    maxRequestsPerMinute: number,
    private readonly clock: Clock = realClock,
  ) {
    this.minIntervalMs = Math.ceil(60_000 / Math.max(1, maxRequestsPerMinute));
  }

  /** Väntar (om nödvändigt) tills det är säkert att göra nästa anrop. */
  async waitForSlot(): Promise<void> {
    const now = this.clock.now();
    if (this.lastCallAtMs !== null) {
      const elapsed = now - this.lastCallAtMs;
      const remaining = this.minIntervalMs - elapsed;
      if (remaining > 0) {
        await this.clock.sleep(remaining);
      }
    }
    this.lastCallAtMs = this.clock.now();
  }
}
