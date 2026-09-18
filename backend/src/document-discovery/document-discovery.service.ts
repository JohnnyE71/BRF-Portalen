import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import {
  buildTooOldReason,
  evaluateAnnualReportImportAge,
} from '../documents/annual-report-import-policy';
import {
  MAX_PDF_SIZE_BYTES,
  PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
  validatePdfUpload,
} from '../documents/pdf/pdf-validation';
import { SafeFetchError, SafeHttpClient } from './safe-fetch/safe-http-client';
import { DISCOVERY_PROVIDERS } from './providers/providers.module';
import {
  DiscoverOptions,
  BrfForDiscovery,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './providers/discovery-provider.interface';
import {
  IdentityEvidenceItem,
  computeIdentityConfidence,
  dedupeEvidence,
} from './providers/identity';
import { PdfIdentityInspector } from './providers/pdf-identity-inspector';
import { isUrlAllowedByRobots } from './providers/robots-txt';
import type { DocumentFetchStatus } from '../../generated/prisma/client';
import { classifyDocumentSource } from '../document-inbox/document-source-kind';

/**
 * BRF-113: översätter PdfIdentityInspectors felorsak till hämtningsstatus.
 * FORBIDDEN_URL är robots (referensen är fortfarande FOUND); HTTP_ERROR utan
 * närmare status behandlas konservativt som FETCH_FAILED - LINK_UNAVAILABLE
 * sätts först när en granskare eller en senare kontroll bekräftat att
 * länken är borta.
 */
function mapInspectionFailureToFetchStatus(
  reason: string | undefined,
): DocumentFetchStatus {
  switch (reason) {
    case 'FORBIDDEN_URL':
      return 'BLOCKED_BY_ROBOTS';
    case 'HTTP_ERROR':
    case 'DNS_RESOLUTION_FAILED':
    case 'NETWORK_ERROR':
    case 'TIMEOUT':
    case 'TOO_LARGE':
    case 'WRONG_CONTENT_TYPE':
      return 'FETCH_FAILED';
    default:
      return 'UNKNOWN';
  }
}
import {
  DiscoveryMethod,
  DocumentCandidateStatus,
  DocumentType,
  IdentityConfidence,
  Prisma,
} from '../../generated/prisma/client';

// BRF-004B: hur många kandidater per körning som får få sin PDF hämtad och
// textanalyserad för identitetskontroll. Detta är ett EXTRA nätverksanrop
// per kandidat (utöver sidcrawlingen), så begränsas medvetet - och görs bara
// för kandidater som redan har en igenkänd dokumenttyp (annars slösas
// hämtningar på uppenbart irrelevanta blanketter/protokoll).
const MAX_PDF_INSPECTIONS_PER_RUN = 20;

const CANDIDATE_INCLUDE = {
  brf: { select: { id: true, name: true, municipality: true } },
  evidence: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.DocumentCandidateInclude;

type CandidateWithBrf = Prisma.DocumentCandidateGetPayload<{
  include: typeof CANDIDATE_INCLUDE;
}>;

function toCandidateResponse(candidate: CandidateWithBrf) {
  return {
    id: candidate.id,
    brf: candidate.brf,
    url: candidate.url,
    sourcePageUrl: candidate.sourcePageUrl,
    sourceDomain: candidate.sourceDomain,
    discoveredFileName: candidate.discoveredFileName,
    suggestedDocumentType: candidate.suggestedDocumentType,
    suggestedFiscalYear: candidate.suggestedFiscalYear,
    title: candidate.title,
    discoveredAt: candidate.discoveredAt,
    discoveryMethod: candidate.discoveryMethod,
    status: candidate.status,
    relevanceScore: candidate.relevanceScore,
    notes: candidate.notes,
    identityConfidence: candidate.identityConfidence,
    pdfInspectedAt: candidate.pdfInspectedAt,
    evidence: candidate.evidence.map((e) => ({
      type: e.type,
      detail: e.detail,
    })),
    reviewedAt: candidate.reviewedAt,
    reviewedById: candidate.reviewedById,
    importedDocumentId: candidate.importedDocumentId,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

export type DocumentCandidateResponse = ReturnType<typeof toCandidateResponse>;

function appendNote(existing: string | null, addition: string): string {
  return existing ? `${existing}\n${addition}` : addition;
}

function fileNameFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const segments = url.pathname.split('/').filter(Boolean);
    return segments.length > 0
      ? decodeURIComponent(segments[segments.length - 1])
      : 'dokument.pdf';
  } catch {
    return 'dokument.pdf';
  }
}

export interface ListDocumentCandidatesQuery {
  brfId?: string;
  status?: DocumentCandidateStatus;
  municipality?: string;
  documentType?: DocumentType;
  fiscalYear?: number;
  identityConfidence?: IdentityConfidence;
  discoveryMethod?: DiscoveryMethod;
  page?: number;
  pageSize?: number;
  sortBy?:
    'discoveredAt' | 'relevanceScore' | 'status' | 'brf' | 'identityConfidence';
  sortOrder?: 'asc' | 'desc';
}

// BRF-024C DEL 8: samma sju utfall som sprintuppdraget definierar. Ett
// BRF radas alltid ner till EXAKT en status - WEBSITE_AVAILABLE nämns
// uttryckligen i uppdraget men behövs inte som ett eget värde här: en
// känd webbkälla utan årsredovisningsfynd blir NO_ANNUAL_REPORT_FOUND
// (websiteSource-fältet visar ATT/HUR webbkällan redan var känd) - annars
// hade två värden behövt sättas samtidigt för samma BRF.
export type AnnualReportPreviewStatus =
  | 'WEBSITE_MISSING'
  | 'ANNUAL_REPORT_FOUND'
  | 'NO_ANNUAL_REPORT_FOUND'
  | 'IDENTITY_CONFLICT'
  | 'BLOCKED'
  | 'TECHNICAL_ERROR';

export interface AnnualReportPreviewFoundItem {
  url: string;
  suggestedFiscalYear: number | null;
  title: string | null;
  sourceDomain: string;
  discoveryMethod: DiscoveryMethod;
  identityConfidence: IdentityConfidence;
  alreadyCandidate: boolean;
  alreadyImported: boolean;
}

export interface AnnualReportPreviewResult {
  brfId: string;
  brfName: string;
  status: AnnualReportPreviewStatus;
  websiteSource: 'BRF_WEBSITE_FIELD' | 'APPROVED_EXTERNAL_SOURCE' | null;
  found: AnnualReportPreviewFoundItem[];
  errorMessage?: string;
}

export interface CreateCandidatesFromPreviewResult {
  brfId: string;
  created: number;
  items: Array<{
    url: string;
    outcome: 'CREATED' | 'ALREADY_EXISTS' | 'NOT_FOUND_IN_FRESH_DISCOVERY';
  }>;
}

// BRF-053: en enkel, JSON-lagrad steghistorik - samma form som
// BrfPopulationDiscoveryRun.stepHistory (BRF-052), medvetet återanvänd rakt
// av istället för en ny, egen struktur.
interface BatchStepHistoryEntry {
  step: number;
  label: string;
  detail: string | null;
  status: 'DONE' | 'ACTIVE';
  completedAt: string | null;
}

function parseBatchStepHistory(
  value: Prisma.JsonValue | null | undefined,
): BatchStepHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => entry as unknown as BatchStepHistoryEntry);
}

