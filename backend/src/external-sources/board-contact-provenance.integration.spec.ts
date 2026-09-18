import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';

/**
 * BRF-093 DEL 20: integrationstest mot dev-databasen - EGEN, isolerad
 * testförening (CLAUDE.md/BRF-092s permanenta regel: dela aldrig en
 * fixtur-BRF mellan `it()`-block på ett sätt som skapar ett dolt
 * ordningsberoende - varje test här skapar och städar sin EGEN BRF).
 */
describe('BoardContactService.listForBrf() - canonical proveniens (BRF-093)', () => {
  let prisma: PrismaService;
  let service: BoardContactService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BoardContactService(prisma, {} as SafeHttpClient);
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  }, 30000);

  it('DEL 5: ett dokumentbaserat BoardMember-fynd återanvänder dokumentets EGEN canonical proveniens (Källa: Årsredovisning ÅR + klickbar "Visa original")', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-093-doc ${Date.now()}`,
        organisationNumber: `TEST-BRF093DOC-${Date.now()}`,
      },
    });
    try {
      const documentSource = await prisma.source.create({
        data: {
          type: 'WEBSITE',
          url: 'https://brf-exempel.invalid/arsredovisning-2025.pdf',
          discoveryPageUrl: 'https://brf-exempel.invalid/dokument',
          capturedAt: new Date('2026-08-20T00:00:00Z'),
        },
      });
      const document = await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          title: 'Årsredovisning 2025',
          fiscalYear: 2025,
          originalFileName: 'arsredovisning-2025.pdf',
          storagePath: `test/brf093-doc-${Date.now()}.pdf`,
          fileHash: `brf093-doc-hash-${Date.now()}`,
          fileSizeBytes: 1000,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
          sourceId: documentSource.id,
        },
      });
      const boardSource = await prisma.source.create({
        data: {
          type: 'DOCUMENT',
          documentId: document.id,
          description: `Styrelseextraktion från "${document.title}"`,
          capturedAt: new Date('2026-08-21T00:00:00Z'),
        },
      });
      const boardSourceReference = await prisma.sourceReference.create({
        data: {
          sourceId: boardSource.id,
          pageNumber: 3,
          excerpt: 'Ordförande: Anna Andersson',
        },
      });
      await prisma.boardMember.create({
        data: {
          brfId: brf.id,
          name: 'Anna Andersson',
          role: 'ORDFORANDE',
          dataQuality: 'VERIFIED',
          verificationStatus: 'VERIFIED',
          sourceReferenceId: boardSourceReference.id,
          documentId: document.id,
          reportingYear: 2025,
        },
      });

      const list = await service.listForBrf(brf.id);
      expect(list.boardMembers).toHaveLength(1);
      const provenance = list.boardMembers[0].provenance;
      expect(provenance).toEqual({
        sourceType: 'DOCUMENT',
        sourceName: null,
        sourceUrl: 'https://brf-exempel.invalid/arsredovisning-2025.pdf',
        sourcePageUrl: 'https://brf-exempel.invalid/dokument',
        documentId: document.id,
        documentType: 'ANNUAL_REPORT',
        documentFiscalYear: 2025,
        retrievedAt: '2026-08-21T00:00:00.000Z',
        verified: true,
        resolution: 'EXACT_SOURCE',
      });
    } finally {
      // brf.delete() kaskaderar document/document_text/board_member -
      // Source-raderna (dokumentets EGEN + BoardMembers) har ingen cascade
      // FRÅN Brf och städas därför separat (samma mönster som övriga
      // integrationstester i detta projekt).
      const docs = await prisma.document.findMany({
        where: { brfId: brf.id },
        select: { sourceId: true },
      });
      const members = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
        select: { sourceReferenceId: true },
      });
      const sourceReferenceIds = members.map((m) => m.sourceReferenceId);
      const sourceReferences = await prisma.sourceReference.findMany({
        where: { id: { in: sourceReferenceIds } },
        select: { sourceId: true },
      });
      await prisma.brf.delete({ where: { id: brf.id } });
      const sourceIds = [
        ...docs.map((d) => d.sourceId).filter((id): id is string => !!id),
        ...sourceReferences.map((s) => s.sourceId),
      ];
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    }
  }, 30000);

  it('DEL 7: N+1-fri - flera dokumentbaserade BoardMember-fynd (olika dokument) ger EN document.findMany, oavsett antal ledamöter', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-093-n1 ${Date.now()}`,
        organisationNumber: `TEST-BRF093N1-${Date.now()}`,
      },
    });
    const createdSourceIds: string[] = [];
    try {
      for (let i = 0; i < 3; i++) {
        const document = await prisma.document.create({
          data: {
            brfId: brf.id,
            documentType: 'ANNUAL_REPORT',
            title: `Årsredovisning ${2023 + i}`,
            fiscalYear: 2023 + i,
            originalFileName: `ar-${2023 + i}.pdf`,
            storagePath: `test/brf093-n1-${Date.now()}-${i}.pdf`,
            fileHash: `brf093-n1-hash-${Date.now()}-${i}`,
            fileSizeBytes: 1000,
            mimeType: 'application/pdf',
            status: 'TEXT_EXTRACTED',
          },
        });
        const boardSource = await prisma.source.create({
          data: {
            type: 'DOCUMENT',
            documentId: document.id,
            description: `Styrelseextraktion från "${document.title}"`,
            capturedAt: new Date(),
          },
        });
        createdSourceIds.push(boardSource.id);
        const sourceReference = await prisma.sourceReference.create({
          data: { sourceId: boardSource.id, pageNumber: 1, excerpt: 'Test' },
        });
        await prisma.boardMember.create({
          data: {
            brfId: brf.id,
            name: `Ledamot ${i}`,
            role: 'LEDAMOT',
            dataQuality: 'VERIFIED',
            verificationStatus: 'VERIFIED',
            sourceReferenceId: sourceReference.id,
            documentId: document.id,
            reportingYear: 2023 + i,
          },
        });
      }

      const findManySpy = jest.spyOn(prisma.document, 'findMany');
      const list = await service.listForBrf(brf.id);
      expect(list.boardMembers).toHaveLength(3);
      expect(
        list.boardMembers.every(
          (m) => m.provenance?.resolution === 'EXACT_SOURCE',
        ),
      ).toBe(true);
      // EN fråga för HELA batchen, inte en per ledamot (3 ledamöter, 3 OLIKA
      // dokument) - detta är den faktiska N+1-verifieringen (DEL 7), inte
      // bara ett antagande om koden.
      expect(findManySpy).toHaveBeenCalledTimes(1);
      findManySpy.mockRestore();
    } finally {
      const docs = await prisma.document.findMany({
        where: { brfId: brf.id },
        select: { sourceId: true },
      });
      await prisma.brf.delete({ where: { id: brf.id } });
      const sourceIds = [
        ...docs.map((d) => d.sourceId).filter((id): id is string => !!id),
        ...createdSourceIds,
      ];
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    }
  }, 30000);
});
