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
import { DocumentSortField, ListDocumentsDto } from './dto/list-documents.dto';
import { SearchDocumentTextDto } from './dto/search-document-text.dto';
import {
  DocumentType,
  Prisma,
  SourceType,
} from '../../generated/prisma/client';

const DOCUMENT_INCLUDE = {
  brf: { select: { id: true, name: true } },
  source: { select: { url: true, description: true } },
  _count: { select: { texts: true } },
} satisfies Prisma.DocumentInclude;

function buildDocumentOrderBy(
  sortBy: DocumentSortField,
  sortOrder: 'asc' | 'desc',
): Prisma.DocumentOrderByWithRelationInput {
  if (sortBy === 'brf') {
    return { brf: { name: sortOrder } };
  }
  return { [sortBy]: sortOrder };
}

function toDocumentResponse(
  document: Prisma.DocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>,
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
    sourceUrl: document.source?.url ?? null,
    sourceName: document.source?.description ?? null,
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
      description?: string | null;
    };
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
        description: params.source.description,
        capturedAt: new Date(),
      },
    });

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

    await this.textExtraction.extractAndStore(documentId);

    const finalDocument = await this.prisma.document.findUniqueOrThrow({
      where: { id: documentId },
      include: DOCUMENT_INCLUDE,
    });

    return {
      document: toDocumentResponse(finalDocument),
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
    return documents.map(toDocumentResponse);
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

    return {
      items: items.map(toDocumentResponse),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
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
    return toDocumentResponse(document);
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
      ORDER BY ts_rank(dt.search_vector, plainto_tsquery('swedish', ${query.q})) DESC
      LIMIT ${limit}
    `;
    return rows;
  }
}
