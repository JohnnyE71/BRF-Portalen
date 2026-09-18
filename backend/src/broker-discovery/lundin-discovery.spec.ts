import { RobotsTxtRules } from '../document-discovery/providers/robots-txt';
import { classifyBrokerDocument } from './broker-document-classification';
import {
  matchListingAgainstRegister,
  selectPrimaryMatch,
} from './bjurfors-brf-matching';
import {
  extractLundinDocumentLinks,
  extractLundinStatedBrfName,
  extractLundinStatedBrfNames,
  parseLundinListing,
} from './lundin-listing-parser';
import { normalizeBrfName } from '../document-discovery/broker-municipality-discovery-logic';
import {
  extractLundinListingLinks,
  parseLundinSitemap,
  resolveLundinAreas,
} from './lundin-sitemap';

/**
 * BRF-115: Lundin-connectorn. Fixturerna speglar den riktiga markupen på
 * lundin.se (läst 2026-09-07): sitemap med bara områdessidor, områdessida
 * med `/beskrivning/<id>/<adress>`-länkar, annons med `<h1>`-adress,
 * `class="assoc"><i>Brf ...</i>` och `a.doc-lnk`-dokument under `/fil/pdf/`.
 * Inga riktiga personer; föreningsnamnet i fixturen är påhittat.
 */
const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://www.lundin.se/</loc></url>
  <url><loc>https://www.lundin.se/tillsalu</loc></url>
  <url><loc>https://www.lundin.se/omrade/innerstaden</loc></url>
  <url><loc>https://www.lundin.se/omrade/hisingen</loc></url>
  <url><loc>https://www.lundin.se/omrade/molndal</loc></url>
  <url><loc>https://www.lundin.se/omrade/partille</loc></url>
  <url><loc>https://www.lundin.se/omrade/marstrand-kungalv</loc></url>
  <url><loc>https://www.lundin.se/karriar/maklare</loc></url>
</urlset>`;

const AREA_PAGE = `<html><body>
<article class="object-block grid"><a href="/beskrivning/OBJ1AAA/prytzgatan-29" alt=""><figure></figure></a></article>
<article class="object-block grid"><a href="/beskrivning/OBJ2BBB/testgatan-20b" alt=""><figure></figure></a></article>
<a href="/beskrivning/OBJ2BBB/testgatan-20b">dubblett</a>
<a href="https://www.lundin.se/beskrivning/cmvilla3CCC/boregatan-6/">villa</a>
<a href="/omrade/molndal">område</a>
</body></html>`;

const LISTING = `<html><head>
<title>M&#246;lndals Innerstad, 132 kvm, Testgatan 20B - Lundin Fastighetsbyr&#229;</title>
</head><body>
<span>V&#228;lkommen till</span> <h1 data-aos="fade-up">Testgatan 20B</h1>
<div class="assoc"><i>Brf Test&#229;sen nr 7</i>. F&#246;reningen &#228;r en &#228;kta bostadsr&#228;ttsf&#246;rening.</div>
<div><span class="heading">Allm&#228;nt om f&#246;reningen:</span><span>Brf Test&#229;sen nr 7 &#228;ger och f&#246;rvaltar fastigheten.</span></div>
<div class="section-text" style="display: none;"><div class="linkblock documentlist">
  <a href="/fil/pdf/_F_ORG_T1_1" target="_blank" rel="noopener" class="doc-lnk" title="Energideklaration"><img src="/assets/images/ico_doclink.svg" /> <span>Energideklaration</span></a>
  <a href="/fil/pdf/_F_ORG_T1_2" target="_blank" rel="noopener" class="doc-lnk" title="&#197;rsredovisning 2025 - BRF Test&#229;sen 7"><img src="/assets/images/ico_doclink.svg" /> <span>&#197;rsredovisning 2025 - BRF Test&#229;sen 7</span></a>
  <a href="/fil/pdf/_F_ORG_T1_3" target="_blank" rel="noopener" class="doc-lnk" title="Stadgar_BRF_Testasen7 (1)"><img src="/assets/images/ico_doclink.svg" /> <span>Stadgar_BRF_Testasen7 (1)</span></a>
