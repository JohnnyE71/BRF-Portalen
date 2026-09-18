import { LantmaterietApiError } from '../lantmateriet/http/lantmateriet-api.errors';
import { normalizePhysicalAddress } from './address-shape';
import {
  BelagenhetsadressLantmaterietLookup,
  NoopLantmaterietAddressLookup,
} from './lantmateriet-address-lookup';

const address = normalizePhysicalAddress({
  careOf: null,
  street: 'Växthusgatan 20 B',
  postalCode: '43160',
  postalCity: 'Mölndal',
})!;
const SECRET = 'super-secret-consumer-secret-XYZ';
const KEY = 'consumer-key-ABC';

function lookupWith(
  searchFritext: (o: {
    adress: string;
    maxHits?: number;
  }) => Promise<{ data: unknown; trace: unknown }>,
) {
  return new BelagenhetsadressLantmaterietLookup(
    { searchFritext: searchFritext as never },
    [KEY, SECRET],
  );
}

describe('BRF-117A Lantmäteriet-port (inga riktiga anrop)', () => {
  it('Noop gör inget anrop och rapporterar NOT_ENABLED', async () => {
    const r = await new NoopLantmaterietAddressLookup().lookup(address);
    expect(r.kind).toBe('NOT_ENABLED');
  });
  it('skickar exakt en fritextfråga byggd på gata + husnummer + ort', async () => {
    const calls: { adress: string; maxHits?: number }[] = [];
    const l = lookupWith((o) => {
      calls.push(o);
      return Promise.resolve({
        data: [{ objektidentitet: 'id-1', adress: 'Växthusgatan 20B' }],
        trace: {},
      });
    });
    const r = await l.lookup(address);
    expect(calls).toEqual([{ adress: 'Växthusgatan 20B Mölndal', maxHits: 5 }]);
    expect(r).toEqual({
      kind: 'MATCHES',
      requests: 1,
      references: [
        {
          objektidentitet: 'id-1',
          adress: 'Växthusgatan 20B',
          adressComponents: null,
        },
      ],
    });
  });
  it('tom lista ⇒ NO_MATCH', async () => {
    expect(
      await lookupWith(() => Promise.resolve({ data: [], trace: {} })).lookup(
        address,
      ),
    ).toEqual({ kind: 'NO_MATCH', requests: 1 });
  });
  it.each([
    ['AUTH_FAILED', 401],
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
  ] as const)(
    'API %s (HTTP %i) ⇒ UNAVAILABLE med status, aldrig ett kast',
    async (reason, status) => {
      const l = lookupWith(() =>
        Promise.reject(
          new LantmaterietApiError(
            reason,
            `Lantmäteriet svarade HTTP ${status}`,
            status,
          ),
        ),
      );
      const r = await l.lookup(address);
      expect(r).toMatchObject({
        kind: 'UNAVAILABLE',
        reason,
        httpStatus: status,
        requests: 1,
      });
    },
  );
  it('timeout ⇒ UNAVAILABLE/TIMEOUT', async () => {
    const l = lookupWith(() =>
      Promise.reject(
        new LantmaterietApiError('TIMEOUT', 'Tidsgränsen överskreds'),
      ),
    );
    expect(await l.lookup(address)).toMatchObject({
      kind: 'UNAVAILABLE',
      reason: 'TIMEOUT',
      httpStatus: null,
    });
  });
  it('felformat svar (objekt i stället för lista, eller referens utan id) ⇒ MALFORMED_RESPONSE', async () => {
    expect(
      await lookupWith(() =>
        Promise.resolve({
          data: { oväntat: true },
          trace: {},
        }),
      ).lookup(address),
    ).toMatchObject({ kind: 'UNAVAILABLE', reason: 'MALFORMED_RESPONSE' });
    expect(
      await lookupWith(() =>
        Promise.resolve({
          data: [{ adress: 'utan id' }],
          trace: {},
        }),
      ).lookup(address),
    ).toMatchObject({ kind: 'UNAVAILABLE', reason: 'MALFORMED_RESPONSE' });
  });
  it('läcker aldrig consumer key/secret - även när felmeddelandet ekar tillbaka dem', async () => {
    const l = lookupWith(() =>
      Promise.reject(
        new LantmaterietApiError(
          'FORBIDDEN',
          `denied for ${KEY} with ${SECRET}`,
          403,
        ),
      ),
    );
    const r = await l.lookup(address);
    const text = JSON.stringify(r);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(KEY);
    const l2 = lookupWith(() =>
      Promise.reject(new Error(`socket hang up (${SECRET})`)),
    );
    expect(JSON.stringify(await l2.lookup(address))).not.toContain(SECRET);
  });
});
