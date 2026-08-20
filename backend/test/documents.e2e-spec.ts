import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { STORAGE_PROVIDER } from '../src/storage/storage-provider.interface';
import { LocalFilesystemStorageProvider } from '../src/storage/local-filesystem-storage.provider';
import { createTestPdfBuffer } from './fixtures/create-test-pdf';

interface UploadResponseBody {
  document: { id: string; status: string; pageCount: number | null };
  duplicateAcrossOtherBrfs: unknown[];
}
interface DocumentResponseBody {
  id: string;
  title: string;
  extractedPageCount: number;
}
interface ListDocumentsResponseBody {
  items: { id: string }[];
}
interface SearchHit {
  documentId: string;
  pageNumber: number;
}

/**
 * HTTP-nivå-tester för dokumentarkivet (BRF-003). Lagringen pekas om till en
 * temporär katalog (inte backend/storage) så testkörningar aldrig skräpar
 * ner den riktiga utvecklingslagringen, och den testBRF som skapas städas
 * bort i slutet.
 */
describe('Documents (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tempStorageDir: string;
  let testBrfId: string;
  let uploadedDocumentId: string;
  let testPdfBuffer: Buffer;

  beforeAll(async () => {
    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'brf-doc-e2e-'));
    testPdfBuffer = await createTestPdfBuffer();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(STORAGE_PROVIDER)
      .useValue(new LocalFilesystemStorageProvider(tempStorageDir))
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    const brf = await prisma.brf.create({
      data: {
        name: `E2E Testfixtur ${Date.now()}`,
        organisationNumber: `E2E-${Date.now()}`,
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    const docs = await prisma.document.findMany({
      where: { brfId: testBrfId },
      select: { sourceId: true },
    });
    const sourceIds = docs
      .map((d) => d.sourceId)
      .filter((id): id is string => !!id);
    await prisma.brf.delete({ where: { id: testBrfId } });
    if (sourceIds.length > 0) {
      await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await app.close();
  }, 30000);

  it('POST /brfs/:brfId/documents laddar upp, extraherar text och returnerar metadata', async () => {
    const res = await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/documents`)
      .field('documentType', 'ANNUAL_REPORT')
      .field('title', 'Årsredovisning 2025')
      .field('fiscalYear', '2025')
      .attach('file', testPdfBuffer, {
        filename: 'arsredovisning.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    const body = res.body as UploadResponseBody;
    expect(body.document.status).toBe('TEXT_EXTRACTED');
    expect(body.document.pageCount).toBe(3);
    uploadedDocumentId = body.document.id;
  }, 30000);

  it('POST samma fil igen till samma BRF ger 409 (dubblett)', async () => {
    await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/documents`)
      .field('documentType', 'ANNUAL_REPORT')
      .field('title', 'Kopia')
      .attach('file', testPdfBuffer, {
        filename: 'kopia.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
  });

  it('POST med en fil vars innehåll inte är en PDF ger 400, trots påstådd mimetype', async () => {
    await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/documents`)
      .field('documentType', 'OTHER')
      .field('title', 'Falsk PDF')
      .attach('file', Buffer.from('inte en pdf'), {
        filename: 'falsk.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
  });

  it('POST utan fil ger 400', async () => {
    await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/documents`)
      .field('documentType', 'OTHER')
      .field('title', 'Ingen fil')
      .expect(400);
  });

  it('POST till en BRF som inte finns ger 404', async () => {
    await request(app.getHttpServer())
      .post('/brfs/does-not-exist/documents')
      .field('documentType', 'OTHER')
      .field('title', 'x')
      .attach('file', testPdfBuffer, {
        filename: 'x.pdf',
        contentType: 'application/pdf',
      })
      .expect(404);
  });

  it('GET /documents/:id/file strömmar PDF:en med rätt content-type', async () => {
    const res = await request(app.getHttpServer())
      .get(`/documents/${uploadedDocumentId}/file`)
      .expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(Buffer.from(res.body).subarray(0, 5).toString('ascii')).toBe(
      '%PDF-',
    );
  });

  it('GET /documents/:id/file för ett dokument som inte finns ger 404', async () => {
    await request(app.getHttpServer())
      .get('/documents/does-not-exist/file')
      .expect(404);
  });

  it('GET /documents/:id för ett dokument som inte finns ger 404', async () => {
    await request(app.getHttpServer())
      .get('/documents/does-not-exist')
      .expect(404);
  });

  it('GET /documents hittar dokumentet via titel-sökning', async () => {
    const res = await request(app.getHttpServer())
      .get('/documents')
      .query({ search: 'Årsredovisning 2025' })
      .expect(200);
    const body = res.body as ListDocumentsResponseBody;
    expect(body.items.some((item) => item.id === uploadedDocumentId)).toBe(
      true,
    );
  });

  it('GET /documents/search-text hittar "Tele2" på rätt sida', async () => {
    const res = await request(app.getHttpServer())
      .get('/documents/search-text')
      .query({ q: 'Tele2' })
      .expect(200);
    const hits = res.body as SearchHit[];
    const hit = hits.find((r) => r.documentId === uploadedDocumentId);
    expect(hit).toBeDefined();
    expect(hit?.pageNumber).toBe(2);
  });

  it('POST /documents/:id/reextract kör om extraktionen idempotent', async () => {
    const res = await request(app.getHttpServer())
      .post(`/documents/${uploadedDocumentId}/reextract`)
      .expect(201);
    expect((res.body as DocumentResponseBody).extractedPageCount).toBe(3);
  });

  it('PATCH /documents/:id uppdaterar metadata utan att röra originalfilen', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/documents/${uploadedDocumentId}`)
      .send({ title: 'Årsredovisning 2025 (reviderad)' })
      .expect(200);
    expect((res.body as DocumentResponseBody).title).toBe(
      'Årsredovisning 2025 (reviderad)',
    );

    const fileRes = await request(app.getHttpServer())
      .get(`/documents/${uploadedDocumentId}/file`)
      .expect(200);
    expect(Buffer.from(fileRes.body).equals(testPdfBuffer)).toBe(true);
  });
});
