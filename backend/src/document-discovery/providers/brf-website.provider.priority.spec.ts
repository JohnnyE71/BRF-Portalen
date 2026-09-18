import {
  BrfWebsiteProvider,
  classifyFollowPriority,
  emptyWebsiteCrawlTelemetry,
  matchesFollowKeyword,
} from './brf-website.provider';
import type { BrfForDiscovery } from './discovery-provider.interface';

/**
 * BRF-112 - prioriterad uppföljning av interna länkar, early-stop per
 * aktivt år och sidtelemetri i BrfWebsiteProvider. Bokstäverna/§ följer
 * sprintuppdragets testlista (§51-§60).
 *
 * Inget här nämner någon verklig förening eller domän - algoritmen är
 * generell (sprintkrav 4).
 */

interface FakeResponse {
  html?: string;
  contentType?: string;
  finalUrl?: string;
}

class FakeSafeHttpClient {
  public readonly fetchedUrls: string[] = [];
  constructor(private readonly responses: Map<string, FakeResponse>) {}
  fetch(url: string) {
    this.fetchedUrls.push(url);
    const r = this.responses.get(url);
    if (!r) {
      return Promise.reject(new Error(`inget svar konfigurerat för ${url}`));
    }
    return Promise.resolve({
      finalUrl: r.finalUrl ?? url,
      statusCode: 200,
      headers: { 'content-type': r.contentType ?? 'text/html' },
      body: Buffer.from(r.html ?? ''),
      redirectCount: r.finalUrl && r.finalUrl !== url ? 1 : 0,
    });
  }
}

const SITE = 'https://forening.invalid';

function brf(overrides: Partial<BrfForDiscovery> = {}): BrfForDiscovery {
  return {
    id: 'brf-1',
    name: 'Brf Testexempel',
    organisationNumber: '7696123456',
    website: `${SITE}/`,
    municipality: 'Testkommun',
    ...overrides,
  };
}

/** En typisk startsida där arkivlänken ligger SIST i menyn. */
const ROOT_WITH_ARCHIVE_LAST = `<html><body><nav>
  <a href="/om-foreningen">Om föreningen</a>
  <a href="/styrelsen">Styrelse</a>
  <a href="/kontakt">Kontakt</a>
  <a href="/nyheter">Nyheter</a>
  <a href="/for-medlemmar">För medlemmar</a>
  <a href="/ekonomi">Ekonomi</a>
  <a href="/arsredovisningar">Årsredovisningar</a>
</nav></body></html>`;

const ARCHIVE_PAGE = `<html><head><title>Årsredovisningar</title></head><body>
  <h1>Årsredovisningar</h1>
  <a href="/files/arsredovisning-2025.pdf">Årsredovisning 2025</a>
  <a href="/files/arsredovisning-2024.pdf">Årsredovisning 2024</a>
  <a href="/files/arsredovisning-2023.pdf">Årsredovisning 2023</a>
  <a href="/files/arsredovisning-2022.pdf">Årsredovisning 2022</a>
  <a href="/files/stadgar-2025.pdf">Stadgar 2025</a>
  <a href="/files/budget-2025.pdf">Budget 2025</a>
  <a href="/files/stammoprotokoll-2025.pdf">Stämmoprotokoll 2025</a>
</body></html>`;

const EMPTY = `<html><body><p>Ingenting här.</p></body></html>`;

function siteWithArchive(extra: Record<string, FakeResponse> = {}) {
  return new Map<string, FakeResponse>([
    [`${SITE}/`, { html: ROOT_WITH_ARCHIVE_LAST }],
    [`${SITE}/om-foreningen`, { html: EMPTY }],
    [`${SITE}/styrelsen`, { html: EMPTY }],
    [`${SITE}/kontakt`, { html: EMPTY }],
    [`${SITE}/nyheter`, { html: EMPTY }],
    [`${SITE}/for-medlemmar`, { html: EMPTY }],
    [`${SITE}/ekonomi`, { html: EMPTY }],
    [`${SITE}/arsredovisningar`, { html: ARCHIVE_PAGE }],
    ...Object.entries(extra),
  ]);
}

