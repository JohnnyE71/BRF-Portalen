import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { SearchIdentityChecker } from './search-identity';
import { SearchUsageService } from './search-usage.service';
import { SearchDiscoveryPipelineService } from './search-discovery-pipeline.service';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';
import { RateLimiter, Clock } from '../bolagsverket/http/rate-limiter';
import type {
  SearchProvider,
  SearchQuery,
  SearchResponse,
  SearchResultItem,
} from './search-provider.interface';
import type {
  BrfForDiscovery,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from '../document-discovery/providers/discovery-provider.interface';
import {
  DiscoveryMethod,
  ExternalSourceKind,
} from '../../generated/prisma/client';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { SearchExecutionCacheService } from './search-execution-cache.service';

/**
 * BRF-026B: "Kompletterande källor" (HSB/Riksbyggen + mäklarsajter) - ett
 * EGET, separat budgeterat pipelinesteg (se search-discovery-pipeline.
 * service.ts, sektionen "BRF-026B" precis efter Steg 4-kostnadsgaten).
 * Samma testinfrastruktur som search-discovery-pipeline.multi-target.
 * integration.spec.ts (QueryAwareFakeSearchProvider - matchar svar på
 * en substräng i query-texten, nödvändigt eftersom detta steg gör TVÅ
 * OLIKA queries - site:hsb.se och site:riksbyggen.se - i samma körning).
 */
class QueryAwareFakeSearchProvider implements SearchProvider {
  readonly name = 'fake-supplementary-provider';
  calls: SearchQuery[] = [];
  responsesByQuerySubstring = new Map<string, SearchResultItem[]>();

  isConfigured(): boolean {
    return true;
  }

  search(query: SearchQuery): Promise<SearchResponse> {
    this.calls.push(query);
    let results: SearchResultItem[] = [];
    for (const [substring, items] of this.responsesByQuerySubstring) {
      if (query.query.includes(substring)) {
        results = items;
        break;
      }
    }
    return Promise.resolve({
      provider: this.name,
      results,
      searchedAt: new Date(),
    });
  }
}

class FakeSafeHttpClient {
  private readonly responses = new Map<
    string,
    { status: number; contentType: string; body: string | Buffer }
  >();

  configure(
    url: string,
    response: { status: number; contentType: string; body: string | Buffer },
  ) {
    this.responses.set(url, response);
  }

  fetch(url: string) {
    const configured = this.responses.get(url);
    if (!configured) {
      return Promise.reject(
        new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`),
      );
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: configured.status,
      headers: { 'content-type': configured.contentType },
      body: Buffer.isBuffer(configured.body)
        ? configured.body
        : Buffer.from(configured.body),
      redirectCount: 0,
    });
  }
}

class NoOpLocalCrawlProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  discover(_brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]> {
    return Promise.resolve([]);
  }
}

function buildValidOrgNumber(base9Digits: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base9Digits[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  const full = `${base9Digits}${checkDigit}`;
  return `${full.slice(0, 6)}-${full.slice(6)}`;
}

describe('SearchDiscoveryPipelineService - Kompletterande källor (BRF-026B)', () => {
  let prisma: PrismaService;
  let tempStorageDir: string;
  const createdBrfIds: string[] = [];
  let settingsService: DocumentDiscoverySettingsService;
  let previousSettings: Awaited<
    ReturnType<DocumentDiscoverySettingsService['getSettings']>
  > | null = null;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-026b-supplementary-'),
    );
    settingsService = new DocumentDiscoverySettingsService(prisma);
    previousSettings = await settingsService.getSettings();
    await settingsService.updateSettings({
      ...previousSettings,
      hsbRiksbyggenEnabled: true,
      brokerSiteEnabled: true,
    });
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await prisma.searchProviderUsage.deleteMany({
      where: { provider: 'fake-supplementary-provider' },
    });
    if (previousSettings) {
      await settingsService.updateSettings({ ...previousSettings });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(seed: number) {
    const base9 = `7699${String(seed).padStart(5, '0').slice(-5)}`;
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Kompletterande 026B ${seed}`,
        organisationNumber: buildValidOrgNumber(base9),
        municipality: 'Kompletterandekommun',
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  function buildService() {
    const searchProvider = new QueryAwareFakeSearchProvider();
    const fakeSafeHttp = new FakeSafeHttpClient();
    const safeHttp = fakeSafeHttp as unknown as SafeHttpClient;
    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    const identityChecker = new SearchIdentityChecker(
      safeHttp,
      pdfIdentityInspector,
    );
    const externalSourcesService = new ExternalSourcesService(prisma, safeHttp);
    const storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    const documentsService = new DocumentsService(
      prisma,
      storage,
      textExtraction,
    );
    const documentDiscoveryService = new DocumentDiscoveryService(
      prisma,
      documentsService,
      safeHttp,
      pdfIdentityInspector,
      [],
    );
    const localCrawlProvider = new NoOpLocalCrawlProvider();
    const fastClock: Clock = {
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    };
    const rateLimiter = new RateLimiter(100_000, fastClock);
    const searchUsageService = new SearchUsageService(prisma);
    const service = new SearchDiscoveryPipelineService(
      prisma,
      searchProvider,
      identityChecker,
      externalSourcesService,
      documentDiscoveryService,
      [localCrawlProvider],
      searchUsageService,
      pdfIdentityInspector,
      safeHttp,
      settingsService,
      new SearchExecutionCacheService(prisma),
      rateLimiter,
    );
    return { service, searchProvider, fakeSafeHttp };
  }

  async function withSettings<T>(
    override: Partial<{
      hsbRiksbyggenEnabled: boolean;
      brokerSiteEnabled: boolean;
    }>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const current = await settingsService.getSettings();
    await settingsService.updateSettings({ ...current, ...override });
    try {
      return await fn();
    } finally {
      await settingsService.updateSettings({ ...current });
    }
  }

  function htmlPage(brf: {
    name: string;
    organisationNumber: string | null;
  }): string {
    return `<html><head><title>${brf.name}</title></head><body>${brf.name} - org.nr ${brf.organisationNumber}</body></html>`;
  }

  it('hittar en hsb.se-sida och taggar kandidaten med DiscoveryMethod.HSB', async () => {
    const brf = await createTestBrf(1);
    const url = 'https://www.hsb.se/goteborg/brf-1';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('site:hsb.se', [
      { title: brf.name, url, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'text/html',
      body: htmlPage(brf),
    });

    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].managerPageStatus).toBe('FOUND_VIA_BRAVE');
    expect(results[0].managerPageUrl).toBe(url);

    const candidate = await prisma.externalSourceCandidate.findFirst({
      where: { brfId: brf.id, url },
    });
    expect(candidate).not.toBeNull();
    expect(candidate?.kind).toBe(ExternalSourceKind.MANAGER_PAGE);
    expect(candidate?.discoveryMethod).toBe(DiscoveryMethod.HSB);
    expect(candidate?.status).toBe('PENDING');
  });

  it('hittar en riksbyggen.se-sida (ingen hsb.se-träff) och taggar kandidaten med DiscoveryMethod.RIKSBYGGEN', async () => {
    const brf = await createTestBrf(2);
    const url = 'https://www.riksbyggen.se/brf/brf-2';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('site:riksbyggen.se', [
      { title: brf.name, url, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'text/html',
      body: htmlPage(brf),
    });

    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].managerPageStatus).toBe('FOUND_VIA_BRAVE');
    const managerPageCalls = searchProvider.calls.filter(
      (c) => c.intent === 'MANAGER_PAGE',
    );
    expect(managerPageCalls).toHaveLength(2); // hsb.se (miss) + riksbyggen.se (hit)

    const candidate = await prisma.externalSourceCandidate.findFirst({
      where: { brfId: brf.id, url },
    });
    expect(candidate?.discoveryMethod).toBe(DiscoveryMethod.RIKSBYGGEN);
  });

  it('DEL 8/9 (BRF-026D): primärfrågan (namn+kommun) ger 0 träffar - org.nr-fallback hittar sidan efter BÅDA primärfrågorna', async () => {
    const brf = await createTestBrf(10);
    const url = 'https://www.hsb.se/goteborg/maklarinfo-brf-10';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    // Primärfrågorna (namn+kommun, site:hsb.se OCH site:riksbyggen.se) ger
    // inga träffar - bara org.nr-fallbacken (matchar org.nr-substrängen,
    // som ALDRIG förekommer i primärfrågorna) gör det.
    searchProvider.responsesByQuerySubstring.set(brf.organisationNumber!, [
      { title: brf.name, url, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'text/html',
      body: htmlPage(brf),
    });

    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].managerPageStatus).toBe('FOUND_VIA_BRAVE');
    expect(results[0].managerPageUrl).toBe(url);
    // 3 queries: hsb-primär (miss), riksbyggen-primär (miss), hsb-org.nr-fallback (hit).
    // riksbyggen-org.nr-fallbacken (query 4) provas ALDRIG - early-stop vid träff.
    expect(results[0].managerPageRequestsUsed).toBe(3);

    const managerPageCalls = searchProvider.calls.filter(
      (c) => c.intent === 'MANAGER_PAGE',
    );
    expect(managerPageCalls[0].query).not.toContain(brf.organisationNumber!);
    expect(managerPageCalls[1].query).not.toContain(brf.organisationNumber!);
    expect(managerPageCalls[2].query).toContain(brf.organisationNumber!);
  });

  it('hittar en hemnet.se-sida och taggar kandidaten som BROKER_SITE', async () => {
    const brf = await createTestBrf(3);
    const url = 'https://www.hemnet.se/bostad/brf-3';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('site:hemnet.se', [
      { title: brf.name, url, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'text/html',
      body: htmlPage(brf),
    });

    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].brokerSiteStatus).toBe('FOUND_VIA_BRAVE');
    expect(results[0].brokerSiteUrl).toBe(url);

    const candidate = await prisma.externalSourceCandidate.findFirst({
      where: { brfId: brf.id, url },
    });
    expect(candidate?.kind).toBe(ExternalSourceKind.BROKER_SITE);
    expect(candidate?.discoveryMethod).toBe(DiscoveryMethod.SEARCH);
  });

  it('avstängd toggle -> NOT_SOUGHT, 0 anrop, ingen kandidat', async () => {
    const brf = await createTestBrf(4);
    await withSettings(
      { hsbRiksbyggenEnabled: false, brokerSiteEnabled: false },
      async () => {
        const { service, searchProvider } = buildService();
        const results = await service.runSupplementarySourceSearch([brf.id]);
        expect(results[0].managerPageStatus).toBe('NOT_SOUGHT');
        expect(results[0].brokerSiteStatus).toBe('NOT_SOUGHT');
        expect(searchProvider.calls).toHaveLength(0);
      },
    );
    const candidates = await prisma.externalSourceCandidate.findMany({
      where: { brfId: brf.id },
    });
    expect(candidates).toHaveLength(0);
  });

  it('en redan känd MANAGER_PAGE-kandidat ger ALREADY_KNOWN - inga nya anrop för den källan', async () => {
    const brf = await createTestBrf(5);
    const existingUrl = 'https://www.hsb.se/goteborg/brf-5-redan-kand';
    await prisma.externalSourceCandidate.create({
      data: {
        brfId: brf.id,
        url: existingUrl,
        domain: 'www.hsb.se',
        kind: ExternalSourceKind.MANAGER_PAGE,
        discoveryMethod: DiscoveryMethod.HSB,
      },
    });
    const { service, searchProvider } = buildService();
    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].managerPageStatus).toBe('ALREADY_KNOWN');
    expect(results[0].managerPageUrl).toBe(existingUrl);
    expect(results[0].managerPageRequestsUsed).toBe(0);
    expect(searchProvider.calls.every((c) => c.intent !== 'MANAGER_PAGE')).toBe(
      true,
    );
  });

  it('ingen identitetsträff (fel/okänd förening på sidan) -> NOT_FOUND, ingen kandidat skapas', async () => {
    const brf = await createTestBrf(6);
    const url = 'https://www.hsb.se/goteborg/helt-annan-forening';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('site:hsb.se', [
      { title: 'Helt annan förening', url, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'text/html',
      body: '<html><body>Helt orelaterad sida utan namn eller org.nr.</body></html>',
    });

    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].managerPageStatus).toBe('NOT_FOUND');
    const candidate = await prisma.externalSourceCandidate.findFirst({
      where: { brfId: brf.id, url },
    });
    expect(candidate).toBeNull();
  });

  it('kostnadsestimat: max 4 queries/BRF (övre tak, DEL 8/9 BRF-026D) om endast HSB/Riksbyggen är aktivt, 0 om båda är avstängda', async () => {
    const brf = await createTestBrf(7);
    const { service } = buildService();

    await withSettings(
      { hsbRiksbyggenEnabled: true, brokerSiteEnabled: false },
      async () => {
        const estimate = await service.estimateSupplementarySourceCost([
          brf.id,
        ]);
        expect(estimate.queriesPerBrf).toBe(4);
      },
    );

    await withSettings(
      { hsbRiksbyggenEnabled: false, brokerSiteEnabled: false },
      async () => {
        const estimate = await service.estimateSupplementarySourceCost([
          brf.id,
        ]);
        expect(estimate.queriesPerBrf).toBe(0);
        expect(estimate.maxRequests).toBe(0);
      },
    );

    await withSettings(
      { hsbRiksbyggenEnabled: true, brokerSiteEnabled: true },
      async () => {
        const estimate = await service.estimateSupplementarySourceCost([
          brf.id,
        ]);
        expect(estimate.queriesPerBrf).toBe(5);
      },
    );
  });

  it('usage registreras SEPARAT per underkälla (MANAGER_PAGE vs BROKER_SITE) - synligt var för sig i Per steg', async () => {
    const brf = await createTestBrf(8);
    const hsbUrl = 'https://www.hsb.se/goteborg/brf-8';
    const hemnetUrl = 'https://www.hemnet.se/bostad/brf-8';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('site:hsb.se', [
      { title: brf.name, url: hsbUrl, snippet: '', rank: 1 },
    ]);
    searchProvider.responsesByQuerySubstring.set('site:hemnet.se', [
      { title: brf.name, url: hemnetUrl, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(hsbUrl, {
      status: 200,
      contentType: 'text/html',
      body: htmlPage(brf),
    });
    fakeSafeHttp.configure(hemnetUrl, {
      status: 200,
      contentType: 'text/html',
      body: htmlPage(brf),
    });

    await service.runSupplementarySourceSearch([brf.id]);

    // BRF-026B: föregående tester i SAMMA fil (samma provider-namn) har
    // redan skrivit egna usage-rader - detta test verifierar bara att BÅDA
    // intenten FÖREKOMMER (som SKILDA rader), inte det exakta antalet.
    const usageRows = await prisma.searchProviderUsage.findMany({
      where: { provider: 'fake-supplementary-provider' },
    });
    const intents = Array.from(new Set(usageRows.map((r) => r.intent))).sort();
    expect(intents).toEqual(['BROKER_SITE', 'MANAGER_PAGE']);
  });

  it('en identitetskonflikt (annat org.nr på sidan) blockerar kandidatskapande - samma evidensbaserade gate som Steg 2', async () => {
    const brf = await createTestBrf(9);
    const url = 'https://www.riksbyggen.se/brf/annan-forening';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('site:riksbyggen.se', [
      { title: brf.name, url, snippet: '', rank: 1 },
    ]);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'text/html',
      body: `<html><body>${brf.name} - org.nr 556677-8899</body></html>`,
    });

    const results = await service.runSupplementarySourceSearch([brf.id]);
    expect(results[0].managerPageStatus).not.toBe('FOUND_VIA_BRAVE');
    const candidate = await prisma.externalSourceCandidate.findFirst({
      where: { brfId: brf.id, url },
    });
    expect(candidate).toBeNull();
  });
});
