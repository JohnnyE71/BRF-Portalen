import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { SearchDiscoveryService } from './search-discovery.service';
import { SearchUsageService } from './search-usage.service';
import { SearchIdentityChecker } from './search-identity';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { DocumentsService } from '../documents/documents.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { RateLimiter, Clock } from '../bolagsverket/http/rate-limiter';
import { SearchProviderError } from './search-provider.interface';
import type {
  SearchProvider,
  SearchQuery,
  SearchResponse,
} from './search-provider.interface';
import type { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * BRF-024E0 DEL 5/7/8: countBrfsNeedingExternalSearch()/estimateSearchCost()
 * - egen spec-fil (skiljt från search-discovery.integration.spec.ts som
 * redan är stor) eftersom detta testar en annan aspekt (målgruppsberäkning/
 * kostnad) med en egen, minimal testfixtur.
 */
class FakeSearchProvider implements SearchProvider {
  readonly name = 'fake-cost-test-provider';
  isConfigured(): boolean {
    return true;
  }
  search(query: SearchQuery): Promise<SearchResponse> {
    void query;
    return Promise.reject(
      new SearchProviderError('PROVIDER_ERROR', 'ej använd i detta test'),
    );
  }
}

describe('SearchDiscoveryService.estimateSearchCost (BRF-024E0, integrationstest)', () => {
  let prisma: PrismaService;
  let service: SearchDiscoveryService;
  let tempStorageDir: string;
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-024e0-cost-estimate-'),
    );
    const storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    const documentsService = new DocumentsService(
      prisma,
      storage,
      textExtraction,
    );
    const safeHttp = {} as unknown as SafeHttpClient;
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
    const fastClock: Clock = {
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    };
    const rateLimiter = new RateLimiter(100_000, fastClock);
    const searchUsageService = new SearchUsageService(prisma);
    service = new SearchDiscoveryService(
      prisma,
      new FakeSearchProvider(),
      identityChecker,
      externalSourcesService,
      documentDiscoveryService,
      searchUsageService,
      rateLimiter,
    );
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.externalSourceCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  async function createBrf(seed: number, opts: { website?: string } = {}) {
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Kostnadsfixtur ${seed}`,
        municipality: 'Testkommun 024E0',
        website: opts.website ?? null,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  it('DEL 5: en BRF med känd webbplats (Brf.website satt) räknas INTE till målgruppen', async () => {
    const withWebsite = await createBrf(1, { website: 'https://example.se' });
    const withoutWebsite = await createBrf(2);

    const estimate = await service.estimateSearchCost(
      [withWebsite.id, withoutWebsite.id],
      'BRAVE_API',
      3,
    );
    expect(estimate.totalBrfCount).toBe(2);
    expect(estimate.targetBrfCount).toBe(1);
    expect(estimate.maxRequests).toBe(3);
  });

  it('DEL 5: en BRF med en redan APPROVED webbkandidat räknas INTE till målgruppen', async () => {
    const brf = await createBrf(3);
    const candidate = await prisma.externalSourceCandidate.create({
      data: {
        brfId: brf.id,
        url: 'https://example-approved.se',
        domain: 'example-approved.se',
        kind: 'BRF_WEBSITE',
        status: 'APPROVED',
        discoveryMethod: 'MANUAL',
      },
    });
    createdCandidateIds.push(candidate.id);

    const estimate = await service.estimateSearchCost([brf.id], 'BRAVE_API', 3);
    expect(estimate.targetBrfCount).toBe(0);
    expect(estimate.maxRequests).toBe(0);
    expect(estimate.estimatedMaxCostSek).toBe(0);
  });

  it('DEL 5: en PENDING (ej godkänd) kandidat räknas fortfarande som behövande sökning', async () => {
    const brf = await createBrf(4);
    const candidate = await prisma.externalSourceCandidate.create({
      data: {
        brfId: brf.id,
        url: 'https://example-pending.se',
        domain: 'example-pending.se',
        kind: 'BRF_WEBSITE',
        status: 'PENDING',
        discoveryMethod: 'MANUAL',
      },
    });
    createdCandidateIds.push(candidate.id);

    const estimate = await service.estimateSearchCost([brf.id], 'BRAVE_API', 3);
    expect(estimate.targetBrfCount).toBe(1);
  });

  it('DEL 7/8: Mölndal-exemplet - 156 mål-BRF:er × 3 queries → 468 → 23,40 kr', async () => {
    const brfIds: string[] = [];
    for (let i = 0; i < 156; i++) {
      const brf = await createBrf(1000 + i);
      brfIds.push(brf.id);
    }
    const estimate = await service.estimateSearchCost(brfIds, 'BRAVE_API', 3);
    expect(estimate.targetBrfCount).toBe(156);
    expect(estimate.maxRequests).toBe(468);
    expect(estimate.estimatedMaxCostSek).toBe(23.4);
  }, 30000);

  it('DEL 22: GOOGLE_MANUAL kostar alltid 0, oavsett målgrupp', async () => {
    const brf = await createBrf(5);
    const estimate = await service.estimateSearchCost(
      [brf.id],
      'GOOGLE_MANUAL',
      3,
    );
    expect(estimate.estimatedMaxCostSek).toBe(0);
    expect(estimate.maxRequests).toBe(0);
  });

  it('DEL 23: KNOWN_SOURCES_ONLY kostar alltid 0', async () => {
    const brf = await createBrf(6);
    const estimate = await service.estimateSearchCost(
      [brf.id],
      'KNOWN_SOURCES_ONLY',
      3,
    );
    expect(estimate.estimatedMaxCostSek).toBe(0);
  });

  it('queriesPerBrf default är 3 om inget ges', async () => {
    const brf = await createBrf(7);
    const estimate = await service.estimateSearchCost(
      [brf.id],
      'BRAVE_API',
      undefined,
    );
    expect(estimate.queriesPerBrf).toBe(3);
  });
});
