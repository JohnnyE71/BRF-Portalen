import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {
  ScbBusinessRegistryClient,
  ScbHttpRequester,
  ScbHttpResponse,
} from './scb-business-registry-client';
import { ScbBusinessRegistryError } from './scb-business-registry.errors';
import type { ScbBusinessRegistryConfig } from './config/scb-business-registry-config';
import type { Clock } from '../bolagsverket/http/rate-limiter';

/**
 * BRF-023A DEL 12: helt mockade tester - `ScbHttpRequester` injiceras så
 * INGET test någonsin rör riktig mTLS, ett riktigt certifikat eller
 * internetåtkomst. Ett par tester (CERT_READ_ERROR) pekar avsiktligt på en
 * SAKNAD/PÅHITTAD certifikatsökväg för att bevisa att den koden fungerar -
 * aldrig en riktig fil.
 */

const BASE_CONFIG: ScbBusinessRegistryConfig = {
  certPath: '/detta/finns/inte.pfx',
  certPassword: 'test-losenord-anvands-aldrig-mot-riktig-scb',
  baseUrl: 'https://scb-test.invalid/api',
  timeoutMs: 5000,
  maxRequestsPerMinute: 600, // hög gräns i tester - undviker onödig väntan, se separat rate-limit-test nedan för själva mekanismen
};

class FakeClock implements Clock {
  public nowMs = 0;
  public sleptMs: number[] = [];
  now(): number {
    return this.nowMs;
  }
  sleep(ms: number): Promise<void> {
    this.sleptMs.push(ms);
    this.nowMs += ms;
    return Promise.resolve();
  }
}

function fakeRequester(response: ScbHttpResponse | (() => ScbHttpResponse)): {
  fn: ScbHttpRequester;
  calls: { method: string; path: string; body?: string }[];
} {
  const calls: { method: string; path: string; body?: string }[] = [];
  const fn: ScbHttpRequester = (method, requestPath, body) => {
    calls.push({ method, path: requestPath, body });
    return Promise.resolve(
      typeof response === 'function' ? response() : response,
    );
  };
  return { fn, calls };
}

