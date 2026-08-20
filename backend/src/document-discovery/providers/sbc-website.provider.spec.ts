import { SbcWebsiteProvider } from './sbc-website.provider';
import { BrfForDiscovery } from './discovery-provider.interface';

interface FakeResponse {
  finalUrl?: string;
  body?: string;
  contentType?: string;
  statusCode?: number;
  reject?: Error;
}

/**
 * Samma testdubblett-mönster som brf-website.provider.spec.ts, utökad med
 * stöd för `finalUrl` (simulerar en redirect till hemsida.sbc.se) och
 * `reject` (simulerar ett nätverks-/HTTP-fel för ett specifikt anrop).
 * Fiktiva domäner/slugs/organisationsnummer genomgående - INGA
 * Galeasen-specialfall (se BRF-020A3 DEL 15/stoppregler).
 */
class FakeSafeHttpClient {
  public readonly fetchedUrls: string[] = [];

  constructor(private readonly responses: Map<string, FakeResponse>) {}

  fetch(url: string) {
    this.fetchedUrls.push(url);
    const response = this.responses.get(url);
    if (!response) {
      return Promise.reject(
        new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`),
      );
    }
    if (response.reject) {
      return Promise.reject(response.reject);
    }
    return Promise.resolve({
      finalUrl: response.finalUrl ?? url,
      statusCode: response.statusCode ?? 200,
      headers: {
        'content-type': response.contentType ?? 'text/html',
      },
      body: Buffer.from(response.body ?? ''),
      redirectCount: response.finalUrl && response.finalUrl !== url ? 1 : 0,
    });
  }
}

function brf(overrides: Partial<BrfForDiscovery> = {}): BrfForDiscovery {
  return {
    id: 'brf-1',
    name: 'Brf Exempelgatan',
    organisationNumber: '769600-1234',
    website: 'https://brf-exempelgatan.invalid',
    municipality: 'Exempelköping',
    ...overrides,
  };
}

const ROBOTS_OPEN: [string, FakeResponse] = [
  'https://hemsida.sbc.se/robots.txt',
  { body: 'User-agent: *\nDisallow:\n', contentType: 'text/plain' },
];

function configResponse(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    data: {
      clientId: 42,
      clientName: 'Brf Exempelgatan',
      loginUrl: 'hemma-exempel.sbc.se',
      summary: {
        clientInfo: {
          identifier: '7696001234',
          address: 'Exempelgatan 1',
          zip: '12345',
          town: 'Exempelköping',
        },
      },
      ...overrides,
    },
  });
}

function documentsResponse(body: Record<string, unknown>) {
  return JSON.stringify({ data: body });
}

describe('SbcWebsiteProvider (BRF-020A3)', () => {
  it('happy path: redirect till SBC, identitet matchar, dokument upptäcks och klassificeras', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { body: configResponse(), contentType: 'application/json' },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/documents-with-folders/42',
        {
          body: documentsResponse({
            folders: [{ id: 1, name: 'Årsredovisningar', parentFolderId: 0 }],
            filesInFolders: [
              {
                filename: 'Årsredovisning 2024.pdf',
                folderId: 1,
                downloadUrl: '/scripts/php/download.php?id=1&file=aaa',
              },
            ],
            standaloneFiles: [
              {
                filename: 'Stadgar.pdf',
                downloadUrl: '/scripts/php/download.php?id=2&file=bbb',
              },
            ],
          }),
          contentType: 'application/json',
        },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(2);
    const annualReport = candidates.find(
      (c) => c.discoveredFileName === 'Årsredovisning 2024.pdf',
    );
    expect(annualReport).toBeDefined();
    expect(annualReport!.url).toBe(
      'https://hemma-exempel.sbc.se/scripts/php/download.php?file=aaa&id=1',
    );
    expect(annualReport!.suggestedDocumentType).toBe('ANNUAL_REPORT');
    expect(annualReport!.suggestedFiscalYear).toBe(2024);
    expect(annualReport!.discoveryMethod).toBe('SBC');

    const bylaws = candidates.find(
      (c) => c.discoveredFileName === 'Stadgar.pdf',
    );
    expect(bylaws).toBeDefined();
    expect(bylaws!.suggestedDocumentType).toBe('BYLAWS');
  });

  it('ingen redirect till hemsida.sbc.se -> lämnar inga kandidater (deterministisk plattformsdetektion)', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://brf-exempelgatan.invalid/',
          body: '<html></html>',
        },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const candidates = await provider.discover(brf());

    expect(candidates).toEqual([]);
  });

  it('saknar registrerad webbplats -> inga nätverksanrop alls', async () => {
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(new Map()));

    const candidates = await provider.discover(brf({ website: null }));

    expect(candidates).toEqual([]);
  });

  it('SBC config saknar clientId -> avbryter innan dokumentlistan hämtas', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        {
          body: JSON.stringify({ data: { clientName: 'Utan id' } }),
          contentType: 'application/json',
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new SbcWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toEqual([]);
    expect(
      client.fetchedUrls.some((u) => u.includes('documents-with-folders')),
    ).toBe(false);
  });

  it('ogiltigt (icke-JSON) config-svar -> avbryter utan att kasta', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { body: 'inte json', contentType: 'application/json' },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const candidates = await provider.discover(brf());

    expect(candidates).toEqual([]);
  });

  it('tom dokumentlista -> inga kandidater (men ingen kastning)', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { body: configResponse(), contentType: 'application/json' },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/documents-with-folders/42',
        {
          body: documentsResponse({
            folders: [],
            filesInFolders: [],
            standaloneFiles: [],
          }),
          contentType: 'application/json',
        },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const candidates = await provider.discover(brf());

    expect(candidates).toEqual([]);
  });

  it('identity-konflikt (avvikande org.nr) stoppar INNAN dokumentlistan hämtas', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        {
          body: configResponse({
            summary: {
              clientInfo: {
                identifier: '1111119999', // avviker från BRF:ens 7696001234
                address: 'Annan Gata 9',
                zip: '99999',
                town: 'Annanstad',
              },
            },
          }),
          contentType: 'application/json',
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new SbcWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toEqual([]);
    expect(
      client.fetchedUrls.some((u) => u.includes('documents-with-folders')),
    ).toBe(false);
  });

  it('HTTP-fel vid confighämtning -> avbryter utan att kasta vidare', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { reject: new Error('Nätverksfel (simulerat)') },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const candidates = await provider.discover(brf());

    expect(candidates).toEqual([]);
  });

  it('idempotent: två körningar mot samma data ger IDENTISK kandidatlista (URL:er)', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { body: configResponse(), contentType: 'application/json' },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/documents-with-folders/42',
        {
          body: documentsResponse({
            folders: [],
            filesInFolders: [],
            standaloneFiles: [
              {
                filename: 'Stadgar.pdf',
                downloadUrl: '/scripts/php/download.php?id=2&file=bbb',
              },
            ],
          }),
          contentType: 'application/json',
        },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const first = await provider.discover(brf());
    const second = await provider.discover(brf());

    expect(first.map((c) => c.url)).toEqual(second.map((c) => c.url));
    expect(first).toHaveLength(1);
  });

  it('duplicerad downloadUrl inom samma svar ger bara EN kandidat', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { body: configResponse(), contentType: 'application/json' },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/documents-with-folders/42',
        {
          body: documentsResponse({
            folders: [],
            filesInFolders: [],
            standaloneFiles: [
              {
                filename: 'Stadgar.pdf',
                downloadUrl: '/scripts/php/download.php?id=2&file=bbb',
              },
              {
                filename: 'Stadgar (kopia).pdf',
                downloadUrl: '/scripts/php/download.php?id=2&file=bbb',
              },
            ],
          }),
          contentType: 'application/json',
        },
      ],
    ]);
    const provider = new SbcWebsiteProvider(new FakeSafeHttpClient(responses));

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(1);
  });

  it('BRF-020A4 DEL 10: providern anropar ALDRIG nedladdningsvärden (loginUrl) - bara metadata-API:et på hemsida.sbc.se', async () => {
    const responses = new Map<string, FakeResponse>([
      ROBOTS_OPEN,
      [
        'https://brf-exempelgatan.invalid/',
        {
          finalUrl: 'https://hemsida.sbc.se/brf-exempelgatan-forening',
          body: '<html></html>',
        },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/configs/brf-exempelgatan-forening',
        { body: configResponse(), contentType: 'application/json' },
      ],
      [
        'https://hemsida.sbc.se/api/public/website/documents-with-folders/42',
        {
          body: documentsResponse({
            folders: [],
            filesInFolders: [],
            standaloneFiles: [
              {
                filename: 'Stadgar.pdf',
                downloadUrl: '/scripts/php/download.php?id=2&file=bbb',
              },
            ],
          }),
          contentType: 'application/json',
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new SbcWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(1);
    expect(candidates[0].url).toContain('hemma-exempel.sbc.se');
    // Providern har byggt/lagrat nedladdnings-URL:en som METADATA, men har
    // SJÄLV aldrig anropat den värden (robots.txt tillåter det inte).
    expect(
      client.fetchedUrls.some((u) => u.includes('hemma-exempel.sbc.se')),
    ).toBe(false);
    expect(
      client.fetchedUrls.every(
        (u) =>
          u.includes('hemsida.sbc.se') ||
          u.includes('brf-exempelgatan.invalid'),
      ),
    ).toBe(true);
  });
});
