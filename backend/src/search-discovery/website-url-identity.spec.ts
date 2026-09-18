import { isSameWebsite, normalizeWebsiteUrl } from './website-url-identity';

/**
 * BRF-072A DEL 25: rent enhetstest (ingen databas) för URL-identitets-
 * normaliseringen som ligger till grund för SAME_AS_CURRENT-klassificeringen.
 * Fokus: scheme/www/trailing-slash/default-port-okänslighet KOMBINERAT med
 * DEL 4:s säkerhetskrav att aldrig konflatera olika paths på en delad
 * plattformsdomän (HSB/Riksbyggen/SBC/Bostadsrätterna).
 */
describe('normalizeWebsiteUrl/isSameWebsite (BRF-072A DEL 4/25)', () => {
  it('http vs https räknas som samma webbplats', () => {
    expect(
      isSameWebsite('http://brfexempel.se/', 'https://brfexempel.se/'),
    ).toBe(true);
  });

  it('www.-prefix ignoreras', () => {
    expect(
      isSameWebsite('https://www.brfexempel.se/', 'https://brfexempel.se/'),
    ).toBe(true);
  });

  it('avslutande snedstreck på roten ignoreras', () => {
    expect(
      isSameWebsite('https://brfexempel.se', 'https://brfexempel.se/'),
    ).toBe(true);
  });

  it('avslutande snedstreck på en icke-rot path ignoreras', () => {
    expect(
      isSameWebsite(
        'https://hsb.se/brf/exempel/',
        'https://hsb.se/brf/exempel',
      ),
    ).toBe(true);
  });

  it('standardport (443/https, 80/http) ignoreras', () => {
    expect(
      isSameWebsite('https://brfexempel.se:443/', 'https://brfexempel.se/'),
    ).toBe(true);
    expect(
      isSameWebsite('http://brfexempel.se:80/', 'http://brfexempel.se/'),
    ).toBe(true);
  });

  it('SÄKERHETSKRAV (DEL 4): olika paths på SAMMA delade plattformsdomän är ALDRIG samma webbplats', () => {
    expect(
      isSameWebsite(
        'https://hsb.se/brf/korndahl-i-molndal/',
        'https://hsb.se/brf/harald-stake-i-molndal/',
      ),
    ).toBe(false);
  });

  it('en icke-standardport gör webbplatserna OLIKA', () => {
    expect(
      isSameWebsite('https://brfexempel.se:8443/', 'https://brfexempel.se/'),
    ).toBe(false);
  });

  it('helt olika domäner är aldrig samma webbplats', () => {
    expect(isSameWebsite('https://brf-a.se/', 'https://brf-b.se/')).toBe(false);
  });

  it('null/undefined/tom sträng är aldrig "samma" som något, inte ens som en annan null', () => {
    expect(isSameWebsite(null, 'https://brfexempel.se/')).toBe(false);
    expect(isSameWebsite('https://brfexempel.se/', null)).toBe(false);
    expect(isSameWebsite(null, null)).toBe(false);
    expect(isSameWebsite(undefined, undefined)).toBe(false);
  });

  it('en ogiltig URL normaliserar till null och räknas aldrig som samma', () => {
    expect(normalizeWebsiteUrl('inte-en-url')).toBeNull();
    expect(isSameWebsite('inte-en-url', 'inte-en-url')).toBe(false);
  });

  it('endast ftp/andra ej tillåtna scheman avvisas', () => {
    expect(normalizeWebsiteUrl('ftp://brfexempel.se/')).toBeNull();
  });

  it('query-parametrar bevaras i jämförelsen (kan vara meningsbärande på en delad plattform)', () => {
    expect(
      isSameWebsite(
        'https://exempel.se/sida?id=1',
        'https://exempel.se/sida?id=2',
      ),
    ).toBe(false);
    expect(
      isSameWebsite(
        'https://exempel.se/sida?id=1',
        'https://exempel.se/sida?id=1',
      ),
    ).toBe(true);
  });
});
