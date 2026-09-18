import { ExternalSourceFieldName } from '../../generated/prisma/client';
import {
  extractAllEmails,
  extractGenericFields,
  GenericExtractionInput,
} from './generic-field-extractor';
import { parsePageContent } from './page-content-parser';

function fieldValue(
  results: { fieldName: ExternalSourceFieldName; rawValue: string }[],
  fieldName: ExternalSourceFieldName,
): string | undefined {
  return results.find((r) => r.fieldName === fieldName)?.rawValue;
}

/** Kör hela HTML → parsePageContent → extractGenericFields-kedjan, som crawl-tjänsten gör i produktion. */
function extractFromHtml(html: string, baseUrl = 'http://example.test') {
  const parsed = parsePageContent(html, baseUrl);
  return extractGenericFields(parsed);
}

function emptyInput(
  overrides: Partial<GenericExtractionInput>,
): GenericExtractionInput {
  return { pageText: '', blocks: [], links: [], ...overrides };
}

describe('extractGenericFields', () => {
  it('extraherar e-post från mailto-länk (prioriteras över fri text)', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText: 'Kontakta oss på info@fel-adress.se om du vill.',
        links: [{ href: 'mailto:styrelsen@brf-exempel.se', text: 'Mejla oss' }],
      }),
    );
    expect(fieldValue(results, ExternalSourceFieldName.EMAIL)).toBe(
      'styrelsen@brf-exempel.se',
    );
  });

  it('extraherar telefonnummer från tel-länk', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText: 'Ring oss gärna.',
        links: [{ href: 'tel:031-123456', text: 'Ring' }],
      }),
    );
    expect(fieldValue(results, ExternalSourceFieldName.PHONE)).toBe(
      '031-123456',
    );
  });

  it('extraherar lägenhetsantal', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText: 'Föreningen har 84 lägenheter fördelat på fyra hus.',
      }),
    );
    expect(fieldValue(results, ExternalSourceFieldName.APARTMENT_COUNT)).toBe(
      '84',
    );
  });

  it('extraherar byggår', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText: 'Huset har byggår 1987 och är fint underhållet.',
      }),
    );
    expect(fieldValue(results, ExternalSourceFieldName.BUILD_YEAR)).toBe(
      '1987',
    );
  });

  it('extraherar bredbandsleverantör när den nämns nära "bredband"', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText:
          'Föreningen har gruppavtal för bredband med Bahnhof, 250/100 Mbit/s.',
      }),
    );
    expect(
      fieldValue(results, ExternalSourceFieldName.BROADBAND_PROVIDER),
    ).toBe('Bahnhof');
    expect(
      fieldValue(results, ExternalSourceFieldName.BROADBAND_SPEED),
    ).toContain('Mbit');
  });

  it('extraherar inte en leverantör som nämns utan bredband/internet-kontext', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText:
          'Bahnhof är en ort i Tyskland som nämns i ett annat sammanhang.',
      }),
    );
    expect(
      fieldValue(results, ExternalSourceFieldName.BROADBAND_PROVIDER),
    ).toBeUndefined();
  });

  it('extraherar länk till årsredovisning respektive stadgar', () => {
    const results = extractGenericFields(
      emptyInput({
        links: [
          {
            href: '/dokument/arsredovisning-2025.pdf',
            text: 'Årsredovisning 2025',
          },
          { href: '/dokument/stadgar.pdf', text: 'Stadgar' },
          { href: '/dokument/protokoll.pdf', text: 'Protokoll' },
        ],
      }),
    );
    expect(
      fieldValue(results, ExternalSourceFieldName.ANNUAL_REPORT_LINK),
    ).toBe('/dokument/arsredovisning-2025.pdf');
    expect(fieldValue(results, ExternalSourceFieldName.BYLAWS_LINK)).toBe(
      '/dokument/stadgar.pdf',
    );
  });

  it('returnerar tom lista när sidan saknar identifierbara fält', () => {
    const results = extractGenericFields(
      emptyInput({
        pageText:
          'Detta är en helt orelaterad text utan några av de sökta fälten.',
      }),
    );
    expect(results).toEqual([]);
  });

  it('trunkerar mycket långa träffar', () => {
    const results = extractFromHtml(
      `<html><body><p>Det finns parkering ${'x'.repeat(300)}.</p></body></html>`,
    );
    const parking = fieldValue(results, ExternalSourceFieldName.PARKING);
    expect(parking).toBeDefined();
    expect(parking!.length).toBeLessThanOrEqual(201);
  });

  // -------------------------------------------------------------------
  // BRF-015 DEL A: regressionstester mot de VERKLIGA brusmönster piloten
  // hittade (brfantennen.se, breitenfeld.se, jakten.nu, allabrf.se).
  // -------------------------------------------------------------------

  it('regression (brfantennen.se): en nav-meny med "Renovering"/"Parkering" som enskilda menyord blandas inte ihop med riktigt innehåll', () => {
    const html = `<html><body>
      <nav><ul><li>Renovering</li><li>Parkering</li><li>Nycklar</li><li>Blanketter</li><li>Tvätt</li></ul></nav>
      <main>
        <p>Föreningen genomförde stambyte 2015 i hela fastigheten.</p>
        <p>Det finns gott om garage och parkeringsplatser för medlemmar att hyra.</p>
      </main>
    </body></html>`;
    const results = extractFromHtml(html);

    expect(fieldValue(results, ExternalSourceFieldName.RENOVATION_INFO)).toBe(
      'Föreningen genomförde stambyte 2015 i hela fastigheten.',
    );
    expect(fieldValue(results, ExternalSourceFieldName.PARKING)).toBe(
      'Det finns gott om garage och parkeringsplatser för medlemmar att hyra.',
    );
    // Menyorden ska INTE ha smält ihop till brus i något av fälten.
    expect(fieldValue(results, ExternalSourceFieldName.PARKING)).not.toContain(
      'Nycklar',
    );
    expect(
      fieldValue(results, ExternalSourceFieldName.RENOVATION_INFO),
    ).not.toContain('Tvätt');
  });

  it('regression (breitenfeld.se): en parkeringsmening i ett separat stycke drar inte med sig ett tidigare, orelaterat stycke', () => {
    const html = `<html><body>
      <p>Är du intresserad av att läsa mer om vad som beslutades kan du följa länken nedan till protokollet från årsstämman.</p>
      <p>Under årsmötet röstade majoriteten för att installera laddboxar i vårt garage.</p>
    </body></html>`;
    const results = extractFromHtml(html);

    const parking = fieldValue(results, ExternalSourceFieldName.PARKING);
    expect(parking).toBe(
      'Under årsmötet röstade majoriteten för att installera laddboxar i vårt garage.',
    );
    expect(parking).not.toContain('årsstämman');
  });

  it('regression (jakten.nu): sidfot/formulärmeddelande och navigationsmeny läcker inte in i PARKING', () => {
    const html = `<html><body>
      <div>Tack!</div>
      <nav><ul><li>Om föreningen</li><li>För mäklare &amp; spekulanter</li><li>Kontakt</li></ul></nav>
      <footer><p>Brf Jakten – Masthuggets pärla. Primär meny Meny Sök efter:</p></footer>
      <main><p>Föreningen har åtta parkeringsplatser att hyra i mån av tillgång.</p></main>
    </body></html>`;
    const results = extractFromHtml(html);

    expect(fieldValue(results, ExternalSourceFieldName.PARKING)).toBe(
      'Föreningen har åtta parkeringsplatser att hyra i mån av tillgång.',
    );
  });

  it('regression (allabrf.se): en meny med sakord ("...ekonomi", "...verktyg", "Juridik") ger inte ett falskt MANAGING_AGENT-fynd', () => {
    const html = `<html><body>
      <aside class="menu"><ul><li>Löpande ekonomi</li><li>Digitala verktyg</li><li>Juridik</li></ul></aside>
      <main><p>Detaljer om föreningen visas nedan.</p></main>
    </body></html>`;
    const results = extractFromHtml(html);

    expect(
      fieldValue(results, ExternalSourceFieldName.MANAGING_AGENT),
    ).toBeUndefined();
  });

  it('MANAGING_AGENT: en dt/dd-labelstruktur (t.ex. en faktaruta) prioriteras och ger ett rent värde', () => {
    const html =
      '<html><body><dl><dt>Förvaltare</dt><dd>Riksbyggen</dd></dl></body></html>';
    const results = extractFromHtml(html);
    expect(fieldValue(results, ExternalSourceFieldName.MANAGING_AGENT)).toBe(
      'Riksbyggen',
    );
  });

  it('MANAGING_AGENT: triggerfrasen fungerar fortfarande i löpande text (fallback utan label/value-struktur)', () => {
    const html =
      '<html><body><p>Föreningen förvaltas av HSB sedan 2010.</p></body></html>';
    const results = extractFromHtml(html);
    expect(fieldValue(results, ExternalSourceFieldName.MANAGING_AGENT)).toBe(
      'HSB sedan 2010.',
    );
  });
});

