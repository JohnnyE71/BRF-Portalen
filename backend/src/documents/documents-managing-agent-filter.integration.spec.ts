import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from './text-extraction.service';
import { DocumentsService } from './documents.service';

/**
 * BRF-041A DEL 10: integrationstest mot dev-databasen för
 * /documents-filtret (`managingAgent`) - egen testfixtur (Brf + 3 Document
 * + ExtractedFinding(MANAGEMENT_COMPANY_MENTION)), städat i `afterAll`.
 * Testar filtreringen och den bifogade `managementCompanies`-listan direkt
 * via `DocumentsService.list()` - ingen riktig PDF-uppladdning behövs
 * (dokumentraderna skapas direkt, som i annual-report-extraction-modulens
 * egna integrationstester).
 */
describe('DocumentsService.list managingAgent-filter (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let documentsService: DocumentsService;
  let brfId: string;
  let docHsb: string;
  let docNabo: string;
  let docNoFinding: string;
  const sourceIds: string[] = [];

  async function createFinding(
    documentId: string,
    pageNumber: number,
    normalizedName: string,
    managementType: string,
  ) {
    const source = await prisma.source.create({
      data: {
        type: 'DOCUMENT',
        documentId,
        capturedAt: new Date(),
        reliability: 'MEDIUM',
        description: 'BRF-041A testfixtur',
      },
    });
    sourceIds.push(source.id);
    const sourceReference = await prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        pageNumber,
        excerpt: `${normalizedName} har biträtt styrelsen...`,
      },
    });
    const documentText = await prisma.documentText.create({
      data: {
        documentId,
        pageNumber,
        rawText: 'testfixturtext',
        extractionMethod: 'PDF_TEXT_LAYER',
      },
    });
    await prisma.extractedFinding.create({
      data: {
        documentTextId: documentText.id,
        brfId,
        findingType: 'MANAGEMENT_COMPANY_MENTION',
        proposedFields: {
          providerNameRaw: normalizedName,
          normalizedName,
          managementType,
          sourcePattern: 'BITRADER',
        },
        managementCompanyName: normalizedName,
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const storage = new LocalFilesystemStorageProvider('.');
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);

    const brf = await prisma.brf.create({
      data: {
        name: `BRF-041A Testfixtur ${Date.now()}`,
        organisationNumber: `BRF041A-${Date.now()}`,
      },
    });
    brfId = brf.id;

    async function createDoc(suffix: string) {
      const doc = await prisma.document.create({
        data: {
          brfId,
          documentType: 'ANNUAL_REPORT',
          title: `Testårsredovisning ${suffix}`,
          originalFileName: `test-${suffix}.pdf`,
          storagePath: `test/brf041a-filter-${suffix}-${Date.now()}.pdf`,
          fileHash: `hash-brf041a-filter-${suffix}-${Date.now()}`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
      return doc.id;
    }

    docHsb = await createDoc('hsb');
    docNabo = await createDoc('nabo');
    docNoFinding = await createDoc('none');

    await createFinding(docHsb, 4, 'HSB', 'UNKNOWN');
    await createFinding(docNabo, 5, 'Nabo', 'TECHNICAL');
    // Ett fiktivt, okänt bolag för OTHER-hinken.
    await createFinding(docNabo, 6, 'Ett Helt Okänt Bolag AB', 'ECONOMIC');
  }, 30000);

  afterAll(async () => {
    await prisma.brf.delete({ where: { id: brfId } }).catch(() => undefined);
    if (sourceIds.length > 0) {
      await prisma.source
        .deleteMany({ where: { id: { in: sourceIds } } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  }, 30000);

  it('filter=HSB returnerar EXAKT dokumentet med ett HSB-fynd', async () => {
    const result = await documentsService.list({ brfId, managingAgent: 'HSB' });
    expect(result.items.map((d) => d.id)).toEqual([docHsb]);
    expect(result.items[0].managementCompanies).toHaveLength(1);
    expect(result.items[0].managementCompanies[0]).toMatchObject({
      name: 'HSB',
      managementType: 'UNKNOWN',
    });
  });

  it('filter=Nabo returnerar dokumentet med Nabo-fyndet - och visar BÅDA fynden på det dokumentet (Nabo + Övriga)', async () => {
    const result = await documentsService.list({
      brfId,
      managingAgent: 'Nabo',
    });
    expect(result.items.map((d) => d.id)).toEqual([docNabo]);
    expect(result.items[0].managementCompanies).toHaveLength(2);
    const names = result.items[0].managementCompanies.map((m) => m.name).sort();
    expect(names).toEqual(['Ett Helt Okänt Bolag AB', 'Nabo']);
  });

  it('filter=OTHER returnerar dokument med ett identifierat men OKÄNT bolagsnamn (inte HSB/Nabo/Riksbyggen/SBC)', async () => {
    const result = await documentsService.list({
      brfId,
      managingAgent: 'OTHER',
    });
    expect(result.items.map((d) => d.id)).toEqual([docNabo]);
  });

  it('filter=UNKNOWN returnerar EXAKT dokumentet utan något förvaltarfynd alls', async () => {
    const result = await documentsService.list({
      brfId,
      managingAgent: 'UNKNOWN',
    });
    expect(result.items.map((d) => d.id)).toEqual([docNoFinding]);
    expect(result.items[0].managementCompanies).toEqual([]);
  });

  it('utan filter (managingAgent=undefined) returneras samtliga tre dokument', async () => {
    const result = await documentsService.list({ brfId });
    expect(result.items.map((d) => d.id).sort()).toEqual(
      [docHsb, docNabo, docNoFinding].sort(),
    );
  });

  it('proveniens (sida/utdrag) följer med varje managementCompanies-post', async () => {
    const result = await documentsService.list({ brfId, managingAgent: 'HSB' });
    const entry = result.items[0].managementCompanies[0];
    expect(entry.pageNumber).toBe(4);
    expect(entry.excerpt).toContain('HSB');
    expect(entry.findingId).toBeTruthy();
  });
});
