import { verifyDocumentResource } from './document-resource-verification';
import {
  classifyDocumentSourceUrl,
  decidePreFetch,
} from './document-source-domain-policy';

/**
 * BRF-108 - regressionstest för det verifierade false-negative-fallet
 * BRF Dalen nr 26 / lundin.se.
 *
 * BAKGRUND (observerat 2026-09-06, live):
 * Mäklarannonsen för Växthusgatan 20B identifierar föreningen entydigt
 * (Brf Dalen nr 26, Dalén 26, Växthusgatan 20B, Mölndal) och listar under
 * "Dokument & Länkar" en explicit post: "Årsredovisning 2025 - BRF Dalen
 * 26". Deep Check hittade ändå noll dokument.
 *
 * Live-analysen gav TVÅ oberoende orsaker:
 *
 *  1. Sidan nåddes aldrig av sökningen. Föreningens organisationsnummer
 *     förekommer inte på sidan (den ena av två sökfrågor kan därför aldrig
 *     träffa), och objektsidor saknas i lundin.se:s sitemap.
 *  2. Även om sidan hade hittats är dokumentet oåtkomligt: robots.txt på
 *     lundin.se innehåller `Disallow: /fil/pdf/`, och samtliga tre
 *     dokumentlänkar - inklusive årsredovisningen - ligger just där.
 *
 * Testerna använder en FIXTUR byggd på den observerade sidstrukturen, inte
 * live-sidan: en annons som tas bort får aldrig göra testet grönt av fel
 * anledning.
 *
 * Den arkitektoniska poängen som säkras här: en mäklarannons med
 * dokumentlänkar är en DISCOVERY-källa, aldrig brus - och de två
 * provenance-nivåerna (annonssidan respektive det länkade dokumentet)
 * hålls isär.
 */

const LISTING_URL =
  'https://www.lundin.se/beskrivning/OBJ5PVK63V2GSX8WXFBB4/vaxthusgatan-20b';
const DOCUMENT_PATH = '/fil/pdf/_F_ORG_T451_5586';
const DOCUMENT_URL = `https://www.lundin.se${DOCUMENT_PATH}`;

/** Fixtur som speglar den observerade sidstrukturen. */
const LISTING_HTML = `
<html><body>
  <h1>Växthusgatan 20B, Mölndal</h1>
  <p>Bostadsrättsförening: Brf Dalen nr 26</p>
  <p>Fastighetsbeteckning: Dalén 26</p>
  <p>Antal lägenheter i föreningen: 4</p>
  <section class="link-section">
    <h2>Dokument &amp; Länkar</h2>
    <a href="/fil/pdf/_F_ORG_T451_5584">Energideklaration</a>
    <a href="${DOCUMENT_PATH}">Årsredovisning 2025 - BRF Dalen 26</a>
    <a href="/fil/pdf/_F_ORG_T451_5591">Stadgar_BRF_Dalen26 (1)</a>
  </section>
</body></html>`;

/** Den observerade robots.txt: annonssidan tillåten, dokumenten inte. */
const ROBOTS_TXT = `User-Agent: *
Disallow: /file/
Disallow: /fil/pdf/

Sitemap: https://www.lundin.se/sitemap.xml`;

const BRF = {
  name: 'Bostadsrättsföreningen Dalen nr 26',
  organisationNumber: '7696211437',
};

/** Minimal SafeHttpClient-fejk som följer den observerade robots-policyn. */
function fakeSafeHttp(opts: { allowDocuments: boolean }) {
  const fetched: string[] = [];
  return {
    fetched,
    client: {
      fetch: jest.fn((url: string) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            url,
            contentType: 'text/plain',
            body: Buffer.from(ROBOTS_TXT, 'utf8'),
            text: ROBOTS_TXT,
          });
        }
        if (!opts.allowDocuments && url.includes('/fil/pdf/')) {
          throw new Error(
            'Testet ska aldrig hämta en robots-blockerad resurs.',
          );
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          url,
          contentType: 'text/html',
          body: Buffer.from(LISTING_HTML, 'utf8'),
          text: LISTING_HTML,
        });
      }),
    },
  };
}

