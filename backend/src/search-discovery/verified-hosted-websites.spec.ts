import {
  isVerifiedHostedWebsite,
  VERIFIED_HOSTED_WEBSITES,
  VerifiedHostedWebsiteEntry,
} from './verified-hosted-websites';

/**
 * BRF-072B DEL 13: rent enhetstest (ingen databas) för
 * OFFICIAL_HOSTED_WEBSITE-matchningslogiken. Använder en INJICERAD,
 * syntetisk lista (aldrig den riktiga produktionslistan) för att aldrig
 * riskera att kollidera med riktiga BRF:ers organisationsnummer.
 */
describe('isVerifiedHostedWebsite (BRF-072B DEL 7/8/13)', () => {
  const syntheticList: VerifiedHostedWebsiteEntry[] = [
    {
      candidateUrl: 'http://www.hsb.se/goteborg/brf-a',
      organisationNumber: '111111-1111',
      brfName: 'Test Brf A',
      evidenceSummary: 'test',
    },
    {
      candidateUrl: 'http://www.hsb.se/goteborg/brf-b',
      organisationNumber: '222222-2222',
      brfName: 'Test Brf B',
      evidenceSummary: 'test',
    },
  ];

  it('DEL 13.1: föreningsspecifik sida med matchande URL+org.nr → true (official hosted)', () => {
    expect(
      isVerifiedHostedWebsite(
        'http://www.hsb.se/goteborg/brf-a',
        '111111-1111',
        syntheticList,
      ),
    ).toBe(true);
  });

  it('DEL 13.4/DEL 7: två BRF på samma host men olika paths behandlas som SEPARATA identiteter - fel path matchar aldrig fel förening', () => {
    // Brf A:s org.nr men Brf B:s path - ska INTE matcha någotdera.
    expect(
      isVerifiedHostedWebsite(
        'http://www.hsb.se/goteborg/brf-b',
        '111111-1111',
        syntheticList,
      ),
    ).toBe(false);
  });

  it('DEL 13.5: matchande URL men FEL organisationsnummer (skydd mot felkopierad/återanvänd URL) → false', () => {
    expect(
      isVerifiedHostedWebsite(
        'http://www.hsb.se/goteborg/brf-a',
        '999999-9999',
        syntheticList,
      ),
    ).toBe(false);
  });

  it('null/tomt organisationsnummer matchar aldrig, även med rätt URL', () => {
    expect(
      isVerifiedHostedWebsite(
        'http://www.hsb.se/goteborg/brf-a',
        null,
        syntheticList,
      ),
    ).toBe(false);
  });

  it('en URL som inte finns i listan → false, oavsett organisationsnummer', () => {
    expect(
      isVerifiedHostedWebsite(
        'http://www.hsb.se/goteborg/okand-brf',
        '111111-1111',
        syntheticList,
      ),
    ).toBe(false);
  });

  it('scheme/www/trailing-slash-variation matchar fortfarande (återanvänder isSameWebsite)', () => {
    expect(
      isVerifiedHostedWebsite(
        'https://hsb.se/goteborg/brf-a/',
        '111111-1111',
        syntheticList,
      ),
    ).toBe(true);
  });

  it('produktionslistan (VERIFIED_HOSTED_WEBSITES) innehåller exakt 10 poster, samtliga med giltig URL och organisationsnummer', () => {
    expect(VERIFIED_HOSTED_WEBSITES).toHaveLength(10);
    for (const entry of VERIFIED_HOSTED_WEBSITES) {
      expect(() => new URL(entry.candidateUrl)).not.toThrow();
      expect(entry.organisationNumber).toMatch(/^\d{6}-\d{4}$/);
    }
  });

  it('produktionslistan har inga dubblerade organisationsnummer eller URL:er (varje post är en unik förening/sida)', () => {
    const orgNumbers = VERIFIED_HOSTED_WEBSITES.map(
      (e) => e.organisationNumber,
    );
    const urls = VERIFIED_HOSTED_WEBSITES.map((e) => e.candidateUrl);
    expect(new Set(orgNumbers).size).toBe(orgNumbers.length);
    expect(new Set(urls).size).toBe(urls.length);
  });
});
