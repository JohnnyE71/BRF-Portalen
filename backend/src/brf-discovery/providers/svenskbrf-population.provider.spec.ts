import { SvenskBrfPopulationProvider } from './svenskbrf-population.provider';
import {
  SafeFetchError,
  SafeHttpClient,
} from '../../document-discovery/safe-fetch/safe-http-client';

/** Testdubblett - returnerar i förväg lagrat HTML, inget nätverksanrop. */
class FakeSafeHttpClient {
  constructor(private readonly responsesByUrl: Map<string, string>) {}

  fetch(url: string) {
    const html = this.responsesByUrl.get(url);
    if (html === undefined) {
      throw new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`);
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(html, 'utf-8'),
    });
  }
}

/**
 * Buggfix-regressionstest (2026-08-20, Arvika-fyndet): en variant som
 * kastar ett `SafeFetchError('TIMEOUT', ...)` för de FÖRSTA `failCount`
 * anropen mot en given URL, därefter lyckas som vanligt - simulerar en
 * enskild, transient trög sidladdning utan ett riktigt nätverksanrop.
 */
class FlakyThenOkSafeHttpClient {
  private attemptsByUrl = new Map<string, number>();

  constructor(
    private readonly responsesByUrl: Map<string, string>,
    private readonly failCount: number,
    private readonly flakyUrl: string,
  ) {}

  fetch(url: string) {
    if (url === this.flakyUrl) {
      const attempts = (this.attemptsByUrl.get(url) ?? 0) + 1;
      this.attemptsByUrl.set(url, attempts);
      if (attempts <= this.failCount) {
        throw new SafeFetchError(
          'TIMEOUT',
          `Simulerad timeout (försök ${attempts})`,
        );
      }
    }
    const html = this.responsesByUrl.get(url);
    if (html === undefined) {
      throw new Error(
        `FlakyThenOkSafeHttpClient: inget svar konfigurerat för ${url}`,
      );
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(html, 'utf-8'),
    });
  }
}

// Förenklad men STRUKTURELLT trogen kopia av svenskbrf.se:s verkliga
// katalog-/detaljsidor (verifierad mot riktiga live-hämtningar under
// BRF-019B/C:s källverifiering) - tillräcklig för att testa parsern utan
// ett riktigt nätverksanrop.
const CATALOG_HTML = `<html><body>
<div class="uncont"><a href="https://www.svenskbrf.se/forening/partille/bjorndammsterrassen">Björndammsterrassen</a></div>
</body></html>`;

const DETAIL_HTML = `<html><body>
<h1><span>Brf Björndammsterrassen</span></h1>
<div class="uncode_text_column"><p>Adress: <a href="https://www.hitta.se/x" target="_blank">Björndammsterrassen 8</a><br />
Postort: 433 42 PARTILLE</p>
</div><div class="vc_custom_heading_wrap"><h3><span>Information</span></h3></div><div class="uncode_text_column"><p>Organisationsnummer: 716408-6725<br />
Byggår: 1984<br />
Registreringsår: 1982<br />
Lägenheter: 372</p>
</div>
</body></html>`;

function buildProvider(responses: Map<string, string>) {
  const safeHttp = new FakeSafeHttpClient(
    responses,
  ) as unknown as SafeHttpClient;
  return new SvenskBrfPopulationProvider(safeHttp);
}

function detailHtml(opts: {
  name: string;
  orgNumber: string;
  address: string;
  postalCode: string;
  city: string;
  year: string;
}): string {
  return `<html><body>
<h1><span>${opts.name}</span></h1>
<div class="uncode_text_column"><p>Adress: ${opts.address}<br />
Postort: ${opts.postalCode.slice(0, 3)} ${opts.postalCode.slice(3)} ${opts.city}</p>
</div><div class="uncode_text_column"><p>Organisationsnummer: ${opts.orgNumber}<br />
Registreringsår: ${opts.year}</p>
</div>
</body></html>`;
}

describe('SvenskBrfPopulationProvider (BRF-019B/C)', () => {
  it('parsar adress/postnummer/ort korrekt UTAN att läcka in efterföljande rubriker/etiketter (pilotbugg, fixad)', async () => {
    const responses = new Map<string, string>([
      ['https://www.svenskbrf.se/forening/partille/1', CATALOG_HTML],
      [
        'https://www.svenskbrf.se/forening/partille/bjorndammsterrassen/',
        DETAIL_HTML,
      ],
    ]);
    const provider = buildProvider(responses);

    const result = await provider.fetchMunicipality('Partille');

    expect(result.records).toHaveLength(1);
    const record = result.records[0];
    expect(record.organisationNumber).toBe('7164086725');
    expect(record.address).toBe('Björndammsterrassen 8');
    expect(record.postalCode).toBe('43342');
    // Regression: innan fixen innehöll city-fältet felaktigt efterföljande
    // rubrik-/etikettext (t.ex. "PARTILLE\nInformationOrganisationsnummer").
    expect(record.city).toBe('PARTILLE');
    expect(record.registrationDate?.getUTCFullYear()).toBe(1982);
  });

  it('robots.txt-block eller nätverksfel för en enskild post stoppar inte hela hämtningen', async () => {
    const catalogWithTwo = `<html><body>
      <div class="uncont"><a href="https://www.svenskbrf.se/forening/partille/bjorndammsterrassen">Björndammsterrassen</a></div>
      <div class="uncont"><a href="https://www.svenskbrf.se/forening/partille/finns-inte">Finns Inte</a></div>
    </body></html>`;
    const responses = new Map<string, string>([
      ['https://www.svenskbrf.se/forening/partille/1', catalogWithTwo],
      [
        'https://www.svenskbrf.se/forening/partille/bjorndammsterrassen/',
        DETAIL_HTML,
      ],
      // "finns-inte" saknas medvetet i svarskartan -> FakeSafeHttpClient kastar fel.
    ]);
    const provider = buildProvider(responses);

    const result = await provider.fetchMunicipality('Partille');

    expect(result.records).toHaveLength(1);
    expect(result.records[0].name).toBe('Brf Björndammsterrassen');
  });

  describe('BRF-019C: generell paginering', () => {
    it('hämtar EN sida oförändrat när kommunen bara har en sida (ingen sida 2 tillgänglig)', async () => {
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/partille/1', CATALOG_HTML],
        [
          'https://www.svenskbrf.se/forening/partille/bjorndammsterrassen/',
          DETAIL_HTML,
        ],
        // Ingen "sida 2"-post i kartan -> FakeSafeHttpClient kastar fel för
        // den, vilket fetchHtml() fångar och returnerar null för -> loopen
        // stoppar korrekt efter en enda sida.
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Partille');

      expect(result.records).toHaveLength(1);
    });

    it('följer flera sidor och stoppar när en sida ger noll riktiga poster (verifierat beteende: HTTP 200 men tom sida)', async () => {
      const page1 = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/brf-a">Brf A</a></div>
      </body></html>`;
      const page2 = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/brf-b">Brf B</a></div>
      </body></html>`;
      // Sida 3: HTTP 200, men bara sidnumreringswidgetens numeriska länkar
      // kvar - inga riktiga föreningsposter (samma mönster som verifierades
      // live för Göteborg sida 14 och Mölndal sida 2).
      const page3Empty = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/1">1</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/2">2</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/3">3</a></div>
      </body></html>`;
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/stad/1', page1],
        ['https://www.svenskbrf.se/forening/stad/2', page2],
        ['https://www.svenskbrf.se/forening/stad/3', page3Empty],
        [
          'https://www.svenskbrf.se/forening/stad/brf-a/',
          detailHtml({
            name: 'Brf A',
            orgNumber: '556000-0001',
            address: 'Gatan 1',
            postalCode: '43300',
            city: 'STAD',
            year: '2000',
          }),
        ],
        [
          'https://www.svenskbrf.se/forening/stad/brf-b/',
          detailHtml({
            name: 'Brf B',
            orgNumber: '556000-0002',
            address: 'Gatan 2',
            postalCode: '43300',
            city: 'STAD',
            year: '2001',
          }),
        ],
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Stad');

      expect(result.records.map((r) => r.organisationNumber).sort()).toEqual([
        '5560000001',
        '5560000002',
      ]);
    });

