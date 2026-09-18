import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { SearchIdentityChecker } from './search-identity';
import { SearchDiscoveryService } from './search-discovery.service';
import { SearchUsageService } from './search-usage.service';
import { RateLimiter, Clock } from '../bolagsverket/http/rate-limiter';
import {
  SearchProvider,
  SearchProviderError,
  SearchQuery,
  SearchResponse,
  SearchResultItem,
} from './search-provider.interface';

/**
 * BRF-024D DEL 39: FakeSearchProvider/FakeSafeHttpClient - samma
 * testdubbel-mönster som document-discovery-preview.integration.spec.ts
 * (BRF-024C): fristående klasser i spec-filen, inte skeppad produktionskod
 * (se search.provider.ts-stubbens kommentar för varför en riktig Mock-
 * provider inte ska ligga i src/).
 */
class FakeSearchProvider implements SearchProvider {
  readonly name = 'fake-test-provider';
  configured = true;
  calls: SearchQuery[] = [];
  results: SearchResultItem[] = [];

  isConfigured(): boolean {
    return this.configured;
  }

  search(query: SearchQuery): Promise<SearchResponse> {
    this.calls.push(query);
    if (!this.configured) {
      return Promise.reject(
        new SearchProviderError('PROVIDER_NOT_CONFIGURED', 'inte konfigurerad'),
      );
    }
    return Promise.resolve({
      provider: this.name,
      results: this.results,
      searchedAt: new Date(),
    });
  }
}

interface FakeResponse {
  status: number;
  contentType: string;
  body: string;
}

class FakeSafeHttpClient {
  private readonly responses = new Map<string, FakeResponse>();

  configure(url: string, response: FakeResponse) {
    this.responses.set(url, response);
  }

  fetch(url: string): Promise<{
    finalUrl: string;
    statusCode: number;
    headers: Record<string, string>;
    body: Buffer;
    redirectCount: number;
  }> {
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
      body: Buffer.from(configured.body, 'utf-8'),
      redirectCount: 0,
    });
  }
}

function websiteResultFor(
  url: string,
  title = 'Brf Testfixtur',
): SearchResultItem {
  return { title, url, snippet: 'En bostadsrättsförening.', rank: 1 };
}

/**
 * Genererar ett Luhn-giltigt svenskt organisationsnummer (XXXXXX-XXXX) från
 * en 9-siffrig bas - `findOrgNumbersInText()` (org-number-match.ts) kastar
 * bort allt som inte klarar Luhn-kontrollen, så testfixturens eget org.nr
 * MÅSTE vara giltigt för att VERY_HIGH-identitetsträffen ska gå att testa.
 */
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

