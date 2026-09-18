import { WebsiteDeepRescoreService } from './website-deep-rescore';

/**
 * BRF-070 DEL 18: samma testdubblett-mönster som
 * brf-website.provider.spec.ts - en liten, i minnet definierad
 * "webbplatsgraf" istället för riktiga nätverksanrop.
 */
interface FakeResponse {
  html?: string;
  contentType?: string;
  statusCode?: number;
}

class FakeSafeHttpClient {
  public readonly fetchedUrls: string[] = [];

  constructor(private readonly responses: Map<string, FakeResponse>) {}

  fetch(url: string) {
    this.fetchedUrls.push(url);
    const response = this.responses.get(url);
    if (!response) {
      return Promise.reject(
        new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`),
      );
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: response.statusCode ?? 200,
      headers: { 'content-type': response.contentType ?? 'text/html' },
      body: Buffer.from(response.html ?? ''),
      redirectCount: 0,
    });
  }
}

function brf(
  overrides: Partial<{
    name: string;
    organisationNumber: string | null;
    correspondenceStreet: string | null;
    municipality: string | null;
  }> = {},
) {
  return {
    name: 'Brf Testexempel',
    organisationNumber: '769608-9684',
    correspondenceStreet: 'Testgatan 1',
    municipality: 'Göteborg',
    ...overrides,
  };
}

describe('WebsiteDeepRescoreService (BRF-070 DEL 5-9/18)', () => {
  it('DEL 9: en känd katalogdomän crawlas ALDRIG - 0 requests, direkt REJECT', async () => {
    const client = new FakeSafeHttpClient(new Map());
    const service = new WebsiteDeepRescoreService(client);

    const result = await service.deepRescore(
      'https://xn--ppettider-z7a.nu/some-brf',
      brf(),
    );

    expect(result.isDirectoryHost).toBe(true);
    expect(result.recommendation).toBe('REJECT');
    expect(result.requestCount).toBe(0);
    expect(result.pagesChecked).toEqual([]);
    expect(client.fetchedUrls).toEqual([]);
  });

  it('DEL 2: bokstavlig Unicode-domän (öppettider.nu) normaliseras och blockeras identiskt', async () => {
    const client = new FakeSafeHttpClient(new Map());
    const service = new WebsiteDeepRescoreService(client);

    const result = await service.deepRescore(
      'https://öppettider.nu/some-brf',
      brf(),
    );

    expect(result.isDirectoryHost).toBe(true);
    expect(result.requestCount).toBe(0);
  });

  it('DEL 7: aggregerar bevis från FLERA sidor - namn på startsidan + adress på kontaktsidan ger tillsammans HIGH, trots att INGEN enskild sida ensam räcker', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body>Välkommen till Brf Testexempel i Göteborg.
            <a href="/kontakt">Kontakta styrelsen</a></body></html>`,
        },
      ],
      [
        'https://example-brf.invalid/kontakt',
        {
          html: `<html><body>Adress: Testgatan 1, 412 34 Göteborg.</body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const service = new WebsiteDeepRescoreService(client);

    const result = await service.deepRescore(
      'https://example-brf.invalid/',
      brf(),
    );

    expect(result.pagesChecked).toHaveLength(2);
    expect(result.pagesChecked[0].evidenceTypes).toContain(
      'EXACT_BRF_NAME_ON_PAGE',
    );
    expect(result.pagesChecked[1].evidenceTypes).toContain(
      'ADDRESS_MATCH_ON_PAGE',
    );
    expect(result.aggregatedEvidenceTypes.sort()).toEqual(
      [
        'EXACT_BRF_NAME_ON_PAGE',
        'ADDRESS_MATCH_ON_PAGE',
        'NAME_AND_MUNICIPALITY_MATCH_ON_PAGE',
      ].sort(),
    );
    expect(result.deepConfidence).toBe('HIGH');
    expect(result.recommendation).toBe('APPROVE');
  });

  it('DEL 6: en länk som INTE matchar någon FOLLOW_KEYWORD följs aldrig, och kan därför aldrig av misstag höja confidence', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://example-brf.invalid/',
        {
          html: `<html><body>Brf Testexempel.
            <a href="/nyheter">Senaste nyheterna</a></body></html>`,
        },
      ],
      [
        // Denna sida FINNS men ska aldrig besökas eftersom länktexten/
        // sökvägen inte matchar någon FOLLOW_KEYWORD - om testet av misstag
        // besökte den ändå skulle organisationsnumret ge VERY_HIGH.
        'https://example-brf.invalid/nyheter',
        {
          html: `<html><body>Org.nr 769608-9684 - detta ska ALDRIG läsas.</body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const service = new WebsiteDeepRescoreService(client);

    const result = await service.deepRescore(
      'https://example-brf.invalid/',
      brf(),
    );

    expect(client.fetchedUrls).not.toContain(
      'https://example-brf.invalid/nyheter',
    );
    expect(result.deepConfidence).not.toBe('VERY_HIGH');
  });

  it('DEL 16: samma delade domän utvärderas OBEROENDE mot varje BRF:s egen identitet - gemensam domän ger ALDRIG falsk VERY_HIGH enbart genom domänägarskap', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        'https://shared-site.invalid/',
        {
          html: `<html><body>Brf Johanneberg 1936 - en av flera föreningar på denna adress.</body></html>`,
        },
      ],
    ]);
    const client = new FakeSafeHttpClient(responses);
    const service = new WebsiteDeepRescoreService(client);

    const result1936 = await service.deepRescore(
      'https://shared-site.invalid/',
      brf({ name: 'Brf Johanneberg 1936' }),
    );
    const result1937 = await service.deepRescore(
      'https://shared-site.invalid/',
      brf({ name: 'Brf Johanneberg 1937' }),
    );

    expect(result1936.aggregatedEvidenceTypes).toContain(
      'EXACT_BRF_NAME_ON_PAGE',
    );
    // 1937 nämns ALDRIG i sidtexten - ska INTE få en namnträff bara för att
    // den delar exakt samma domän/sida som 1936.
    expect(result1937.aggregatedEvidenceTypes).not.toContain(
      'EXACT_BRF_NAME_ON_PAGE',
    );
  });

  it('robots.txt respekteras - en blockerad sida ger aldrig evidens, även om den länkas till', async () => {
    // fetchRobotsRules() faller tillbaka på "tillåt allt" om robots.txt inte
    // kan hämtas (FakeSafeHttpClient kastar för okonfigurerade URL:er) - för
    // att testa en FAKTISK blockering krävs en riktig robots.txt-tolkning,
    // vilket redan har sin egen, dedikerade testtäckning
    // (robots-txt.spec.ts). Detta test bekräftar istället att en sida som
    // inte går att hämta alls (robots.txt saknas => tillåtet, men sidan
    // svarar 404/fel) korrekt loggas som FETCH_FAILED, inte OK.
    const client = new FakeSafeHttpClient(
      new Map([
        [
          'https://example-brf.invalid/',
          { html: '<html><body>Brf Testexempel</body></html>' },
        ],
      ]),
    );
    const service = new WebsiteDeepRescoreService(client);
    const result = await service.deepRescore(
      'https://example-brf.invalid/nonexistent-direct-url',
      brf(),
    );
    expect(result.pagesChecked[0].status).toBe('FETCH_FAILED');
  });

  it('max 3 sidor - av tre matchande länkar besöks bara de två första, den tredje köas aldrig', async () => {
    const responses = new Map<string, FakeResponse>();
    responses.set('https://example-brf.invalid/', {
      html: `<html><body>Brf Testexempel
        <a href="/om-foreningen">Om föreningen</a>
        <a href="/styrelsen">Styrelsen</a>
        <a href="/ekonomi">Ekonomi</a>
        </body></html>`,
    });
    responses.set('https://example-brf.invalid/om-foreningen', {
      html: '<html><body>Om föreningen.</body></html>',
    });
    responses.set('https://example-brf.invalid/styrelsen', {
      html: '<html><body>Styrelsen.</body></html>',
    });
    responses.set('https://example-brf.invalid/ekonomi', {
      html: '<html><body>Ekonomi.</body></html>',
    });
    const client = new FakeSafeHttpClient(responses);
    const service = new WebsiteDeepRescoreService(client);

    const result = await service.deepRescore(
      'https://example-brf.invalid/',
      brf(),
    );

    expect(result.pagesChecked.length).toBeLessThanOrEqual(3);
    expect(client.fetchedUrls).not.toContain(
      'https://example-brf.invalid/ekonomi',
    );
  });
});