describe('Prioritetsklassificering (generella signaler, §7/§20)', () => {
  it('HIGH för uttryckliga årsredovisnings-/arkivsignaler', () => {
    expect(classifyFollowPriority('Årsredovisningar')).toBe('HIGH');
    expect(classifyFollowPriority(' /arsredovisning/')).toBe('HIGH');
    expect(classifyFollowPriority('Dokumentarkiv')).toBe('HIGH');
    expect(classifyFollowPriority('Årsrapport 2025')).toBe('HIGH');
  });
  it('MEDIUM för dokument/ekonomi/medlemssidor', () => {
    expect(classifyFollowPriority('Dokument')).toBe('MEDIUM');
    expect(classifyFollowPriority('Ekonomi')).toBe('MEDIUM');
    expect(classifyFollowPriority('För medlemmar')).toBe('MEDIUM');
    expect(classifyFollowPriority('/arkiv')).toBe('MEDIUM');
  });
  it('LOW för allmän föreningsinfo, NONE för kontakt/nyheter', () => {
    expect(classifyFollowPriority('Om föreningen')).toBe('LOW');
    expect(classifyFollowPriority('Styrelse')).toBe('LOW');
    expect(classifyFollowPriority('Kontakt')).toBe('NONE');
    expect(classifyFollowPriority('Nyheter')).toBe('NONE');
  });
  it('FOLLOW_KEYWORDS är fortsatt en superset (website-deep-rescore beror på den)', () => {
    for (const t of [
      'Årsredovisningar',
      'Dokument',
      'Om föreningen',
      'Styrelse',
    ]) {
      expect(matchesFollowKeyword(t)).toBe(true);
    }
  });
});

describe('§51 Arkivsidan prioriteras framför DOM-ordningen', () => {
  it('root -> arkivsida besöks som ANDRA sida trots att länken står sist i menyn', async () => {
    const client = new FakeSafeHttpClient(siteWithArchive());
    const provider = new BrfWebsiteProvider(client);
    const telemetry = emptyWebsiteCrawlTelemetry();

    const cands = await provider.discover(brf(), {
      websiteTelemetry: telemetry,
    });

    // Sida 1 = root, sida 2 = arkivet (HIGH). FIFO hade tagit "Om föreningen".
    expect(telemetry.visited[0].priority).toBe('ROOT');
    expect(telemetry.visited[1].url).toBe(`${SITE}/arsredovisningar`);
    expect(telemetry.visited[1].priority).toBe('HIGH');
    expect(cands.some((c) => c.url.endsWith('arsredovisning-2025.pdf'))).toBe(
      true,
    );
    // Ingen NONE-länk (kontakt/nyheter) köades.
    expect(client.fetchedUrls).not.toContain(`${SITE}/kontakt`);
    expect(client.fetchedUrls).not.toContain(`${SITE}/nyheter`);
  });
});

describe('§52 En arkivsida ger alla tre åren från EN HTML-fetch', () => {
  it('tre aktiva år som kandidater, en multi-year-arkivsida, dokumenttyper korrekta', async () => {
    const client = new FakeSafeHttpClient(siteWithArchive());
    const provider = new BrfWebsiteProvider(client);
    const telemetry = emptyWebsiteCrawlTelemetry();

    const cands = await provider.discover(brf(), {
      activeFiscalYears: [2025, 2024, 2023],
      websiteTelemetry: telemetry,
    });

    const ar = cands.filter((c) => c.suggestedDocumentType === 'ANNUAL_REPORT');
    expect(ar.map((c) => c.suggestedFiscalYear).sort()).toEqual([
      2022, 2023, 2024, 2025,
    ]);
    expect(telemetry.archivePages).toEqual([`${SITE}/arsredovisningar`]);
    expect(telemetry.multiYearArchivePages).toEqual([
      `${SITE}/arsredovisningar`,
    ]);
    // §54: stadgar/budget/stämmoprotokoll är ALDRIG årsredovisning.
    const byName = (n: string) => cands.find((c) => c.url.includes(n))!;
    expect(byName('stadgar-2025').suggestedDocumentType).toBe('BYLAWS');
    expect(byName('budget-2025').suggestedDocumentType).toBeUndefined();
    expect(
      byName('stammoprotokoll-2025').suggestedDocumentType,
    ).toBeUndefined();
  });
});

