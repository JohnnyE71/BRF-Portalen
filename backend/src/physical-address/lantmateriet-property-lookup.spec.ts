import {
  LantmaterietPropertyChainLookup,
  NoopLantmaterietPropertyLookup,
} from './lantmateriet-property-lookup';
import { LantmaterietApiError } from '../lantmateriet/http/lantmateriet-api.errors';
import type { LantmaterietJsonResult } from '../lantmateriet/http/lantmateriet-http-client';
import type { BelagenhetsadressFullResponse } from '../lantmateriet/belagenhetsadress/belagenhetsadress.dto';
import type {
  ByggnadResponse,
  ByggnadsreferensResponse,
} from '../lantmateriet/byggnad/byggnad.dto';
import type { FastighetsindelningFeatureCollection } from '../lantmateriet/fastighetsindelning/fastighetsindelning.dto';

function trace(): LantmaterietJsonResult<unknown>['trace'] {
  return {
    method: 'GET',
    url: 'https://example.invalid',
    httpStatus: 200,
    contentType: 'application/json',
    responseBytes: 10,
  };
}

function fullAddress(
  overrides: Partial<
    BelagenhetsadressFullResponse['features'][number]['properties']
  > = {},
): BelagenhetsadressFullResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [319050, 6398050] },
        properties: {
          objektidentitet: 'addr-1',
          registerenhetsreferens: {
            objektidentitet: 'regenhet-1',
            beteckning: 'Dalen 26',
          },
          adressomrade: { kommundel: { kommun: { kommunnamn: 'Mölndal' } } },
          ...overrides,
        },
      },
    ],
  };
}

/**
 * BRF-120B: standardsvar för `getByRegisterenhet()` - EXAKT en, fullständig
 * adress ("addr-1", samma objektidentitet `fullAddress()` redan använder för
 * `getById()`) så att den redan befintliga sviten (byggd innan
 * `/registerenhet/{id}` implementerades) fortsätter ge `warnings: []` utan
 * ändring: adressen hittas som PRIMÄR utan att `buildAddressList()`s
 * fallback- eller "saknas helt"-varningar någonsin triggas.
 */
function registerenhetAddressCollection(
  addresses: Array<{
    objektidentitet: string;
    nummer: string;
    suffix?: string;
  }> = [{ objektidentitet: 'addr-1', nummer: '20', suffix: 'B' }],
): BelagenhetsadressFullResponse {
  return {
    type: 'FeatureCollection',
    features: addresses.map((a) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [319050, 6398050] },
      properties: {
        objektidentitet: a.objektidentitet,
        registerenhetsreferens: {
          objektidentitet: 'regenhet-1',
          beteckning: 'Dalen 26',
        },
        adressomrade: {
          faststalltNamn: 'Växthusgatan',
          kommundel: { kommun: { kommunnamn: 'Mölndal' } },
        },
        adressplatsattribut: {
          postnummer: 43160,
          postort: 'Mölndal',
          adressplatsbeteckning: {
            adressplatsnummer: a.nummer,
            bokstavstillagg: a.suffix,
          },
        },
      },
    })),
  };
}

const parcelCollection: FastighetsindelningFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [319000, 6398000],
            [319100, 6398000],
            [319100, 6398100],
            [319000, 6398000],
          ],
        ],
      },
      properties: {
        objektidentitet: 'regenhet-1',
      },
    },
  ],
};

function byggnadResponse(
  id: string,
  byggnadsattribut?: ByggnadResponse['features'][number]['properties']['byggnadsattribut'],
): ByggnadResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id,
        geometry: null,
        properties: {
          byggnadsdel: [
            {
              insamlingslage: 'Takkant',
              byggnadsyta: {
                yta: {
                  type: 'Polygon',
                  coordinates: [
                    [
                      [319010, 6398010],
                      [319020, 6398010],
                      [319020, 6398020],
                      [319010, 6398010],
                    ],
                  ],
                },
              },
            },
          ],
          ...(byggnadsattribut ? { byggnadsattribut } : {}),
        },
      },
    ],
  };
}

describe('NoopLantmaterietPropertyLookup', () => {
  it('ger NOT_ENABLED och gör inga anrop', async () => {
    const lookup = new NoopLantmaterietPropertyLookup();
    expect(lookup.enabled).toBe(false);
    await expect(lookup.resolveChain('any')).resolves.toEqual({
      kind: 'NOT_ENABLED',
    });
  });
});

