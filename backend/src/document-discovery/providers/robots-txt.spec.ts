import { RobotsTxtRules, fetchRobotsRules } from './robots-txt';

class FakeSafeHttpClient {
  constructor(
    private readonly body: string,
    private readonly statusCode = 200,
  ) {}

  fetch(url: string) {
    void url;
    return Promise.resolve({
      finalUrl: url,
      statusCode: this.statusCode,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.from(this.body),
      redirectCount: 0,
    });
  }
}

/**
 * BRF-020A4 DEL 3/10: tester för robots.txt-tolkarens Allow/Disallow/
 * wildcard-semantik. Fiktiva mönster/sökvägar genomgående - inga
 * SBC-specialfall (den generella `Disallow: /*`-regeln som avslöjade
 * buggen mot `hemma.sbc.se` testas här med ett påhittat exempel).
 */

describe('RobotsTxtRules.isAllowed', () => {
  it('wildcard: "Disallow: /*" blockerar VARJE sökväg (inte bara en bokstavlig "/*"-prefix)', () => {
    const rules = new RobotsTxtRules([{ pattern: '/*', allow: false }]);
    expect(rules.isAllowed('/scripts/php/download.php')).toBe(false);
    expect(rules.isAllowed('/vad-som-helst')).toBe(false);
    expect(rules.isAllowed('/')).toBe(false);
  });

  it('Allow/Disallow-prioritering: längsta matchande mönster vinner', () => {
    const rules = new RobotsTxtRules([
      { pattern: '/*', allow: false },
      { pattern: '/kundportal/login', allow: true },
    ]);
    expect(rules.isAllowed('/kundportal/login')).toBe(true);
    expect(rules.isAllowed('/kundportal/login/steg2')).toBe(true); // prefix-matchning på Allow-regeln
    expect(rules.isAllowed('/nagon-annan-sokvag')).toBe(false);
  });

  it('oavgjort mönsterlängd -> Allow vinner över Disallow', () => {
    const rules = new RobotsTxtRules([
      { pattern: '/api/x', allow: false },
      { pattern: '/api/x', allow: true },
    ]);
    expect(rules.isAllowed('/api/x')).toBe(true);
  });

  it('end-anchor ($) matchar bara sökvägar som SLUTAR exakt där', () => {
    const rules = new RobotsTxtRules([
      { pattern: '/rapport.pdf$', allow: false },
    ]);
    expect(rules.isAllowed('/rapport.pdf')).toBe(false);
    expect(rules.isAllowed('/rapport.pdf.bak')).toBe(true);
    expect(rules.isAllowed('/mapp/rapport.pdf')).toBe(true); // ingen "^/mapp/"-prefix i mönstret
  });

  it('enkel prefix-regel utan wildcard fungerar precis som tidigare', () => {
    const rules = new RobotsTxtRules([{ pattern: '/admin', allow: false }]);
    expect(rules.isAllowed('/admin')).toBe(false);
    expect(rules.isAllowed('/admin/users')).toBe(false);
    expect(rules.isAllowed('/administration')).toBe(false); // känt, oförändrat beteende: prefix, inte segmentgräns
    expect(rules.isAllowed('/public')).toBe(true);
  });

  it('ingen matchande regel alls -> tillåtet (default-beteende oförändrat)', () => {
    const rules = new RobotsTxtRules([{ pattern: '/privat', allow: false }]);
    expect(rules.isAllowed('/oppen-sida')).toBe(true);
  });

  it('tom regellista -> allt tillåtet', () => {
    const rules = new RobotsTxtRules([]);
    expect(rules.isAllowed('/vad-som-helst')).toBe(true);
  });

  it('wildcard mitt i mönstret matchar godtycklig delsträng', () => {
    const rules = new RobotsTxtRules([
      { pattern: '/api/*/private', allow: false },
    ]);
    expect(rules.isAllowed('/api/v1/private')).toBe(false);
    expect(rules.isAllowed('/api/v2/private')).toBe(false);
    expect(rules.isAllowed('/api/v1/public')).toBe(true);
  });
});

describe('fetchRobotsRules (parsning + matchning end-to-end, fiktivt robots.txt)', () => {
  it('en "Allow: /x" + "Disallow: /*"-struktur (fiktiv, motsvarande det verkliga hemma.sbc.se-mönstret) blockerar en icke-listad sökväg', async () => {
    const robotsTxt = [
      'User-agent: *',
      'Allow: /kundportal/offert',
      'Allow: /kundportal/login',
      'Allow: /avisering',
      'Disallow: /*',
    ].join('\n');
    const rules = await fetchRobotsRules(
      new FakeSafeHttpClient(robotsTxt),
      new URL('https://exempel-fil.invalid'),
    );
    expect(rules.isAllowed('/scripts/php/download.php')).toBe(false);
    expect(rules.isAllowed('/kundportal/login')).toBe(true);
  });

  it('en helt öppen "Disallow:" (tomt värde) tillåter allt', async () => {
    const robotsTxt = 'User-agent: *\nDisallow:\n';
    const rules = await fetchRobotsRules(
      new FakeSafeHttpClient(robotsTxt),
      new URL('https://exempel-oppen.invalid'),
    );
    expect(rules.isAllowed('/api/vad-som-helst')).toBe(true);
  });

  it('kommentarer och rader utanför "User-agent: *"-gruppen ignoreras', async () => {
    const robotsTxt = [
      '# kommentar',
      'User-agent: EnAnnanBot',
      'Disallow: /hemligt',
      '',
      'User-agent: *',
      'Disallow: /admin # inline-kommentar',
    ].join('\n');
    const rules = await fetchRobotsRules(
      new FakeSafeHttpClient(robotsTxt),
      new URL('https://exempel-grupper.invalid'),
    );
    expect(rules.isAllowed('/hemligt')).toBe(true); // hörde till en annan bot-grupp
    expect(rules.isAllowed('/admin')).toBe(false);
  });

  it('misslyckad hämtning (t.ex. 404) faller tillbaka på "tillåt allt" - oförändrat beteende', async () => {
    const rules = await fetchRobotsRules(
      new FakeSafeHttpClient('', 404),
      new URL('https://exempel-404.invalid'),
    );
    expect(rules.isAllowed('/vad-som-helst')).toBe(true);
  });
});