describe('§23 Early-stop när alla aktiva år har en kandidat', () => {
  it('crawlen stannar efter arkivsidan - inga fler sidor hämtas', async () => {
    const client = new FakeSafeHttpClient(siteWithArchive());
    const provider = new BrfWebsiteProvider(client);
    const telemetry = emptyWebsiteCrawlTelemetry();

    await provider.discover(brf(), {
      activeFiscalYears: [2025, 2024, 2023],
      websiteTelemetry: telemetry,
    });

    // robots + root + arkiv = 3 fetchar, sedan stopp.
    const pageFetches = client.fetchedUrls.filter(
      (u) => !u.endsWith('/robots.txt'),
    );
    expect(pageFetches).toEqual([`${SITE}/`, `${SITE}/arsredovisningar`]);
    expect(telemetry.earlyStop).toEqual({
      triggered: true,
      afterPages: 2,
      yearsCovered: [2025, 2024, 2023],
    });
    expect(telemetry.linksLeftInQueue).toBeGreaterThan(0);
  });

  it('utan aktiva år (äldre anropare) sker ingen early-stop - budgeten används som förut', async () => {
    const client = new FakeSafeHttpClient(siteWithArchive());
    const provider = new BrfWebsiteProvider(client);
    const telemetry = emptyWebsiteCrawlTelemetry();
    await provider.discover(brf(), { websiteTelemetry: telemetry });
    expect(telemetry.earlyStop.triggered).toBe(false);
    expect(telemetry.pagesFetched).toBe(6);
  });
});

describe('§53 Partiella år: arkivet har 2025/2024 men inte 2023', () => {
  it('crawlen fortsätter (ingen early-stop) och 2023 saknas bland kandidaterna', async () => {
    const partial = ARCHIVE_PAGE.replace(
      '<a href="/files/arsredovisning-2023.pdf">Årsredovisning 2023</a>',
      '',
    );
    const client = new FakeSafeHttpClient(
      siteWithArchive({ [`${SITE}/arsredovisningar`]: { html: partial } }),
    );
    const provider = new BrfWebsiteProvider(client);
    const telemetry = emptyWebsiteCrawlTelemetry();
    const cands = await provider.discover(brf(), {
      activeFiscalYears: [2025, 2024, 2023],
      websiteTelemetry: telemetry,
    });
    const years = cands
      .filter((c) => c.suggestedDocumentType === 'ANNUAL_REPORT')
      .map((c) => c.suggestedFiscalYear);
    expect(years).toContain(2025);
    expect(years).toContain(2024);
    expect(years).not.toContain(2023);
    expect(telemetry.earlyStop.triggered).toBe(false);
    expect(telemetry.pagesFetched).toBe(6); // budgeten används för att leta vidare
  });
});

describe('§56 Dubbletter: samma PDF från flera sidor ger EN kandidat', () => {
  it('root och arkiv länkar samma fil - kandidaten dedupliceras', async () => {
    const root = `<html><body>
      <a href="/files/arsredovisning-2025.pdf">Senaste årsredovisningen</a>
      <a href="/arsredovisningar">Årsredovisningar</a></body></html>`;
    const client = new FakeSafeHttpClient(
      siteWithArchive({ [`${SITE}/`]: { html: root } }),
    );
    const provider = new BrfWebsiteProvider(client);
    const cands = await provider.discover(brf(), {
      activeFiscalYears: [2025, 2024, 2023],
    });
    const hits = cands.filter((c) => c.url.endsWith('arsredovisning-2025.pdf'));
    expect(hits).toHaveLength(1);
  });
});

describe('§57 PDF utan .pdf-ändelse via Content-Type (befintlig BRF-067-väg intakt)', () => {
  it('en HIGH-länk som svarar application/pdf blir kandidat utan extra anrop', async () => {
    const root = `<html><body><a href="/download/4501">Årsredovisning 2025</a></body></html>`;
    const client = new FakeSafeHttpClient(
      new Map([
        [`${SITE}/`, { html: root }],
        [`${SITE}/download/4501`, { contentType: 'application/pdf' }],
      ]),
    );
    const provider = new BrfWebsiteProvider(client);
    const telemetry = emptyWebsiteCrawlTelemetry();
    const cands = await provider.discover(brf(), {
      websiteTelemetry: telemetry,
    });
    expect(cands).toHaveLength(1);
    expect(cands[0].suggestedDocumentType).toBe('ANNUAL_REPORT');
    expect(cands[0].suggestedFiscalYear).toBe(2025);
    expect(telemetry.visited[1].kind).toBe('PDF');
  });
});

describe('§4 Ingen specialkod', () => {
  it('providerfilen innehåller inga hårdkodade föreningar/domäner/sökvägar', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('node:path') as typeof import('node:path');
    const src = fs.readFileSync(
      path.join(__dirname, 'brf-website.provider.ts'),
      'utf8',
    );
    expect(src.toLowerCase()).not.toMatch(
      /masthugget|brfmasthugget|716408-5370|7164085370/,
    );
    // Ingen if-sats på en konkret sökväg/domän.
    expect(src).not.toMatch(/if\s*\(.*['"`]\/arsredovisningar\/?['"`]/);
    expect(src).not.toMatch(/if\s*\(.*hostname\s*===\s*['"`]/);
  });
});
