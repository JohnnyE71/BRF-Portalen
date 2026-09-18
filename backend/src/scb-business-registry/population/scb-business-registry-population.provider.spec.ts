import {
  ScbBusinessRegistryPopulationProvider,
  SCB_BRF_JURIDISK_FORM_KOD,
  SCB_MAX_FETCH_ROWS,
  classifyScbBusinessRegistryError,
  mapScbRow,
} from './scb-business-registry-population.provider';
import { ScbBusinessRegistryError } from '../scb-business-registry.errors';
import { ScbBusinessRegistryClient } from '../scb-business-registry-client';

/**
 * BRF-023B DEL 31: helt mockade tester - `ScbBusinessRegistryClient`
 * mockas som ett objekt, aldrig instansierad med ett riktigt certifikat.
 */

function fakeClient(
  overrides: Partial<
    Pick<ScbBusinessRegistryClient, 'countCompanies' | 'fetchCompanies'>
  > = {},
): ScbBusinessRegistryClient {
  return {
    countCompanies: jest.fn().mockResolvedValue(0),
    fetchCompanies: jest.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as ScbBusinessRegistryClient;
}

const REAL_ASKERSUND_ROW = {
  PeOrgNr: '167164116597',
  OrgNr: '7164116597',
  Företagsnamn: 'BOSTADSRÄTTSFÖRENINGEN VÄDERKVARNEN',
  COAdress: 'TORNEKO AB',
  PostAdress: 'TORPA BYRLUNDA 909',
  PostNr: '694 94',
  PostOrt: 'VRETSTORP',
  'Säteskommun, kod': '1882',
  Säteskommun: 'Askersund',
  'Säteslän, kod': '18',
  Säteslän: 'Örebro',
  'Företagsstatus, kod': '1',
  Företagsstatus: 'Är verksam',
  'Registrerad hos SKV, kod': '1',
  'Registrerad hos SKV': 'Registrerad',
  'Juridisk form, kod': '53',
  'Juridisk form': 'Bostadsrättsföreningar',
  Startdatum: '2005-01-18',
  Slutdatum: '',
  Registreringsdatum: '1985-06-18',
  Telefon: '019213260',
  'E-post': 'anne-christine@sydbok.se',
};

describe('ScbBusinessRegistryPopulationProvider - BRF-023B', () => {
  it('DEL 3/4: countMunicipality() skickar EXAKT det verifierade filtret (Företagsstatus=1, Registreringsstatus=1, Juridisk form=53, SätesKommun=vald kommun)', async () => {
    const client = fakeClient({
      countCompanies: jest.fn().mockResolvedValue(17),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);

    const result = await provider.countMunicipality('1882');

    expect(result).toEqual({ count: 17, tooLarge: false });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn()-mock, inte en riktig klassmetod med `this`-beroende.
    expect(client.countCompanies).toHaveBeenCalledWith({
      Företagsstatus: '1',
      Registreringsstatus: '1',
      Kategorier: [
        { Kategori: 'SätesKommun', Kod: ['1882'] },
        { Kategori: 'Juridisk form', Kod: [SCB_BRF_JURIDISK_FORM_KOD] },
      ],
    });
  });

  it('DEL 5: count > 2000 markeras tooLarge - fetch ska INTE anropas av providern själv (anroparens ansvar)', async () => {
    const client = fakeClient({
      countCompanies: jest.fn().mockResolvedValue(SCB_MAX_FETCH_ROWS + 1),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);

    const result = await provider.countMunicipality('1480');

    expect(result.tooLarge).toBe(true);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn()-mock, inte en riktig klassmetod med `this`-beroende.
    expect(client.fetchCompanies).not.toHaveBeenCalled();
  });

  it('count exakt vid gränsen (2000) räknas INTE som tooLarge', async () => {
    const client = fakeClient({
      countCompanies: jest.fn().mockResolvedValue(SCB_MAX_FETCH_ROWS),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    const result = await provider.countMunicipality('1480');
    expect(result.tooLarge).toBe(false);
  });

  it('ett ogiltigt count-svar (inte ett tal) kastar UNEXPECTED_RESPONSE', async () => {
    const client = fakeClient({
      countCompanies: jest.fn().mockResolvedValue({ not: 'a number' }),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    await expect(provider.countMunicipality('1882')).rejects.toMatchObject({
      reason: 'UNEXPECTED_RESPONSE',
    });
  });

  it('fetchMunicipality() mappar en riktig SCB-rad korrekt (verkligt Askersund-exempel)', async () => {
    const client = fakeClient({
      fetchCompanies: jest.fn().mockResolvedValue([REAL_ASKERSUND_ROW]),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);

    const result = await provider.fetchMunicipality('1882');

    expect(result.cancelled).toBe(false);
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toEqual({
      organisationNumber: '7164116597',
      name: 'BOSTADSRÄTTSFÖRENINGEN VÄDERKVARNEN',
      organisationForm: 'Bostadsrättsföreningar',
      municipality: 'Askersund',
      municipalityCode: '1882',
      county: 'Örebro',
      address: 'TORPA BYRLUNDA 909',
      postalCode: '694 94',
      city: 'VRETSTORP',
      registrationDate: new Date(Date.UTC(1985, 5, 18)),
      sourceStatus: 'Är verksam',
      sourceRecordIdentity: '7164116597',
    });
    expect(result.quality.catalogEntriesFound).toBe(1);
    expect(result.quality.detailPagesSucceeded).toBe(1);
  });

  it('DEL 28: Telefon/E-post finns i SCB:s svar men läses ALDRIG ut i den normaliserade posten', () => {
    const record = mapScbRow(REAL_ASKERSUND_ROW);
    expect(Object.keys(record)).not.toContain('phone');
    expect(Object.keys(record)).not.toContain('email');
    expect(JSON.stringify(record)).not.toContain('anne-christine@sydbok.se');
    expect(JSON.stringify(record)).not.toContain('019213260');
  });

  it('DEL 7: en post med ogiltigt org.nr får organisationNumber=null - ingen gissning/trunkering', () => {
    const row = { ...REAL_ASKERSUND_ROW, OrgNr: '1234567890', PeOrgNr: '' };
    const record = mapScbRow(row);
    expect(record.organisationNumber).toBeNull();
  });

  it('en tom kommun (0 rader) ger en tom, giltig träfflista - inget fel', async () => {
    const client = fakeClient({
      fetchCompanies: jest.fn().mockResolvedValue([]),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    const result = await provider.fetchMunicipality('9999');
    expect(result.records).toEqual([]);
    expect(result.errorSamples).toEqual([]);
  });

  it('ett icke-listat svar (fel form) ger PARSE_ERROR, ingen krasch', async () => {
    const client = fakeClient({
      fetchCompanies: jest.fn().mockResolvedValue({ unexpected: true }),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    const result = await provider.fetchMunicipality('1882');
    expect(result.records).toEqual([]);
    expect(result.errorSamples[0].category).toBe('PARSE_ERROR');
  });

  it('DEL 30: SCB 503 (SERVER_ERROR) klassificeras som OTHER_HTTP_ERROR och rapporteras tydligt, ingen kandidatdata skapas', async () => {
    const client = fakeClient({
      fetchCompanies: jest
        .fn()
        .mockRejectedValue(
          new ScbBusinessRegistryError(
            'SERVER_ERROR',
            'SCB Företagsregister svarade HTTP 503.',
            503,
          ),
        ),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    const result = await provider.fetchMunicipality('1882');
    expect(result.records).toEqual([]);
    expect(result.errorSamples[0].category).toBe('OTHER_HTTP_ERROR');
    expect(result.errorSamples[0].message).toContain('503');
    expect(result.quality.otherHttpErrors).toBe(1);
  });

  it('DEL 1/2: hemligheter kan aldrig läcka via denna provider (den rör aldrig certifikat/lösenord direkt)', () => {
    const provider = new ScbBusinessRegistryPopulationProvider(fakeClient());
    expect(JSON.stringify(provider)).not.toMatch(/pfx|password|lösenord/i);
  });

  it('respekterar isCancelled() innan något SCB-anrop görs', async () => {
    const client = fakeClient();
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    const result = await provider.fetchMunicipality('1882', {
      isCancelled: () => true,
    });
    expect(result.cancelled).toBe(true);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn()-mock, inte en riktig klassmetod med `this`-beroende.
    expect(client.fetchCompanies).not.toHaveBeenCalled();
  });

  it('dedupear på organisationsnummer (säkerhetsnät)', async () => {
    const client = fakeClient({
      fetchCompanies: jest
        .fn()
        .mockResolvedValue([REAL_ASKERSUND_ROW, REAL_ASKERSUND_ROW]),
    });
    const provider = new ScbBusinessRegistryPopulationProvider(client);
    const result = await provider.fetchMunicipality('1882');
    expect(result.records).toHaveLength(1);
    expect(result.quality.duplicatesRemoved).toBe(1);
  });
});

describe('classifyScbBusinessRegistryError - BRF-023B DEL 30', () => {
  it.each([
    ['TIMEOUT', 'TIMEOUT'],
    ['NOT_FOUND', 'HTTP_404'],
    ['UNEXPECTED_RESPONSE', 'PARSE_ERROR'],
    ['SERVER_ERROR', 'OTHER_HTTP_ERROR'],
    ['RATE_LIMITED', 'OTHER_HTTP_ERROR'],
    ['CERT_READ_ERROR', 'OTHER_HTTP_ERROR'],
    ['TLS_ERROR', 'OTHER_HTTP_ERROR'],
    ['UNAUTHORIZED', 'OTHER_HTTP_ERROR'],
  ] as const)('%s -> %s', (reason, expected) => {
    const err = new ScbBusinessRegistryError(reason, 'test');
    expect(classifyScbBusinessRegistryError(err)).toBe(expected);
  });

  it('ett icke-ScbBusinessRegistryError klassas som OTHER_HTTP_ERROR', () => {
    expect(classifyScbBusinessRegistryError(new Error('okänt'))).toBe(
      'OTHER_HTTP_ERROR',
    );
  });
});
