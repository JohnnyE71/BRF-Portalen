import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { DocumentDiscoveryService } from './document-discovery.service';
import { SafeHttpClient } from './safe-fetch/safe-http-client';
import { PdfIdentityInspector } from './providers/pdf-identity-inspector';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './providers/discovery-provider.interface';
import { DiscoveryMethod, DocumentType } from '../../generated/prisma/client';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * BRF-024C DEL 8/9/10: `previewAnnualReportDiscovery()` (batchad, ÄKTA
 * read-only - anropar `provider.discover()` direkt, skriver ALDRIG
 * DocumentCandidate/DiscoveryRun) och
 * `createCandidatesFromPreviewSelection()` (kontrollerad, omvaliderande
 * kandidatgenerering FRÅN ett urval). Samma
 * FakeDiscoveryProvider/FakeSafeHttpClient-mönster som
 * document-discovery.integration.spec.ts.
 */

class FakeDiscoveryProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  callCount = 0;
  // BRF-024E1: spårar det FAKTISKA `website`-värdet varje anrop fick, så
  // regressionstest kan verifiera att APPROVED_EXTERNAL_SOURCE-fallet
  // verkligen skickar en URL till providern (se document-discovery.
  // service.ts:s `resolveWebsiteUrlForDiscovery()`-fynd/fix).
  receivedWebsites: (string | null)[] = [];
  private results: DiscoveryCandidateInput[];

  constructor(results: DiscoveryCandidateInput[]) {
    this.results = results;
  }

  setResults(results: DiscoveryCandidateInput[]) {
    this.results = results;
  }

  discover(brf: {
    website: string | null;
  }): Promise<DiscoveryCandidateInput[]> {
    this.callCount += 1;
    this.receivedWebsites.push(brf.website);
    return Promise.resolve(this.results);
  }
}

class FakeSafeHttpClient {
  fetch(url: string): Promise<never> {
    return Promise.reject(
      new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`),
    );
  }
}

describe('DocumentDiscoveryService: previewAnnualReportDiscovery()/createCandidatesFromPreviewSelection() (BRF-024C, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-024c-preview-integration-'),
    );
    const storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      // cascade: document_candidate, discovery_run, external_source_candidate m.fl.
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(overrides: {
    seed: number;
    website?: string | null;
  }) {
    const brf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-024C ${overrides.seed}`,
        organisationNumber: `TEST-024C-${overrides.seed}`,
        website: overrides.website ?? null,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  function buildService(providerResults: DiscoveryCandidateInput[]) {
    const provider = new FakeDiscoveryProvider(providerResults);
    const safeHttp = new FakeSafeHttpClient() as unknown as SafeHttpClient;
    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    const service = new DocumentDiscoveryService(
      prisma,
      documentsService,
      safeHttp,
      pdfIdentityInspector,
      [provider],
    );
    return { service, provider };
  }

  describe('previewAnnualReportDiscovery()', () => {
    it('DEL 6/8: WEBSITE_MISSING - ingen provider anropas när ingen webbkälla är känd (ingen gissning)', async () => {
      const brf = await createTestBrf({ seed: Date.now() + 1, website: null });
      const { service, provider } = buildService([]);
      const results = await service.previewAnnualReportDiscovery([brf.id]);
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe('WEBSITE_MISSING');
      expect(results[0].websiteSource).toBeNull();
      expect(provider.callCount).toBe(0);
    });

    it('DEL 8: NO_ANNUAL_REPORT_FOUND - webbkälla känd men providern hittar inget relevant', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 2,
        website: 'http://example-024c.invalid',
      });
      const { service } = buildService([]);
      const results = await service.previewAnnualReportDiscovery([brf.id]);
      expect(results[0].status).toBe('NO_ANNUAL_REPORT_FOUND');
      expect(results[0].websiteSource).toBe('BRF_WEBSITE_FIELD');
      expect(results[0].found).toHaveLength(0);
    });

    it('DEL 8: ANNUAL_REPORT_FOUND - hittar en årsredovisning, gör INGA databasskrivningar (äkta read-only)', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 3,
        website: 'http://example-024c.invalid',
      });
      const { service, provider } = buildService([
        {
          url: 'http://example-024c.invalid/ar-2025.pdf',
          sourceDomain: 'example-024c.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2025,
          title: 'Årsredovisning 2025',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 80,
        },
      ]);
      const candidateCountBefore = await prisma.documentCandidate.count();
      const runCountBefore = await prisma.discoveryRun.count();

      const results = await service.previewAnnualReportDiscovery([brf.id]);

      expect(results[0].status).toBe('ANNUAL_REPORT_FOUND');
      expect(results[0].found).toHaveLength(1);
      expect(results[0].found[0].suggestedFiscalYear).toBe(2025);
      expect(results[0].found[0].alreadyCandidate).toBe(false);
      expect(results[0].found[0].alreadyImported).toBe(false);
      expect(provider.callCount).toBe(1);

