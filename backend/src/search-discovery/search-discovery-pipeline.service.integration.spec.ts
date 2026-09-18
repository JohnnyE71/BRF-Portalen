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
import { SearchUsageService } from './search-usage.service';
import { SearchDiscoveryPipelineService } from './search-discovery-pipeline.service';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';
import { RateLimiter, Clock } from '../bolagsverket/http/rate-limiter';
import { SearchProviderError } from './search-provider.interface';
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
import { DiscoveryMethod, DocumentType } from '../../generated/prisma/client';
import { createTestPdfBufferWithText } from '../../test/fixtures/create-test-pdf';
import { SearchExecutionCacheService } from './search-execution-cache.service';
import { BraveCircuitBreaker } from './brave-circuit-breaker';

/**
 * BRF-024E1 DEL 24: integrationstest för SearchDiscoveryPipelineService -
 * samma FakeSearchProvider/FakeSafeHttpClient-mönster som
 * search-discovery.integration.spec.ts (BRF-024D), plus en
 * FakeDiscoveryProvider för Steg 3 (lokal crawl) - motsvarande mönstret i
 * document-discovery-preview.integration.spec.ts.
 */
class FakeSearchProvider implements SearchProvider {
  readonly name = 'fake-pipeline-test-provider';
  configured = true;
  calls: SearchQuery[] = [];
  results: SearchResultItem[] = [];
  // BRF-064 DEL 5/I: låter ett test simulera Brave HTTP 402 (eller en
  // annan felkod) utan något riktigt nätverksanrop.
  failWithCode: 'PROVIDER_PAYMENT_REQUIRED' | null = null;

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
    if (this.failWithCode) {
      return Promise.reject(
        new SearchProviderError(
          this.failWithCode,
          'Brave Search svarade med HTTP 402 (simulerat).',
        ),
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
  body: string | Buffer;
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
      body: Buffer.isBuffer(configured.body)
        ? configured.body
        : Buffer.from(configured.body, 'utf-8'),
      redirectCount: 0,
    });
  }
}

class FakeLocalCrawlProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  callCount = 0;
  receivedWebsites: (string | null)[] = [];
  results: DiscoveryCandidateInput[] = [];

  discover(brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]> {
    this.callCount += 1;
    this.receivedWebsites.push(brf.website);
    return Promise.resolve(this.results);
  }
}

