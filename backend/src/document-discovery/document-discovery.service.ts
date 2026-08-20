import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import {
  MAX_PDF_SIZE_BYTES,
  PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES,
  validatePdfUpload,
} from '../documents/pdf/pdf-validation';
import { SafeFetchError, SafeHttpClient } from './safe-fetch/safe-http-client';
import { DISCOVERY_PROVIDERS } from './providers/providers.module';
import {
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
import {
  DocumentCandidateStatus,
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
  page?: number;
  pageSize?: number;
  sortBy?:
    'discoveredAt' | 'relevanceScore' | 'status' | 'brf' | 'identityConfidence';
  sortOrder?: 'asc' | 'desc';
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
export class DocumentDiscoveryService {
  private readonly logger = new Logger(DocumentDiscoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentsService: DocumentsService,
    private readonly safeHttp: SafeHttpClient,
    private readonly pdfIdentityInspector: PdfIdentityInspector,
    @Inject(DISCOVERY_PROVIDERS)
    private readonly providers: DiscoveryProvider[],
  ) {}

  async runDiscovery(brfId: string) {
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

    const brfForDiscovery: BrfForDiscovery = brf;
    const allInputs: DiscoveryCandidateInput[] = [];

    try {
      for (const provider of this.providers) {
        try {
          const found = await provider.discover(brfForDiscovery);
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

        const shouldInspectPdf =
          input.suggestedDocumentType !== undefined &&
          pdfInspectionsUsed < MAX_PDF_INSPECTIONS_PER_RUN;
        if (shouldInspectPdf) {
          pdfInspectionsUsed += 1;
          const inspection = await this.pdfIdentityInspector.inspect(
            input.url,
            brf,
          );
          if (inspection.inspected) {
            evidence = [...evidence, ...inspection.evidence];
            pdfInspected = true;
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

  private async upsertCandidate(
    brfId: string,
    input: DiscoveryCandidateInput,
    evidence: IdentityEvidenceItem[],
    identityConfidence: IdentityConfidence,
    pdfInspected: boolean,
  ) {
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

    const candidate = await this.prisma.documentCandidate.upsert({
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
      },
      update: {
        discoveredAt: new Date(),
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
    await this.prisma.documentCandidateEvidence.deleteMany({
      where: { candidateId: candidate.id },
    });
    if (evidence.length > 0) {
      await this.prisma.documentCandidateEvidence.createMany({
        data: evidence.map((e) => ({
          candidateId: candidate.id,
          type: e.type,
          detail: e.detail,
        })),
      });
    }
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
}