describe('ScbBusinessRegistryClient (BRF-023A, mockad transport)', () => {
  it('GET-anrop returnerar JSON-parsat svar', async () => {
    const { fn, calls } = fakeRequester({
      statusCode: 200,
      body: JSON.stringify({ Kategorier: ['JuridiskForm', 'Kommun'] }),
    });
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);

    const result = await client.getPurchasedCategories();

    expect(result).toEqual({ Kategorier: ['JuridiskForm', 'Kommun'] });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].path).toBe('/api/je/koptakategorier');
    expect(calls[0].body).toBeUndefined();
  });

  it('POST-anrop skickar JSON-serialiserad body och returnerar JSON-parsat svar', async () => {
    const { fn, calls } = fakeRequester({
      statusCode: 200,
      body: JSON.stringify({ Antal: 42 }),
    });
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);

    const result = await client.countCompanies({ JuridiskForm: '53' });

    expect(result).toEqual({ Antal: 42 });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].path).toBe('/api/je/raknaforetag');
    expect(calls[0].body).toBe(JSON.stringify({ JuridiskForm: '53' }));
  });

  it('getCodeTable() och fetchCompanies() routar till rätt endpoints', async () => {
    const { fn, calls } = fakeRequester({ statusCode: 200, body: '{}' });
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);

    await client.getCodeTable({ Kategori: 'JuridiskForm' });
    await client.fetchCompanies({ JuridiskForm: '53' });
    await client.getCategoriesWithCodeTables();
    await client.getVariables();

    expect(calls.map((c) => c.path)).toEqual([
      '/api/je/kodtabell',
      '/api/je/hamtaforetag',
      '/api/je/kategoriermedkodtabeller',
      '/api/je/variabler',
    ]);
  });

  it('ett tomt svarsbody blir null (inte ett JSON-parsningsfel)', async () => {
    const { fn } = fakeRequester({ statusCode: 200, body: '' });
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);
    const result = await client.getPurchasedVariables();
    expect(result).toBeNull();
  });

  it('ett ogiltigt JSON-svar ger UNEXPECTED_RESPONSE', async () => {
    const { fn } = fakeRequester({ statusCode: 200, body: 'inte json' });
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);
    await expect(client.getPurchasedVariables()).rejects.toMatchObject({
      reason: 'UNEXPECTED_RESPONSE',
    });
  });

  it.each([
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [400, 'INVALID_REQUEST'],
    [429, 'RATE_LIMITED'],
    [500, 'SERVER_ERROR'],
    [503, 'SERVER_ERROR'],
  ])('HTTP %i ger reason=%s', async (status, reason) => {
    const { fn } = fakeRequester({ statusCode: status, body: '{}' });
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);
    await expect(client.getPurchasedCategories()).rejects.toMatchObject({
      reason,
      httpStatus: status,
    });
  });

  it('ett rått transportfel (t.ex. timeout) från requester propageras som ScbBusinessRegistryError', async () => {
    const fn: ScbHttpRequester = () =>
      Promise.reject(
        new ScbBusinessRegistryError(
          'TIMEOUT',
          'Tidsgränsen (5000 ms) överskreds mot SCB Företagsregister.',
        ),
      );
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);
    await expect(client.getPurchasedCategories()).rejects.toMatchObject({
      reason: 'TIMEOUT',
    });
  });

  it('ett okänt/generiskt fel från requester blir NETWORK_ERROR', async () => {
    const fn: ScbHttpRequester = () =>
      Promise.reject(new Error('ECONNRESET testfel'));
    const client = new ScbBusinessRegistryClient(BASE_CONFIG, fn);
    await expect(client.getPurchasedCategories()).rejects.toMatchObject({
      reason: 'NETWORK_ERROR',
    });
  });

  it('DEL 12: hemligheter (certifikatlösenord, certifikatsökväg) läcker ALDRIG i något felmeddelande', async () => {
    const secretPassword = 'valdigt-hemligt-losenord-abc123';
    const secretPath = '/secrets/scb/Certifikat_A99999.pfx';
    const config: ScbBusinessRegistryConfig = {
      ...BASE_CONFIG,
      certPassword: secretPassword,
      certPath: secretPath,
    };
    const { fn } = fakeRequester({ statusCode: 500, body: 'internal error' });
    const client = new ScbBusinessRegistryClient(config, fn);

    let caught: unknown;
    try {
      await client.getPurchasedCategories();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ScbBusinessRegistryError);
    const message = (caught as ScbBusinessRegistryError).message;
    expect(message).not.toContain(secretPassword);
    expect(message).not.toContain(secretPath);
  });

  it('rate limiter anropas mellan varje anrop (waitForSlot styr min-intervallet)', async () => {
    const clock = new FakeClock();
    const lowRateConfig: ScbBusinessRegistryConfig = {
      ...BASE_CONFIG,
      maxRequestsPerMinute: 60, // 1 anrop/sekund => 1000ms minsta intervall
    };
    const { fn } = fakeRequester({ statusCode: 200, body: '{}' });
    const client = new ScbBusinessRegistryClient(lowRateConfig, fn, clock);

    await client.getPurchasedCategories();
    await client.getPurchasedCategories();
    await client.getPurchasedCategories();

    // Första anropet väntar inte (inget tidigare anrop), de två följande
    // ska ha tvingat fram en väntan på minimiintervallet (1000ms).
    expect(clock.sleptMs).toEqual([1000, 1000]);
  });

  // -----------------------------------------------------------------
  // CERT_READ_ERROR: pekar på en SAKNAD/påhittad fil - rör ALDRIG ett
  // riktigt certifikat. Verifierar att standardtransporten (utan injicerad
  // requester) hanterar en trasig certifikatsökväg korrekt.
  // -----------------------------------------------------------------

  it('CERT_READ_ERROR: standardtransporten ger ett tydligt fel om certifikatfilen inte kan läsas (ingen requester injicerad)', async () => {
    const missingCertPath = path.join(
      os.tmpdir(),
      `brf-023a-test-saknas-${Date.now()}.pfx`,
    );
    expect(fs.existsSync(missingCertPath)).toBe(false);

    const config: ScbBusinessRegistryConfig = {
      ...BASE_CONFIG,
      certPath: missingCertPath,
    };
    // Medvetet INGEN requester injicerad - detta testar den RIKTIGA
    // `getAgent()`-koden, men mot en fil som garanterat inte finns, så
    // inget riktigt certifikat/lösenord någonsin används.
    const client = new ScbBusinessRegistryClient(config);

    await expect(client.getPurchasedCategories()).rejects.toMatchObject({
      reason: 'CERT_READ_ERROR',
    });
  });
});