export interface DocumentImportBatchCandidateResult {
  id: string;
  brfName: string;
  label: string;
  status: DocumentCandidateStatus;
  notes: string | null;
  importedDocumentId: string | null;
}

export interface DocumentImportBatchRunResponse {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: BatchStepHistoryEntry[];
  totalItems: number;
  processedItems: number;
  failedItems: number;
  currentItemLabel: string | null;
  startedAt: Date;
  completedAt: Date | null;
  errorMessage: string | null;
  candidates: DocumentImportBatchCandidateResult[];
}

/**
 * Orkestrerar dokumentupptäckt (BRF-004): kör registrerade providers för en
 * BRF, sparar fynd som DocumentCandidate (aldrig som Document direkt - se
 * schemakommentaren i schema.prisma), och hanterar den mänskliga
 * granskningen (godkänn/avvisa). Godkännande återanvänder BRF-003:s
 * DocumentsService.createDocumentFromBuffer för själva importen istället för
 * att duplicera dokumentpipelinen.
 */
@Injectable()
export class DocumentDiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(DocumentDiscoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentsService: DocumentsService,
    private readonly safeHttp: SafeHttpClient,
    private readonly pdfIdentityInspector: PdfIdentityInspector,
    @Inject(DISCOVERY_PROVIDERS)
    private readonly providers: DiscoveryProvider[],
  ) {}

  /**
   * BRF-053: orphan recovery för DocumentImportBatchRun, samma etablerade
   * mönster som ScbPopulationDiscoveryService/BrfPopulationDiscoveryService/
   * WorkQueueExecutorService/BulkDiscoveryService redan använder. Fire-and-
   * forget-bakgrundskörningen (runBatchImportInBackground) lever bara i
   * PROCESSMINNET - en backend-omstart (t.ex. dev-watch-omladdning) dödar
   * den pågående körningen utan att hinna sätta status=FAILED själv, vilket
   * annars skulle lämna raden RUNNING för evigt och (avsiktligt, DEL 11)
   * blockera varje framtida batch-import-körning permanent. Upptäckt under
   * DEL 18:s live-verifiering: en riktig körning fastnade på en hängande
   * extern URL, en efterföljande kodändring startade om dev-servern, och
   * körningen blev kvar som RUNNING i databasen (samma bakomliggande hängning
   * som motiverade BATCH_ITEM_TIMEOUT_MS ovan).
   */
  async onModuleInit(): Promise<void> {
    // BRF-075 DEL 5: `DiscoveryRun` (denna klassens `runDiscovery()`, se
    // nedan) hade INGEN orphan-recovery alls fram till denna sprint -
    // exakt samma saknade skydd som `DocumentImportBatchRun` redan hade
    // (BRF-053) innan det fixades. 7 riktiga orphan-rader (2-14 dagar
    // gamla vid upptäckt, 2026-09-02) hittades och rotorsaksbestämdes till
    // process-krascher/dev-watch-omstarter MITT I `runDiscovery()`s
    // try-block (mellan `create({status:'RUNNING'})` och den avslutande
    // `update()` till COMPLETED/FAILED) - se DOKUMENTATION.md (BRF-075) för
    // den fullständiga analysen. `DiscoveryRun` har INGEN egen concurrency-
    // spärr som en kvarliggande RUNNING-rad skulle blockera (verifierat:
    // `runDiscovery()` skapar alltid en NY rad utan att kontrollera någon
    // befintlig) - denna reap är alltså ENDAST för korrekt visning
    // (`getLatestRunForBrf()`/dashboardens pipeline-sektion), inte en
    // blockeringsrisk, men lämnas ändå aldrig kvar som en missvisande,
    // permanent "pågår"-status.
    const orphanedDiscoveryRuns = await this.prisma.discoveryRun.updateMany({
      where: { status: 'RUNNING' },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage:
          'Avbruten av en serveromstart (upptäckt vid uppstart). Kör en ny discovery för denna BRF vid behov.',
      },
    });
    if (orphanedDiscoveryRuns.count > 0) {
      this.logger.warn(
        `${orphanedDiscoveryRuns.count} DiscoveryRun-rad(er) var RUNNING vid uppstart - markerade FAILED.`,
      );
    }

    const orphaned = await this.prisma.documentImportBatchRun.updateMany({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage:
          'Avbruten av en serveromstart (upptäckt vid uppstart). Redan importerade dokument i denna körning är oförändrade - starta en ny batch-import för resterande kandidater.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `${orphaned.count} DocumentImportBatchRun-rad(er) var PENDING/RUNNING vid uppstart - markerade FAILED.`,
      );
    }
  }

  async runDiscovery(brfId: string) {
    return this.runDiscoveryScoped(brfId, this.providers);
  }

  /**
   * BRF-095: EXAKT samma kropp som `runDiscovery()` hade innan denna
   * extraktion - `runDiscovery()` ovan anropar nu bara denna med hela
   * `this.providers`, så dess beteende är BYTE-FÖR-BYTE oförändrat för
   * samtliga befintliga anropare (verifierat av redan existerande tester).
   * Nytt: en anropare kan skicka en EXPLICIT, begränsad providerlista (t.ex.
   * endast `BrfWebsiteProvider` för en pilot som uttryckligen inte ska
   * trigga SvenskBRF/Search-providers) samt valfritt override:a vilken
   * webbadress providers ska crawla (t.ex. en verifierad
   * `ExternalSourceCandidate`-URL istället för `Brf.website`) - återanvänder
   * ALL upsert-/evidens-/PDF-inspektions-/DiscoveryRun-logik oförändrad,
   * ingen parallell discovery-väg.
   */
  async runDiscoveryScoped(
    brfId: string,
    providers: DiscoveryProvider[],
    websiteUrlOverride?: string,
    // BRF-112: aktiva år + telemetri skickas vidare till providers som
    // stödjer det (BrfWebsiteProvider). Övriga providers ignorerar dem.
    discoverOptions?: DiscoverOptions,
  ) {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        website: true,
        municipality: true,
      },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const run = await this.prisma.discoveryRun.create({
      data: { brfId, status: 'RUNNING' },
    });

    const brfForDiscovery: BrfForDiscovery = websiteUrlOverride
      ? { ...brf, website: websiteUrlOverride }
      : brf;
    const allInputs: DiscoveryCandidateInput[] = [];

    try {
      for (const provider of providers) {
        try {
          const found = await provider.discover(
            brfForDiscovery,
            discoverOptions,
          );
          allInputs.push(...found);
        } catch (err) {
          // En providers fel ska inte stoppa körningen av övriga providers -
          // logga och fortsätt, det syns ändå i DiscoveryRun.candidatesFound.
          this.logger.warn(
            `Provider ${provider.method} misslyckades för BRF ${brfId}: ${(err as Error).message}`,
          );
        }
      }

      let pdfInspectionsUsed = 0;
      for (const input of allInputs) {
        let evidence: IdentityEvidenceItem[] = input.evidence ?? [];
        let pdfInspected = false;
        // BRF-113: hämtningsstatus är en EGEN dimension, skild från om
        // referensen hittades. Robots-blockerad PDF = referens FOUND +
        // fetch BLOCKED_BY_ROBOTS - aldrig NOT_FOUND, aldrig ett försök ändå.
        let fetchStatus: DocumentFetchStatus | undefined;

        const shouldInspectPdf =
          input.suggestedDocumentType !== undefined &&
          pdfInspectionsUsed < MAX_PDF_INSPECTIONS_PER_RUN;
        if (shouldInspectPdf) {
          pdfInspectionsUsed += 1;
          const inspection = await this.pdfIdentityInspector.inspect(
            input.url,
            brf,
            false,
            input.suggestedFiscalYear,
          );
          if (inspection.inspected) {
            evidence = [...evidence, ...inspection.evidence];
            pdfInspected = true;
            fetchStatus = 'ALLOWED';
          } else {
            fetchStatus = mapInspectionFailureToFetchStatus(
              inspection.failureReason,
            );
          }
        }

        evidence = dedupeEvidence(evidence);
        const identityConfidence = computeIdentityConfidence(evidence);
        await this.upsertCandidate(
          brfId,
          input,
          evidence,
          identityConfidence,
          pdfInspected,
          fetchStatus,
        );
      }

      return await this.prisma.discoveryRun.update({
        where: { id: run.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          candidatesFound: allInputs.length,
        },
      });
    } catch (err) {
      await this.prisma.discoveryRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          candidatesFound: allInputs.length,
          errorMessage: (err as Error).message,
        },
      });
      throw err;
    }
  }

  async getLatestRunForBrf(brfId: string) {
    return this.prisma.discoveryRun.findFirst({
      where: { brfId },
      orderBy: { startedAt: 'desc' },
    });
  }

  /**
   * BRF-024C DEL 6/8: en helt separat metod, INTE en modifierad
   * `runDiscovery()` - anropar `provider.discover()` DIREKT (dess egen
   * kontraktstyp - se discovery-provider.interface.ts - garanterar redan
   * att det aldrig skriver något, bara returnerar data) och skriver ALDRIG
   * `upsertCandidate()`/`DocumentCandidate`/`DiscoveryRun`. Använder
   * UTESLUTANDE redan kända/godkända källor (DEL 6: `Brf.website` eller en
   * redan APPROVED/CRAWLED `ExternalSourceCandidate(BRF_WEBSITE)`) - gissar
   * ALDRIG en URL, kör ingen ny extern sökning. Om ingen webbkälla är känd
   * anropas INGEN provider alls (det finns inget att söka från - samma
   * verkliga begränsning som `BrfWebsiteProvider`/`SbcWebsiteProvider`
   * redan har inbyggd, se providerfilerna).
   */
  async previewAnnualReportDiscovery(
    brfIds: string[],
  ): Promise<AnnualReportPreviewResult[]> {
    const results: AnnualReportPreviewResult[] = [];
    for (const brfId of brfIds) {
      try {
        const brf = await this.prisma.brf.findUnique({
          where: { id: brfId },
          select: {
            id: true,
            name: true,
            organisationNumber: true,
            website: true,
            municipality: true,
          },
        });
        if (!brf) {
          results.push({
            brfId,
            brfName: '(okänd BRF)',
            status: 'TECHNICAL_ERROR',
            websiteSource: null,
            found: [],
            errorMessage: `BRF med id ${brfId} hittades inte.`,
          });
          continue;
        }

        let websiteSource: AnnualReportPreviewResult['websiteSource'] = null;
        // BRF-024E1-fynd: `brf.website` (den enda källan `brfForDiscovery`
        // tidigare byggdes ifrån) förblir null i APPROVED_EXTERNAL_SOURCE-
        // fallet - providers som (som `BrfWebsiteProvider`) kräver ett
        // faktiskt `website`-värde hittade därför ALDRIG något för en BRF
        // vars webbkälla kom från en godkänd `ExternalSourceCandidate`
        // istället för `Brf.website` direkt. `websiteUrlForCrawl` är den
        // faktiska URL:en providers ska crawla, oavsett källa.
        let websiteUrlForCrawl: string | null = null;
        if (brf.website) {
          websiteSource = 'BRF_WEBSITE_FIELD';
          websiteUrlForCrawl = brf.website;
        } else {
          const approvedSource =
            await this.prisma.externalSourceCandidate.findFirst({
              where: {
                brfId,
                kind: 'BRF_WEBSITE',
                status: { in: ['APPROVED', 'CRAWLED'] },
              },
              orderBy: { lastCrawledAt: 'desc' },
              select: { url: true },
            });
          if (approvedSource) {
            websiteSource = 'APPROVED_EXTERNAL_SOURCE';
            websiteUrlForCrawl = approvedSource.url;
          }
        }

        if (!websiteSource || !websiteUrlForCrawl) {
          results.push({
            brfId,
            brfName: brf.name,
            status: 'WEBSITE_MISSING',
            websiteSource: null,
            found: [],
          });
          continue;
        }

        const brfForDiscovery: BrfForDiscovery = {
          ...brf,
          website: websiteUrlForCrawl,
        };
        const allInputs: DiscoveryCandidateInput[] = [];
        for (const provider of this.providers) {
          try {
            allInputs.push(...(await provider.discover(brfForDiscovery)));
          } catch (err) {
            this.logger.warn(
              `Preview: provider ${provider.method} misslyckades för BRF ${brfId}: ${(err as Error).message}`,
            );
          }
        }

        const annualReportInputs = allInputs.filter(
          (i) => i.suggestedDocumentType === 'ANNUAL_REPORT',
        );
        if (annualReportInputs.length === 0) {
          results.push({
            brfId,
            brfName: brf.name,
            status: 'NO_ANNUAL_REPORT_FOUND',
            websiteSource,
            found: [],
          });
          continue;
        }

        const existingCandidates = await this.prisma.documentCandidate.findMany(
          {
            where: {
              brfId,
              url: { in: annualReportInputs.map((i) => i.url) },
            },
            select: { url: true, status: true },
          },
        );
        const existingByUrl = new Map(
          existingCandidates.map((c) => [c.url, c.status]),
        );

        const found: AnnualReportPreviewFoundItem[] = [];
        let hasConflict = false;
        for (const input of annualReportInputs) {
          const evidence = dedupeEvidence(input.evidence ?? []);
          const identityConfidence = computeIdentityConfidence(evidence);
          if (identityConfidence === IdentityConfidence.CONFLICT) {
            hasConflict = true;
          }
          const existingStatus = existingByUrl.get(input.url);
          found.push({
            url: input.url,
            suggestedFiscalYear: input.suggestedFiscalYear ?? null,
            title: input.title ?? null,
            sourceDomain: input.sourceDomain,
            discoveryMethod: input.discoveryMethod,
            identityConfidence,
            alreadyCandidate: existingStatus !== undefined,
            alreadyImported: existingStatus === 'IMPORTED',
          });
        }

        results.push({
          brfId,
          brfName: brf.name,
          status: hasConflict ? 'IDENTITY_CONFLICT' : 'ANNUAL_REPORT_FOUND',
          websiteSource,
          found,
        });
      } catch (err) {
        results.push({
          brfId,
          brfName: '(fel)',
          status: 'TECHNICAL_ERROR',
          websiteSource: null,
          found: [],
          errorMessage: (err as Error).message,
        });
      }
    }
    return results;
  }

  /**
   * BRF-024C DEL 9/10: kontrollerad kandidatgenerering FRÅN ett explicit
   * urval av URL:er ur en tidigare preview - kör discovery-providrarna EN
   * gång till live (server omvaliderar alltid, litar aldrig på att
   * klientens URL-lista fortfarande stämmer - samma princip som BRF-024A/B:s
   * "servern gör en egen färsk kontroll") och skapar `DocumentCandidate`
   * ENDAST för de URL:er som (a) faktiskt finns med i urvalet OCH (b) hittas
   * på nytt av en riktig provider OCH (c) inte redan är en kandidat (DEL 9:
   * dedup mot `documentCandidate.brfId_url`, samma unika nyckel/idempotenta
   * `upsertCandidate()` som `runDiscovery()` redan använder - INGEN
   * parallell skrivväg). Skapar ALDRIG ett `Document` - endast `import`-
   * steget (`approveAndImport()`) gör det.
   */
  async createCandidatesFromPreviewSelection(
    brfId: string,
    urls: string[],
  ): Promise<CreateCandidatesFromPreviewResult> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        website: true,
        municipality: true,
      },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    // BRF-024E1-fynd: samma fix som previewAnnualReportDiscovery() - en BRF
    // vars webbkälla kom från en godkänd ExternalSourceCandidate (inte
    // Brf.website direkt) fick tidigare ALDRIG någon URL att crawla här.
    const websiteUrlForCrawl = await this.resolveWebsiteUrlForDiscovery(brf);
    const brfForDiscovery: BrfForDiscovery = {
      ...brf,
      website: websiteUrlForCrawl,
    };
    const allInputs: DiscoveryCandidateInput[] = [];
    for (const provider of this.providers) {
      try {
        allInputs.push(...(await provider.discover(brfForDiscovery)));
      } catch (err) {
        this.logger.warn(
          `Kandidatgenerering: provider ${provider.method} misslyckades för BRF ${brfId}: ${(err as Error).message}`,
        );
      }
    }
    const freshByUrl = new Map(
      allInputs
        .filter((i) => i.suggestedDocumentType === 'ANNUAL_REPORT')
        .map((i): [string, DiscoveryCandidateInput] => [i.url, i]),
    );

    const items: CreateCandidatesFromPreviewResult['items'] = [];
    for (const url of urls) {
      const input = freshByUrl.get(url);
      if (!input) {
        items.push({ url, outcome: 'NOT_FOUND_IN_FRESH_DISCOVERY' });
        continue;
      }
      const existing = await this.prisma.documentCandidate.findUnique({
        where: { brfId_url: { brfId, url } },
        select: { id: true },
      });
      if (existing) {
        items.push({ url, outcome: 'ALREADY_EXISTS' });
        continue;
      }

      let evidence = dedupeEvidence(input.evidence ?? []);
      let pdfInspected = false;
      if (input.suggestedDocumentType !== undefined) {
        const inspection = await this.pdfIdentityInspector.inspect(
          input.url,
          brf,
          false,
          input.suggestedFiscalYear,
        );
        if (inspection.inspected) {
          evidence = dedupeEvidence([...evidence, ...inspection.evidence]);
          pdfInspected = true;
        }
      }
      const identityConfidence = computeIdentityConfidence(evidence);
      await this.upsertCandidate(
        brfId,
        input,
        evidence,
        identityConfidence,
        pdfInspected,
      );
      items.push({ url, outcome: 'CREATED' });
    }

    return {
      brfId,
      created: items.filter((i) => i.outcome === 'CREATED').length,
      items,
    };
  }

  /**
   * BRF-021B: manuell registrering av EN dokumentkandidat via en redan känd
   * URL - samma mönster som ExternalSourcesService.addManualCandidate().
   * Används när ingen automatisk provider hittar något (t.ex. Brf.website
   * saknas och ingen aktiv connector täcker källan) - men kandidaten går
   * genom EXAKT SAMMA identitetskontroll (PdfIdentityInspector, som redan
   * själv respekterar robots.txt) och EXAKT SAMMA approveAndImport()-
   * importflöde som en automatiskt funnen kandidat. Ingen bypass av någon
   * kontroll - bara ett annat ursprung för själva URL:en.
   */
  async addManualCandidate(
    brfId: string,
    input: {
      url: string;
      suggestedDocumentType?: DocumentType;
      suggestedFiscalYear?: number;
      title?: string;
      /**
       * BRF-024D: SearchDiscoveryService återanvänder denna metod för
       * sökbaserad kandidatgenerering (direkt-PDF-vägen, DEL 19) istället
       * för en parallell skrivväg. Default MANUAL/standardtexten bevarar
       * exakt tidigare beteende för alla befintliga anropare.
       */
      discoveryMethod?: DiscoveryMethod;
      notes?: string;
    },
  ): Promise<DocumentCandidateResponse> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { id: true, name: true, organisationNumber: true },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const inspection = await this.pdfIdentityInspector.inspect(
      input.url,
      brf,
      false,
      input.suggestedFiscalYear,
    );
    const evidence = dedupeEvidence(inspection.evidence);
    const identityConfidence = computeIdentityConfidence(evidence);

    // BRF-031 DEL 2: se motsvarande kommentar i upsertCandidate() - samma
    // atomicitetsgaranti behövs här (denna metod hade samma
    // evidenslucka-sårbarhet).
    const candidateId = await this.prisma.$transaction(async (tx) => {
      const candidate = await tx.documentCandidate.upsert({
        where: { brfId_url: { brfId, url: input.url } },
        create: {
          brfId,
          url: input.url,
          sourceDomain: new URL(input.url).hostname,
          discoveredFileName: fileNameFromUrl(input.url),
          suggestedDocumentType: input.suggestedDocumentType ?? null,
          suggestedFiscalYear: input.suggestedFiscalYear ?? null,
          title: input.title ?? null,
          discoveryMethod: input.discoveryMethod ?? 'MANUAL',
          notes: input.notes ?? 'Manuellt registrerad dokumentkälla.',
          identityConfidence,
          pdfInspectedAt: inspection.inspected ? new Date() : null,
        },
        // Redan registrerad - rör ingenting (samma idempotensprincip som
        // upsertCandidate: status/reviewedAt/notes ägs av granskningen).
        update: {},
      });

      await tx.documentCandidateEvidence.deleteMany({
        where: { candidateId: candidate.id },
      });
      if (evidence.length > 0) {
        await tx.documentCandidateEvidence.createMany({
          data: evidence.map((e) => ({
            candidateId: candidate.id,
            type: e.type,
            detail: e.detail,
          })),
        });
      }
      return candidate.id;
    });

    return this.findOne(candidateId);
  }

  /**
   * BRF-024E1-fynd: den delade upplösningen av "vilken URL ska providers
   * crawla" - `Brf.website` om satt, annars den senast crawlade/godkända
   * `ExternalSourceCandidate(BRF_WEBSITE)`. Extraherad hit så
   * `createCandidatesFromPreviewSelection()` inte behöver duplicera
   * `previewAnnualReportDiscovery()`s (mer utförliga, websiteSource-
   * medvetna) motsvarande logik.
   */
  private async resolveWebsiteUrlForDiscovery(brf: {
    id: string;
    website: string | null;
  }): Promise<string | null> {
    if (brf.website) return brf.website;
    const approvedSource = await this.prisma.externalSourceCandidate.findFirst({
      where: {
        brfId: brf.id,
        kind: 'BRF_WEBSITE',
        status: { in: ['APPROVED', 'CRAWLED'] },
      },
      orderBy: { lastCrawledAt: 'desc' },
      select: { url: true },
    });
    return approvedSource?.url ?? null;
  }

  /**
   * BRF-032: riktad reparation av identitetsevidens för en REDAN KÄND
   * kandidat (t.ex. efter en reverifiering mot dess redan lagrade sourceUrl).
   * Rör ALDRIG url/sourceDomain/discoveredFileName/status/notes/
   * suggestedDocumentType/suggestedFiscalYear/importedDocumentId - dessa ägs
   * av discovery respektive mänsklig granskning/import, precis som i
   * upsertCandidate(). Återanvänder EXAKT samma transaktionsmönster (BRF-031)
   * för confidence+evidens - ingen ny/parallell skrivväg.
   */
  async reconcileCandidateEvidence(
    candidateId: string,
    evidence: IdentityEvidenceItem[],
  ): Promise<DocumentCandidateResponse> {
    const deduped = dedupeEvidence(evidence);
    const identityConfidence = computeIdentityConfidence(deduped);

    await this.prisma.$transaction(async (tx) => {
      await tx.documentCandidate.update({
        where: { id: candidateId },
        data: { identityConfidence, pdfInspectedAt: new Date() },
      });
      await tx.documentCandidateEvidence.deleteMany({
        where: { candidateId },
      });
      if (deduped.length > 0) {
        await tx.documentCandidateEvidence.createMany({
          data: deduped.map((e) => ({
            candidateId,
            type: e.type,
            detail: e.detail,
          })),
        });
      }
    });

    return this.findOne(candidateId);
  }

  private async upsertCandidate(
    brfId: string,
    input: DiscoveryCandidateInput,
    evidence: IdentityEvidenceItem[],
    identityConfidence: IdentityConfidence,
    pdfInspected: boolean,
    fetchStatus?: DocumentFetchStatus,
  ) {
    const now = new Date();
    const providerHint = classifyDocumentSource({
      discoveryMethod: input.discoveryMethod,
      sourceDomain: input.sourceDomain,
    }).provider;
    // Idempotent per (brfId, url): uppdatera bara discovery-ägda fält.
    // status/reviewedAt/reviewedById/importedDocumentId rörs ALDRIG här -
    // de ägs uteslutande av den mänskliga granskningen/importflödet, så en
    // ny körning kan aldrig tysta radera ett redan fattat beslut.
    //
    // `notes` är ett specialfall: fältet används BÅDE av providern (auto-
    // genererad poängmotivering) OCH av reject()/godkännande (mänsklig
    // motivering, se appendNote()). Bugg hittad under BRF-004B: en riktig
    // providers `notes` är i praktiken ALDRIG undefined (BrfWebsiteProvider
    // sätter alltid en sträng), så en andra discovery-körning skrev
    // tyst över en människas avvisningsmotivering nästa gång kandidaten
    // hittades igen. Löst genom att sluta uppdatera `notes` alls så fort
    // kandidaten lämnat PENDING - då är den mänskliga texten (om någon)
    // redan där och ska inte längre kunna skrivas över.
    const existing = await this.prisma.documentCandidate.findUnique({
      where: { brfId_url: { brfId, url: input.url } },
      select: { status: true },
    });
    const preserveNotes = existing !== null && existing.status !== 'PENDING';

    // BRF-031 DEL 2: kandidat-upsert + evidensskrivning MÅSTE ske atomiskt -
    // en tidigare separat await-per-steg kunde lämna en HIGH/VERY_HIGH-
    // klassad kandidatrad utan motsvarande DocumentCandidateEvidence om
    // processen kraschade/timeoutade mellan de två stegen (BRF-030-fyndet:
    // ~9 kandidater med konfidens men 0 evidensrader). `$transaction`
    // garanterar att antingen båda skrivningarna lyckas, eller ingen alls.
    await this.prisma.$transaction(async (tx) => {
      const candidate = await tx.documentCandidate.upsert({
        where: { brfId_url: { brfId, url: input.url } },
        create: {
          brfId,
          url: input.url,
          sourcePageUrl: input.sourcePageUrl,
          sourceDomain: input.sourceDomain,
          discoveredFileName: input.discoveredFileName,
          suggestedDocumentType: input.suggestedDocumentType,
          suggestedFiscalYear: input.suggestedFiscalYear,
          title: input.title,
          discoveryMethod: input.discoveryMethod,
          relevanceScore: input.relevanceScore,
          notes: input.notes,
          identityConfidence,
          pdfInspectedAt: pdfInspected ? new Date() : null,
          // BRF-113: firstSeenAt = discoveredAt (default now), lastSeenAt
          // sätts vid varje observation, hämtningsstatus när den är känd.
          lastSeenAt: now,
          provider: providerHint,
          fiscalYearBasis:
            input.suggestedFiscalYear !== undefined ? 'LINK_OR_FILENAME' : null,
          ...(fetchStatus ? { fetchStatus, fetchStatusCheckedAt: now } : {}),
        },
        update: {
          // BRF-113: `discoveredAt` är FÖRSTA observationen och bevaras.
          // Att en referens ses igen uppdaterar `lastSeenAt` - inte
          // historiken. (Tidigare skrevs discoveredAt över här.)
          lastSeenAt: now,
          ...(providerHint ? { provider: providerHint } : {}),
          ...(fetchStatus ? { fetchStatus, fetchStatusCheckedAt: now } : {}),
          sourcePageUrl: input.sourcePageUrl ?? null,
          sourceDomain: input.sourceDomain,
          discoveredFileName: input.discoveredFileName ?? null,
          // OBS: `?? null` är medvetet här, INTE bara stilistiskt. Prisma
          // tolkar `undefined` i update-data som "rör inte fältet" (till
          // skillnad från `null` som rensar det) - utan detta skulle en
          // tidigare felaktig gissning (t.ex. ett årtal som senare visar sig
          // vara en regex-felläsning) aldrig kunna rättas av en ny
          // discovery-körning, bara TYSTAS av att inputen numera saknar värde.
          suggestedDocumentType: input.suggestedDocumentType ?? null,
          suggestedFiscalYear: input.suggestedFiscalYear ?? null,
          title: input.title ?? null,
          relevanceScore: input.relevanceScore,
          ...(preserveNotes ? {} : { notes: input.notes ?? null }),
          identityConfidence,
          ...(pdfInspected ? { pdfInspectedAt: new Date() } : {}),
        },
      });

      // Evidens är alltid en färsk ögonblicksbild av den SENASTE körningen -
      // skrivs om helt vid varje discovery-körning. Rör aldrig status/
      // reviewedAt/reviewedById/importedDocumentId (hanteras helt separat
      // ovan och skrivs inte om här).
      await tx.documentCandidateEvidence.deleteMany({
        where: { candidateId: candidate.id },
      });
      if (evidence.length > 0) {
        await tx.documentCandidateEvidence.createMany({
          data: evidence.map((e) => ({
            candidateId: candidate.id,
            type: e.type,
            detail: e.detail,
          })),
        });
      }
    });
  }

  async listCandidates(query: ListDocumentCandidatesQuery) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sortBy = query.sortBy ?? 'discoveredAt';
    const sortOrder = query.sortOrder ?? 'desc';

    const where: Prisma.DocumentCandidateWhereInput = {
      AND: [
        query.brfId ? { brfId: query.brfId } : {},
        query.status ? { status: query.status } : {},
        query.municipality ? { brf: { municipality: query.municipality } } : {},
        query.documentType ? { suggestedDocumentType: query.documentType } : {},
        query.fiscalYear ? { suggestedFiscalYear: query.fiscalYear } : {},
        query.identityConfidence
          ? { identityConfidence: query.identityConfidence }
          : {},
        query.discoveryMethod ? { discoveryMethod: query.discoveryMethod } : {},
      ],
    };

    const orderBy: Prisma.DocumentCandidateOrderByWithRelationInput =
      sortBy === 'brf' ? { brf: { name: sortOrder } } : { [sortBy]: sortOrder };

    const [items, total] = await Promise.all([
      this.prisma.documentCandidate.findMany({
        where,
        include: CANDIDATE_INCLUDE,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.documentCandidate.count({ where }),
    ]);

    return {
      items: items.map(toCandidateResponse),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async findOne(candidateId: string) {
    const candidate = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
      include: CANDIDATE_INCLUDE,
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }
    return toCandidateResponse(candidate);
  }

  async reject(candidateId: string, reviewerUserId?: string, reason?: string) {
    const candidate = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }

    const updated = await this.prisma.documentCandidate.update({
      where: { id: candidateId },
      data: {
        status: 'REJECTED',
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
        notes: reason ? appendNote(candidate.notes, reason) : candidate.notes,
      },
      include: CANDIDATE_INCLUDE,
    });
    return toCandidateResponse(updated);
  }

  /**
   * Godkänn och importera i ETT steg (matchar frontend-knappen "Godkänn och
   * importera" i specen): hämtar filen via SafeHttpClient, validerar att det
   * verkligen är en PDF (magic bytes, samma validator som BRF-003:s
   * manuella uppladdning), och återanvänder
   * DocumentsService.createDocumentFromBuffer för själva importen.
   *
   * Om en identisk fil (samma SHA-256) redan finns för BRF:en (t.ex. någon
   * laddade upp den manuellt sedan tidigare) länkas kandidaten till det
   * BEFINTLIGA dokumentet istället för att misslyckas - SHA-256-dedupen från
   * BRF-003 är det slutgiltiga skyddsnätet mot dubbletter.
   */
  async approveAndImport(candidateId: string, reviewerUserId?: string) {
    const candidate = await this.prisma.documentCandidate.findUnique({
      where: { id: candidateId },
      include: CANDIDATE_INCLUDE,
    });
    if (!candidate) {
      throw new NotFoundException(
        `Kandidat med id ${candidateId} hittades inte.`,
      );
    }
    if (candidate.status === 'IMPORTED') {
      return toCandidateResponse(candidate); // redan importerad - idempotent svar
    }
    if (candidate.status === 'REJECTED') {
      throw new ConflictException(
        'Kandidaten är redan avvisad och kan inte importeras.',
      );
    }

    try {
      // BRF-097 DEL 6/21: tidig avvisning INNAN robots.txt-kontroll/PDF-
      // hämtning - om räkenskapsåret redan är känt (suggestedFiscalYear,
      // satt vid discovery/scoring från filnamn/länktext, ALDRIG en ny
      // extraktion här) och deterministiskt för gammalt, sparas en hel
      // nätverksrunda (robots.txt + PDF-hämtning) som ändå bara skulle
      // kastats bort av den universella bakstoppen i
      // DocumentsService.createDocumentFromBuffer() (DEL 7: samma bakstopp
      // fångar även fall där åldern först blir känd senare). UNKNOWN_YEAR
      // (suggestedFiscalYear saknas) blockeras ALDRIG här - då fortsätter
      // flödet normalt, exakt som innan denna sprint.
      if (candidate.suggestedDocumentType === 'ANNUAL_REPORT') {
        const currentYear = new Date().getFullYear();
        const ageOutcome = evaluateAnnualReportImportAge({
          fiscalYear: candidate.suggestedFiscalYear,
          currentYear,
        });
        if (ageOutcome === 'TOO_OLD') {
          throw new Error(
            buildTooOldReason({
              fiscalYear: candidate.suggestedFiscalYear as number,
              currentYear,
            }),
          );
        }
      }

      // BRF-020A4 DEL 5: importpolicy - automatisk hämtning får ALDRIG ske
      // när källans EGEN robots.txt förbjuder just denna sökväg (verifierat
      // fall: SBC:s dokumentnedladdning på hemma.sbc.se, BRF-020A3/A4).
      // Kontrolleras HÄR (vid själva importförsöket) istället för att lägga
      // till ett nytt permanent DB-fält - ett import som redan är blockerat
      // ger samma tydliga FAILED-status/notes-meddelande som varje annat
      // importfel nedan, ingen schemaändring krävs. Generellt för ALLA
      // kandidater oavsett discoveryMethod - ingen SBC-specialkod.
      const allowedByRobots = await isUrlAllowedByRobots(
        this.safeHttp,
        candidate.url,
      );
      if (!allowedByRobots) {
        throw new Error(
          'ROBOTS_DISALLOWED: källans robots.txt tillåter inte automatisk hämtning av denna dokumentsökväg. Dokumentet kan inte importeras automatiskt.',
        );
      }

      const fetchResult = await this.safeHttp.fetch(candidate.url, {
        allowedContentTypePrefixes: PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
        maxBytes: MAX_PDF_SIZE_BYTES,
      });

      const validation = validatePdfUpload(
        fetchResult.body,
        String(fetchResult.headers['content-type'] ?? 'application/pdf'),
      );
      if (!validation.valid) {
        throw new Error(
          `Den hämtade filen är inte en giltig PDF (${validation.reason}).`,
        );
      }

      const fileName =
        candidate.discoveredFileName || fileNameFromUrl(candidate.url);

      let documentId: string;
      // BRF-064 DEL 4: satt ENDAST när denna kandidat återanvänder ett
      // Document en ANNAN kandidat redan importerade (samma BRF, byte-
      // identiskt innehåll, se createDocumentFromBuffer()s
      // brfId+fileHash-dedup) - används nedan för en tydlig, läsbar
      // proveniensnotering. Förlorar ALDRIG att just DENNA kandidats
      // URL/källa faktiskt pekade på filen, bara för att den inte var
      // först.
      let reusedExistingDocument = false;
      try {
        const result = await this.documentsService.createDocumentFromBuffer({
          brfId: candidate.brfId,
          buffer: fetchResult.body,
          originalFileName: fileName,
          mimeType: 'application/pdf',
          documentType: candidate.suggestedDocumentType ?? 'OTHER',
          title: candidate.title ?? fileName,
          fiscalYear: candidate.suggestedFiscalYear,
          source: {
            type: 'WEBSITE',
            url: candidate.url,
            // BRF-091 DEL 12-15: skriver nu canonical provenance DIREKT vid
            // import, för ALLA discoveryMethod (SVENSKBRF/BRF_WEBSITE/
            // SEARCH/SBC/HSB/RIKSBYGGEN/MANUAL/OTHER) - samma fält som redan
            // fanns på `DocumentCandidate.sourcePageUrl`, nu även persisterat
            // på `Document`s egen, permanenta `Source`-rad istället för att
            // uteslutande leva på den mer flyktiga kandidatraden (se
            // ARCHITECTURE.md, "Document-provenance-audit (BRF-090)").
            // `candidate.url` (direkt fil-URL) och `candidate.sourcePageUrl`
            // (sidan länken hittades på) blandas ALDRIG ihop - exakt de två
            // fält som redan fanns, oförändrade, bara skrivna till rätt
            // permanent plats nu.
            discoveryPageUrl: candidate.sourcePageUrl,
            description: `Automatiskt hittad via ${candidate.discoveryMethod} (${candidate.sourceDomain})${
              candidate.sourcePageUrl
                ? ` - sida: ${candidate.sourcePageUrl}`
                : ''
            }`,
          },
        });
        documentId = result.document.id;
      } catch (err) {
        if (err instanceof ConflictException) {
          const response = err.getResponse() as { existingDocumentId?: string };
          if (response?.existingDocumentId) {
            documentId = response.existingDocumentId;
            reusedExistingDocument = true;
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }

      const updated = await this.prisma.documentCandidate.update({
        where: { id: candidateId },
        data: {
          status: 'IMPORTED',
          importedDocumentId: documentId,
          reviewedAt: new Date(),
          reviewedById: reviewerUserId,
          notes: reusedExistingDocument
            ? appendNote(
                candidate.notes,
                `Deduplicerad vid import: denna kandidats URL (${candidate.url}) gav byte-identiskt innehåll som redan importerats via en annan kandidat - länkad till samma, redan existerande Document (${documentId}) istället för att skapa en duplicerad rad.`,
              )
            : candidate.notes,
        },
        include: CANDIDATE_INCLUDE,
      });
      return toCandidateResponse(updated);
    } catch (err) {
      const message =
        err instanceof SafeFetchError
          ? `${err.reason}: ${err.message}`
          : (err as Error).message;

      await this.prisma.documentCandidate.update({
        where: { id: candidateId },
        data: {
          status: 'FAILED',
          notes: appendNote(candidate.notes, `Import misslyckades: ${message}`),
        },
      });
      throw new BadRequestException(`Import misslyckades: ${message}`);
    }
  }

  // -------------------------------------------------------------------------
  // BRF-053: batch-import + textutvinning för flera DocumentCandidate i EN
  // körning, med samma jobbstatus/progress-mönster som BRF-052
  // (BrfPopulationDiscoveryRun): riktiga steg, riktiga item-räknare, ingen
  // fejkad procent, DB-lagrad status (överlever refresh/navigering).
  //
  // MEDVETET endast 3 steg (Förbereder → Importerar och extraherar text →
  // Slutför) - import och textextraktion är REDAN EN sammanhållen, synkron
  // operation per dokument (se approveAndImport/DocumentsService.
  // createDocumentFromBuffer), så ett separat "textutvinning"-steg hade varit
  // påhittat. OCR/styrelse-/TV-bredband-/årsredovisningsextraktion är
  // GENUINT separata, manuellt triggade operationer (se DEL 1-inventeringen)
  // och ingår medvetet INTE här - att tvinga in dem hade brutit mot
  // sprintuppdragets "försök INTE tvinga ihop dem"-regel.
  // -------------------------------------------------------------------------

  private static readonly BATCH_IMPORT_TOTAL_STEPS = 3;

  // DEL 18/21: hittad under LIVE-verifiering mot riktiga kandidater - en
  // enstaka extern URL (t.ex. en långsam/hängande mäklar-API-endpoint) kan
  // fastna i approveAndImport()s HTTP-hämtning längre än SafeHttpClients
  // egen tidsgräns (15s × max 6 hopp ≈ 90s för robots.txt-kontrollen
  // RESPEKTIVE PDF-hämtningen var för sig, dvs upp till ~180s i sekvens) -
  // en riktig kandidat observerades hänga i över 4 minuter utan att någon
  // av dessa tidsgränser löste ut. Detta är en pre-existing egenskap hos
  // SafeHttpClient/robots-txt-kontrollen (rörs INTE här, utanför sprintens
  // scope - se DEL 21) - men en enskild hängande extern URL får ALDRIG
  // kunna frysa en HEL batch för gott, det hade gjort hela progress-
  // funktionen meningslös. Detta är därför en additiv, orkestreringsnivå-
  // säkerhetsspärr: om approveAndImport() inte svarat inom taket räknas
  // ITEMET som misslyckat och batchen går vidare - den bakomliggande
  // operationen CANCELLAS inte (Promise.race stoppar bara VÄNTANDET, inte
  // det pågående nätverksanropet), så kandidaten kan fortfarande hinna bli
  // klar i bakgrunden senare, precis som om ingen batch var inblandad.
  // Inte `readonly`: BRF-053 DEL 20:s test T sätter ett kort testvärde för
  // att kunna bevisa mekaniken utan att vänta 120 verkliga sekunder -
  // produktionskoden läser alltid detta värde vid varje anrop, ingen cache.
  private static BATCH_ITEM_TIMEOUT_MS = 120_000;

  /** ENDAST för test T (document-import-batch.integration.spec.ts) - rör aldrig produktionsvärdet på annat sätt. */
  static __setBatchItemTimeoutMsForTests(ms: number): void {
    DocumentDiscoveryService.BATCH_ITEM_TIMEOUT_MS = ms;
  }

  private static async withItemTimeout<T>(
    promise: Promise<T>,
    ms: number,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`Tidsgränsen (${ms} ms) överskreds för detta dokument.`),
          ),
        ms,
      );
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  async startBatchImport(candidateIds: string[]): Promise<{ runId: string }> {
    if (!candidateIds || candidateIds.length === 0) {
      throw new BadRequestException('Minst en kandidat måste väljas.');
    }
    const unique = Array.from(new Set(candidateIds));

    // DEL 11: EN dokumentimportkörning globalt åt gången - samma enkla
    // concurrency-mönster som BulkDiscoveryRun/BrfPopulationDiscoveryRun
    // redan använder. Per-kandidat-dubbelkörning (t.ex. ett samtidigt
    // individuellt "Godkänn"-klick) är redan säkert hanterat av
    // approveAndImport() själv (idempotent vid IMPORTED) och
    // DocumentsService.createDocumentFromBuffer()s SHA-256-dedup - ingen
    // extra spärr behövs där (DEL 11: "lägg bara till concurrency-spärr där
    // det verkligen behövs").
    const active = await this.prisma.documentImportBatchRun.findFirst({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
      select: { id: true },
    });
    if (active) {
      throw new ConflictException(
        'En dokumentimportkörning pågår redan - vänta tills den är klar innan en ny startas.',
      );
    }

    const run = await this.prisma.documentImportBatchRun.create({
      data: {
        candidateIds: unique,
        totalItems: unique.length,
        totalSteps: DocumentDiscoveryService.BATCH_IMPORT_TOTAL_STEPS,
      },
    });

    // Fire-and-forget, samma mönster som BRF-052/BRF-017 - startBatchImport
    // returnerar direkt, klienten pollar status separat.
    void this.runBatchImportInBackground(run.id, unique);

    return { runId: run.id };
  }

  private async appendBatchHistory(
    runId: string,
    entry: { step: number; label: string; detail: string },
  ): Promise<void> {
    const current = await this.prisma.documentImportBatchRun.findUnique({
      where: { id: runId },
      select: { stepHistory: true },
    });
    const history = parseBatchStepHistory(current?.stepHistory);
    history.push({
      step: entry.step,
      label: entry.label,
      detail: entry.detail,
      status: 'DONE',
      completedAt: new Date().toISOString(),
    });
    await this.prisma.documentImportBatchRun.update({
      where: { id: runId },
      data: { stepHistory: history as unknown as Prisma.InputJsonValue },
    });
  }

  // Flyttar körningen till ETT nytt steg (currentStep/stepName) och loggar,
  // om angivet, FÖREGÅENDE stegs slutförande i historiken - currentStep
  // ökar aldrig förbi totalSteps (se appendBatchHistory för att bara logga
  // det SISTA stegets slutförande utan att flytta currentStep vidare).
  private async updateBatchStep(
    runId: string,
    step: number,
    stepName: string,
    completedEntry?: { label: string; detail: string },
  ): Promise<void> {
    if (completedEntry) {
      await this.appendBatchHistory(runId, {
        step: step - 1,
        label: completedEntry.label,
        detail: completedEntry.detail,
      });
    }
    await this.prisma.documentImportBatchRun.update({
      where: { id: runId },
      data: { currentStep: step, stepName },
    });
  }

  private async runBatchImportInBackground(
    runId: string,
    candidateIds: string[],
  ): Promise<void> {
    try {
      await this.prisma.documentImportBatchRun.update({
        where: { id: runId },
        data: { status: 'RUNNING' },
      });
      await this.updateBatchStep(runId, 1, 'Förbereder körning');
      await this.updateBatchStep(runId, 2, 'Importerar och extraherar text', {
        label: 'Förberedelse',
        detail: `${candidateIds.length} kandidat(er) valda för import.`,
      });

      for (const candidateId of candidateIds) {
        const candidate = await this.prisma.documentCandidate.findUnique({
          where: { id: candidateId },
          select: {
            title: true,
            suggestedFiscalYear: true,
            brf: { select: { name: true } },
          },
        });
        const label = candidate
          ? `${candidate.brf.name} — ${candidate.title ?? 'Dokument'}${
              candidate.suggestedFiscalYear
                ? ` ${candidate.suggestedFiscalYear}`
                : ''
            }`
          : candidateId;

        await this.prisma.documentImportBatchRun.update({
          where: { id: runId },
          data: { currentItemLabel: label },
        });

        let failed = false;
        try {
          await DocumentDiscoveryService.withItemTimeout(
            this.approveAndImport(candidateId),
            DocumentDiscoveryService.BATCH_ITEM_TIMEOUT_MS,
          );
        } catch (err) {
          failed = true;
          this.logger.warn(
            `Batch-import: kandidat ${candidateId} misslyckades: ${(err as Error).message}`,
          );
        }

        const itemUpdate: Prisma.DocumentImportBatchRunUpdateInput = {
          processedItems: { increment: 1 },
        };
        if (failed) {
          itemUpdate.failedItems = { increment: 1 };
        }
        await this.prisma.documentImportBatchRun.update({
          where: { id: runId },
          data: itemUpdate,
        });
      }

      const finished =
        await this.prisma.documentImportBatchRun.findUniqueOrThrow({
          where: { id: runId },
          select: { processedItems: true, failedItems: true, totalItems: true },
        });
      await this.updateBatchStep(runId, 3, 'Slutför', {
        label: 'Import och textutvinning',
        detail: `${finished.processedItems - finished.failedItems}/${finished.totalItems} lyckades, ${finished.failedItems} misslyckades.`,
      });
      await this.appendBatchHistory(runId, {
        step: 3,
        label: 'Slutför',
        detail: 'Körningen är klar.',
      });
      await this.prisma.documentImportBatchRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          currentStep: DocumentDiscoveryService.BATCH_IMPORT_TOTAL_STEPS,
          stepName: 'Slutför',
          currentItemLabel: null,
        },
      });
    } catch (err) {
      this.logger.error(
        `DocumentImportBatchRun ${runId} misslyckades: ${(err as Error).message}`,
      );
      await this.prisma.documentImportBatchRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: (err as Error).message,
        },
      });
    }
  }

  private async buildBatchRunResponse(run: {
    id: string;
    status: string;
    candidateIds: unknown;
    currentStep: number | null;
    totalSteps: number | null;
    stepName: string | null;
    stepHistory: Prisma.JsonValue;
    totalItems: number;
    processedItems: number;
    failedItems: number;
    currentItemLabel: string | null;
    startedAt: Date;
    completedAt: Date | null;
    errorMessage: string | null;
  }): Promise<DocumentImportBatchRunResponse> {
    const candidateIds = Array.isArray(run.candidateIds)
      ? (run.candidateIds as string[])
      : [];
    const candidateRows = await this.prisma.documentCandidate.findMany({
      where: { id: { in: candidateIds } },
      select: {
        id: true,
        title: true,
        suggestedFiscalYear: true,
        status: true,
        notes: true,
        importedDocumentId: true,
        brf: { select: { name: true } },
      },
    });
    const byId = new Map(candidateRows.map((c) => [c.id, c]));
    const candidates: DocumentImportBatchCandidateResult[] = candidateIds.map(
      (id) => {
        const c = byId.get(id);
        if (!c) {
          return {
            id,
            brfName: '?',
            label: '(kandidaten kunde inte hittas)',
            status: 'FAILED',
            notes: null,
            importedDocumentId: null,
          };
        }
        return {
          id: c.id,
          brfName: c.brf.name,
          label: `${c.brf.name} — ${c.title ?? 'Dokument'}${
            c.suggestedFiscalYear ? ` ${c.suggestedFiscalYear}` : ''
          }`,
          status: c.status,
          notes: c.notes,
          importedDocumentId: c.importedDocumentId,
        };
      },
    );

    return {
      id: run.id,
      status: run.status as DocumentImportBatchRunResponse['status'],
      currentStep: run.currentStep,
      totalSteps: run.totalSteps,
      stepName: run.stepName,
      stepHistory: parseBatchStepHistory(run.stepHistory),
      totalItems: run.totalItems,
      processedItems: run.processedItems,
      failedItems: run.failedItems,
      currentItemLabel: run.currentItemLabel,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      errorMessage: run.errorMessage,
      candidates,
    };
  }

  async getBatchImportRun(id: string): Promise<DocumentImportBatchRunResponse> {
    const run = await this.prisma.documentImportBatchRun.findUnique({
      where: { id },
    });
    if (!run) {
      throw new NotFoundException(`Körning med id ${id} hittades inte.`);
    }
    return this.buildBatchRunResponse(run);
  }

  async getLatestBatchImportRun(): Promise<DocumentImportBatchRunResponse | null> {
    const run = await this.prisma.documentImportBatchRun.findFirst({
      orderBy: { startedAt: 'desc' },
    });
    if (!run) {
      return null;
    }
    return this.buildBatchRunResponse(run);
  }
}