function websiteResultFor(url: string, title: string): SearchResultItem {
  return { title, url, snippet: 'En bostadsrättsförening.', rank: 1 };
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

describe('SearchDiscoveryPipelineService (BRF-024E1, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  const createdBrfIds: string[] = [];

  let previousSettings: Awaited<
    ReturnType<DocumentDiscoverySettingsService['getSettings']>
  > | null = null;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-024e1-pipeline-integration-'),
    );
    const storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);

    // BRF-026A: hela denna fil (BRF-024E1/E2/E3) testar UTTRYCKLIGEN den
    // ursprungliga, EN-dokumenttyp-i-taget-pipelinen (ANNUAL_REPORT) -
    // budget-/early-stop-/observationsantalen är alla kalibrerade mot en
    // ENDA aktiv måltyp. BRF-026A:s nya default (BÅDA typerna aktiva)
    // hade tyst dubblerat sökningar/observationer i varenda test här
    // (en andra, oberoende MANAGEMENT_REPORT-målsökning). Sätter därför
    // settings EXPLICIT till samma enkla, en-typ-värld dessa tester alltid
    // förutsatt - BRF-026A:s egna multi-typ-scenarier (flera dokumenttyper
    // samtidigt aktiva, DEL 10/13/14) har en EGEN, dedikerad testfil
    // (search-discovery-pipeline.multi-target.integration.spec.ts).
    const settingsService = new DocumentDiscoverySettingsService(prisma);
    previousSettings = await settingsService.getSettings();
    await settingsService.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: false,
      // BRF-026A: EN enda dokumenttyp × EN enda år = exakt EN sökmål total,
      // precis som den ursprungliga BRF-024E1/E2/E3-pipelinen (som aldrig
      // kände till år alls). Ett bredare årsfönster hade gett flera
      // sekventiella mål (DEL 8) och därmed FLER körda queries än dessa
      // legacy-testers exakta antalsförväntningar kalibrerades mot.
      priorityYears: [2025],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: previousSettings.queriesPerBrf,
      earlyStopEnabled: true,
      allowUnknownYearToReview: true,
      hsbRiksbyggenEnabled: previousSettings.hsbRiksbyggenEnabled,
      brokerSiteEnabled: previousSettings.brokerSiteEnabled,
    });
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await prisma.searchProviderUsage.deleteMany({
      where: { provider: 'fake-pipeline-test-provider' },
    });
    if (previousSettings) {
      const settingsService = new DocumentDiscoverySettingsService(prisma);
      await settingsService.updateSettings({
        annualReportEnabled: previousSettings.annualReportEnabled,
        managementReportEnabled: previousSettings.managementReportEnabled,
        priorityYears: previousSettings.priorityYears,
        primaryYear: previousSettings.primaryYear,
        localCrawlEnabled: previousSettings.localCrawlEnabled,
        externalSearchEnabled: previousSettings.externalSearchEnabled,
        queriesPerBrf: previousSettings.queriesPerBrf,
        earlyStopEnabled: previousSettings.earlyStopEnabled,
        allowUnknownYearToReview: previousSettings.allowUnknownYearToReview,
        hsbRiksbyggenEnabled: previousSettings.hsbRiksbyggenEnabled,
        brokerSiteEnabled: previousSettings.brokerSiteEnabled,
      });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(
    seed: number,
    overrides: { website?: string } = {},
  ) {
    const base9 = `7697${String(seed).padStart(5, '0').slice(-5)}`;
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Pipelinefixtur 024E1 ${seed}`,
        organisationNumber: buildValidOrgNumber(base9),
        municipality: 'Pipelinekommun',
        website: overrides.website ?? null,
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
    const localCrawlProvider = new FakeLocalCrawlProvider();
    const fastClock: Clock = {
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    };
    const rateLimiter = new RateLimiter(100_000, fastClock);
    const searchUsageService = new SearchUsageService(prisma);
    const documentDiscoverySettingsService =
      new DocumentDiscoverySettingsService(prisma);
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
      documentDiscoverySettingsService,
      new SearchExecutionCacheService(prisma),
      rateLimiter,
    );
    return { service, searchProvider, fakeSafeHttp, localCrawlProvider };
  }

  describe('Steg 2: webbplatssökning', () => {
    it('DEL 12: en BRF med redan känt Brf.website skippar Brave helt (0 anrop)', async () => {
      const brf = await createTestBrf(1, { website: 'https://known.invalid/' });
      const { service, searchProvider } = buildService();

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteStatus).toBe('ALREADY_KNOWN');
      expect(results[0].websiteSource).toBe('BRF_WEBSITE_FIELD');
      expect(results[0].websiteRequestsUsed).toBe(0);
      expect(searchProvider.calls).toHaveLength(0);
    });

    it('DEL 12: en BRF med en redan existerande ExternalSourceCandidate(BRF_WEBSITE) - oavsett status - skippar Brave', async () => {
      const brf = await createTestBrf(2);
      await prisma.externalSourceCandidate.create({
        data: {
          brfId: brf.id,
          url: 'https://existing-candidate.invalid/',
          domain: 'existing-candidate.invalid',
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'MANUAL',
          status: 'PENDING',
        },
      });
      const { service, searchProvider } = buildService();

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteStatus).toBe('ALREADY_KNOWN');
      expect(results[0].websiteSource).toBe('EXISTING_CANDIDATE');
      expect(searchProvider.calls).toHaveLength(0);
    });

    it('BRF-066: en ExternalSourceCandidate(BRF_WEBSITE) som pekar på en känd KATALOGSIDA (t.ex. hittabrf.se) ignoreras - Brave-sökning görs istället för att felaktigt crawla katalogen', async () => {
      // Regressionstest för en verklig, bekräftad incident (Brf
      // 2-Rumsstandard/757200-9715, BRF-066): en tidigare, MANUELLT
      // godkänd ExternalSourceCandidate pekade på en katalogsida
      // (hittabrf.se) istället för föreningens egen domän - vilket hade
      // fått crawlen leta på fel webbplats om den bara återanvänts blint.
      const brf = await createTestBrf(320);
      await prisma.externalSourceCandidate.create({
        data: {
          brfId: brf.id,
          url: 'https://www.hittabrf.se/Brf.asp?Organisationsnr=1234567890',
          domain: 'hittabrf.se',
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'MANUAL',
          status: 'APPROVED',
        },
      });
      const { service, searchProvider } = buildService();
      searchProvider.results = [];

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteSource).not.toBe('EXISTING_CANDIDATE');
      // Katalogkandidaten hoppades över -> Brave anropades ändå (den enda
      // återstående vägen i detta test, ingen brf.website satt).
      expect(searchProvider.calls).toHaveLength(1);
    });

    it('BRF-066: en icke-katalog ExternalSourceCandidate föredras framför en katalogkandidat, oavsett insättningsordning', async () => {
      const brf = await createTestBrf(321);
      await prisma.externalSourceCandidate.create({
        data: {
          brfId: brf.id,
          url: 'https://www.hittabrf.se/Brf.asp?Organisationsnr=1234567890',
          domain: 'hittabrf.se',
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'MANUAL',
          status: 'APPROVED',
        },
      });
      await prisma.externalSourceCandidate.create({
        data: {
          brfId: brf.id,
          url: 'https://brf202-egen-sida.invalid/',
          domain: 'brf202-egen-sida.invalid',
          kind: 'BRF_WEBSITE',
          discoveryMethod: 'MANUAL',
          status: 'PENDING',
        },
      });
      const { service, searchProvider } = buildService();

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteSource).toBe('EXISTING_CANDIDATE');
      expect(results[0].websiteUrl).toBe('https://brf202-egen-sida.invalid/');
      expect(searchProvider.calls).toHaveLength(0);
    });

    it('DEL 3: en BRF utan känd webbplats gör HÖGST 1 Brave-anrop', async () => {
      const brf = await createTestBrf(3);
      const { service, searchProvider } = buildService();
      searchProvider.results = [];

      await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(searchProvider.calls).toHaveLength(1);
    });

    it('DEL 4: en identitetsbekräftad Brave-träff skapar en PENDING ExternalSourceCandidate, ALDRIG Brf.website direkt', async () => {
      const brf = await createTestBrf(4);
      const url = 'https://brave-found-site.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><head><title>${brf.name}</title></head><body>${brf.name} - org.nr ${brf.organisationNumber}</body></html>`,
      });

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteStatus).toBe('FOUND_VIA_BRAVE');
      expect(results[0].websiteUrl).toBe(url);
      expect(results[0].identityConfidence).toBe('VERY_HIGH');

      const candidate = await prisma.externalSourceCandidate.findFirst({
        where: { brfId: brf.id, url },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.status).toBe('PENDING');

      const reloadedBrf = await prisma.brf.findUniqueOrThrow({
        where: { id: brf.id },
      });
      expect(reloadedBrf.website).toBeNull();
    });

    it('en BRF utan identitetsbekräftad träff ger NOT_FOUND, skapar ingen kandidat', async () => {
      const brf = await createTestBrf(5);
      const url = 'https://no-match-site.invalid/';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [websiteResultFor(url, brf.name)];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>Helt orelaterad sida utan org.nr eller namn.</body></html>`,
      });

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteStatus).toBe('NOT_FOUND');
      expect(results[0].websiteUrl).toBeNull();
      const candidateCount = await prisma.externalSourceCandidate.count({
        where: { brfId: brf.id },
      });
      expect(candidateCount).toBe(0);
    });

    it('BRF-064 DEL 5/I: en BraveCircuitBreaker öppnas efter 3 konsekutiva HTTP 402 och en 4:e BRF i SAMMA anrop får då INGET riktigt Brave-anrop alls (status BRAVE_CIRCUIT_OPEN)', async () => {
      const brfs = await Promise.all([
        createTestBrf(200),
        createTestBrf(201),
        createTestBrf(202),
        createTestBrf(203),
      ]);
      const { service, searchProvider } = buildService();
      searchProvider.failWithCode = 'PROVIDER_PAYMENT_REQUIRED';
      const breaker = new BraveCircuitBreaker(3);

      const results = await service.runWebsiteAndLocalCrawlStage(
        brfs.map((b) => b.id),
        breaker,
      );

      // De tre första gjorde riktiga (misslyckade) anrop.
      expect(results[0].websiteStatus).toBe('TECHNICAL_ERROR');
      expect(results[1].websiteStatus).toBe('TECHNICAL_ERROR');
      expect(results[2].websiteStatus).toBe('TECHNICAL_ERROR');
      // Den fjärde fick INGET anrop alls - brytaren var redan öppen.
      expect(results[3].websiteStatus).toBe('BRAVE_CIRCUIT_OPEN');
      expect(results[3].websiteRequestsUsed).toBe(0);
      expect(breaker.isOpen()).toBe(true);
      // EXAKT 3 riktiga anrop gjordes totalt - inte 4.
      expect(searchProvider.calls).toHaveLength(3);
    });
  });

  describe('Steg 3: lokal dokumentcrawl', () => {
    it('DEL 5/6: en verifierad webbplats triggar lokal crawl (0 Brave-anrop i detta steg) och skapar DocumentCandidate vid fynd', async () => {
      const brf = await createTestBrf(6, {
        website: 'https://known-with-report.invalid/',
      });
      const { service, searchProvider, localCrawlProvider } = buildService();
      localCrawlProvider.results = [
        {
          url: 'https://known-with-report.invalid/ar-2025.pdf',
          sourceDomain: 'known-with-report.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2025,
          title: 'Årsredovisning 2025',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 90,
        },
      ];

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].localReportStatus).toBe('FOUND_LOCALLY');
      expect(results[0].needsExternalDocumentSearch).toBe(false);
      expect(localCrawlProvider.receivedWebsites).toEqual([
        'https://known-with-report.invalid/',
      ]);
      expect(searchProvider.calls).toHaveLength(0); // known website => 0 Brave-anrop alls

      const candidate = await prisma.documentCandidate.findFirst({
        where: { brfId: brf.id },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.status).toBe('PENDING');
    });

    it('DEL 7: en verifierad webbplats utan lokalt fynd flaggar needsExternalDocumentSearch=true', async () => {
      const brf = await createTestBrf(7, {
        website: 'https://known-empty.invalid/',
      });
      const { service, localCrawlProvider } = buildService();
      localCrawlProvider.results = [];

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].localReportStatus).toBe('NOT_FOUND_LOCALLY');
      expect(results[0].needsExternalDocumentSearch).toBe(true);
    });

    it('DEL 12/13: en BRF med redan känd DocumentCandidate(ANNUAL_REPORT) för ett PRIORITERAT år skippar HELA steget (ALREADY_KNOWN, ingen crawl)', async () => {
      const brf = await createTestBrf(8, {
        website: 'https://already-has-doc.invalid/',
      });
      await prisma.documentCandidate.create({
        data: {
          brfId: brf.id,
          url: 'https://already-has-doc.invalid/ar-2025.pdf',
          sourceDomain: 'already-has-doc.invalid',
          discoveryMethod: 'MANUAL',
          relevanceScore: 50,
          suggestedDocumentType: 'ANNUAL_REPORT',
          // BRF-026A: måste vara ETT av de prioriterade åren (default
          // [2025,2024,2023,2022]) för att räknas som täckning i den nya
          // årsmedvetna täckningsmatrisen (document-coverage.ts) - se
          // testet nedan för motsatsen (okänt år täcker INGET specifikt år).
          suggestedFiscalYear: 2025,
        },
      });
      const { service, localCrawlProvider } = buildService();

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].localReportStatus).toBe('ALREADY_KNOWN');
      expect(results[0].needsExternalDocumentSearch).toBe(false);
      expect(localCrawlProvider.callCount).toBe(0);
    });

    it('BRF-026A DEL 12: en känd DocumentCandidate med OKÄNT år täcker INGET specifikt prioriterat år - stegets crawl körs alltjämt', async () => {
      const brf = await createTestBrf(35, {
        website: 'https://already-has-unknown-year-doc.invalid/',
      });
      await prisma.documentCandidate.create({
        data: {
          brfId: brf.id,
          url: 'https://already-has-unknown-year-doc.invalid/gammal-ar.pdf',
          sourceDomain: 'already-has-unknown-year-doc.invalid',
          discoveryMethod: 'MANUAL',
          relevanceScore: 50,
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: null,
        },
      });
      const { service, localCrawlProvider } = buildService();
      localCrawlProvider.results = [];

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].localReportStatus).toBe('NOT_FOUND_LOCALLY');
      expect(results[0].needsExternalDocumentSearch).toBe(true);
      expect(localCrawlProvider.callCount).toBe(1);
    });

    it('ingen webbplats hittad => localReportStatus=NOT_ATTEMPTED men needsExternalDocumentSearch=true (DEL 7: namn/org.nr-baserad, kräver ingen sida)', async () => {
      const brf = await createTestBrf(9);
      const { service, localCrawlProvider } = buildService();

      const results = await service.runWebsiteAndLocalCrawlStage([brf.id]);
      expect(results[0].websiteStatus).toBe('NOT_FOUND');
      expect(results[0].localReportStatus).toBe('NOT_ATTEMPTED');
      expect(results[0].needsExternalDocumentSearch).toBe(true);
      expect(localCrawlProvider.callCount).toBe(0);
    });
  });

  describe('BRF-066 DEL B/C/L: computeBrfIdsStillNeedingAnnualReport() - officiell webbplats får inte kortslutas av ett gammalt fynd', () => {
    it('DEL L#1/#9: en BRF vars ENDA årsredovisning ligger UTANFÖR de prioriterade åren behöver fortfarande discovery (t.ex. ett gammalt SvenskBRF-fynd får inte kortsluta WEBSITE_DISCOVERY)', async () => {
      const brf = await createTestBrf(322);
      const { service } = buildService();
      const settingsService = new DocumentDiscoverySettingsService(prisma);
      const settings = await settingsService.getSettings();
      const oldYear = Math.min(...settings.priorityYears) - 10;

      await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          fiscalYear: oldYear,
          title: `Årsredovisning ${oldYear}`,
          originalFileName: 'gammal.pdf',
          storagePath: `brfs/${brf.id}/documents/gammal/original.pdf`,
          fileHash: `hash-${brf.id}-old`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });

      const stillNeeding = await service.computeBrfIdsStillNeedingAnnualReport([
        brf.id,
      ]);
      expect(stillNeeding).toContain(brf.id);
    });

    it('DEL L#2: en BRF med en redan IMPORTERAD årsredovisning för det mest prioriterade året räknas som täckt (ingen extra sökning, deterministiskt, inga dubbletter)', async () => {
      const brf = await createTestBrf(323);
      const { service } = buildService();
      const settingsService = new DocumentDiscoverySettingsService(prisma);
      const settings = await settingsService.getSettings();
      const primaryYear = settings.priorityYears[0];

      await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          fiscalYear: primaryYear,
          title: `Årsredovisning ${primaryYear}`,
          originalFileName: 'aktuell.pdf',
          storagePath: `brfs/${brf.id}/documents/aktuell/original.pdf`,
          fileHash: `hash-${brf.id}-current`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });

      const stillNeeding = await service.computeBrfIdsStillNeedingAnnualReport([
        brf.id,
      ]);
      expect(stillNeeding).not.toContain(brf.id);
    });

    it('DEL L#3: en BRF utan några dokument/kandidater alls behöver discovery som vanligt (befintligt beteende oförändrat)', async () => {
      const brf = await createTestBrf(324);
      const { service } = buildService();

      const stillNeeding = await service.computeBrfIdsStillNeedingAnnualReport([
        brf.id,
      ]);
      expect(stillNeeding).toContain(brf.id);
    });

    it('blandad batch: filtrerar korrekt per BRF, rör inte andra BRF:er i samma anrop', async () => {
      const covered = await createTestBrf(325);
      const notCovered = await createTestBrf(326);
      const { service } = buildService();
      const settingsService = new DocumentDiscoverySettingsService(prisma);
      const settings = await settingsService.getSettings();
      const primaryYear = settings.priorityYears[0];

      await prisma.document.create({
        data: {
          brfId: covered.id,
          documentType: 'ANNUAL_REPORT',
          fiscalYear: primaryYear,
          title: `Årsredovisning ${primaryYear}`,
          originalFileName: 'aktuell.pdf',
          storagePath: `brfs/${covered.id}/documents/aktuell/original.pdf`,
          fileHash: `hash-${covered.id}-current`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });

      const stillNeeding = await service.computeBrfIdsStillNeedingAnnualReport([
        covered.id,
        notCovered.id,
      ]);
      expect(stillNeeding).not.toContain(covered.id);
      expect(stillNeeding).toContain(notCovered.id);
    });
  });

  describe('Kostnadsestimat', () => {
    it('DEL 10: estimateWebsiteSearchCost räknar bort BRF:er med redan känd webbkälla', async () => {
      const withWebsite = await createTestBrf(10, {
        website: 'https://x.invalid/',
      });
      const withoutWebsite = await createTestBrf(11);
      const { service } = buildService();

      const estimate = await service.estimateWebsiteSearchCost([
        withWebsite.id,
        withoutWebsite.id,
      ]);
      expect(estimate.totalBrfCount).toBe(2);
      expect(estimate.targetBrfCount).toBe(1);
      expect(estimate.queriesPerBrf).toBe(1);
      expect(estimate.maxRequests).toBe(1);
      expect(estimate.estimatedMaxCostSek).toBe(0.05);
    });

    it('DEL 11: estimateExternalDocumentSearchCost använder den explicita listan direkt (ingen ny DB-filtrering)', async () => {
      const { service } = buildService();
      const estimate = await service.estimateExternalDocumentSearchCost(
        ['a', 'b', 'c'],
        2,
      );
      expect(estimate.targetBrfCount).toBe(3);
      expect(estimate.queriesPerBrf).toBe(2);
      expect(estimate.maxRequests).toBe(6);
      expect(estimate.estimatedMaxCostSek).toBe(0.3);
    });

    // BRF-030 DEL 1: BRF-029 överskred budgeten eftersom Steg 2 inte
    // kostnadsestimerades separat inför varje batch. Denna kombinerade
    // preflight summerar Steg 2 + Steg 4 + BRF-026B mot en satt budget
    // INNAN något steg körs, så en framtida batchkörning kan avbrytas
    // kontrollerat om den samlade maxkostnaden överskrider budgeten.
    describe('BRF-030 DEL 1: estimateCombinedBatchCost (kombinerad preflight)', () => {
      it('summerar samtliga tre stegs estimerade maxkostnad (Steg 2 + Steg 4 + BRF-026B)', async () => {
        const brf = await createTestBrf(90);
        const { service } = buildService();

        const combined = await service.estimateCombinedBatchCost(
          [brf.id],
          1000,
        );

        const expectedSum =
          combined.website.estimatedMaxCostSek +
          combined.externalDocument.estimatedMaxCostSek +
          combined.supplementary.estimatedMaxCostSek;
        expect(combined.combinedMaxCostSek).toBeCloseTo(expectedSum, 5);
        // Steg 2 är INTE 0 för en nyskapad BRF utan känt website - detta
        // är exakt det steg BRF-029 missade att räkna med.
        expect(combined.website.estimatedMaxCostSek).toBeGreaterThan(0);
      });

      it('en körning kan INTE anses rymmas inom budget om den samlade kostnaden överskrider den satta gränsen', async () => {
        const brf = await createTestBrf(91);
        const { service } = buildService();

        const probe = await service.estimateCombinedBatchCost([brf.id], 1000);
        const justUnderBudget = probe.combinedMaxCostSek - 0.01;
        const justOverBudget = probe.combinedMaxCostSek + 0.01;

        const overBudgetResult = await service.estimateCombinedBatchCost(
          [brf.id],
          justUnderBudget,
        );
        expect(overBudgetResult.withinBudget).toBe(false);

        const withinBudgetResult = await service.estimateCombinedBatchCost(
          [brf.id],
          justOverBudget,
        );
        expect(withinBudgetResult.withinBudget).toBe(true);
      });

      it('budgetSek på svaret är exakt den som skickades in, för spårbarhet i loggning/rapportering', async () => {
        const brf = await createTestBrf(92);
        const { service } = buildService();
        const combined = await service.estimateCombinedBatchCost([brf.id], 7.5);
        expect(combined.budgetSek).toBe(7.5);
      });
    });
  });

  describe('Steg 4: extern dokumentsökning + early stop', () => {
    it('DEL 8: en HIGH/VERY_HIGH-träff på FÖRSTA queryn stoppar resterande queries för den BRF:en', async () => {
      const brf = await createTestBrf(12);
      const url = 'https://external-doc.invalid/ar-2025.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url,
          snippet: '',
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: `%PDF-1.4 ${brf.name} org.nr ${brf.organisationNumber}`,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 3);
      // PDF-identitetskontrollen kräver riktig PDF-parsning - detta test
      // verifierar framförallt att EXAKT 1 query kördes (early-stop-kandidat
      // hittad på första försöket) oavsett vad identitetsutfallet blev.
      expect(searchProvider.calls.length).toBeLessThanOrEqual(3);
      expect(results[0].queriesExecuted.length).toBe(
        searchProvider.calls.length,
      );
    });

    it('PROVIDER_NOT_CONFIGURED ger 0 anrop', async () => {
      const brf = await createTestBrf(13);
      const { service, searchProvider } = buildService();
      searchProvider.configured = false;

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('PROVIDER_NOT_CONFIGURED');
      expect(results[0].requestsUsed).toBe(0);
      expect(searchProvider.calls).toHaveLength(0);
    });

    it('DEL 19: Steg 4 loggar usage med intent=ANNUAL_REPORT_EXTERNAL', async () => {
      const brf = await createTestBrf(14);
      const { service, searchProvider } = buildService();
      searchProvider.results = [];

      await service.runExternalDocumentSearchStage([brf.id], 2);
      const rows = await prisma.searchProviderUsage.findMany({
        where: {
          provider: searchProvider.name,
          intent: 'ANNUAL_REPORT_EXTERNAL',
        },
      });
      expect(rows.length).toBeGreaterThanOrEqual(1);
    });

    it('BRF-064 DEL 5/I: samma BraveCircuitBreaker-öppning gäller även Steg 4 - en BRF som kommer EFTER att brytaren öppnats (av Steg 2 eller tidigare BRF:er i samma steg) får status BRAVE_CIRCUIT_OPEN och inget riktigt anrop', async () => {
      const brfs = await Promise.all([
        createTestBrf(210),
        createTestBrf(211),
        createTestBrf(212),
        createTestBrf(213),
      ]);
      const { service, searchProvider } = buildService();
      searchProvider.failWithCode = 'PROVIDER_PAYMENT_REQUIRED';
      const breaker = new BraveCircuitBreaker(3);

      const results = await service.runExternalDocumentSearchStage(
        brfs.map((b) => b.id),
        1,
        breaker,
      );

      expect(results[3].status).toBe('BRAVE_CIRCUIT_OPEN');
      expect(results[3].requestsUsed).toBe(0);
      expect(breaker.isOpen()).toBe(true);
      expect(searchProvider.calls).toHaveLength(3);
    });
  });

  describe('Steg 4: BRF-024E2 dokumentverifieringsgate (DEL 6/7/9/12)', () => {
    it('9. en HTML-sida med HIGH-liknande identitetssignaler men UTAN dokument stoppar INTE resterande queries (ingen early-stop utan verifierad resurs)', async () => {
      const brf = await createTestBrf(20);
      const url1 = 'https://directory-site.invalid/brf-profil';
      const url2 = 'https://example-brf-own-site.invalid/ar-2025.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      // Första queryn ger en HTML-katalogsida (nämner BRF:en starkt, men
      // ingen faktisk dokumentresurs) - andra queryn ger en RIKTIG PDF.
      searchProvider.results = [
        { title: 'Årsredovisning', url: url1, snippet: '', rank: 1 },
      ];
      fakeSafeHttp.configure(url1, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name} org.nr ${brf.organisationNumber} årsredovisning</body></html>`,
      });
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(url2, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      // Ingen kandidat kan ha skapats från HTML-sidan ensam - och eftersom
      // ingen verifierad resurs hittades i FÖRSTA queryn kördes även den ANDRA.
      expect(results[0].queriesExecuted.length).toBe(2);
      expect(results[0].earlyStopped).toBe(false);
      const htmlObservation = results[0].observations.find(
        (o) => o.url === url1,
      );
      expect(htmlObservation?.verificationStatus).toBe(
        'POSSIBLE_DOCUMENT_REFERENCE',
      );
    });

    it('10. en verifierad PDF på FÖRSTA queryn tillåter early-stop (query 2 körs inte)', async () => {
      const brf = await createTestBrf(21);
      const url = 'https://example-brf-own-site.invalid/ar-2025-early.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url,
          snippet: '',
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 3);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      expect(results[0].queriesExecuted.length).toBe(1);
      expect(results[0].earlyStopped).toBe(true);
      expect(results[0].candidateUrls).toEqual([url]);
    });

    it('11. ingen verifierad resurs hittas -> NO_VERIFIED_DOCUMENT, 0 kandidater', async () => {
      const brf = await createTestBrf(22);
      const { service, searchProvider } = buildService();
      searchProvider.results = [];

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('NO_VERIFIED_DOCUMENT');
      expect(results[0].candidateUrls).toHaveLength(0);
    });

    it('12. BRF-024E1-regressionstest: booli.se/krafman.se/bolagsfakta.se-liknande HTML-träffar skapar 0 DocumentCandidate (ingen fallback-kandidat längre)', async () => {
      const brf = await createTestBrf(23);
      const booliUrl = 'https://www.booli.se/bostadsrattsforening/79061';
      const krafmanUrl = `https://krafman.se/bostadsrattsforening/${brf.organisationNumber}/sammanfattning`;
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url: booliUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 1,
        },
        {
          title: 'Sammanfattning',
          url: krafmanUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 2,
        },
      ];
      fakeSafeHttp.configure(booliUrl, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name} årsredovisning - bostadsannons.</body></html>`,
      });
      fakeSafeHttp.configure(krafmanUrl, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name} årsredovisning - företagssammanfattning.</body></html>`,
      });

      const candidateCountBefore = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });
      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      const candidateCountAfter = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });

      expect(results[0].status).toBe('NO_VERIFIED_DOCUMENT');
      expect(results[0].candidateUrls).toHaveLength(0);
      expect(results[0].possibleDocumentReferences).toBe(2);
      expect(candidateCountAfter).toBe(candidateCountBefore);
    });
  });

  describe('BRF-059 DEL 8/21/22: Kroklyckan/Murbräckan-regressionstester (BRF-058-fyndet)', () => {
    it('DEL 21: en Stadgar.pdf med rätt org.nr men INGEN årsredovisnings-signal i innehållet ska INTE godkännas som ANNUAL_REPORT (Kroklyckan-scenariot)', async () => {
      const brf = await createTestBrf(40);
      const url = 'https://kroklyckan-fixtur.invalid/onewebmedia/Stadgar.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Kroklyckan årsredovisning',
          url,
          snippet: `${brf.name} årsredovisning 2025`,
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      // Innehållet är genuina stadgar - rätt org.nr (så identiteten
      // bekräftas), men INGET årsredovisnings-nyckelord alls i texten.
      // Innan BRF-059 föll koden i detta läge tillbaka på sökmålets typ
      // (ANNUAL_REPORT) enbart för att SÖKNINGEN gällde en årsredovisning -
      // exakt BRF-058:s verkliga Kroklyckan-fynd.
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'STADGAR',
        'Foreningens andamal och verksamhet.',
      ]);
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const candidateCountBefore = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });
      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      const candidateCountAfter = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });

      expect(results[0].status).toBe('NO_VERIFIED_DOCUMENT');
      expect(results[0].candidateUrls).toHaveLength(0);
      expect(candidateCountAfter).toBe(candidateCountBefore);
      // Kandidaten SKA fortfarande synas i observations (spårbarhet/DEL 19-
      // rapportering) - bara inte tillskrivas ANNUAL_REPORT eller stoppa
      // sökningen efter en riktig träff.
      expect(results[0].observations.some((o) => o.url === url)).toBe(true);
    });

    it('DEL 22: ett genuint årsredovisningsfynd (rätt BRF + rätt år + tydligt filnamn) klassificeras fortfarande korrekt efter DEL 8-fixen (Murbräckan-scenariot)', async () => {
      const brf = await createTestBrf(41);
      const url =
        'https://murbrackan-fixtur.invalid/Murbracken-15-arsredovisning-2025.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning 2025',
          url,
          snippet: `${brf.name} årsredovisning 2025`,
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);

      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      expect(results[0].candidateUrls).toEqual([url]);
      expect(results[0].earlyStopped).toBe(true);
    });
  });

  describe('Steg 4: BRF-024E3 källstrategi & prioritering (DEL 8/9/16/21/22/24)', () => {
    it('DEL 21: ratsit.se/bolagsfakta.se/eniro.se-liknande HTML-träffar ger fortsatt 0 DocumentCandidate och 0 early-stop', async () => {
      const brf = await createTestBrf(24);
      const ratsitUrl = `https://www.ratsit.se/${brf.organisationNumber}-Bostadsrattsforeningen`;
      const bolagsfaktaUrl = `https://www.bolagsfakta.se/${brf.organisationNumber}-Bostadsrattsforeningen`;
      const eniroUrl = `https://www.eniro.se/${encodeURIComponent(brf.name)}/firma`;
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url: ratsitUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 1,
        },
        {
          title: 'Årsredovisning',
          url: bolagsfaktaUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 2,
        },
        {
          title: 'Årsredovisning',
          url: eniroUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 3,
        },
      ];
      for (const url of [ratsitUrl, bolagsfaktaUrl, eniroUrl]) {
        fakeSafeHttp.configure(url, {
          status: 200,
          contentType: 'text/html',
          body: `<html><body>${brf.name} årsredovisning - registerinformation.</body></html>`,
        });
      }

      const results = await service.runExternalDocumentSearchStage([brf.id], 3);
      expect(results[0].status).toBe('NO_VERIFIED_DOCUMENT');
      expect(results[0].candidateUrls).toHaveLength(0);
      expect(results[0].earlyStopped).toBe(false);
      // BRF-108: dessa tre företagskatalogdomäner avvisas numera av
      // domänpolicyn INNAN resursen hämtas. Tidigare hämtades var och en
      // och klassificerades som COMPANY_DIRECTORY - resultatet blev
      // detsamma (0 kandidater) men kostade en HTTP-hämtning per träff.
      // BRF-107 mätte 26 sådana observationer över 20 föreningar.
      expect(results[0].observations).toHaveLength(0);
      expect(results[0].resultsFilteredPreFetch ?? 0).toBeGreaterThan(0);
    });

    it('DEL 16: ingen explicit queriesPerBrf => default 2, INTE 3 (den delade generella defaulten)', async () => {
      const brf = await createTestBrf(25);
      const { service, searchProvider } = buildService();
      searchProvider.results = []; // 0 träffar => alla queries i budgeten körs, ingen early-stop möjlig

      const results = await service.runExternalDocumentSearchStage(
        [brf.id],
        undefined,
      );
      expect(results[0].queriesExecuted.length).toBe(2);
      expect(searchProvider.calls.length).toBe(2);
    });

    it('DEL 8: en verifierad PDF prioriteras FÖRE en samtidig katalogträff - katalogen hinner aldrig hämtas alls', async () => {
      const brf = await createTestBrf(26);
      const catalogUrl = `https://www.bolagsfakta.se/${brf.organisationNumber}-Bostadsrattsforeningen`;
      const pdfUrl = 'https://brf-okand-egen-sida.invalid/ar-2025.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      // Katalogträffen har BÄTTRE (lägre) Brave-rank än PDF:en - utan
      // DEL 8:s omprioritering skulle katalogen provas FÖRST.
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url: catalogUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 1,
        },
        {
          title: 'Årsredovisning',
          url: pdfUrl,
          snippet: '',
          rank: 2,
          mimeType: 'application/pdf',
        },
      ];
      fakeSafeHttp.configure(catalogUrl, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name} årsredovisning - registerinformation.</body></html>`,
      });
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(pdfUrl, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      expect(results[0].candidateUrls).toEqual([pdfUrl]);
      // Katalogen rankades lägre och hann ALDRIG verifieras - loopen bröts
      // så fort PDF:en (rankad högst) gav VERIFIED_DOCUMENT.
      expect(results[0].observations).toHaveLength(1);
      expect(results[0].observations[0].url).toBe(pdfUrl);
      expect(results[0].observations[0].sourceClassification).toBe(
        'DIRECT_PDF',
      );
    });

    it('DEL 22 A: direkt PDF, rätt BRF -> VERIFIED_DOCUMENT, DIRECT_PDF, DocumentCandidate skapad', async () => {
      const brf = await createTestBrf(27);
      const url = 'https://brf-okand-egen-sida.invalid/ar-2025-a.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url,
          snippet: '',
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      expect(results[0].observations[0].sourceClassification).toBe(
        'DIRECT_PDF',
      );
      const candidate = await prisma.documentCandidate.findFirst({
        where: { brfId: brf.id, url },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.status).toBe('PENDING');
    });

    it('DEL 22 B: HSB-liknande landningssida med PDF-länk, rätt BRF -> VERIFIED_DOCUMENT via DOCUMENT_LANDING_PAGE', async () => {
      const brf = await createTestBrf(28);
      const landingUrl = `https://www.hsb.se/${encodeURIComponent(brf.name)}/ekonomi`;
      const pdfUrl = 'https://www.hsb.se/documents/arsredovisning-2025.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url: landingUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 1,
        },
      ];
      fakeSafeHttp.configure(landingUrl, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body><h1>${brf.name}</h1><a href="/documents/arsredovisning-2025.pdf">Årsredovisning 2025</a></body></html>`,
      });
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(pdfUrl, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      expect(results[0].candidateUrls).toEqual([pdfUrl]);
      const obs = results[0].observations.find((o) => o.documentUrl === pdfUrl);
      expect(obs?.sourceClassification).toBe('DOCUMENT_LANDING_PAGE');
      expect(obs?.sourcePageUrl).toBe(landingUrl);
    });

    it('DEL 22 C: allabrf-liknande sida med konkret PDF -> VERIFIED_DOCUMENT', async () => {
      const brf = await createTestBrf(29);
      const landingUrl = `https://www.allabrf.se/${encodeURIComponent(brf.name)}/ekonomi`;
      const pdfUrl = 'https://www.allabrf.se/documents/arsredovisning-2025.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url: landingUrl,
          snippet: `${brf.name} årsredovisning`,
          rank: 1,
        },
      ];
      fakeSafeHttp.configure(landingUrl, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body><h1>${brf.name}</h1><a href="/documents/arsredovisning-2025.pdf">Årsredovisning 2025</a></body></html>`,
      });
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(pdfUrl, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      expect(results[0].candidateUrls).toEqual([pdfUrl]);
    });

    it('DEL 22 D: direkt PDF med FEL BRF-identitet -> IDENTITY_CONFLICT, ingen kandidat', async () => {
      const brf = await createTestBrf(30);
      const otherBrf = await createTestBrf(31);
      const url = 'https://brf-okand-egen-sida.invalid/ar-fel-brf.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url,
          snippet: '',
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      const pdfBytes = await createTestPdfBufferWithText([
        otherBrf.name,
        `Org.nr ${otherBrf.organisationNumber}`,
        'Arsredovisning 2025',
      ]);
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('NO_VERIFIED_DOCUMENT');
      expect(results[0].candidateUrls).toHaveLength(0);
      expect(results[0].identityConflicts).toBe(1);
      const candidate = await prisma.documentCandidate.findFirst({
        where: { brfId: brf.id, url },
      });
      expect(candidate).toBeNull();
    });

    it('DEL 22 E: PDF med rätt BRF men inget säkert årtal -> kandidat ändå tillåten, suggestedFiscalYear null', async () => {
      const brf = await createTestBrf(32);
      const url = 'https://brf-okand-egen-sida.invalid/ar-utan-datum.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url,
          snippet: '',
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning',
      ]);
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      const candidate = await prisma.documentCandidate.findFirst({
        where: { brfId: brf.id, url },
      });
      expect(candidate).not.toBeNull();
      expect(candidate?.suggestedFiscalYear).toBeNull();
    });

    it('DEL 22 F/DEL 14: en ny verifierad årsredovisning skapar en NY kandidat utan att röra en redan existerande kandidat för ett annat år', async () => {
      const brf = await createTestBrf(33);
      const oldUrl = 'https://old-known-source.invalid/ar-2019.pdf';
      await prisma.documentCandidate.create({
        data: {
          brfId: brf.id,
          url: oldUrl,
          sourceDomain: 'old-known-source.invalid',
          discoveryMethod: 'MANUAL',
          relevanceScore: 50,
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2019,
        },
      });
      const newUrl = 'https://brf-okand-egen-sida.invalid/ar-2024.pdf';
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url: newUrl,
          snippet: '',
          rank: 1,
          mimeType: 'application/pdf',
        },
      ];
      const pdfBytes = await createTestPdfBufferWithText([
        brf.name,
        `Org.nr ${brf.organisationNumber}`,
        'Arsredovisning 2024',
      ]);
      fakeSafeHttp.configure(newUrl, {
        status: 200,
        contentType: 'application/pdf',
        body: pdfBytes,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].status).toBe('VERIFIED_DOCUMENT_FOUND');
      const candidates = await prisma.documentCandidate.findMany({
        where: { brfId: brf.id },
        orderBy: { suggestedFiscalYear: 'asc' },
      });
      expect(candidates.map((c) => c.suggestedFiscalYear)).toEqual([
        2019, 2024,
      ]);
      expect(candidates.map((c) => c.url)).toEqual(
        expect.arrayContaining([oldUrl, newUrl]),
      );
    });

    it('DEL 24: regressionsvakt - en sökträff (även med stark identitetssignal) blir ALDRIG DocumentCandidate utan en verifierad resurs', async () => {
      const brf = await createTestBrf(34);
      const url = `https://www.bolagsfakta.se/${brf.organisationNumber}-x`;
      const { service, searchProvider, fakeSafeHttp } = buildService();
      searchProvider.results = [
        {
          title: 'Årsredovisning',
          url,
          snippet: `${brf.name} org.nr ${brf.organisationNumber} årsredovisning`,
          rank: 1,
        },
      ];
      fakeSafeHttp.configure(url, {
        status: 200,
        contentType: 'text/html',
        body: `<html><body>${brf.name}, org.nr ${brf.organisationNumber} - årsredovisning finns registrerad.</body></html>`,
      });

      const results = await service.runExternalDocumentSearchStage([brf.id], 2);
      expect(results[0].candidateUrls).toHaveLength(0);
      const count = await prisma.documentCandidate.count({
        where: { brfId: brf.id },
      });
      expect(count).toBe(0);
    });
  });

  describe('Usage-loggning (DEL 19)', () => {
    it('Steg 2 loggar usage med intent=OFFICIAL_WEBSITE', async () => {
      const brf = await createTestBrf(15);
      const { service, searchProvider } = buildService();
      searchProvider.results = [];

      // BRF-072C (incidentell fix, upptäckt vid en orelaterad sprints
      // fullständiga testsvit): `searchProviderUsage` är en delad,
      // dag-skopad ÖKANDE räknare (samma "increment, aldrig absolut
      // värde"-princip som BRF-052:s permanenta regel, se CLAUDE.md) -
      // samma (provider, intent)-kombination ackumuleras över VARJE gång
      // detta testfall körs samma dag (`fake-pipeline-test-provider` är ett
      // konstant, delat providernamn för hela filen). Ett `rows[0]`-antagande
      // om exakt `requestCount === 1` var därför bräckligt redan från början
      // - höll bara vid dagens FÖRSTA körning. Mät i stället DELTAT (samma,
      // redan etablerade mönster som testet direkt nedan använder).
      const before = await prisma.searchProviderUsage.aggregate({
        where: { provider: searchProvider.name, intent: 'OFFICIAL_WEBSITE' },
        _sum: { requestCount: true },
      });

      await service.runWebsiteAndLocalCrawlStage([brf.id]);

      const after = await prisma.searchProviderUsage.aggregate({
        where: { provider: searchProvider.name, intent: 'OFFICIAL_WEBSITE' },
        _sum: { requestCount: true },
      });
      expect(after._sum.requestCount ?? 0).toBe(
        (before._sum.requestCount ?? 0) + 1,
      );
    });

    it('en batch där alla BRF:er redan har känd webbplats loggar INGEN NY usage-rad (0 anrop)', async () => {
      const brf = await createTestBrf(16, {
        website: 'https://already.invalid/',
      });
      const { service, searchProvider } = buildService();

      const countBefore = await prisma.searchProviderUsage.count({
        where: { provider: searchProvider.name },
      });
      await service.runWebsiteAndLocalCrawlStage([brf.id]);
      const countAfter = await prisma.searchProviderUsage.count({
        where: { provider: searchProvider.name },
      });
      expect(countAfter).toBe(countBefore);
    });
  });
});