      // DEL 8: "Preview får inte importera någonting" - inte ens en kandidat.
      const candidateCountAfter = await prisma.documentCandidate.count();
      const runCountAfter = await prisma.discoveryRun.count();
      expect(candidateCountAfter).toBe(candidateCountBefore);
      expect(runCountAfter).toBe(runCountBefore);
    });

    it('DEL 8: markerar redan befintliga kandidater/importerade dokument korrekt', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 4,
        website: 'http://example-024c.invalid',
      });
      const url = 'http://example-024c.invalid/ar-2024.pdf';
      await prisma.documentCandidate.create({
        data: {
          brfId: brf.id,
          url,
          sourceDomain: 'example-024c.invalid',
          discoveryMethod: 'BRF_WEBSITE',
          relevanceScore: 80,
          status: 'IMPORTED',
        },
      });

      const { service } = buildService([
        {
          url,
          sourceDomain: 'example-024c.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2024,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 80,
        },
      ]);
      const results = await service.previewAnnualReportDiscovery([brf.id]);
      expect(results[0].found[0].alreadyCandidate).toBe(true);
      expect(results[0].found[0].alreadyImported).toBe(true);
    });

    it('DEL 8: en okänd BRF ger TECHNICAL_ERROR för just den posten, resten av batchen påverkas inte', async () => {
      const brf = await createTestBrf({ seed: Date.now() + 5, website: null });
      const { service } = buildService([]);
      const results = await service.previewAnnualReportDiscovery([
        'does-not-exist',
        brf.id,
      ]);
      const unknown = results.find((r) => r.brfId === 'does-not-exist');
      const known = results.find((r) => r.brfId === brf.id);
      expect(unknown?.status).toBe('TECHNICAL_ERROR');
      expect(known?.status).toBe('WEBSITE_MISSING');
    });

    it('DEL 6: en APPROVED ExternalSourceCandidate(BRF_WEBSITE) räknas som en godkänd, känd webbkälla även utan Brf.website', async () => {
      const brf = await createTestBrf({ seed: Date.now() + 6, website: null });
      await prisma.externalSourceCandidate.create({
        data: {
          brfId: brf.id,
          url: 'http://example-024c-approved.invalid',
          domain: 'example-024c-approved.invalid',
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'MANUAL',
          status: 'APPROVED',
        },
      });
      const { service, provider } = buildService([]);
      const results = await service.previewAnnualReportDiscovery([brf.id]);
      expect(results[0].websiteSource).toBe('APPROVED_EXTERNAL_SOURCE');
      expect(results[0].status).toBe('NO_ANNUAL_REPORT_FOUND');
      expect(provider.callCount).toBe(1);
      // BRF-024E1-regressionstest: providern måste faktiskt FÅ url:en att
      // crawla, inte bara anropas en gång med website=null (den tidigare
      // buggen - se resolveWebsiteUrlForDiscovery()).
      expect(provider.receivedWebsites).toEqual([
        'http://example-024c-approved.invalid',
      ]);
    });
  });

  describe('createCandidatesFromPreviewSelection()', () => {
    it('DEL 9/10: skapar DocumentCandidate ENDAST för det explicita urvalet - ingen auto-import, INGEN Document skapad', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 10,
        website: 'http://example-024c.invalid',
      });
      const url = 'http://example-024c.invalid/ar-2025.pdf';
      const { service } = buildService([
        {
          url,
          sourceDomain: 'example-024c.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2025,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 80,
        },
      ]);
      const documentCountBefore = await prisma.document.count();

      const result = await service.createCandidatesFromPreviewSelection(
        brf.id,
        [url],
      );
      expect(result.created).toBe(1);
      expect(result.items[0].outcome).toBe('CREATED');

      const candidate = await prisma.documentCandidate.findUnique({
        where: { brfId_url: { brfId: brf.id, url } },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.status).toBe('PENDING'); // aldrig auto-importerad

      const documentCountAfter = await prisma.document.count();
      expect(documentCountAfter).toBe(documentCountBefore);
    });

    it('DEL 9: dedup - en redan befintlig DocumentCandidate skapas inte igen (ALREADY_EXISTS)', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 11,
        website: 'http://example-024c.invalid',
      });
      const url = 'http://example-024c.invalid/ar-2023.pdf';
      const { service } = buildService([
        {
          url,
          sourceDomain: 'example-024c.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2023,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 80,
        },
      ]);
      const first = await service.createCandidatesFromPreviewSelection(brf.id, [
        url,
      ]);
      expect(first.items[0].outcome).toBe('CREATED');

      const countBefore = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });
      const second = await service.createCandidatesFromPreviewSelection(
        brf.id,
        [url],
      );
      expect(second.items[0].outcome).toBe('ALREADY_EXISTS');
      expect(second.created).toBe(0);
      const countAfter = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });
      expect(countAfter).toBe(countBefore); // inga dubbletter
    });

    it('DEL 9: en URL som inte längre hittas vid en färsk (server-omvaliderande) körning ger NOT_FOUND_IN_FRESH_DISCOVERY, skapar ingenting', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 12,
        website: 'http://example-024c.invalid',
      });
      const { service } = buildService([]); // providern hittar numera ingenting
      const result = await service.createCandidatesFromPreviewSelection(
        brf.id,
        ['http://example-024c.invalid/finns-inte-langre.pdf'],
      );
      expect(result.items[0].outcome).toBe('NOT_FOUND_IN_FRESH_DISCOVERY');
      expect(result.created).toBe(0);
    });

    it('BRF-024E1-regressionstest: fungerar även när webbkällan är en APPROVED ExternalSourceCandidate istället för Brf.website', async () => {
      const brf = await createTestBrf({
        seed: Date.now() + 13,
        website: null,
      });
      await prisma.externalSourceCandidate.create({
        data: {
          brfId: brf.id,
          url: 'http://example-024c-approved-2.invalid',
          domain: 'example-024c-approved-2.invalid',
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'MANUAL',
          status: 'APPROVED',
        },
      });
      const url = 'http://example-024c-approved-2.invalid/ar-2025.pdf';
      const { service, provider } = buildService([
        {
          url,
          sourceDomain: 'example-024c-approved-2.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2025,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 80,
        },
      ]);

      const result = await service.createCandidatesFromPreviewSelection(
        brf.id,
        [url],
      );
      expect(provider.receivedWebsites).toEqual([
        'http://example-024c-approved-2.invalid',
      ]);
      expect(result.created).toBe(1);
      expect(result.items[0].outcome).toBe('CREATED');
    });
  });
});
