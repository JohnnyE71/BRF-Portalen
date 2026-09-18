import * as crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../storage/storage-provider.interface';
import type { StorageProvider } from '../storage/storage-provider.interface';
import { TextExtractionService } from './text-extraction.service';
import { validatePdfUpload } from './pdf/pdf-validation';
import { UploadDocumentDto } from './dto/upload-document.dto';
import { UpdateDocumentDto } from './dto/update-document.dto';
import {
  DocumentSortField,
  ListDocumentsDto,
  ManagingAgentFilterValue,
} from './dto/list-documents.dto';
import { SearchDocumentTextDto } from './dto/search-document-text.dto';
import {
  DocumentType,
  Prisma,
  SourceType,
} from '../../generated/prisma/client';
import {
  resolveProvenanceForDocuments,
  DocumentProvenanceApiShape,
} from './document-provenance-batch';
import { classifyDocumentsBatch } from './document-classification-batch';
import { DigitalOriginalClassificationResult } from './pdf/digital-original-classification';
import {
  buildTooOldReason,
  evaluateAnnualReportImportAge,
  TOO_OLD_REASON_PREFIX,
} from './annual-report-import-policy';

const DOCUMENT_INCLUDE = {
  brf: { select: { id: true, name: true } },
  source: {
    select: {
      type: true,
      url: true,
      description: true,
      discoveryPageUrl: true,
      capturedAt: true,
    },
  },
  _count: { select: { texts: true } },
} satisfies Prisma.DocumentInclude;

// BRF-041A DEL 6/7: de fyra namngivna kedjorna i uppdraget - allt annat
// identifierat namn hamnar i "OTHER"-hinken. Håll i synk med
// management-company-extractor.ts:s CANONICAL_PREFIXES (samma fyra namn).
const KNOWN_MANAGING_AGENT_NAMES = ['HSB', 'Nabo', 'Riksbyggen', 'SBC'];

function buildManagingAgentWhere(
  filter: ManagingAgentFilterValue | undefined,
): Prisma.DocumentWhereInput {
  if (!filter) return {};
  if (filter === 'UNKNOWN') {
    // Inget dokument-textsida har ETT förvaltarfynd => "Ej identifierad".
    return {
      texts: {
        every: {
          findings: { none: { findingType: 'MANAGEMENT_COMPANY_MENTION' } },
        },
      },
    };
  }
  if (filter === 'OTHER') {
    return {
      texts: {
        some: {
          findings: {
            some: {
              findingType: 'MANAGEMENT_COMPANY_MENTION',
              managementCompanyName: { notIn: KNOWN_MANAGING_AGENT_NAMES },
            },
          },
        },
      },
    };
  }
  return {
    texts: {
      some: {
        findings: {
          some: {
            findingType: 'MANAGEMENT_COMPANY_MENTION',
            managementCompanyName: filter,
          },
        },
      },
    },
  };
}

function buildDocumentOrderBy(
  sortBy: DocumentSortField,
  sortOrder: 'asc' | 'desc',
): Prisma.DocumentOrderByWithRelationInput {
  if (sortBy === 'brf') {
    return { brf: { name: sortOrder } };
  }
  return { [sortBy]: sortOrder };
}

// BRF-041A DEL 6/8: minimal, redan formaterad visningsform - frontend
// bygger "X (ek.) · Y (tekn.)"-strängen (se /documents-sidan), backend
// levererar bara strukturerad data + fullständig proveniens (sida/utdrag).
export interface ManagementCompanyDisplay {
  findingId: string;
  name: string;
  managementType: 'ECONOMIC' | 'TECHNICAL' | 'BOTH' | 'UNKNOWN';
  pageNumber: number;
  excerpt: string;
  // BRF-041B DEL 17: diskret granskningsstatus bredvid namnet på
  // /documents ("Nabo / Godkänd", "HSB / Applicerad", se
  // MANAGEMENT_TYPE_SUFFIX-motsvarigheten i frontend). `applied` speglar
  // SPECIFIKT managingAgentId-applyn (inte bara "något applicerat") -
  // `appliedTargetField` är denormaliserad bekvämlighet från
  // ExtractedFinding, samma fält BRF-040/041B:s apply-flöde redan sätter.
  verificationStatus:
    'UNVERIFIED' | 'VERIFIED' | 'REJECTED' | 'CORRECTED' | 'OUTDATED';
  applied: boolean;
}

