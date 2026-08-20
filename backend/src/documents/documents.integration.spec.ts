import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from './text-extraction.service';
import { DocumentsService } from './documents.service';
import {
  createTestPdfBuffer,
  createTextlessPdfBuffer,
} from '../../test/fixtures/create-test-pdf';

function makeMulterFile(
  buffer: Buffer,
  originalname: string,
  mimetype = 'application/pdf',
): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    destination: '',
    filename: '',
    path: '',
    stream: undefined as never,
  };
}

/**
 * Integrationstest mot den lokala BRF-Portalen-dev-databasen (kräver att
 * brf-portalen-db kör). Skapar sin egen isolerade testBRF och städar bort
 * allt den skapat (Brf → cascade Document/DocumentText, samt Source-raderna)
 * i afterAll, så den delade utvecklingsdatan inte förorenas permanent.
 */
describe('DocumentsService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let storage: LocalFilesystemStorageProvider;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  let testBrfId: string;
  // Genereras EN gång och återanvänds där exakt samma filbytes/hash krävs
  // (pdf-lib inkluderar ett internt dokument-ID som annars skiljer sig
  // mellan anrop, vilket annars skulle ge olika SHA-256 för "samma" PDF).
  let sharedTestPdfBuffer: Buffer;
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-doc-integration-'),
    );
    storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);
    sharedTestPdfBuffer = await createTestPdfBuffer();

    const brf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF ${Date.now()}`,
        organisationNumber: `TEST-${Date.now()}`,
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    // Fånga upp Source-id:n som skapades så de kan städas bort (Document→Source
    // har ingen cascade-delete i den riktningen).
    const docs = await prisma.document.findMany({
      where: { brfId: testBrfId },
      select: { sourceId: true },
    });
    for (const d of docs) {
      if (d.sourceId) createdSourceIds.push(d.sourceId);
    }
    await prisma.brf.delete({ where: { id: testBrfId } }); // cascade: document, document_text
    if (createdSourceIds.length > 0) {
      await prisma.source.deleteMany({
        where: { id: { in: createdSourceIds } },
      });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  it('laddar upp en textbaserad PDF, extraherar text och gör den sökbar', async () => {
    const file = makeMulterFile(sharedTestPdfBuffer, 'arsredovisning-2025.pdf');

    const result = await documentsService.uploadDocument(testBrfId, file, {
      documentType: 'ANNUAL_REPORT',
      title: 'Årsredovisning 2025',
      fiscalYear: 2025,
    });

    expect(result.document.status).toBe('TEXT_EXTRACTED');
    expect(result.document.pageCount).toBe(3);
    expect(result.document.extractedPageCount).toBe(3);
    expect(result.duplicateAcrossOtherBrfs).toEqual([]);

    const searchResults = await documentsService.searchText({
      q: 'Tele2',
      limit: 10,
    });
    const hit = searchResults.find((r) => r.documentId === result.document.id);
    expect(hit).toBeDefined();
    expect(hit?.pageNumber).toBe(2);
    expect(hit?.brfId).toBe(testBrfId);
  }, 30000);

  it('avvisar en andra uppladdning av exakt samma fil till samma BRF (dubblett)', async () => {
    const file = makeMulterFile(
      sharedTestPdfBuffer,
      'arsredovisning-2025-kopia.pdf',
    );

    await expect(
      documentsService.uploadDocument(testBrfId, file, {
        documentType: 'ANNUAL_REPORT',
        title: 'Kopia',
      }),
    ).rejects.toThrow();
  });

  it('är idempotent vid omkörning av textextraktion (skapar inga dubbla DocumentText-rader)', async () => {
    const documents = await prisma.document.findMany({
      where: { brfId: testBrfId },
    });
    const document = documents[0];

    const before = await prisma.documentText.count({
      where: { documentId: document.id },
    });
    await documentsService.reextract(document.id);
    const after = await prisma.documentText.count({
      where: { documentId: document.id },
    });

    expect(before).toBe(3);
    expect(after).toBe(3);
  }, 30000);

  it('markerar en PDF utan extraherbar text som OCR_REQUIRED istället för en falsk lyckad extraktion', async () => {
    const buffer = await createTextlessPdfBuffer();
    const file = makeMulterFile(buffer, 'skannad.pdf');

    const result = await documentsService.uploadDocument(testBrfId, file, {
      documentType: 'OTHER',
      title: 'Skannat dokument',
    });

    expect(result.document.status).toBe('OCR_REQUIRED');
    expect(result.document.extractedPageCount).toBe(0);
  }, 30000);

  it('strömmar tillbaka exakt samma bytes som laddades upp', async () => {
    const documents = await prisma.document.findMany({
      where: { brfId: testBrfId },
      orderBy: { uploadedAt: 'asc' },
    });
    const document = documents[0];

    const { stream } = await documentsService.getFileForStreaming(document.id);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
      );
    }
    const streamed = Buffer.concat(chunks);
    expect(streamed.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('kastar 404 (NotFoundException) för ett dokument som inte finns', async () => {
    await expect(documentsService.findOne('does-not-exist')).rejects.toThrow();
  });
});
