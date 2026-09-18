import {
  mapAvailabilityToStatus,
  parseBjurforsListing,
  parseSekAmount,
} from './bjurfors-listing-parser';

/**
 * Fixturen speglar den VERKLIGA strukturen på en Bjurfors-annonssida
 * (kontrollerad mot Parkvägen 6, Sävedalen): ett schema.org-block med
 * availability/datePosted/adress, plus `.o-columns__chunk`-block med `h3` och
 * antingen `dl.c-details` eller fritext.
 */
const LISTING_URL =
  'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/';

function buildListingHtml(overrides: {
  availability?: string;
  datePosted?: string;
  brfName?: string;
  telecom?: string;
  feeLine?: string;
  footnote?: string;
  documents?: string[];
}): string {
  const documents = (
    overrides.documents ?? [
      '/contentassets/abc/stadgar.pdf',
      '/contentassets/abc/arsredovisning-ar-2025.pdf',
    ]
  )
    .map(
      (href) =>
        `<li><a href="${href}" rel="nofollow">${href.split('/').pop()}</a></li>`,
    )
    .join('');
  return `<html><body>
    <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"RealEstateListing",
     "name":"Parkvägen 6",
     "url":"${LISTING_URL}",
     "datePosted":"${overrides.datePosted ?? '2026-08-31'}",
     "offers":{"@type":"Offer",
       "availability":"${overrides.availability ?? 'https://schema.org/PreOrder'}",
       "itemOffered":{"@type":"Apartment","address":{"@type":"PostalAddress",
         "streetAddress":"Parkvägen 6","postalCode":"433 61",
         "addressLocality":"SÄVEDALEN","addressCountry":"SE"}}}}
    </script>
    <p>${overrides.feeLine ?? 'Avgift: 4&nbsp;378 kr*'}</p>
    <p>*${overrides.footnote ?? 'Inkl värme, vatten, parkering med laddbox (exklusive laddning) och fiber.'}</p>
    <div class="o-columns__chunk">
      <h3 class="h2">TV/bredband</h3>
      <p>${overrides.telecom ?? 'Internet: Fiber via Bahnhof, 1 000 Mb'}</p>
    </div>
    <div class="o-columns__chunk o-columns__chunk--full-width">
      <h3 class="h2">Bostadsrättsförening</h3>
      <dl class="c-details">
        <dt class=""><span>Namn</span></dt>
        <dd>${overrides.brfName ?? 'Göteborgsvägen 43'}</dd>
        <dt class=""><span>Organisationsform/typ</span></dt>
        <dd>Bostadsrättsförening</dd>
      </dl>
    </div>
    <div class="o-columns__chunk" id="dokument">
      <h3 class="h2">Dokument</h3>
      <ul>${documents}</ul>
    </div>
  </body></html>`;
}

describe('mapAvailabilityToStatus', () => {
  it('DEL 9: härleder status ur sidans strukturerade data', () => {
    expect(mapAvailabilityToStatus('https://schema.org/InStock')).toBe(
      'ACTIVE',
    );
    expect(mapAvailabilityToStatus('https://schema.org/PreOrder')).toBe(
      'PA_FORHAND',
    );
    expect(mapAvailabilityToStatus('https://schema.org/SoldOut')).toBe(
      'SOLD_HISTORICAL',
    );
  });

  it('okänt värde blir UNKNOWN i stället för en gissad status', () => {
    expect(mapAvailabilityToStatus('https://schema.org/NågotNytt')).toBe(
      'UNKNOWN',
    );
    expect(mapAvailabilityToStatus(null)).toBe('UNKNOWN');
  });
});

describe('parseSekAmount', () => {
  it('läser belopp med svenska tusentalsavgränsare', () => {
    expect(parseSekAmount('4 378 kr')).toBe(4378);
    expect(parseSekAmount('1\u00A0480 kr')).toBe(1480);
    expect(parseSekAmount('inget belopp')).toBeNull();
  });
});

describe('parseBjurforsListing', () => {
  it('läser strukturerad data, föreningsnamn, telekomtext och avgift', () => {
    const parsed = parseBjurforsListing(buildListingHtml({}), LISTING_URL);
    expect(parsed.status).toBe('PA_FORHAND');
    expect(parsed.rawAvailability).toBe('https://schema.org/PreOrder');
    expect(parsed.streetAddress).toBe('Parkvägen 6');
    expect(parsed.postalCode).toBe('433 61');
    expect(parsed.locality).toBe('SÄVEDALEN');
    expect(parsed.statedBrfName).toBe('Göteborgsvägen 43');
    expect(parsed.telecomText).toContain('Fiber via Bahnhof');
    expect(parsed.monthlyFeeSek).toBe(4378);
    expect(parsed.feeFootnote).toContain('fiber');
  });

  it('DEL 24: listingDate är annonsens publiceringsdatum, aldrig hämtningstiden', () => {
    const parsed = parseBjurforsListing(
      buildListingHtml({ datePosted: '2026-07-01' }),
      LISTING_URL,
    );
    expect(parsed.listingDate?.toISOString().slice(0, 10)).toBe('2026-07-01');
  });

  it('DEL 26: samlar dokumentlänkar och gör dem absoluta', () => {
    const parsed = parseBjurforsListing(buildListingHtml({}), LISTING_URL);
    expect(parsed.documents).toHaveLength(2);
    expect(parsed.documents.map((d) => d.url)).toContain(
      'https://www.bjurfors.se/contentassets/abc/arsredovisning-ar-2025.pdf',
    );
  });

  it('dedupliceras när samma dokument länkas två gånger', () => {
    const parsed = parseBjurforsListing(
      buildListingHtml({
        documents: [
          '/contentassets/abc/stadgar.pdf',
          '/contentassets/abc/stadgar.pdf',
        ],
      }),
      LISTING_URL,
    );
    expect(parsed.documents).toHaveLength(1);
  });

  it('en trasig JSON-LD fäller inte hela parsningen', () => {
    const html = `<html><body>
      <script type="application/ld+json">{ trasig json </script>
      <div class="o-columns__chunk"><h3>TV/bredband</h3><p>Bredband via Telia</p></div>
    </body></html>`;
    const parsed = parseBjurforsListing(html, LISTING_URL);
    expect(parsed.status).toBe('UNKNOWN');
    expect(parsed.telecomText).toBe('Bredband via Telia');
  });

  it('saknas telekom- och föreningsblock returneras null, aldrig en gissning', () => {
    const html = `<html><body><div class="o-columns__chunk"><h3>Parkering</h3><p>Ja</p></div></body></html>`;
    const parsed = parseBjurforsListing(html, LISTING_URL);
    expect(parsed.telecomText).toBeNull();
    expect(parsed.statedBrfName).toBeNull();
    expect(parsed.documents).toEqual([]);
  });
});
