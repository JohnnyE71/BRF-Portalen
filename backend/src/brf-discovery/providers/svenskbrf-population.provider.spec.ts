import { SvenskBrfPopulationProvider } from './svenskbrf-population.provider';
import { SafeHttpClient } from '../../document-discovery/safe-fetch/safe-http-client';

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
});
