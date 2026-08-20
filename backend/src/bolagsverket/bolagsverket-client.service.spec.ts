import { BolagsverketConfig } from './config/bolagsverket-config';
import { BolagsverketClientService } from './bolagsverket-client.service';
import { BolagsverketHttpClient } from './http/bolagsverket-http-client';
import { BolagsverketApiError } from './http/bolagsverket-api.errors';

const CONFIG: BolagsverketConfig = {
  environment: 'test',
  clientId: 'x',
  clientSecret: 'y',
  tokenUrl: 'https://example.test/oauth2/token',
  apiBaseUrl: 'https://example.test/api',
  scope: '',
  timeoutMs: 1000,
  maxRequestsPerMinute: 30,
  documentDiscoveryEnabled: false,
};

describe('BolagsverketClientService', () => {
  it('normaliserar organisationsnumret och POST:ar rätt kropp till /organisationer', async () => {
    const postJson = jest.fn().mockResolvedValue({
      organisationer: [
        {
          organisationsidentitet: { identitetsbeteckning: '7572009186' },
          organisationsnamn: { organisationsnamnLista: [{ namn: 'Test Brf' }] },
        },
      ],
    });
    const httpClient = { postJson } as unknown as BolagsverketHttpClient;
    const client = new BolagsverketClientService(CONFIG, httpClient);

    const org = await client.getOrganisation('757200-9186');

    expect(postJson).toHaveBeenCalledWith('/organisationer', {
      identitetsbeteckning: '7572009186',
    });
    expect(org.organisationNumber).toBe('7572009186');
    expect(org.name).toBe('Test Brf');
  });

  it('kastar ett tydligt fel för ett ogiltigt organisationsnummer, UTAN nätverksanrop', async () => {
    const postJson = jest.fn();
    const httpClient = { postJson } as unknown as BolagsverketHttpClient;
    const client = new BolagsverketClientService(CONFIG, httpClient);

    await expect(client.getOrganisation('123')).rejects.toBeInstanceOf(
      BolagsverketApiError,
    );
    expect(postJson).not.toHaveBeenCalled();
  });

  it('kastar UNEXPECTED_RESPONSE om Bolagsverket svarar med icke-objekt', async () => {
    const postJson = jest.fn().mockResolvedValue('inte ett objekt');
    const httpClient = { postJson } as unknown as BolagsverketHttpClient;
    const client = new BolagsverketClientService(CONFIG, httpClient);

    await expect(client.getOrganisation('757200-9186')).rejects.toMatchObject({
      reason: 'UNEXPECTED_RESPONSE',
    });
  });

  it('kastar NOT_FOUND om organisationer-listan är tom (bekräftat verkligt beteende)', async () => {
    const postJson = jest.fn().mockResolvedValue({ organisationer: [] });
    const httpClient = { postJson } as unknown as BolagsverketHttpClient;
    const client = new BolagsverketClientService(CONFIG, httpClient);

    await expect(client.getOrganisation('757200-9186')).rejects.toMatchObject({
      reason: 'NOT_FOUND',
    });
  });

  it('propagerar BolagsverketApiError från transportlagret oförändrat (t.ex. INVALID_REQUEST)', async () => {
    const postJson = jest
      .fn()
      .mockRejectedValue(
        new BolagsverketApiError(
          'INVALID_REQUEST',
          'ogiltig identitetsbeteckning',
          400,
        ),
      );
    const httpClient = { postJson } as unknown as BolagsverketHttpClient;
    const client = new BolagsverketClientService(CONFIG, httpClient);

    await expect(client.getOrganisation('757200-9186')).rejects.toMatchObject({
      reason: 'INVALID_REQUEST',
    });
  });
});
