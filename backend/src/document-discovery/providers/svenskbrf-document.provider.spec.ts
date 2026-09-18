import {
  SvenskBrfDocumentProvider,
  buildCandidateSlugs,
  __setMaxDiscoverDurationMsForTests,
} from './svenskbrf-document.provider';
import { BrfForDiscovery } from './discovery-provider.interface';

interface FakeResponse {
  html?: string;
  contentType?: string;
  statusCode?: number;
}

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
    return Promise.resolve({
      finalUrl: url,
      statusCode: response.statusCode ?? 200,
      headers: { 'content-type': response.contentType ?? 'text/html' },
      body: Buffer.from(response.html ?? ''),
      redirectCount: 0,
    });
  }
}

function brf(overrides: Partial<BrfForDiscovery> = {}): BrfForDiscovery {
  return {
    id: 'brf-1',
    name: 'Brf Aspen i Partille',
    organisationNumber: '7572008808',
    website: null,
    municipality: 'Partille',
    ...overrides,
  };
}

describe('SvenskBrfDocumentProvider (BRF-059 DEL 13/14)', () => {
  it('buildCandidateSlugs: stripper kända prefix ("Brf ") och behåller resten', () => {
    expect(buildCandidateSlugs('Brf Aspen i Partille')).toContain(
      'aspen-i-partille',
    );
  });

  it('hittar och returnerar årsmärkta ANNUAL_REPORT-kandidater när org.nr på detaljsidan matchar', async () => {
    const detailUrl =
      'https://www.svenskbrf.se/forening/partille/aspen-i-partille/';
    const responses = new Map<string, FakeResponse>([
      [
        detailUrl,
        {
          html: '<html><body><h1>Aspen i Partille</h1>Organisationsnummer: 757200-8808</body></html>',
        },
      ],
      [
        `${detailUrl}dokument/arsredovisning/`,
        {
          html: `<html><body>
            <a href="${detailUrl}laddaner/arsredovisning/%C3%85rsredovisning+2015">2015</a>
            <a href="${detailUrl}laddaner/arsredovisning/%C3%85rsredovisning+2014">2014</a>
          </body></html>`,
        },
      ],
    ]);
    const safeHttp = new FakeSafeHttpClient(responses) as any;
    const provider = new SvenskBrfDocumentProvider(safeHttp);

    const results = await provider.discover(brf());

    expect(results).toHaveLength(2);
    expect(results[0].discoveryMethod).toBe('SVENSKBRF');
    expect(results[0].suggestedDocumentType).toBe('ANNUAL_REPORT');
    expect(results.map((r) => r.suggestedFiscalYear).sort()).toEqual([
      2014, 2015,
    ]);
    expect(results[0].url).toContain('/laddaner/arsredovisning/');
  });

  it('returnerar [] när sidans org.nr INTE matchar (gissar aldrig identitet)', async () => {
    const detailUrl =
      'https://www.svenskbrf.se/forening/partille/aspen-i-partille/';
    const responses = new Map<string, FakeResponse>([
      [
        detailUrl,
        {
          html: '<html><body>Organisationsnummer: 111111-1111</body></html>',
        },
      ],
    ]);
    const safeHttp = new FakeSafeHttpClient(responses) as any;
    const provider = new SvenskBrfDocumentProvider(safeHttp);

    const results = await provider.discover(brf());
    expect(results).toEqual([]);
  });

  it('returnerar [] när ingen kandidatsida hittas alls (ingen gissning bortom slug-varianterna)', async () => {
    const safeHttp = new FakeSafeHttpClient(new Map()) as any;
    const provider = new SvenskBrfDocumentProvider(safeHttp);

    const results = await provider.discover(brf());
    expect(results).toEqual([]);
  });

  it('BRF-061 DEL 6/7: två samtidiga discover()-anrop (concurrency>1) delar fortfarande samma minsta mellanrum mellan RIKTIGA anrop mot samma host', async () => {
    // Regressionstest för racet som fixades i samband med BRF-061:s
    // concurrency-arbete: `wait`-beräkningen och bokningen av
    // `lastRequestAt` låg tidigare på var sin sida av en `await`, så två
    // parallella `discover()`-anrop kunde båda läsa samma gamla
    // `lastRequestAt` och smita ut nästan samtidigt. Detta test kör två
    // BRF:er parallellt (Promise.all, precis som runWithConcurrency gör i
    // praktiken) och verifierar att de fyra riktiga sid-hämtningarna
    // (2 detaljsidor + 2 årsredovisningssidor) ändå hålls isär i tid.
    const detailUrlA =
      'https://www.svenskbrf.se/forening/partille/aspen-i-partille/';
    const detailUrlB =
      'https://www.svenskbrf.se/forening/molndal/eklanda-gard/';
    const callTimestamps: number[] = [];

    class TimingFakeSafeHttpClient extends FakeSafeHttpClient {
      fetch(url: string) {
        if (url.includes('/forening/') || url.includes('/dokument/')) {
          callTimestamps.push(Date.now());
        }
        return super.fetch(url);
      }
    }

    const responses = new Map<string, FakeResponse>([
      [
        detailUrlA,
        {
          html: '<html><body>Organisationsnummer: 757200-8808</body></html>',
        },
      ],
      [
        `${detailUrlA}dokument/arsredovisning/`,
        {
          html: `<a href="${detailUrlA}laddaner/arsredovisning/%C3%85rsredovisning+2015">2015</a>`,
        },
      ],
      [
        detailUrlB,
        {
          html: '<html><body>Organisationsnummer: 769615-4645</body></html>',
        },
      ],
      [
        `${detailUrlB}dokument/arsredovisning/`,
        {
          html: `<a href="${detailUrlB}laddaner/arsredovisning/%C3%85rsredovisning+2016">2016</a>`,
        },
      ],
    ]);
    const safeHttp = new TimingFakeSafeHttpClient(responses) as any;
    const provider = new SvenskBrfDocumentProvider(safeHttp);

    const brfA = brf({
      id: 'brf-a',
      name: 'Brf Aspen i Partille',
      organisationNumber: '7572008808',
      municipality: 'Partille',
    });
    const brfB = brf({
      id: 'brf-b',
      name: 'Brf Eklanda Gård',
      organisationNumber: '7696154645',
      municipality: 'Mölndal',
    });

    await Promise.all([provider.discover(brfA), provider.discover(brfB)]);

    expect(callTimestamps.length).toBe(4);
    const sorted = [...callTimestamps].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      // Liten tolerans (20ms) för normal timer-jitter i testmiljön.
      expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(380);
    }
  }, 10_000);

  it('BRF-061 DEL 25: en hängande sidhämtning (löser sig ALDRIG) kan inte frysa discover() längre än MAX_DISCOVER_DURATION_MS', async () => {
    __setMaxDiscoverDurationMsForTests(100);
    try {
      const safeHttp = {
        fetch: () => new Promise(() => {}), // löser sig ALDRIG - simulerar en hängande anslutning
      } as any;
      const provider = new SvenskBrfDocumentProvider(safeHttp);

      const results = await provider.discover(brf());
      expect(results).toEqual([]);
    } finally {
      __setMaxDiscoverDurationMsForTests(30_000);
    }
  });

  it('utan municipality eller organisationNumber görs INGET nätverksanrop', async () => {
    const safeHttp = new FakeSafeHttpClient(new Map()) as any;
    const provider = new SvenskBrfDocumentProvider(safeHttp);

    const results = await provider.discover(
      brf({ municipality: null, organisationNumber: null }),
    );
    expect(results).toEqual([]);
    expect(safeHttp.fetchedUrls).toHaveLength(0);
  });
});
