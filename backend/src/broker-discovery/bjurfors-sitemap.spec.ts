import {
  BJURFORS_ORIGIN,
  addressToSlug,
  classifyBjurforsUrl,
  extractListingLinksFromIndexHtml,
  municipalityNameToSlug,
  parseBjurforsSitemap,
  resolveMunicipality,
} from './bjurfors-sitemap';

const listing = (path: string, lastmod?: string) =>
  `<url><loc>${BJURFORS_ORIGIN}${path}</loc>${
    lastmod ? `<lastmod>${lastmod}</lastmod>` : ''
  }</url>`;

describe('municipalityNameToSlug', () => {
  it('translittererar svenska tecken deterministiskt', () => {
    expect(municipalityNameToSlug('Mölndal')).toBe('molndal');
    expect(municipalityNameToSlug('Göteborg')).toBe('goteborg');
    expect(municipalityNameToSlug('Härryda')).toBe('harryda');
    expect(municipalityNameToSlug('Partille')).toBe('partille');
  });

  it('bevarar siffror i en adress - "43" och "45" är skilda föreningar', () => {
    expect(addressToSlug('GÖTEBORGSVÄGEN 43')).toBe('goteborgsvagen-43');
    expect(addressToSlug('GÖTEBORGSVÄGEN 45')).toBe('goteborgsvagen-45');
    expect(addressToSlug('GÖTEBORGSVÄGEN 43')).not.toBe(
      addressToSlug('GÖTEBORGSVÄGEN 45'),
    );
  });
});

describe('classifyBjurforsUrl', () => {
  it('klassificerar på djup, inte på ordval', () => {
    expect(
      classifyBjurforsUrl(
        `${BJURFORS_ORIGIN}/sv/tillsalu/vastra-gotaland/partille/`,
      )?.kind,
    ).toBe('MUNICIPALITY_INDEX');
    expect(
      classifyBjurforsUrl(
        `${BJURFORS_ORIGIN}/sv/tillsalu/vastra-gotaland/partille/savedalen/`,
      )?.kind,
    ).toBe('AREA_INDEX');
    expect(
      classifyBjurforsUrl(
        `${BJURFORS_ORIGIN}/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/`,
      )?.kind,
    ).toBe('LISTING');
  });

  it('avvisar URL:er från andra värdnamn och andra sökvägar', () => {
    expect(
      classifyBjurforsUrl('https://example.com/sv/tillsalu/a/b/c/d/'),
    ).toBeNull();
    expect(classifyBjurforsUrl(`${BJURFORS_ORIGIN}/sv/om-oss/`)).toBeNull();
  });
});

describe('parseBjurforsSitemap', () => {
  const xml = `<?xml version="1.0"?><urlset>
    ${listing('/sv/tillsalu/vastra-gotaland/partille/', '2025-02-25T15:17:20+00:00')}
    ${listing('/sv/tillsalu/vastra-gotaland/partille/savedalen/')}
    ${listing('/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/', '2026-09-02T07:52:00+00:00')}
    ${listing('/sv/tillsalu/vastra-gotaland/molndal/bifrost/blandsadesgatan-6f/')}
    ${listing('/sv/om-oss/vara-kontor/goteborg/partille/')}
  </urlset>`;

  it('behåller bara annons-/indexposter och bevarar lastmod', () => {
    const entries = parseBjurforsSitemap(xml);
    expect(entries).toHaveLength(4);
    const parkvagen = entries.find((e) => e.addressSlug === 'parkvagen-6');
    expect(parkvagen?.kind).toBe('LISTING');
    expect(parkvagen?.municipalitySlug).toBe('partille');
    expect(parkvagen?.areaSlug).toBe('savedalen');
    expect(parkvagen?.lastModified?.toISOString()).toBe(
      '2026-09-02T07:52:00.000Z',
    );
  });

  it('sätter lastModified till null när sitemapen saknar den', () => {
    const entries = parseBjurforsSitemap(xml);
    const area = entries.find((e) => e.kind === 'AREA_INDEX');
    expect(area?.lastModified).toBeNull();
  });
});

describe('resolveMunicipality', () => {
  const entries = parseBjurforsSitemap(`<urlset>
    ${listing('/sv/tillsalu/vastra-gotaland/partille/')}
    ${listing('/sv/tillsalu/vastra-gotaland/partille/savedalen/')}
    ${listing('/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/')}
    ${listing('/sv/tillsalu/vastra-gotaland/partille/ojersjo/helgas-vag-15/')}
  </urlset>`);

  it('löser kommunen ur sitemapens FAKTISKA innehåll', () => {
    const result = resolveMunicipality(entries, 'Partille');
    expect(result.status).toBe('RESOLVED');
    if (result.status !== 'RESOLVED') return;
    expect(result.municipalitySlug).toBe('partille');
    expect(result.region).toBe('vastra-gotaland');
    expect(result.indexUrl).toBe(
      `${BJURFORS_ORIGIN}/sv/tillsalu/vastra-gotaland/partille/`,
    );
    expect(result.listingUrls).toHaveLength(2);
    expect(result.areaIndexUrls).toHaveLength(1);
  });

  it('DEL 6: gissar ALDRIG en URL för en kommun som saknas i sitemapen', () => {
    const result = resolveMunicipality(entries, 'Kiruna');
    expect(result.status).toBe('UNAVAILABLE');
    if (result.status !== 'UNAVAILABLE') return;
    expect(result.attemptedSlug).toBe('kiruna');
    expect(result.reason).toContain('kiruna');
  });

  it('DEL 6: en gissad områdesslug finns aldrig bland resultaten', () => {
    const result = resolveMunicipality(entries, 'Partille');
    expect(result.status).toBe('RESOLVED');
    if (result.status !== 'RESOLVED') return;
    // "partille-centrum" gav 404 i BRF-099B och får aldrig konstrueras här.
    const all = [...result.listingUrls, ...result.areaIndexUrls];
    expect(all.some((url) => url.includes('partille-centrum'))).toBe(false);
  });
});

describe('extractListingLinksFromIndexHtml', () => {
  const html = `
    <a href="/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/">A</a>
    <a href="/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/">A igen</a>
    <a href="/sv/tillsalu/vastra-gotaland/goteborg/kortedala/nagongatan-1/">Annan kommun</a>
    <a href="/sv/tillsalu/vastra-gotaland/partille/savedalen/">Områdesindex</a>
    <a href="/sv/om-oss/">Om oss</a>`;

  it('dedupliceras på URL och begränsas till målkommunen', () => {
    const links = extractListingLinksFromIndexHtml(html, 'partille');
    expect(links).toEqual([
      `${BJURFORS_ORIGIN}/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/`,
    ]);
  });

  it('DEL 10: en grannkommuns objekt på kommunsidan följer aldrig med', () => {
    const links = extractListingLinksFromIndexHtml(html, 'partille');
    expect(links.some((url) => url.includes('/goteborg/'))).toBe(false);
  });
});