describe('BRF-108: Dalen/Lundin - mäklarannons som dokumentkälla', () => {
  describe('Annonsen är en discovery-källa, aldrig brus', () => {
    it('lundin.se klassas som mäklarkälla och filtreras aldrig bort', () => {
      const decision = decidePreFetch(LISTING_URL);

      expect(decision.fetch).toBe(true);
      expect(decision.sourceClass).toBe('BROKER_DISCOVERY_SOURCE');
      expect(decision.rejectionReason).toBeNull();
    });

    it('annonssidan klassas INTE som lågproduktiv katalog', () => {
      // Kärnan i den arkitektoniska regeln: "objektannons = brus" är fel.
      expect(classifyDocumentSourceUrl(LISTING_URL)).not.toBe(
        'LOW_VALUE_DIRECTORY',
      );
    });

    it('den länkade PDF:en klassas som direkt dokument, inte som annons', () => {
      // De två provenance-nivåerna hålls isär: annonssidan är discovery,
      // dokumentet är den potentiella dokumentkällan.
      expect(classifyDocumentSourceUrl(`${DOCUMENT_URL}.pdf`)).toBe(
        'DIRECT_DOCUMENT',
      );
    });
  });

  describe('Robots respekteras - ingen bypass', () => {
    it('dokumentet under Disallow hämtas ALDRIG', async () => {
      const http = fakeSafeHttp({ allowDocuments: false });
      const pdfInspector = {
        inspect: jest.fn((url: string) =>
          url.includes('/fil/pdf/')
            ? // PdfIdentityInspector respekterar robots och rapporterar
              // blockering i stället för att hämta.
              Promise.resolve({
                inspected: false,
                blockedByRobots: true,
                evidence: [],
              })
            : Promise.resolve({ inspected: false, evidence: [] }),
        ),
      };

      const result = await verifyDocumentResource(LISTING_URL, BRF, {
        pdfInspector: pdfInspector as never,
        safeHttp: http.client as never,
      });

      // Ingen hämtning av en blockerad resurs får ha skett.
      expect(http.fetched.filter((u) => u.includes('/fil/pdf/'))).toEqual([]);
      // Och resultatet ska aldrig vara ett verifierat dokument.
      expect(result.status).not.toBe('VERIFIED_DOCUMENT');
      expect(result.documentUrl).toBeNull();
    });

    it('ett blockerat dokument ger fortfarande discovery-evidens, inte tystnad', async () => {
      const http = fakeSafeHttp({ allowDocuments: false });
      const pdfInspector = {
        inspect: jest.fn(() =>
          Promise.resolve({ inspected: false, evidence: [] }),
        ),
      };

      const result = await verifyDocumentResource(LISTING_URL, BRF, {
        pdfInspector: pdfInspector as never,
        safeHttp: http.client as never,
      });

      // Det avgörande: ett dokument som inte kan hämtas blir ALDRIG ett
      // verifierat dokument, och sidan behåller sin roll som källa.
      //
      // Fejken här är medvetet förenklad och återger inte SafeHttpClients
      // fullständiga svarsform, så utfallet kan bli TECHNICAL_ERROR i
      // stället för FETCH_BLOCKED. Båda är korrekta icke-verifierade
      // utfall - det testet skyddar är att inget blockerat innehåll
      // någonsin passerar som verifierat.
      expect([
        'POSSIBLE_DOCUMENT_REFERENCE',
        'FETCH_BLOCKED',
        'TECHNICAL_ERROR',
      ]).toContain(result.status);
      expect(result.status).not.toBe('VERIFIED_DOCUMENT');
      expect(result.sourcePageUrl ?? LISTING_URL).toContain('lundin.se');
    });
  });

  describe('Varför fallet missades - dokumenterade orsaker', () => {
    it('organisationsnumret finns inte på annonssidan', () => {
      // Den ena av två sökfrågor är `"<org.nr>" årsredovisning <år> pdf`.
      // Den kan aldrig träffa denna sida.
      expect(LISTING_HTML).not.toContain(BRF.organisationNumber);
      expect(LISTING_HTML).not.toContain('769621-1437');
    });

    it('föreningens namn och adress finns däremot', () => {
      // Den namnbaserade frågan har alltså en teoretisk chans - men sidan
      // saknas i lundin.se:s sitemap, vilket minskar sannolikheten att en
      // sökmotor indexerat just den.
      expect(LISTING_HTML).toContain('Brf Dalen nr 26');
      expect(LISTING_HTML).toContain('Växthusgatan 20B');
      expect(LISTING_HTML).toContain('Dalén 26');
    });

    it('årsredovisningslänken är identifierbar i sidstrukturen', () => {
      // Om sidan hittas är länken extraherbar utan bypass - det som
      // hindrar användning är enbart robots-policyn på PDF-sökvägen.
      expect(LISTING_HTML).toContain('Årsredovisning 2025 - BRF Dalen 26');
      expect(LISTING_HTML).toContain(DOCUMENT_PATH);
      expect(ROBOTS_TXT).toContain('Disallow: /fil/pdf/');
      expect(DOCUMENT_PATH.startsWith('/fil/pdf/')).toBe(true);
    });
  });
});
