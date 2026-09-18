import { BrfWebsiteProvider } from './brf-website.provider';
import { BrfForDiscovery } from './discovery-provider.interface';

interface FakeResponse {
  html?: string;
  contentType?: string;
  statusCode?: number;
  // BRF-067: stödjer nya scenarier - ett rått binärt/PDF-liknande svar
  // (bodyBytes, används av magic-bytes-testerna), en Content-Disposition-
  // header, och en avvikande finalUrl (redirect-simulering, DEL 8).
  contentDisposition?: string;
  bodyBytes?: Buffer;
  finalUrl?: string;
}

/**
 * Testdubblett för SafeHttpClient - en liten, i minnet definierad
 * "webbplatsgraf" istället för riktiga nätverksanrop. Kastar (medvetet) för
 * URL:er utan konfigurerat svar - `fetchRobotsRules()` fångar det felet och
 * faller tillbaka på "tillåt allt", så robots.txt behöver inte stubbas
 * explicit i dessa tester (robots.txt-tolkningen har egna tester i
 * robots-txt.ts/robots-txt.spec.ts... se ip-guard/url-guard.spec.ts för
 * motsvarande separata täckning).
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
    const isPdf = (response.contentType ?? '').startsWith('application/pdf');
    const headers: Record<string, string> = {
      'content-type':
        response.contentType ?? (isPdf ? 'application/pdf' : 'text/html'),
    };
    if (response.contentDisposition) {
      headers['content-disposition'] = response.contentDisposition;
    }
    return Promise.resolve({
      finalUrl: response.finalUrl ?? url,
      statusCode: response.statusCode ?? 200,
      headers,
      body: response.bodyBytes ?? Buffer.from(response.html ?? ''),
      redirectCount: response.finalUrl && response.finalUrl !== url ? 1 : 0,
    });
  }
}

function brf(overrides: Partial<BrfForDiscovery> = {}): BrfForDiscovery {
  return {
    id: 'brf-1',
    name: 'Brf Testexempel',
    organisationNumber: '7696123456',
    website: 'https://example-brf.invalid/',
    municipality: 'Testkommun',
    ...overrides,
  };
}

describe('BrfWebsiteProvider (BRF-020A DEL 4/11: kontrollerad crawl av en verifierad webbplats)', () => {
  it('följer en intern länk vars text/URL matchar ett dokumentrelaterat nyckelord', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body><a href="/dokument">Dokument</a></body></html>`,
        },
      ],
      [
        'https://example-brf.invalid/dokument',
        {
          html: `<html><body><a href="/arsredovisning-2025.pdf">Årsredovisning 2025</a></body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(1);
    expect(candidates[0].url).toBe(
      'https://example-brf.invalid/arsredovisning-2025.pdf',
    );
  });

  it('följer ALDRIG en extern länk, även om länktexten matchar ett nyckelord', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body><a href="https://helt-annan-sajt.invalid/dokument">Dokument</a></body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(0);
    expect(client.fetchedUrls).not.toContain(
      'https://helt-annan-sajt.invalid/dokument',
    );
  });

  it('URL-deduplicering: samma PDF-länk förekommande två gånger på samma sida ger bara EN kandidat', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body>
            <a href="/arsredovisning-2025.pdf">Årsredovisning (meny)</a>
            <a href="/arsredovisning-2025.pdf">Årsredovisning (sidfot)</a>
          </body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(1);
  });

  it('BRF-020A DEL 4: fragment-/spårningsparameter-varianter av SAMMA PDF ger bara EN kandidat (normaliserad dedup)', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body>
            <a href="/arsredovisning-2025.pdf?utm_source=nyhetsbrev#top">Årsredovisning (nyhetsbrev-länk)</a>
            <a href="/arsredovisning-2025.pdf">Årsredovisning (rak länk)</a>
          </body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(1);
    expect(candidates[0].url).toBe(
      'https://example-brf.invalid/arsredovisning-2025.pdf',
    );
  });

  it('hittar en dokumentlänk och klassificerar den (best-effort, deterministiskt)', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body><a href="/arsredovisning-2025.pdf">Årsredovisning 2025</a></body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    const candidates = await provider.discover(brf());

    expect(candidates).toHaveLength(1);
    expect(candidates[0].suggestedDocumentType).toBe('ANNUAL_REPORT');
    expect(candidates[0].suggestedFiscalYear).toBe(2025);
    expect(candidates[0].sourcePageUrl).toBe('https://example-brf.invalid/');
  });

  it('respekterar det hårda sidtaket (MAX_PAGES_TOTAL) och crawlar aldrig obegränsat', async () => {
    // Bygger en kedja sida1 -> sida2 -> ... -> sida10, var och en matchande
    // ett följ-nyckelord ("dokument"), för att verifiera att providern
    // STANNAR vid det hårda taket istället för att följa hela kedjan.
    const responses = new Map<string, FakeResponse>();
    responses.set('https://example-brf.invalid/', {
      html: `<html><body><a href="/dokument-1">Dokument</a></body></html>`,
    });
    for (let i = 1; i <= 10; i++) {
      responses.set(`https://example-brf.invalid/dokument-${i}`, {
        html: `<html><body><a href="/dokument-${i + 1}">Dokument fortsättning</a></body></html>`,
      });
    }
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    await provider.discover(brf());

    // MAX_PAGES_TOTAL = 6 (startsidan + högst 5 uppföljda interna länkar) -
    // aldrig alla 11 sidorna i kedjan. robots.txt räknas inte som en
    // "besökt sida" i detta sammanhang - filtreras bort ur jämförelsen.
    const pageFetches = client.fetchedUrls.filter(
      (u) => !u.endsWith('/robots.txt'),
    );
    expect(pageFetches.length).toBeLessThanOrEqual(6);
    expect(client.fetchedUrls).not.toContain(
      'https://example-brf.invalid/dokument-10',
    );
  });

  it('en redan besökt sida (nådd via två olika interna länkar) besöks bara EN gång', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body>
            <a href="/dokument">Dokument (meny)</a>
            <a href="/dokument">Dokument (footer)</a>
          </body></html>`,
        },
      ],
      [
        'https://example-brf.invalid/dokument',
        { html: `<html><body>Inga fler länkar här.</body></html>` },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const provider = new BrfWebsiteProvider(client);

    await provider.discover(brf());

    const dokumentFetches = client.fetchedUrls.filter(
      (u) => u === 'https://example-brf.invalid/dokument',
    );
    expect(dokumentFetches).toHaveLength(1);
  });

  it('returnerar tomt om BRF:en saknar registrerad webbplats', async () => {
    const client = new FakeSafeHttpClient(new Map());
    const provider = new BrfWebsiteProvider(client);

    const candidates = await provider.discover(brf({ website: null }));

    expect(candidates).toEqual([]);
    expect(client.fetchedUrls).toEqual([]);
  });

  describe('BRF-067: PDF-detektion via Content-Type (CMS-nedladdningslänkar utan .pdf i URL:en)', () => {
    it('DEL 11: en länk vars URL INTE slutar på .pdf men vars svar har Content-Type: application/pdf ger en PDF-kandidat', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/4501?tmstv=123">Årsredovisning 2024</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/4501?tmstv=123',
          { contentType: 'application/pdf' },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(1);
      expect(candidates[0].url).toBe(
        'https://example-brf.invalid/download/4501?tmstv=123',
      );
      expect(candidates[0].suggestedDocumentType).toBe('ANNUAL_REPORT');
      expect(candidates[0].suggestedFiscalYear).toBe(2024);
    });

    it('DEL 12: en /download/-URL som faktiskt svarar med text/html ska INTE räknas som PDF bara för att URL:en innehåller "download"', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/4501?tmstv=123">Årsredovisning 2024</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/4501?tmstv=123',
          {
            contentType: 'text/html',
            html: `<html><body>Ingen relevant länk här.</body></html>`,
          },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(0);
    });

    it('DEL 13: application/octet-stream MED en Content-Disposition som avslöjar ett .pdf-filnamn ger en PDF-kandidat', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/9?id=abc">Årsredovisning 2023</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/9?id=abc',
          {
            contentType: 'application/octet-stream',
            contentDisposition:
              'attachment; filename="arsredovisning-2023.pdf"',
            bodyBytes: Buffer.from('%PDF-1.4 ...'),
          },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(1);
      expect(candidates[0].url).toBe(
        'https://example-brf.invalid/download/9?id=abc',
      );
    });

    it('DEL 14: application/octet-stream UTAN PDF-filnamn i Content-Disposition och UTAN PDF-magic-bytes ska INTE ge en automatisk PDF-kandidat', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/9?id=abc">Årsredovisning 2023</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/9?id=abc',
          {
            contentType: 'application/octet-stream',
            bodyBytes: Buffer.from('inte en pdf, bara binärt strunt'),
          },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(0);
    });

    it('DEL 13b: application/octet-stream UTAN Content-Disposition men MED PDF-magic-bytes (%PDF-) ger en PDF-kandidat (sista utväg)', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/9?id=abc">Årsredovisning 2023</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/9?id=abc',
          {
            contentType: 'application/octet-stream',
            bodyBytes: Buffer.from('%PDF-1.4 rått pdf-innehåll'),
          },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(1);
    });

    it('DEL 8: en CMS-PDF som nås via en redirect pekar på den LÖSTA (slutgiltiga) URL:en men bevarar sourcePageUrl och nämner originallänken i notes (ingen provenance-överskrivning)', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/77">Årsredovisning 2022</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/77',
          {
            contentType: 'application/pdf',
            finalUrl:
              'https://cdn.example-brf.invalid/files/arsredovisning-2022.pdf',
          },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(1);
      // Kandidatens url pekar på den faktiska, löstA platsen för PDF-
      // innehållet (dit ett senare importsteg verkligen ska hämta filen
      // från) - MEN sourcePageUrl (varifrån länken hittades) skrivs aldrig
      // över, och originallänken bevaras additivt i notes.
      expect(candidates[0].url).toBe(
        'https://cdn.example-brf.invalid/files/arsredovisning-2022.pdf',
      );
      expect(candidates[0].sourcePageUrl).toBe('https://example-brf.invalid/');
      expect(candidates[0].notes).toContain(
        'https://example-brf.invalid/download/77',
      );
      expect(candidates[0].notes).toContain(
        'https://cdn.example-brf.invalid/files/arsredovisning-2022.pdf',
      );
    });

    it('DEL 7: robots.txt fortsätter blockera en nedladdningssökväg fullt ut - Content-Type-logiken kringgår den ALDRIG', async () => {
      const responses = new Map<string, FakeResponse>([
        [
          'https://example-brf.invalid/robots.txt',
          {
            contentType: 'text/plain',
            html: 'User-agent: *\nDisallow: /download/\n',
          },
        ],
        [
          'https://example-brf.invalid/',
          {
            html: `<html><body><a href="/download/4501?tmstv=123">Årsredovisning 2024</a></body></html>`,
          },
        ],
        [
          'https://example-brf.invalid/download/4501?tmstv=123',
          { contentType: 'application/pdf' },
        ],
      ]);
      const client = new FakeSafeHttpClient(responses);
      const provider = new BrfWebsiteProvider(client);

      const candidates = await provider.discover(brf());

      expect(candidates).toHaveLength(0);
      expect(client.fetchedUrls).not.toContain(
        'https://example-brf.invalid/download/4501?tmstv=123',
      );
    });
  });
});