// ---------------------------------------------------------------------
// BRF-048 DEL 9: två verkliga, bekräftade extraktionsartefakter hittade i
// en 80-BRF-kontrollerad discoverykörning - dels en girig toppdomän som
// svalde in nästa etikett-ord utan mellanslag, dels en icke-avkodad
// mailto:-länk med en bokstavlig "%20". Se generic-field-extractor.ts:s
// filkommentarer för den fullständiga motiveringen.
// ---------------------------------------------------------------------
describe('extractAllEmails', () => {
  function input(
    overrides: Partial<GenericExtractionInput>,
  ): GenericExtractionInput {
    return { pageText: '', blocks: [], links: [], ...overrides };
  }

  it('det verkliga Brf Göteborgshus 37-fyndet: toppdomänen sväljer INTE in ett sammanhängande efterföljande etikett-ord ("styrelsen@37an.netBrev")', () => {
    const results = extractAllEmails(
      input({
        blocks: [{ text: 'styrelsen@37an.netBrev', lines: [], linkTexts: [] }],
      }),
    );
    expect(results.map((r) => r.value)).toEqual(['styrelsen@37an.net']);
  });

  it('samma artefaktmönster för en annan etikett ("lokal@37an.netTelefon")', () => {
    const results = extractAllEmails(
      input({
        blocks: [{ text: 'lokal@37an.netTelefon', lines: [], linkTexts: [] }],
      }),
    );
    expect(results.map((r) => r.value)).toEqual(['lokal@37an.net']);
  });

  it('en legitim adress med en gemen toppdomän förkortas INTE (ingen regression)', () => {
    const results = extractAllEmails(
      input({
        blocks: [
          {
            text: 'Kontakta styrelsen@brf20.se för frågor.',
            lines: [],
            linkTexts: [],
          },
        ],
      }),
    );
    expect(results.map((r) => r.value)).toEqual(['styrelsen@brf20.se']);
  });

  it('det verkliga HSB Grevegården-fyndet: en URL-kodad mellanslagsprefix i en mailto-länk avkodas bort ("%20info@...")', () => {
    const results = extractAllEmails(
      input({
        links: [{ href: 'mailto:%20info@brfgrevegarden.se', text: 'Info' }],
      }),
    );
    expect(results.map((r) => r.value)).toEqual(['info@brfgrevegarden.se']);
  });

  it('en trasig URL-kodning i en mailto-länk kraschar inte - faller tillbaka till rävärdet', () => {
    const results = extractAllEmails(
      input({
        links: [{ href: 'mailto:info@brf.se%', text: 'Info' }],
      }),
    );
    expect(results).toHaveLength(1);
  });
});