function toDocumentResponse(
  document: Prisma.DocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>,
  managementCompanies: ManagementCompanyDisplay[] = [],
  provenance: DocumentProvenanceApiShape | null = null,
  classification: DigitalOriginalClassificationResult | null = null,
) {
  return {
    id: document.id,
    brf: document.brf,
    documentType: document.documentType,
    title: document.title,
    fiscalYear: document.fiscalYear,
    originalFileName: document.originalFileName,
    fileSizeBytes: document.fileSizeBytes,
    mimeType: document.mimeType,
    fileHash: document.fileHash,
    pageCount: document.pageCount,
    extractedPageCount: document._count.texts,
    status: document.status,
    uploadedAt: document.uploadedAt,
    // Äldre, enkla fält (BRF-049) - kvar oförändrade för det befintliga
    // manuella redigeringsflödet (UpdateDocumentDto.sourceUrl/sourceName,
    // se update() nedan) och /documents/[id]-sidans "Källa"-fält. Läser
    // ALDRIG från DocumentCandidate-fallbacken - det gör `provenance` nedan.
    sourceUrl: document.source?.url ?? null,
    sourceName: document.source?.description ?? null,
    // BRF-092 DEL 2: canonical proveniens via resolveDocumentProvenance()
    // (BRF-091) - CANONICAL/LEGACY_FALLBACK/UNKNOWN, aldrig en gissning.
    // null bara om anroparen inte bad om provenance (se t.ex. den interna
    // fetchManagementCompaniesByDocumentId-varianten av detta mönster).
    provenance,
    classification,
    managementCompanies,
  };
}