describe('LantmaterietPropertyChainLookup', () => {
  it('kedjar Belägenhetsadress -> registerenhetsreferens -> Fastighetsindelning + Byggnad och returnerar RESOLVED', async () => {
    const belagenhetsadress = {
      getById: jest
        .fn()
        .mockResolvedValue({ data: fullAddress(), trace: trace() }),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = {
      findByRegisterenhet: jest.fn().mockResolvedValue({
        data: ['b-1'] as ByggnadsreferensResponse,
        trace: trace(),
      }),
      getById: jest
        .fn()
        .mockResolvedValue({ data: byggnadResponse('b-1'), trace: trace() }),
    };
    const fastighetsindelning = {
      getParcelByRegisterenhet: jest
        .fn()
        .mockResolvedValue({ data: parcelCollection, trace: trace() }),
    };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [],
    );

    const outcome = await lookup.resolveChain('addr-1');
    expect(belagenhetsadress.getById).toHaveBeenCalledWith('addr-1');
    expect(fastighetsindelning.getParcelByRegisterenhet).toHaveBeenCalledWith(
      'regenhet-1',
    );
    expect(byggnad.findByRegisterenhet).toHaveBeenCalledWith('regenhet-1');
    expect(byggnad.getById).toHaveBeenCalledWith('b-1');

    if (outcome.kind !== 'RESOLVED') throw new Error('förväntade RESOLVED');
    expect(outcome.chain.registerenhet).toEqual({
      objektidentitet: 'regenhet-1',
      designation: 'Dalen 26',
    });
    expect(outcome.chain.municipality).toBe('Mölndal');
    expect(outcome.chain.addressPoint).toEqual({
      easting: 319050,
      northing: 6398050,
    });
    expect(outcome.chain.properties).toHaveLength(1);
    expect(outcome.chain.properties[0]).toMatchObject({
      objektidentitet: 'regenhet-1',
      designation: 'Dalen 26',
      arealSqm: null,
    });
    expect(outcome.chain.buildings).toHaveLength(1);
    expect(outcome.chain.buildings[0].geometry).toEqual(
      byggnadResponse('b-1').features[0].properties.byggnadsdel![0].byggnadsyta!
        .yta,
    );
    expect(outcome.chain.warnings).toEqual([]);
    // BRF-130: byggnadsattribut saknades helt i svaret - normaliseras till
    // null ("okänt"), aldrig gissat till false/0.
    expect(outcome.chain.buildings[0].isMainBuilding).toBeNull();
    expect(outcome.chain.buildings[0].constructionYear).toBeNull();
  });

  it('BRF-130: extraherar Lantmäteriets EGET huvudbyggnad/nybyggnadsar-fält (byggnadsattribut) - gissar aldrig', async () => {
    const belagenhetsadress = {
      getById: jest
        .fn()
        .mockResolvedValue({ data: fullAddress(), trace: trace() }),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = {
      findByRegisterenhet: jest.fn().mockResolvedValue({
        data: ['b-1', 'b-2'] as ByggnadsreferensResponse,
        trace: trace(),
      }),
      getById: jest.fn().mockImplementation((id: string) => ({
        data:
          id === 'b-1'
            ? byggnadResponse('b-1', { huvudbyggnad: true, nybyggnadsar: 1929 })
            : byggnadResponse('b-2', { huvudbyggnad: false }),
        trace: trace(),
      })),
    };
    const fastighetsindelning = {
      getParcelByRegisterenhet: jest
        .fn()
        .mockResolvedValue({ data: parcelCollection, trace: trace() }),
    };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [],
    );

    const outcome = await lookup.resolveChain('addr-1');
    if (outcome.kind !== 'RESOLVED') throw new Error('förväntade RESOLVED');
    expect(outcome.chain.buildings).toHaveLength(2);
    const main = outcome.chain.buildings.find(
      (b) => b.objektidentitet === 'b-1',
    );
    const other = outcome.chain.buildings.find(
      (b) => b.objektidentitet === 'b-2',
    );
    expect(main).toMatchObject({
      isMainBuilding: true,
      constructionYear: 1929,
    });
    expect(other).toMatchObject({
      isMainBuilding: false,
      constructionYear: null,
    });
  });

  it('stöder flera byggnader för samma registerenhet - väljer aldrig bara den första', async () => {
    const belagenhetsadress = {
      getById: jest
        .fn()
        .mockResolvedValue({ data: fullAddress(), trace: trace() }),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = {
      findByRegisterenhet: jest.fn().mockResolvedValue({
        data: ['b-1', 'b-2', 'b-3'] as ByggnadsreferensResponse,
        trace: trace(),
      }),
      getById: jest
        .fn()
        .mockImplementation((id: string) =>
          Promise.resolve({ data: byggnadResponse(id), trace: trace() }),
        ),
    };
    const fastighetsindelning = {
      getParcelByRegisterenhet: jest
        .fn()
        .mockResolvedValue({ data: parcelCollection, trace: trace() }),
    };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [],
    );

    const outcome = await lookup.resolveChain('addr-1');
    if (outcome.kind !== 'RESOLVED') throw new Error('förväntade RESOLVED');
    expect(outcome.chain.buildings.map((b) => b.objektidentitet)).toEqual([
      'b-1',
      'b-2',
      'b-3',
    ]);
    expect(byggnad.getById).toHaveBeenCalledTimes(3);
  });

  it('saknad registerenhetsreferens ⇒ UNAVAILABLE, ingen Byggnad-/Fastighetsindelning-anrop görs', async () => {
    const belagenhetsadress = {
      getById: jest.fn().mockResolvedValue({
        data: fullAddress({ registerenhetsreferens: undefined }),
        trace: trace(),
      }),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = { findByRegisterenhet: jest.fn(), getById: jest.fn() };
    const fastighetsindelning = { getParcelByRegisterenhet: jest.fn() };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [],
    );

    const outcome = await lookup.resolveChain('addr-1');
    expect(outcome.kind).toBe('UNAVAILABLE');
    expect(byggnad.findByRegisterenhet).not.toHaveBeenCalled();
    expect(fastighetsindelning.getParcelByRegisterenhet).not.toHaveBeenCalled();
  });

  it('en källas fel (t.ex. Byggnad Direkt saknar prenumeration) blir en warning, inte en avbruten kedja - Fastighetsindelning fortsätter', async () => {
    const belagenhetsadress = {
      getById: jest
        .fn()
        .mockResolvedValue({ data: fullAddress(), trace: trace() }),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = {
      findByRegisterenhet: jest
        .fn()
        .mockRejectedValue(
          new LantmaterietApiError(
            'FORBIDDEN',
            'API Subscription validation failed',
            403,
          ),
        ),
      getById: jest.fn(),
    };
    const fastighetsindelning = {
      getParcelByRegisterenhet: jest
        .fn()
        .mockResolvedValue({ data: parcelCollection, trace: trace() }),
    };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [],
    );

    const outcome = await lookup.resolveChain('addr-1');
    if (outcome.kind !== 'RESOLVED')
      throw new Error('förväntade RESOLVED (partiellt)');
    expect(outcome.chain.properties).toHaveLength(1);
    expect(outcome.chain.buildings).toHaveLength(0);
    expect(
      outcome.chain.warnings.some((w) => w.includes('Byggnad Direkt')),
    ).toBe(true);
    expect(outcome.chain.warnings.some((w) => w.includes('403'))).toBe(true);
  });

  it('secrets redigeras aldrig ur ett felmeddelande', async () => {
    const secret = 'super-hemlig-nyckel';
    const belagenhetsadress = {
      getById: jest
        .fn()
        .mockRejectedValue(
          new LantmaterietApiError('FORBIDDEN', `nekad för ${secret}`, 403),
        ),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = { findByRegisterenhet: jest.fn(), getById: jest.fn() };
    const fastighetsindelning = { getParcelByRegisterenhet: jest.fn() };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [secret],
    );

    const outcome = await lookup.resolveChain('addr-1');
    if (outcome.kind !== 'UNAVAILABLE')
      throw new Error('förväntade UNAVAILABLE');
    expect(outcome.note).not.toContain(secret);
  });

  it('BRF-117C DEL 8: stöder flera fastighetsytor för SAMMA registerenhet (Fastighetsindelning kan i princip returnera >1 feature) - väljer aldrig bara den första', async () => {
    const multiParcel: FastighetsindelningFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [319000, 6398000],
                [319100, 6398000],
                [319100, 6398100],
                [319000, 6398000],
              ],
            ],
          },
          properties: { objektidentitet: 'yta-1' },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [320000, 6399000],
                [320100, 6399000],
                [320100, 6399100],
                [320000, 6399000],
              ],
            ],
          },
          properties: { objektidentitet: 'yta-2' },
        },
      ],
    };
    const belagenhetsadress = {
      getById: jest
        .fn()
        .mockResolvedValue({ data: fullAddress(), trace: trace() }),
      getByRegisterenhet: jest.fn().mockResolvedValue({
        data: registerenhetAddressCollection(),
        trace: trace(),
      }),
    };
    const byggnad = {
      findByRegisterenhet: jest.fn().mockResolvedValue({
        data: [] as ByggnadsreferensResponse,
        trace: trace(),
      }),
      getById: jest.fn(),
    };
    const fastighetsindelning = {
      getParcelByRegisterenhet: jest
        .fn()
        .mockResolvedValue({ data: multiParcel, trace: trace() }),
    };
    const lookup = new LantmaterietPropertyChainLookup(
      belagenhetsadress,
      byggnad,
      fastighetsindelning,
      [],
    );

    const outcome = await lookup.resolveChain('addr-1');
    if (outcome.kind !== 'RESOLVED') throw new Error('förväntade RESOLVED');
    expect(outcome.chain.properties.map((p) => p.objektidentitet)).toEqual([
      'yta-1',
      'yta-2',
    ]);
    // BRF-140: BÅDA ytorna delar registerenhetens ID - detta är exakt det
    // dataglapp `matchBuildingsToProperties()`s Tier 2 måste kunna upptäcka
    // som AMBIGUOUS (två fastigheter, samma registerenhetId) i stället för
    // att tyst gissa.
    expect(outcome.chain.properties.map((p) => p.registerenhetId)).toEqual([
      'regenhet-1',
      'regenhet-1',
    ]);
  });
});