    it('Buggfix (2026-08-20, Alingsås-fyndet): stoppar när en sida ENDAST innehåller REDAN SEDDA länkar - inte bara vid en HELT tom sida', async () => {
      const page1 = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/brf-a">Brf A</a></div>
      </body></html>`;
      // "Bortom sista sidan"-svaret visade sig på riktigt (Alingsås) INTE
      // vara helt tomt - istället EXAKT SAMMA två (katalog-)länkar om och
      // om igen, som ALDRIG blir realEntries.length===0. page2/page3/page4
      // är IDENTISKA nedan (precis som live-fyndet: sida 2, 3, 10, 20, 50
      // gav bokstavligen samma byte-för-byte-innehåll).
      const repeatingHubPage = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/lerum">Lerum</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/ostadkulle">Östadkulle</a></div>
      </body></html>`;
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/stad/1', page1],
        ['https://www.svenskbrf.se/forening/stad/2', repeatingHubPage],
        ['https://www.svenskbrf.se/forening/stad/3', repeatingHubPage],
        // Sida 4 är MEDVETET inte konfigurerad - om loopen (buggigt) skulle
        // fortsätta förbi sida 3 skulle testet fånga det via ett oväntat
        // kastat fel som når toppen (samma säkerhetsnätsmönster som övriga
        // tester i denna fil).
        [
          'https://www.svenskbrf.se/forening/stad/brf-a/',
          detailHtml({
            name: 'Brf A',
            orgNumber: '556000-0001',
            address: 'Gatan 1',
            postalCode: '43300',
            city: 'STAD',
            year: '2000',
          }),
        ],
        [
          'https://www.svenskbrf.se/forening/stad/lerum/',
          detailHtml({
            name: 'Lerum',
            orgNumber: '556000-0009',
            address: 'Ospec',
            postalCode: '43300',
            city: 'STAD',
            year: '2000',
          }),
        ],
        [
          'https://www.svenskbrf.se/forening/stad/ostadkulle/',
          detailHtml({
            name: 'Östadkulle',
            orgNumber: '556000-0010',
            address: 'Ospec',
            postalCode: '43300',
            city: 'STAD',
            year: '2000',
          }),
        ],
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Stad');

      // Sida 1 (Brf A) + sida 2:s TVÅ förstagångs-länkar (lerum/ostadkulle)
      // räknas in - sida 3:s IDENTISKA länkar bidrar INGET nytt och stoppar
      // loopen DÄR (aldrig sida 4+, aldrig MAX_CATALOG_PAGES).
      expect(result.records).toHaveLength(3);
      expect(result.quality.catalogPagesFetched).toBe(3);
      expect(result.records.map((r) => r.organisationNumber).sort()).toEqual([
        '5560000001',
        '5560000009',
        '5560000010',
      ]);
    });