describe('SearchDiscoveryService (BRF-024D, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-024d-search-discovery-integration-'),
    );
    const storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    // BRF-024E0: previewSearchDiscovery() skriver nu även en
    // SearchProviderUsage-rad - FakeSearchProvider.name städas bort så
    // dev-databasen inte samlar på sig testfixtur-usage.
    await prisma.searchProviderUsage.deleteMany({
      where: { provider: 'fake-test-provider' },
    });
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(seed: number) {
    const base9 = `7696${String(seed).padStart(5, '0').slice(-5)}`;
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Testfixtur 024D ${seed}`,
        organisationNumber: buildValidOrgNumber(base9),
        municipality: 'Göteborg',
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  function buildService() {
    const searchProvider = new FakeSearchProvider();
    const fakeSafeHttp = new FakeSafeHttpClient();
    const safeHttp = fakeSafeHttp as unknown as SafeHttpClient;
    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    const identityChecker = new SearchIdentityChecker(
      safeHttp,
      pdfIdentityInspector,
    );
    const externalSourcesService = new ExternalSourcesService(prisma, safeHttp);
    const documentDiscoveryService = new DocumentDiscoveryService(
      prisma,
      documentsService,
      safeHttp,
      pdfIdentityInspector,
      [],
    );
    // Testklockan sover aldrig på riktigt - annars slår SEARCH_BUDGET.MAX_
    // PROVIDER_REQUESTS_PER_MINUTE (avsiktligt konservativ i produktion) i
    // Jests defaulttimeout redan efter ett fåtal queries.
    const fastClock: Clock = {
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    };
    const rateLimiter = new RateLimiter(100_000, fastClock);
    const searchUsageService = new SearchUsageService(prisma);
    const service = new SearchDiscoveryService(
      prisma,
      searchProvider,
      identityChecker,
      externalSourcesService,
      documentDiscoveryService,
      searchUsageService,
      rateLimiter,
    );
    return { service, searchProvider, fakeSafeHttp };
  }

  describe('previewSearchDiscovery() - DEL 21 (read-only)', () => {
    it('PROVIDER_NOT_CONFIGURED: anropar ALDRIG providern och gör INGA databasskrivningar', async () => {
      const brf = await createTestBrf(Date.now() + 1);
      const { service, searchProvider } = buildService();
      searchProvider.configured = false;

      const candidatesBefore = await prisma.externalSourceCandidate.count();
      const results = await service.previewSearchDiscovery([brf.id]);

      expect(results[0].status).toBe('PROVIDER_NOT_CONFIGURED');
      expect(results[0].queriesExecuted).toHaveLength(0);
      expect(searchProvider.calls).toHaveLength(0);
      expect(await prisma.externalSourceCandidate.count()).toBe(
        candidatesBefore,
      );
    });

    it('en okänd BRF ger TECHNICAL_ERROR för just den posten, resten av batchen påverkas inte (DEL 21/34)', async () => {
      const brf = await createTestBrf(Date.now() + 2);
      const { service, searchProvider } = buildService();
      searchProvider.configured = false;

      const results = await service.previewSearchDiscovery([
        'does-not-exist',
        brf.id,
      ]);
      const unknown = results.find((r) => r.brfId === 'does-not-exist');
      const known = results.find((r) => r.brfId === brf.id);
      expect(unknown?.status).toBe('TECHNICAL_ERROR');
      expect(known?.status).toBe('PROVIDER_NOT_CONFIGURED');
    });

    it('RESULTS_FOUND + identitet godkänd (VERY_HIGH): sidan innehåller BRF:ens riktiga org.nr - äkta read-only, inga skrivningar', async () => {
      const brf = await createTestBrf(Date.now() + 3);
      const url = 'https://example-024d-site.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><head><title>${brf.name}</title></head><body>${brf.name} - org.nr ${brf.organisationNumber}</body></html>`,
      });

      const candidatesBefore = await prisma.externalSourceCandidate.count();
      const runsBefore = await prisma.externalSourceDiscoveryRun.count();

      const results = await service.previewSearchDiscovery([brf.id]);

      expect(results[0].status).toBe('RESULTS_FOUND');
      expect(results[0].potentialWebsites).toHaveLength(1);
      expect(results[0].potentialWebsites[0].identityConfidence).toBe(
        'VERY_HIGH',
      );
      expect(results[0].identityConflicts).toBe(0);

      expect(await prisma.externalSourceCandidate.count()).toBe(
        candidatesBefore,
      );
      expect(await prisma.externalSourceDiscoveryRun.count()).toBe(runsBefore);
      // DEL 33: en SearchResult är ALDRIG detsamma som en godkänd källa.
      const reloaded = await prisma.brf.findUniqueOrThrow({
        where: { id: brf.id },
      });
      expect(reloaded.website).toBeNull();
    });

    it('IDENTITY_CONFLICT flaggas, importeras/godkänns aldrig automatiskt (DEL 16/33)', async () => {
      const brf = await createTestBrf(Date.now() + 4);
      const url = 'https://example-024d-conflict.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      // Sidan nämner BRF:ens namn men ETT ANNAT giltigt (Luhn-godkänt) org.nr.
      const conflictingOrgNumber = buildValidOrgNumber('556677889');
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name} - org.nr ${conflictingOrgNumber}</body></html>`,
      });

      const results = await service.previewSearchDiscovery([brf.id]);
      expect(results[0].identityConflicts).toBe(1);
      expect(
        results[0].potentialWebsites.find((w) => w.url === url)
          ?.identityConfidence,
      ).toBe('CONFLICT');
    });

    it('DEL 13: samma URL hittad av flera queries räknas en gång i dedupedResultsCount', async () => {
      const brf = await createTestBrf(Date.now() + 5);
      const url = 'https://example-024d-dedup.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name}</body></html>`,
      });

      const results = await service.previewSearchDiscovery([brf.id]);
      expect(searchProvider.calls.length).toBeGreaterThan(1); // flera queries byggdes
      expect(results[0].dedupedResultsCount).toBe(1); // men bara EN observation
    });
  });

  describe('createWebsiteCandidatesFromSelection() - DEL 25/26', () => {
    it('skapar ExternalSourceCandidate ENDAST för det explicita, färskt omvaliderade urvalet (human-review-status PENDING)', async () => {
      const brf = await createTestBrf(Date.now() + 10);
      const url = 'https://example-024d-create.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name} org.nr ${brf.organisationNumber}</body></html>`,
      });

      const result = await service.createWebsiteCandidatesFromSelection(
        brf.id,
        [url],
      );
      expect(result.items[0].outcome).toBe('CREATED');
      expect(result.created).toBe(1);

      const candidate = await prisma.externalSourceCandidate.findUnique({
        where: { brfId_url: { brfId: brf.id, url } },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.status).toBe('PENDING'); // DEL 33: aldrig auto-godkänd
      expect(candidate?.discoveryMethod).toBe('SEARCH');
      expect(candidate?.notes).toContain('fake-test-provider');

      // DEL 33: fortfarande ALDRIG en skrivning till Brf.website.
      const reloaded = await prisma.brf.findUniqueOrThrow({
        where: { id: brf.id },
      });
      expect(reloaded.website).toBeNull();
    });

    it('DEL 28: idempotent - samma urval en andra gång ger ALREADY_EXISTS, ingen dubblettrad', async () => {
      const brf = await createTestBrf(Date.now() + 11);
      const url = 'https://example-024d-idempotent.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name}</body></html>`,
      });

      await service.createWebsiteCandidatesFromSelection(brf.id, [url]);
      const countBefore = await prisma.externalSourceCandidate.count({
        where: { brfId: brf.id },
      });
      const second = await service.createWebsiteCandidatesFromSelection(
        brf.id,
        [url],
      );
      expect(second.items[0].outcome).toBe('ALREADY_EXISTS');
      expect(second.created).toBe(0);
      expect(
        await prisma.externalSourceCandidate.count({
          where: { brfId: brf.id },
        }),
      ).toBe(countBefore);
    });

    it('DEL 26: en URL som inte längre hittas i en färsk sökning ger NOT_FOUND_IN_FRESH_DISCOVERY, skapar ingenting', async () => {
      const brf = await createTestBrf(Date.now() + 12);
      const { service } = buildService(); // providern hittar ingenting alls

      const result = await service.createWebsiteCandidatesFromSelection(
        brf.id,
        ['https://example-024d-gone.invalid/'],
      );
      expect(result.items[0].outcome).toBe('NOT_FOUND_IN_FRESH_DISCOVERY');
      expect(result.created).toBe(0);
    });

    it('PROVIDER_NOT_CONFIGURED: rapporteras tydligt per URL, skapar ingenting', async () => {
      const brf = await createTestBrf(Date.now() + 13);
      const { service, searchProvider } = buildService();
      searchProvider.configured = false;

      const result = await service.createWebsiteCandidatesFromSelection(
        brf.id,
        ['https://example-024d-anything.invalid/'],
      );
      expect(result.items[0].outcome).toBe('PROVIDER_NOT_CONFIGURED');
      expect(result.created).toBe(0);
    });
  });

  describe('createDocumentCandidatesFromSelection() - DEL 19/25', () => {
    it('direkt-PDF-vägen: skapar DocumentCandidate (PENDING) - importerar/skapar ALDRIG ett Document', async () => {
      const brf = await createTestBrf(Date.now() + 20);
      const url = 'https://example-024d-ar.invalid/ar-2025.pdf';
      const { service, searchProvider } = buildService();
      // PDF:en går inte att hämta i denna testmiljö (ingen riktig PDF-fixtur)
      // - inspection.inspected=false, evidence=[] -> LOW (inte CONFLICT), så
      // kandidaten skapas ändå (samma beteende som en riktig men okänd PDF).
      searchProvider.results = [
        {
          title: `${brf.name} årsredovisning 2025`,
          url,
          snippet: 'Årsredovisning för räkenskapsåret 2025.',
          rank: 1,
        },
      ];

      const documentCountBefore = await prisma.document.count();
      const result = await service.createDocumentCandidatesFromSelection(
        brf.id,
        [url],
      );
      expect(result.items[0].outcome).toBe('CREATED');

      const candidate = await prisma.documentCandidate.findUnique({
        where: { brfId_url: { brfId: brf.id, url } },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.status).toBe('PENDING');
      expect(candidate?.discoveryMethod).toBe('SEARCH');
      expect(candidate?.suggestedDocumentType).toBe('ANNUAL_REPORT');

      expect(await prisma.document.count()).toBe(documentCountBefore);
    });
  });

  describe('estimateSearchBudget() - DEL 22', () => {
    it('returnerar en ren, deterministisk uppskattning - ingen nätverkstrafik', () => {
      const { service, searchProvider } = buildService();
      const estimate = service.estimateSearchBudget(['a', 'b', 'c']);
      expect(estimate.brfCount).toBe(3);
      expect(estimate.provider).toBe('fake-test-provider');
      expect(estimate.providerConfigured).toBe(true);
      expect(estimate.estimatedMaxTotalQueries).toBe(
        3 * estimate.maxQueriesPerBrf,
      );
      expect(searchProvider.calls).toHaveLength(0);
    });
  });
});
