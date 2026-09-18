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
import { DiscoveryMethod } from '../../generated/prisma/client';
import { createTestPdfBufferWithText } from '../../test/fixtures/create-test-pdf';
import { SearchExecutionCacheService } from './search-execution-cache.service';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * BRF-026A DEL 22: den generella, flera-dokumenttyper-och-år-medvetna
 * pipelinen (till skillnad från search-discovery-pipeline.service.
 * integration.spec.ts, som medvetet är låst till EN typ/EN år - se den
 * filens egen kommentar). En egen FakeSearchProvider som svarar OLIKA per
 * query (matchar på query-strängens innehåll) krävs för att kunna testa
 * årsprioritering på ett realistiskt sätt.
 */
class QueryAwareFakeSearchProvider implements SearchProvider {
  readonly name = 'fake-multi-target-provider';
  calls: SearchQuery[] = [];
  /** Nyckel: en substräng som måste förekomma i query.query. Första matchande nyckeln vinner. */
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
    { status: number; contentType: string; body: Buffer }
  >();

  configure(
    url: string,
    response: { status: number; contentType: string; body: Buffer },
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
      body: configured.body,
      redirectCount: 0,
    });
  }
}

class NoOpLocalCrawlProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  results: DiscoveryCandidateInput[] = [];
  discover(_brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]> {
    return Promise.resolve(this.results);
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

describe('SearchDiscoveryPipelineService - flera dokumenttyper/år (BRF-026A)', () => {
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
      path.join(os.tmpdir(), 'brf-026a-multi-target-'),
    );
    settingsService = new DocumentDiscoverySettingsService(prisma);
    previousSettings = await settingsService.getSettings();
    await settingsService.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: true,
      priorityYears: [2025, 2024, 2023],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: 6,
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
      where: { provider: 'fake-multi-target-provider' },
    });
    if (previousSettings) {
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

  async function createTestBrf(seed: number) {
    const base9 = `7698${String(seed).padStart(5, '0').slice(-5)}`;
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Multitarget 026A ${seed}`,
        organisationNumber: buildValidOrgNumber(base9),
        municipality: 'Multitargetkommun',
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

  async function configurePdfHit(
    fakeSafeHttp: FakeSafeHttpClient,
    url: string,
    textLines: string[],
  ) {
    const pdfBytes = await createTestPdfBufferWithText(textLines);
    fakeSafeHttp.configure(url, {
      status: 200,
      contentType: 'application/pdf',
      body: pdfBytes,
    });
  }

  // BRF-108: den ursprungliga regeln var att en verifierad årsredovisning
  // stoppade ALLA äldre årsmål. BRF-107 mätte konsekvensen: 2023 och 2022
  // fick noll försök hos samtliga 20 föreningar. Early-stop gäller därför
  // numera PER ÅR - ett funnet 2025 stoppar bara 2025.
  it('DEL 22 #1: 2025 hittas direkt - 2025 stoppas, men äldre år får fortfarande sitt grundförsök', async () => {
    const brf = await createTestBrf(1);
    const url = 'https://mt1.invalid/ar-2025.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('2025', [
      { title: 'AR', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Arsredovisning 2025',
    ]);

    const results = await service.runExternalDocumentSearchStage(
      [brf.id],
      undefined,
    );
    const arTargets = results[0].targets.filter(
      (t) => t.documentType === 'ANNUAL_REPORT',
    );
    const found = arTargets.find((t) => t.fiscalYear === 2025);
    expect(found?.verifiedUrl).toBe(url);
    // 2025 fick sin träff...
    expect(found).toBeDefined();
    // ...och de äldre åren svälts inte längre ut.
    expect(arTargets.length).toBeGreaterThan(1);
    expect(arTargets.map((t) => t.fiscalYear)).toContain(2024);
  });

  // BRF-108: "2023 provas aldrig" var den gamla, uppmätta bristen. Nu ska
  // 2023 tvärtom få sitt grundförsök även när 2024 gett träff.
  it('DEL 22 #2: 2025 saknas, 2024 hittas - 2024 stoppas, 2023 provas ändå', async () => {
    const brf = await createTestBrf(2);
    const url = 'https://mt2.invalid/ar-2024.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    // 2025-frågor ger inga träffar alls; 2024 ger en verifierbar PDF.
    searchProvider.responsesByQuerySubstring.set('2024', [
      { title: 'AR', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Arsredovisning 2024',
    ]);

    const results = await service.runExternalDocumentSearchStage(
      [brf.id],
      undefined,
    );
    const arTargets = results[0].targets.filter(
      (t) => t.documentType === 'ANNUAL_REPORT',
    );
    const years = arTargets.map((t) => t.fiscalYear);
    expect(years).toContain(2025);
    expect(years).toContain(2024);
    // BRF-108: 2023 får nu sitt grundförsök trots att 2024 gav träff -
    // early-stop gäller per år, inte per dokumenttyp.
    expect(years).toContain(2023);
    expect(arTargets.find((t) => t.fiscalYear === 2024)?.verifiedUrl).toBe(url);
    expect(
      arTargets.find((t) => t.fiscalYear === 2025)?.verifiedUrl,
    ).toBeNull();
  });

  it('DEL 22 #3/#4: 2025/2024 saknas, endast 2023 (sista prioriterade året) hittas', async () => {
    const brf = await createTestBrf(3);
    const url = 'https://mt3.invalid/ar-2023.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('2023', [
      { title: 'AR', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Arsredovisning 2023',
    ]);

    const results = await service.runExternalDocumentSearchStage(
      [brf.id],
      undefined,
    );
    const arTargets = results[0].targets.filter(
      (t) => t.documentType === 'ANNUAL_REPORT',
    );
    expect(arTargets.map((t) => t.fiscalYear)).toEqual([2025, 2024, 2023]);
    expect(
      arTargets.every((t) => t.fiscalYear !== 2023 || t.verifiedUrl === url),
    ).toBe(true);
    expect(results[0].candidateUrls).toEqual([url]);
  });

  it('DEL 22 #9: förvaltningsberättelse-rubrik INUTI en årsredovisning skapar INGEN separat MANAGEMENT_REPORT-kandidat', async () => {
    // BRF-026A: från och med HÄR behövs inte längre ett 3-årigt fönster
    // (det testades uttömmande av #1-#4 ovan) - ett smalare fönster
    // lämnar mer av den delade querybudgeten (6) kvar åt det AKTIVA
    // ANNUAL_REPORT-målet ATT MISSLYCKAS på (medvetet, för att verifiera
    // att MANAGEMENT_REPORT-målet fortfarande får sin egen budget) utan
    // att budgeten tar slut innan förvaltningsberättelse-målet nås.
    await settingsService.updateSettings({
      annualReportEnabled: true,
      managementReportEnabled: true,
      priorityYears: [2025],
      primaryYear: 2025,
      localCrawlEnabled: true,
      externalSearchEnabled: true,
      queriesPerBrf: 6,
      earlyStopEnabled: true,
      allowUnknownYearToReview: true,
      hsbRiksbyggenEnabled: true,
      brokerSiteEnabled: true,
    });
    const brf = await createTestBrf(9);
    const url = 'https://mt9.invalid/ar-2025.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('förvaltningsberättelse', [
      { title: 'FB', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    // PDF:en är en HEL årsredovisning som råkar innehålla ordet
    // "förvaltningsberättelse" - detta ska INTE ge en MANAGEMENT_REPORT-kandidat.
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Årsredovisning 2025. Förvaltningsberättelse. Styrelsen får härmed avge årsredovisning.',
    ]);
    // Blockera ANNUAL_REPORT-frågorna helt (0 träffar) så management-report-målet är det enda som hittar något.
    searchProvider.responsesByQuerySubstring.set('årsredovisning', []);

    await service.runExternalDocumentSearchStage([brf.id], undefined);

    const candidates = await prisma.documentCandidate.findMany({
      where: { brfId: brf.id },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].suggestedDocumentType).toBe('ANNUAL_REPORT');
  });

  it('DEL 22 #10: en genuint SEPARAT förvaltningsberättelse-PDF klassificeras korrekt MANAGEMENT_REPORT', async () => {
    const brf = await createTestBrf(10);
    const url = 'https://mt10.invalid/fb-2025.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('förvaltningsberättelse', [
      { title: 'FB', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    searchProvider.responsesByQuerySubstring.set('årsredovisning', []);
    // Kort, fristående dokument - innehåller ENDAST förvaltningsberättelsen, inte hela årsredovisningen.
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Förvaltningsberättelse för räkenskapsåret 2025.',
    ]);

    await service.runExternalDocumentSearchStage([brf.id], undefined);

    const candidates = await prisma.documentCandidate.findMany({
      where: { brfId: brf.id },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].suggestedDocumentType).toBe('MANAGEMENT_REPORT');
  });

  it('DEL 22 #11: samma PDF hittas via namn-queryn OCH org.nr-queryn för samma mål -> EN kandidat, inte två', async () => {
    const brf = await createTestBrf(11);
    const url = 'https://mt11.invalid/ar-2025.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    // Både namn- och org.nr-queryn (båda innehåller "2025") ger samma URL.
    searchProvider.responsesByQuerySubstring.set('2025', [
      { title: 'AR', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Arsredovisning 2025',
    ]);

    await service.runExternalDocumentSearchStage([brf.id], undefined);
    const candidates = await prisma.documentCandidate.findMany({
      where: { brfId: brf.id, url },
    });
    expect(candidates).toHaveLength(1);
  });

  it('DEL 22 #13/#14: early-stop är PER DOKUMENTTYP - en verifierad årsredovisning stoppar ENDAST kvarvarande årsredovisningsmål, aldrig en fortsatt aktiv förvaltningsberättelsesökning', async () => {
    const brf = await createTestBrf(14);
    const arUrl = 'https://mt14.invalid/ar-2025.pdf';
    const mrUrl = 'https://mt14.invalid/fb-2025.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('förvaltningsberättelse', [
      {
        title: 'FB',
        url: mrUrl,
        snippet: '',
        rank: 1,
        mimeType: 'application/pdf',
      },
    ]);
    searchProvider.responsesByQuerySubstring.set('årsredovisning', [
      {
        title: 'AR',
        url: arUrl,
        snippet: '',
        rank: 1,
        mimeType: 'application/pdf',
      },
    ]);
    await configurePdfHit(fakeSafeHttp, arUrl, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Arsredovisning 2025',
    ]);
    await configurePdfHit(fakeSafeHttp, mrUrl, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Forvaltningsberattelse 2025',
    ]);

    const results = await service.runExternalDocumentSearchStage(
      [brf.id],
      undefined,
    );
    const arTargets = results[0].targets.filter(
      (t) => t.documentType === 'ANNUAL_REPORT',
    );
    const mrTargets = results[0].targets.filter(
      (t) => t.documentType === 'MANAGEMENT_REPORT',
    );

    // Årsredovisning: 2025 verifierad -> 2024/2023 provas ALDRIG.
    expect(arTargets.map((t) => t.fiscalYear)).toEqual([2025]);
    // Förvaltningsberättelse: EN EGEN, oberoende sökning fortsätter trots att AR redan är klar.
    expect(mrTargets.length).toBeGreaterThan(0);
    expect(mrTargets[0].verifiedUrl).toBe(mrUrl);

    const candidates = await prisma.documentCandidate.findMany({
      where: { brfId: brf.id },
      select: { url: true, suggestedDocumentType: true },
    });
    expect(candidates.map((c) => c.url).sort()).toEqual([arUrl, mrUrl].sort());
  });

  it('DEL 22 #15: querybudget respekteras EXAKT - totalt antal körda queries överskrider aldrig queriesPerBrf', async () => {
    const brf = await createTestBrf(15);
    const { service, searchProvider } = buildService();
    // Inga träffar alls -> inget mål verifieras, alla mål/queries konsumerar budget tills den tar slut.
    searchProvider.responsesByQuerySubstring.set('', []);

    const results = await service.runExternalDocumentSearchStage([brf.id], 4);
    expect(results[0].requestsUsed).toBeLessThanOrEqual(4);
    expect(results[0].queriesExecuted.length).toBeLessThanOrEqual(4);
  });

  it('DEL 22 #16: SearchProviderUsage.requestCount matchar EXAKT antalet faktiska provider.search()-anrop', async () => {
    const brf = await createTestBrf(16);
    const { service, searchProvider } = buildService();
    searchProvider.responsesByQuerySubstring.set('', []);

    const before = await prisma.searchProviderUsage.count({
      where: { provider: 'fake-multi-target-provider' },
    });
    await service.runExternalDocumentSearchStage([brf.id], 3);
    const usageRows = await prisma.searchProviderUsage.findMany({
      where: { provider: 'fake-multi-target-provider' },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    const after = await prisma.searchProviderUsage.count({
      where: { provider: 'fake-multi-target-provider' },
    });
    expect(after).toBe(before + 1);
    expect(usageRows[0].requestCount).toBe(searchProvider.calls.length);
  });

  it('DEL 22 #20: inga domänskrivningar utanför DocumentCandidate/SearchProviderUsage - 0 Agreement/AgreementService/Supplier/PriceRecord skapas', async () => {
    const brf = await createTestBrf(20);
    const url = 'https://mt20.invalid/ar-2025.pdf';
    const { service, searchProvider, fakeSafeHttp } = buildService();
    searchProvider.responsesByQuerySubstring.set('2025', [
      { title: 'AR', url, snippet: '', rank: 1, mimeType: 'application/pdf' },
    ]);
    await configurePdfHit(fakeSafeHttp, url, [
      brf.name,
      `Org.nr ${brf.organisationNumber}`,
      'Arsredovisning 2025',
    ]);

    const [
      agreementsBefore,
      servicesBefore,
      suppliersBefore,
      pricesBefore,
      documentsBefore,
    ] = await Promise.all([
      prisma.agreement.count(),
      prisma.agreementService.count(),
      prisma.supplier.count(),
      prisma.priceRecord.count(),
      prisma.document.count(),
    ]);

    await service.runExternalDocumentSearchStage([brf.id], undefined);

    const [
      agreementsAfter,
      servicesAfter,
      suppliersAfter,
      pricesAfter,
      documentsAfter,
    ] = await Promise.all([
      prisma.agreement.count(),
      prisma.agreementService.count(),
      prisma.supplier.count(),
      prisma.priceRecord.count(),
      prisma.document.count(),
    ]);

    expect(agreementsAfter).toBe(agreementsBefore);
    expect(servicesAfter).toBe(servicesBefore);
    expect(suppliersAfter).toBe(suppliersBefore);
    expect(pricesAfter).toBe(pricesBefore);
    expect(documentsAfter).toBe(documentsBefore);
  });
});