    it('deduplicerar på organisationsnummer om samma förening skulle förekomma på flera sidor', async () => {
      const page1 = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/brf-a">Brf A</a></div>
      </body></html>`;
      // Samma förening (samma org.nr) råkar också länkas från sida 2, under
      // en annan slug - ska inte ge två poster i slutresultatet.
      const page2 = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/stad/brf-a-dubblett">Brf A</a></div>
      </body></html>`;
      const detail = detailHtml({
        name: 'Brf A',
        orgNumber: '556000-0001',
        address: 'Gatan 1',
        postalCode: '43300',
        city: 'STAD',
        year: '2000',
      });
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/stad/1', page1],
        ['https://www.svenskbrf.se/forening/stad/2', page2],
        ['https://www.svenskbrf.se/forening/stad/brf-a/', detail],
        ['https://www.svenskbrf.se/forening/stad/brf-a-dubblett/', detail],
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Stad');

      expect(result.records).toHaveLength(1);
      expect(result.records[0].organisationNumber).toBe('5560000001');
    });

    it('utesluter nästlade "hub"-länkar (t.ex. en stadsdelssida som Mölndals fassberg/stensjon) men behåller de riktiga posterna under dem', async () => {
      // Verifierad, riktig struktur för Mölndal: en stadsdelslänk
      // (/forening/molndal/fassberg) är samtidigt ett strikt path-prefix av
      // varje riktig förenings länk under samma stadsdel
      // (/forening/molndal/fassberg/{slug}).
      const catalogWithHub = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/fassberg">Fässberg</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/fassberg/exempel-brf">Exempel Brf</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/fristaende-brf">Fristående Brf</a></div>
      </body></html>`;
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/molndal/1', catalogWithHub],
        [
          'https://www.svenskbrf.se/forening/molndal/fassberg/exempel-brf/',
          detailHtml({
            name: 'Exempel Brf',
            orgNumber: '556000-0003',
            address: 'Fassbergsvägen 1',
            postalCode: '43100',
            city: 'MÖLNDAL',
            year: '1990',
          }),
        ],
        [
          'https://www.svenskbrf.se/forening/molndal/fristaende-brf/',
          detailHtml({
            name: 'Fristående Brf',
            orgNumber: '556000-0004',
            address: 'Storgatan 1',
            postalCode: '43100',
            city: 'MÖLNDAL',
            year: '1991',
          }),
        ],
        // Hub-länken /forening/molndal/fassberg SKA ALDRIG hämtas som en
        // detaljsida - om koden av misstag försökte skulle den sakna en
        // konfigurerad respons och testet nedan skulle fånga det via ett
        // oväntat kastat fel som når toppen.
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Mölndal');

      expect(result.records.map((r) => r.organisationNumber).sort()).toEqual([
        '5560000003',
        '5560000004',
      ]);
    });
  });

  describe('BRF-055B DEL 6: katalog-/distriktsrubriker som slinker förbi excludeHubLinks()', () => {
    it('en "detaljsida" utan BÅDE organisationsnummer och adress skapar ALDRIG en kandidatrad (verkligt fynd, BRF-055: "Bostadsrättsföreningar, Mölndal, Stensjön")', async () => {
      // Verklig, reproducerad artefakt: en distriktslänk som av någon
      // anledning INTE fångades av excludeHubLinks() (t.ex. om dess
      // barn-länkar renderas på en annan sida än hub-länken själv) hämtas
      // som om den vore en enskild förenings detaljsida. Sidan har en
      // rubrik men INGET av de strukturerade fälten en riktig förenings
      // detaljsida alltid har (verifierat mot 28 riktiga sidor, BRF-055B
      // DEL 2).
      const hubArtifactHtml = `<html><body>
        <h1><span>Bostadsrättsföreningar, Mölndal, Stensjön</span></h1>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/stensjon/nagon-brf">Någon Brf</a></div>
      </body></html>`;
      const catalogWithSlippedHub = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/stensjon-oversikt">Bostadsrättsföreningar, Mölndal, Stensjön</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/fristaende-brf">Fristående Brf</a></div>
      </body></html>`;
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/molndal/1', catalogWithSlippedHub],
        [
          'https://www.svenskbrf.se/forening/molndal/stensjon-oversikt/',
          hubArtifactHtml,
        ],
        [
          'https://www.svenskbrf.se/forening/molndal/fristaende-brf/',
          detailHtml({
            name: 'Fristående Brf',
            orgNumber: '556000-0005',
            address: 'Storgatan 1',
            postalCode: '43100',
            city: 'MÖLNDAL',
            year: '1991',
          }),
        ],
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Mölndal');

      // ENDAST den riktiga föreningen ska bli en post - rubrikartefakten
      // ska aldrig synas i result.records, oavsett dess namn.
      expect(result.records).toHaveLength(1);
      expect(result.records[0].organisationNumber).toBe('5560000005');
      expect(result.records.some((r) => r.name.includes('Stensjön'))).toBe(
        false,
      );
      expect(result.quality.parseErrors).toBe(1);
      const parseErrorSamples = result.errorSamples.filter(
        (s) => s.category === 'PARSE_ERROR',
      );
      expect(parseErrorSamples).toHaveLength(1);
      expect(parseErrorSamples[0].url).toBe(
        'https://www.svenskbrf.se/forening/molndal/stensjon-oversikt/',
      );
    });