export type DocumentResponse = ReturnType<typeof toDocumentResponse>;

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly textExtraction: TextExtractionService,
  ) {}

  async uploadDocument(
    brfId: string,
    file: Express.Multer.File | undefined,
    dto: UploadDocumentDto,
  ) {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { id: true },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }
    if (!file) {
      throw new BadRequestException('Ingen fil bifogades.');
    }

    const validation = validatePdfUpload(file.buffer, file.mimetype);
    if (!validation.valid) {
      const messages: Record<string, string> = {
        EMPTY: 'Filen är tom.',
        TOO_LARGE: 'Filen överstiger maxstorleken på 50 MB.',
        INVALID_MIME_TYPE: 'Endast PDF-filer stöds.',
        INVALID_FILE_CONTENT: 'Filens innehåll är inte en giltig PDF.',
      };
      throw new BadRequestException(
        messages[validation.reason!] ?? 'Ogiltig fil.',
      );
    }

    return this.createDocumentFromBuffer({
      brfId,
      buffer: file.buffer,
      originalFileName: file.originalname,
      mimeType: file.mimetype,
      documentType: dto.documentType,
      title: dto.title,
      fiscalYear: dto.fiscalYear,
      source: {
        type: 'MANUAL_ENTRY',
        url: dto.sourceUrl,
        description: dto.sourceName,
      },
    });
  }

  /**
   * Delad kärnlogik för att spara EN redan validerad PDF-fil som ett
   * Document: dedup (SHA-256), lagring via StorageProvider, Source-koppling,
   * Document-rad, textextraktion. Används av BÅDE den manuella uppladdningen
   * (uploadDocument ovan) och godkänn-och-importera-flödet i
   * document-discovery (BRF-004) - se DocumentDiscoveryService. Kastar
   * ConflictException vid dubblett inom samma BRF i BÅDA fallen; anroparen
   * avgör själv om det ska tolkas som ett fel eller som "redan importerad".
   */
  async createDocumentFromBuffer(params: {
    brfId: string;
    buffer: Buffer;
    originalFileName: string;
    mimeType: string;
    documentType: DocumentType;
    title: string;
    fiscalYear?: number | null;
    source: {
      type: SourceType;
      url?: string | null;
      // BRF-091 DEL 2/6/12: sidan där länken till `url` (den direkta
      // filen) hittades - ALDRIG samma sak som `url` självt. `null`/
      // utelämnad när ingen sådan sida är känd (t.ex. ren manuell
      // uppladdning, DEL 16). En anropare får ALDRIG kopiera `url` hit.
      discoveryPageUrl?: string | null;
      description?: string | null;
    };
    /**
     * BRF-113: skjut upp textextraktionen. Dokumentet lämnas i status
     * UPLOADED och extraheras via befintlig reextract-väg när det är
     * uttryckligen beslutat. Används av dokumentinkorgens manuella import,
     * där sprinten kräver att ingen extraktion startar automatiskt.
     */
    deferTextExtraction?: boolean;
  }) {
    const fileHash = crypto
      .createHash('sha256')
      .update(params.buffer)
      .digest('hex');

    const existingInBrf = await this.prisma.document.findUnique({
      where: { brfId_fileHash: { brfId: params.brfId, fileHash } },
    });
    if (existingInBrf) {
      throw new ConflictException({
        message: 'Ett identiskt dokument finns redan för denna BRF.',
        code: 'DUPLICATE_IN_BRF',
        existingDocumentId: existingInBrf.id,
      });
    }

    // BRF-097 DEL 3/9/11-14/21/22/23: den UNIVERSELLA, centrala
    // enforcement-punkten för sexårsfönstret - körs EFTER dubblettkontrollen
    // (en redan känd duplicate ska återanvändas, inte blockeras av en policy
    // som inte gällde när originalet importerades, DEL 21) men FÖRE all
    // permanent skrivning (storage.save/Source/Document/textextraktion) -
    // detta är BÅDE "early rejection" för manuell uppladdning (inget att
    // hämta i förväg där) OCH den slutgiltiga "late rejection"-bakstoppen
    // för approveAndImport (som redan gjort sin egen, nätverksbesparande
    // tidiga kontroll innan hämtning, se DocumentDiscoveryService.
    // approveAndImport) - garanterar att INGEN anropare, nuvarande eller
    // framtida, kan kringgå policyn genom att gå via en annan väg in i
    // denna funktion (DEL 22/23: manuell uppladdning/CLI kan inte kringgå).
    if (params.documentType === 'ANNUAL_REPORT') {
      const currentYear = new Date().getFullYear();
      const ageOutcome = evaluateAnnualReportImportAge({
        fiscalYear: params.fiscalYear,
        currentYear,
      });
      if (ageOutcome === 'TOO_OLD') {
        throw new BadRequestException({
          message: buildTooOldReason({
            fiscalYear: params.fiscalYear as number,
            currentYear,
          }),
          code: TOO_OLD_REASON_PREFIX,
        });
      }
    }

    const crossBrfDuplicates = await this.prisma.document.findMany({
      where: { fileHash, brfId: { not: params.brfId } },
      select: {
        id: true,
        title: true,
        brf: { select: { id: true, name: true } },
      },
    });

    const documentId = crypto.randomUUID();
    const storagePath = await this.storage.save({
      brfId: params.brfId,
      documentId,
      fileName: 'original.pdf',
      data: params.buffer,
    });

    const source = await this.prisma.source.create({
      data: {
        type: params.source.type,
        url: params.source.url,
        discoveryPageUrl: params.source.discoveryPageUrl,
        description: params.source.description,
        capturedAt: new Date(),
      },
    });

    try {
      await this.prisma.document.create({
        data: {
          id: documentId,
          brfId: params.brfId,
          documentType: params.documentType,
          title: params.title,
          fiscalYear: params.fiscalYear,
          originalFileName: params.originalFileName,
          storagePath,
          fileHash,
          fileSizeBytes: params.buffer.length,
          mimeType: params.mimeType,
          sourceId: source.id,
        },
      });
    } catch (err) {
      // BRF-064 DEL 3: race-säkert alternativ till "SELECT → inget finns →
      // INSERT" ovan (rad 218-227), som har ett TOCTOU-fönster om två
      // kandidater för SAMMA BRF+fileHash importeras samtidigt. Postgres
      // egen unique-constraint (brfId_fileHash) är den slutgiltiga
      // skiljedomaren - P2002 här betyder att en PARALLELL import vann
      // racet mellan vår findUnique-kontroll och detta create()-anrop.
      // Samma ConflictException+existingDocumentId-kontrakt som den
      // "vanliga" dedup-vägen ovan återanvänds, så anroparen (t.ex.
      // DocumentDiscoveryService.approveAndImport) hanterar båda fallen
      // identiskt. Den redan skapade Source-raden och den redan sparade
      // storage-filen blir föräldralösa men ofarliga (ingen DB-rad pekar
      // på dem) - accepterat, inte värt en bredare omstrukturering för en
      // sällsynt race.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const winner = await this.prisma.document.findUnique({
          where: { brfId_fileHash: { brfId: params.brfId, fileHash } },
        });
        if (winner) {
          throw new ConflictException({
            message: 'Ett identiskt dokument finns redan för denna BRF.',
            code: 'DUPLICATE_IN_BRF',
            existingDocumentId: winner.id,
          });
        }
      }
      throw err;
    }

    if (!params.deferTextExtraction) {
      await this.textExtraction.extractAndStore(documentId);
    }

    const finalDocument = await this.prisma.document.findUniqueOrThrow({
      where: { id: documentId },
      include: DOCUMENT_INCLUDE,
    });
    const [provenanceByDocId, classificationByDocId] = await Promise.all([
      resolveProvenanceForDocuments(this.prisma, [
        {
          id: finalDocument.id,
          brfId: finalDocument.brfId,
          uploadedAt: finalDocument.uploadedAt,
          source: finalDocument.source,
        },
      ]),
      classifyDocumentsBatch(this.prisma, [finalDocument.id]),
    ]);

    return {
      document: toDocumentResponse(
        finalDocument,
        [],
        provenanceByDocId.get(finalDocument.id) ?? null,
        classificationByDocId.get(finalDocument.id) ?? null,
      ),
      duplicateAcrossOtherBrfs: crossBrfDuplicates.map((d) => ({
        documentId: d.id,
        title: d.title,
        brfId: d.brf.id,
        brfName: d.brf.name,
      })),
    };
  }

  async reextract(documentId: string) {
    await this.textExtraction.extractAndStore(documentId);
    return this.findOne(documentId);
  }

  async listForBrf(brfId: string) {
    const documents = await this.prisma.document.findMany({
      where: { brfId },
      include: DOCUMENT_INCLUDE,
      orderBy: [{ fiscalYear: 'desc' }, { uploadedAt: 'desc' }],
    });
    const documentIds = documents.map((d) => d.id);
    const [provenanceByDocId, classificationByDocId] = await Promise.all([
      resolveProvenanceForDocuments(
        this.prisma,
        documents.map((d) => ({
          id: d.id,
          brfId: d.brfId,
          uploadedAt: d.uploadedAt,
          source: d.source,
        })),
      ),
      classifyDocumentsBatch(this.prisma, documentIds),
    ]);
    return documents.map((d) =>
      toDocumentResponse(
        d,
        [],
        provenanceByDocId.get(d.id) ?? null,
        classificationByDocId.get(d.id) ?? null,
      ),
    );
  }

  async list(query: ListDocumentsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sortBy = query.sortBy ?? 'uploadedAt';
    const sortOrder = query.sortOrder ?? 'desc';

    const where: Prisma.DocumentWhereInput = {
      AND: [
        query.brfId ? { brfId: query.brfId } : {},
        query.documentType ? { documentType: query.documentType } : {},
        query.status ? { status: query.status } : {},
        query.fiscalYear ? { fiscalYear: query.fiscalYear } : {},
        buildManagingAgentWhere(query.managingAgent),
        query.search
          ? {
              OR: [
                {
                  title: {
                    contains: query.search,
                    mode: 'insensitive' as const,
                  },
                },
                {
                  brf: {
                    name: {
                      contains: query.search,
                      mode: 'insensitive' as const,
                    },
                  },
                },
              ],
            }
          : {},
      ],
    };

    const [items, total] = await Promise.all([
      this.prisma.document.findMany({
        where,
        include: DOCUMENT_INCLUDE,
        orderBy: buildDocumentOrderBy(sortBy, sortOrder),
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.document.count({ where }),
    ]);

    // BRF-041A DEL 6/8: EN egen, riktad fråga (skopad till just DENNA
    // sidas dokument-id:n) - läggs INTE i DOCUMENT_INCLUDE (som även
    // används av listForBrf/findOne/upload, där denna extra join inte
    // behövs). Ingen N+1 - en enda fråga oavsett antal dokument på sidan.
    const itemIds = items.map((d) => d.id);
    const [
      managementCompaniesByDocumentId,
      provenanceByDocId,
      classificationByDocId,
    ] = await Promise.all([
      this.fetchManagementCompaniesByDocumentId(itemIds),
      resolveProvenanceForDocuments(
        this.prisma,
        items.map((d) => ({
          id: d.id,
          brfId: d.brfId,
          uploadedAt: d.uploadedAt,
          source: d.source,
        })),
      ),
      classifyDocumentsBatch(this.prisma, itemIds),
    ]);

    return {
      items: items.map((d) =>
        toDocumentResponse(
          d,
          managementCompaniesByDocumentId.get(d.id) ?? [],
          provenanceByDocId.get(d.id) ?? null,
          classificationByDocId.get(d.id) ?? null,
        ),
      ),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  private async fetchManagementCompaniesByDocumentId(
    documentIds: string[],
  ): Promise<Map<string, ManagementCompanyDisplay[]>> {
    const result = new Map<string, ManagementCompanyDisplay[]>();
    if (documentIds.length === 0) return result;

    const findings = await this.prisma.extractedFinding.findMany({
      where: {
        findingType: 'MANAGEMENT_COMPANY_MENTION',
        documentText: { documentId: { in: documentIds } },
      },
      select: {
        id: true,
        proposedFields: true,
        correctedFields: true,
        verificationStatus: true,
        appliedTargetField: true,
        documentText: { select: { documentId: true, pageNumber: true } },
        sourceReference: { select: { excerpt: true, pageNumber: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    for (const f of findings) {
      const pf = f.proposedFields as {
        normalizedName?: string;
        managementType?: string;
      } | null;
      if (!pf?.normalizedName) continue;
      // BRF-041B DEL 17: ett korrigerat namn/typ ska visas HÄR också -
      // samma "korrigerat vinner"-princip som review-UI:t (se
      // effectiveManagementFields i apply/managing-agent-apply.ts).
      const cf =
        f.verificationStatus === 'CORRECTED'
          ? (f.correctedFields as {
              normalizedName?: string;
              managementType?: string;
            } | null)
          : null;
      const documentId = f.documentText.documentId;
      const list = result.get(documentId) ?? [];
      list.push({
        findingId: f.id,
        name: cf?.normalizedName ?? pf.normalizedName,
        managementType:
          ((cf?.managementType ??
            pf.managementType) as ManagementCompanyDisplay['managementType']) ??
          'UNKNOWN',
        pageNumber: f.sourceReference?.pageNumber ?? f.documentText.pageNumber,
        excerpt: f.sourceReference?.excerpt ?? '',
        verificationStatus: f.verificationStatus,
        applied: f.appliedTargetField === 'managingAgentId',
      });
      result.set(documentId, list);
    }
    return result;
  }

  async findOne(documentId: string) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: DOCUMENT_INCLUDE,
    });
    if (!document) {
      throw new NotFoundException(
        `Dokument med id ${documentId} hittades inte.`,
      );
    }
    const [provenanceByDocId, classificationByDocId] = await Promise.all([
      resolveProvenanceForDocuments(this.prisma, [
        {
          id: document.id,
          brfId: document.brfId,
          uploadedAt: document.uploadedAt,
          source: document.source,
        },
      ]),
      classifyDocumentsBatch(this.prisma, [document.id]),
    ]);
    return toDocumentResponse(
      document,
      [],
      provenanceByDocId.get(document.id) ?? null,
      classificationByDocId.get(document.id) ?? null,
    );
  }

  async update(documentId: string, dto: UpdateDocumentDto) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException(
        `Dokument med id ${documentId} hittades inte.`,
      );
    }

    let sourceId = document.sourceId;
    if (dto.sourceUrl !== undefined || dto.sourceName !== undefined) {
      if (sourceId) {
        await this.prisma.source.update({
          where: { id: sourceId },
          data: {
            ...(dto.sourceUrl !== undefined ? { url: dto.sourceUrl } : {}),
            ...(dto.sourceName !== undefined
              ? { description: dto.sourceName }
              : {}),
          },
        });
      } else {
        const created = await this.prisma.source.create({
          data: {
            type: 'MANUAL_ENTRY',
            url: dto.sourceUrl,
            description: dto.sourceName,
            capturedAt: new Date(),
          },
        });
        sourceId = created.id;
      }
    }

    await this.prisma.document.update({
      where: { id: documentId },
      data: {
        ...(dto.documentType !== undefined
          ? { documentType: dto.documentType }
          : {}),
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.fiscalYear !== undefined ? { fiscalYear: dto.fiscalYear } : {}),
        sourceId,
      },
    });

    return this.findOne(documentId);
  }

  async getFileForStreaming(documentId: string) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException(
        `Dokument med id ${documentId} hittades inte.`,
      );
    }
    if (!(await this.storage.exists(document.storagePath))) {
      throw new NotFoundException(
        'Originalfilen kunde inte hittas i lagringen.',
      );
    }
    const stream = this.storage.createReadStream(document.storagePath);
    return { stream, document };
  }

  async searchText(query: SearchDocumentTextDto) {
    const limit = query.limit ?? 25;
    const rows = await this.prisma.$queryRaw<
      {
        brfId: string;
        brfName: string;
        documentId: string;
        documentTitle: string;
        documentType: string;
        fiscalYear: number | null;
        pageNumber: number;
        snippet: string;
      }[]
    >`
      SELECT
        b.id AS "brfId",
        b.name AS "brfName",
        d.id AS "documentId",
        d.title AS "documentTitle",
        d.document_type AS "documentType",
        d.fiscal_year AS "fiscalYear",
        dt.page_number AS "pageNumber",
        ts_headline(
          'swedish',
          dt.raw_text,
          plainto_tsquery('swedish', ${query.q}),
          E'MaxFragments=1, MaxWords=35, MinWords=15, StartSel=, StopSel='
        ) AS snippet
      FROM document_text dt
      JOIN document d ON d.id = dt.document_id
      JOIN brf b ON b.id = d.brf_id
      WHERE dt.search_vector @@ plainto_tsquery('swedish', ${query.q})
        ${query.brfId ? Prisma.sql`AND b.id = ${query.brfId}` : Prisma.empty}
      ORDER BY ts_rank(dt.search_vector, plainto_tsquery('swedish', ${query.q})) DESC
      LIMIT ${limit}
    `;
    return rows;
  }
}