</div></div>
</body></html>`;

const LISTING_WITHOUT_DOCUMENTS = `<html><head><title>Kungsbacka, 80 kvm, Annangatan 3 - Lundin</title></head><body>
<h1>Annangatan 3</h1><div class="assoc"><i>Brf Annan</i></div>
<p>Kontakta m&#228;klaren f&#246;r &#229;rsredovisning och stadgar.</p>
<a href="/kontakt">Kontakt</a></body></html>`;

// lundin.se robots.txt (2026-09-07): Disallow: /file/ och /fil/pdf/
const ROBOTS = new RobotsTxtRules([
  { pattern: '/file/', allow: false },
  { pattern: '/fil/pdf/', allow: false },
]);

describe('BRF-115 Lundin - sitemap och områdessidor', () => {
  it('sitemapen ger enbart områdessidor; kommunen löses via partens egna slugs (exakt, suffix, Göteborgs stadsdelar)', () => {
    const entries = parseLundinSitemap(SITEMAP);
    expect(
      entries.filter((e) => e.kind === 'AREA').map((e) => e.areaSlug),
    ).toEqual([
      'innerstaden',
      'hisingen',
      'molndal',
      'partille',
      'marstrand-kungalv',
    ]);
    const molndal = resolveLundinAreas(entries, 'Mölndal');
    expect(molndal).toEqual({
      status: 'RESOLVED',
      municipalitySlug: 'molndal',
      areaUrls: ['https://www.lundin.se/omrade/molndal'],
    });
    const kungalv = resolveLundinAreas(entries, 'Kungälv');
    expect(kungalv.status).toBe('RESOLVED');
    if (kungalv.status === 'RESOLVED')
      expect(kungalv.areaUrls).toEqual([
        'https://www.lundin.se/omrade/marstrand-kungalv',
      ]);
    const goteborg = resolveLundinAreas(entries, 'Göteborg');
    expect(goteborg.status).toBe('RESOLVED');
    if (goteborg.status === 'RESOLVED')
      expect(goteborg.areaUrls.sort()).toEqual([
        'https://www.lundin.se/omrade/hisingen',
        'https://www.lundin.se/omrade/innerstaden',
      ]);
    // Ingen URL konstrueras för en kommun som saknas i sitemapen.
    expect(resolveLundinAreas(entries, 'Uppsala').status).toBe('UNAVAILABLE');
  });

  it('områdessidan ger annonslänkar med objekt-id och adress-slug, deduplicerade och absoluta', () => {
    const links = extractLundinListingLinks(AREA_PAGE);
    expect(links).toEqual([
      {
        url: 'https://www.lundin.se/beskrivning/OBJ1AAA/prytzgatan-29',
        objectId: 'OBJ1AAA',
        addressSlug: 'prytzgatan-29',
      },
      {
        url: 'https://www.lundin.se/beskrivning/OBJ2BBB/testgatan-20b',
        objectId: 'OBJ2BBB',
        addressSlug: 'testgatan-20b',
      },
      {
        url: 'https://www.lundin.se/beskrivning/cmvilla3CCC/boregatan-6',
        objectId: 'cmvilla3CCC',
        addressSlug: 'boregatan-6',
      },
    ]);
  });
});

describe('BRF-115 Lundin - annonsparser', () => {
  it('explicit dokumentlänk -> dokumentreferens med avkodad etikett; adress ur h1; förening ur assoc', () => {
    const parsed = parseLundinListing(
      LISTING,
      'https://www.lundin.se/beskrivning/OBJ2BBB/testgatan-20b',
    );
    expect(parsed.streetAddress).toBe('Testgatan 20B');
    expect(parsed.statedBrfName).toBe('Brf Teståsen nr 7');
    expect(parsed.locality).toBe('Mölndals Innerstad');
    expect(parsed.status).toBe('ACTIVE');
    expect(parsed.documents.map((d) => [d.url, d.label])).toEqual([
      ['https://www.lundin.se/fil/pdf/_F_ORG_T1_1', 'Energideklaration'],
      [
        'https://www.lundin.se/fil/pdf/_F_ORG_T1_2',
        'Årsredovisning 2025 - BRF Teståsen 7',
      ],
      [
        'https://www.lundin.se/fil/pdf/_F_ORG_T1_3',
        'Stadgar_BRF_Testasen7 (1)',
      ],
    ]);
  });

  it('negativ: annons utan dokumentlänkar ger inga dokument - text om "årsredovisning" är inget fynd', () => {
    const parsed = parseLundinListing(
      LISTING_WITHOUT_DOCUMENTS,
      'https://www.lundin.se/beskrivning/X/annangatan-3',
    );
    expect(parsed.documents).toEqual([]);
    expect(extractLundinDocumentLinks(LISTING_WITHOUT_DOCUMENTS)).toEqual([]);
    expect(parsed.statedBrfName).toBe('Brf Annan');
  });

  it('föreningsnamn faller tillbaka på dokumenttiteln "... - BRF X" när assoc/allmänt saknas', () => {
    const docs = [
      {
        url: 'https://www.lundin.se/fil/pdf/a',
        label: 'Årsredovisning 2024 - BRF Fallback 3',
      },
    ];
    expect(
      extractLundinStatedBrfName(
        '<html><body><h1>Gata 1</h1></body></html>',
        docs,
      ),
    ).toBe('BRF Fallback 3');
  });

  it('klassificering: årsredovisning 2025 under /fil/pdf/ är FUNNEN men BLOCKED_BY_ROBOTS - aldrig NOT_FOUND', () => {
    const parsed = parseLundinListing(
      LISTING,
      'https://www.lundin.se/beskrivning/OBJ2BBB/testgatan-20b',
    );
    const now = new Date('2026-09-07T12:00:00Z');
    const classified = parsed.documents.map((d) =>
      classifyBrokerDocument(d, ROBOTS, now),
    );
    const ar = classified.find((d) => d.documentType === 'ANNUAL_REPORT')!;
    expect(ar.fiscalYear).toBe(2025);
    expect(ar.access).toBe('DOCUMENT_FOUND_BUT_BLOCKED');
    expect(classified.find((d) => d.documentType === 'BYLAWS')?.access).toBe(
      'DOCUMENT_FOUND_BUT_BLOCKED',
    );
    expect(
      classified.find((d) => d.documentType === 'ENERGY_DECLARATION'),
    ).toBeDefined();
  });

  it('identitet: annonsens föreningsnamn matchar registrets "Bostadsrättsföreningen X nr N" utan registrerad gatuadress', () => {
    const parsed = parseLundinListing(
      LISTING,
      'https://www.lundin.se/beskrivning/OBJ2BBB/testgatan-20b',
    );
    const matches = matchListingAgainstRegister(
      {
        addressSlug: 'testgatan-20b',
        streetAddress: parsed.streetAddress,
        statedBrfName: parsed.statedBrfName,
        statedOrganisationNumber: parsed.statedOrganisationNumber,
        municipalityScope: 'IN_MUNICIPALITY',
      },
      [
        {
          id: 'b1',
          name: 'Bostadsrättsföreningen Teståsen nr 7',
          organisationNumber: '7696000001',
          correspondenceStreet: null,
          correspondencePostalCode: null,
          correspondencePostalCity: null,
        },
        {
          id: 'b2',
          name: 'Bostadsrättsföreningen Annan nr 2',
          organisationNumber: '7696000002',
          correspondenceStreet: null,
          correspondencePostalCode: null,
          correspondencePostalCity: null,
        },
      ],
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('b1');
    expect(['HIGH', 'MEDIUM']).toContain(primary?.level);
  });

  it('verklighetsmönster: samma förening stavas olika på sidan (assoc med accent, stycke utan, dokumenttitel utan "nr") - alla varianter prövas och registret träffas', () => {
    const html =
      '<h1>V&#228;xthusgatan 20B</h1>' +
      '<div class="assoc"><i>Brf dal&#233;n nr 26</i>. F&#246;reningen &#228;r en &#228;kta bostadsr&#228;ttsf&#246;rening.</div>' +
      '<div><span class="heading">Allm&#228;nt om f&#246;reningen:</span><span>Brf Dalen nr 26 &#228;ger och f&#246;rvaltar fastigheten Dal&#233;n 26 i M&#246;lndal.</span></div>' +
      '<a href="/fil/pdf/_F_1" class="doc-lnk" title="&#197;rsredovisning 2025 - BRF Dalen 26"><span>&#197;rsredovisning 2025 - BRF Dalen 26</span></a>';
    const docs = extractLundinDocumentLinks(html);
    expect(extractLundinStatedBrfNames(html, docs)).toEqual([
      'Brf dalén nr 26',
      'Brf Dalen nr 26',
      'BRF Dalen 26',
    ]);
    // "nr" är aldrig särskiljande; accenten är det (ingen gissning) - men en av varianterna räcker.
    expect(normalizeBrfName('BRF Dalen 26')).toBe(
      normalizeBrfName('Bostadsrättsföreningen Dalen nr 26'),
    );
    expect(normalizeBrfName('Brf dalén nr 26')).not.toBe(
      normalizeBrfName('Bostadsrättsföreningen Dalen nr 26'),
    );
    const register = [
      {
        id: 'dalen',
        name: 'Bostadsrättsföreningen Dalen nr 26',
        organisationNumber: '7696211437',
        correspondenceStreet: null,
        correspondencePostalCode: null,
        correspondencePostalCity: null,
      },
    ];
    const levels = extractLundinStatedBrfNames(html, docs).map(
      (name) =>
        selectPrimaryMatch(
          matchListingAgainstRegister(
            {
              addressSlug: 'vaxthusgatan-20b',
              streetAddress: 'Växthusgatan 20B',
              statedBrfName: name,
              statedOrganisationNumber: null,
              municipalityScope: 'IN_MUNICIPALITY',
            },
            register,
          ),
        )?.level ?? 'NO_MATCH',
    );
    expect(levels[0]).toBe('NO_MATCH');
    expect(levels.slice(1).every((l) => l === 'HIGH' || l === 'MEDIUM')).toBe(
      true,
    );
  });
});