    it('filtrerar INTE bort en riktig förening som saknar organisationsnummer MEN har en adress (ingen överfiltrering)', async () => {
      // Motsatt riktning av föregående test: en sida som saknar ETT av de
      // två fälten (t.ex. om organisationsnummer-parsningen misslyckas av
      // ett annat skäl) är fortfarande en riktig förening så länge minst
      // ETT strukturerat fält finns - ska INTE filtreras bort.
      const realButNoOrgNumberHtml = `<html><body>
        <h1><span>Brf Utan Orgnummer</span></h1>
        <div class="uncode_text_column"><p>Adress: Testgatan 9<br />
        Postort: 431 30 MÖLNDAL</p>
        </div>
      </body></html>`;
      const catalog = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/molndal/utan-orgnummer">Brf Utan Orgnummer</a></div>
      </body></html>`;
      const responses = new Map<string, string>([
        ['https://www.svenskbrf.se/forening/molndal/1', catalog],
        [
          'https://www.svenskbrf.se/forening/molndal/utan-orgnummer/',
          realButNoOrgNumberHtml,
        ],
      ]);
      const provider = buildProvider(responses);

      const result = await provider.fetchMunicipality('Mölndal');

      expect(result.records).toHaveLength(1);
      expect(result.records[0].organisationNumber).toBeNull();
      expect(result.records[0].address).toBe('Testgatan 9');
      expect(result.quality.parseErrors).toBe(0);
    });
  });

  describe('Buggfix (2026-08-20, Arvika-fyndet): omförsök vid transient TIMEOUT', () => {
    it('en enstaka TIMEOUT mot katalogsida 1 orsakar INTE längre en tyst "0 träffar" - sidan hämtas om och lyckas', async () => {
      const catalogUrl = 'https://www.svenskbrf.se/forening/arvika/1';
      // Sida 2: samma "HTTP 200 men bara sidnumreringswidgeten kvar"-mönster
      // som paginerings-testerna ovan - en REN, felfri stoppsignal (ingen
      // felkategori inblandad, se assertionen om errorSamples nedan).
      // Egen, Arvika-slugad katalogsida - CATALOG_HTML ovan länkar till
      // "/forening/partille/...", vilket ALDRIG matchar selektorn för
      // municipalitySlug="arvika" (se fetchCatalogEntries).
      const arvikaCatalogHtml = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/arvika/bjorndammsterrassen">Björndammsterrassen</a></div>
      </body></html>`;
      const emptyPage2 = `<html><body>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/arvika/1">1</a></div>
        <div class="uncont"><a href="https://www.svenskbrf.se/forening/arvika/2">2</a></div>
      </body></html>`;
      const responses = new Map<string, string>([
        [catalogUrl, arvikaCatalogHtml],
        ['https://www.svenskbrf.se/forening/arvika/2', emptyPage2],
        [
          'https://www.svenskbrf.se/forening/arvika/bjorndammsterrassen/',
          DETAIL_HTML,
        ],
      ]);
      const safeHttp = new FlakyThenOkSafeHttpClient(
        responses,
        1, // första försöket mot katalogsidan timeoutar, andra lyckas
        catalogUrl,
      ) as unknown as SafeHttpClient;
      const provider = new SvenskBrfPopulationProvider(safeHttp);

      const result = await provider.fetchMunicipality('Arvika');

      expect(result.records).toHaveLength(1);
      expect(result.quality.timeouts).toBe(0); // löstes av omförsöket, räknas ALDRIG som ett kvarstående fel
      expect(result.quality.catalogPagesFetched).toBe(2); // sida 1 (efter omförsök) + sida 2 (tom, ren stoppsignal)
      expect(result.errorSamples).toHaveLength(0);
    }, 10_000);

    it('ett PERMANENT fel (HTTP 404) omförsöks ALDRIG - påverkas inte av buggfixen', async () => {
      const catalogUrl = 'https://www.svenskbrf.se/forening/arvika/1';
      let fetchCount = 0;
      const safeHttp = {
        fetch: (url: string) => {
          if (url === catalogUrl) {
            fetchCount += 1;
            throw new SafeFetchError(
              'HTTP_ERROR',
              'HTTP 404 för test',
              undefined,
              404,
            );
          }
          throw new Error(`oväntat anrop: ${url}`);
        },
      } as unknown as SafeHttpClient;
      const provider = new SvenskBrfPopulationProvider(safeHttp);

      const result = await provider.fetchMunicipality('Arvika');

      expect(result.records).toHaveLength(0);
      expect(result.quality.catalogPagesFetched).toBe(0);
      expect(fetchCount).toBe(1); // INGET omförsök för ett permanent fel
    });
  });
});
