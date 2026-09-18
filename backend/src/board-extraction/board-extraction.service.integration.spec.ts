import 'dotenv/config';
import { UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BoardExtractionService } from './board-extraction.service';
import {
  DataQuality,
  DocumentStatus,
  DocumentType,
  SourceType,
  VerificationStatus,
} from '../../generated/prisma/client';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-021B DEL 22: integrationstest mot dev-databasen, samma mönster som
 * övriga *.integration.spec.ts. Skapar Document/DocumentText-rader direkt
 * (kringgår den riktiga PDF-import-/OCR-pipelinen, som redan testas separat
 * i documents-modulen) - det som testas HÄR är BoardExtractionService:s
 * egen logik (idempotens, reportingYear-nyckel, OCR_REQUIRED-hantering).
 */
describe('BoardExtractionService.runForDocument() (BRF-021B, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BoardExtractionService;
  const createdBrfIds: string[] = [];
  const createdDocumentIds: string[] = [];
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BoardExtractionService(prisma);
  }, 30000);

  afterAll(async () => {
    // BRF-113 (§25): samla Source-ägarskap INNAN document/board-rader raderas -
    // efteråt finns inga relationer kvar att följa.
    const ownedSourceIdsEarly = await collectSourceIdsOwnedByBrfs(
      prisma,
      createdBrfIds,
    );
    if (createdDocumentIds.length > 0) {
      // cascade: document_text + board_member.document_id (SetNull) - men
      // board_member-raderna själva städas separat nedan (documentId blir
      // annars bara null, inte raderad).
      await prisma.boardMember.deleteMany({
        where: { documentId: { in: createdDocumentIds } },
      });
      await prisma.brfContact.deleteMany({
        where: { documentId: { in: createdDocumentIds } },
      });
      await prisma.document.deleteMany({
        where: { id: { in: createdDocumentIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      // BRF-113 (§25): Source har ingen BRF-FK och överlever cascaden - samla
      // fixturernas egna Source-id:n FÖRE raderingen och ta bort exakt dem EFTER.
      const ownedSourceIds = await collectSourceIdsOwnedByBrfs(
        prisma,
        createdBrfIds,
      );
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
      await deleteSourcesByIds(prisma, [
        ...ownedSourceIds,
        ...ownedSourceIdsEarly,
      ]);
    }
    if (createdSourceIds.length > 0) {
      await prisma.sourceReference.deleteMany({
        where: { sourceId: { in: createdSourceIds } },
      });
      await prisma.source.deleteMany({
        where: { id: { in: createdSourceIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(seed: number) {
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Extraktionstest ${seed}`,
        municipality: 'Testkommun-BoardExtraction',
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createDocumentWithText(input: {
    brfId: string;
    fiscalYear?: number | null;
    status?: DocumentStatus;
    documentType?: DocumentType;
    pages: { pageNumber: number; rawText: string }[];
  }) {
    const source = await prisma.source.create({
      data: { type: SourceType.MANUAL_ENTRY, capturedAt: new Date() },
    });
    createdSourceIds.push(source.id);
    const document = await prisma.document.create({
      data: {
        brfId: input.brfId,
        documentType: input.documentType ?? DocumentType.ANNUAL_REPORT,
        title: 'Testårsredovisning',
        fiscalYear: input.fiscalYear ?? null,
        originalFileName: 'test.pdf',
        storagePath: `test/${input.brfId}.pdf`,
        fileHash: `hash-${input.brfId}-${Math.random()}`,
        fileSizeBytes: 1234,
        mimeType: 'application/pdf',
        status: input.status ?? DocumentStatus.TEXT_EXTRACTED,
        sourceId: source.id,
      },
    });
    createdDocumentIds.push(document.id);
    if (input.pages.length > 0) {
      await prisma.documentText.createMany({
        data: input.pages.map((p) => ({
          documentId: document.id,
          pageNumber: p.pageNumber,
          rawText: p.rawText,
        })),
      });
    }
    return document;
  }

  const BOARD_SECTION_TEXT =
    'Styrelsen har under året bestått av Anna Andersson (ordförande), Peter Karlsson (ledamot) samt Maria Svensson (suppleant). Väsentliga händelser under året.';

  it('extraherar styrelsemedlemmar med korrekt roll/sida/reportingYear/evidenskälla', async () => {
    const brf = await createTestBrf(Date.now() + 1);
    const document = await createDocumentWithText({
      brfId: brf.id,
      fiscalYear: 2025,
      pages: [{ pageNumber: 3, rawText: BOARD_SECTION_TEXT }],
    });

    const result = await service.runForDocument(document.id);

    expect(result.reportingYear).toBe(2025);
    expect(result.sectionFound).toBe(true);
    expect(result.pageNumber).toBe(3);
    expect(result.membersFound).toBe(3);
    expect(result.membersCreated).toBe(3);
    expect(result.membersUpdated).toBe(0);

    const members = await prisma.boardMember.findMany({
      where: { brfId: brf.id },
      include: { sourceReference: { include: { source: true } } },
    });
    expect(members).toHaveLength(3);

    const ordf = members.find((m) => m.name === 'Anna Andersson');
    expect(ordf?.role).toBe('ORDFORANDE');
    expect(ordf?.documentId).toBe(document.id);
    expect(ordf?.reportingYear).toBe(2025);
    expect(ordf?.dataQuality).toBe(DataQuality.INFERRED);
    expect(ordf?.verificationStatus).toBe(VerificationStatus.UNVERIFIED);
    expect(ordf?.sourceReference?.pageNumber).toBe(3);
    expect(ordf?.sourceReference?.source.type).toBe(SourceType.DOCUMENT);
    expect(ordf?.sourceReference?.source.documentId).toBe(document.id);
    // BRF-144: personKey sätts nu vid skapande (tidigare lucka - se
    // board-person-key-backfill-planner.ts/DOKUMENTATION.md BRF-144).
    expect(ordf?.personKey).toBe('anna andersson');
  });

  it('är idempotent: ett andra körning på samma dokument skapar inga dubbletter', async () => {
    const brf = await createTestBrf(Date.now() + 2);
    const document = await createDocumentWithText({
      brfId: brf.id,
      fiscalYear: 2025,
      pages: [{ pageNumber: 1, rawText: BOARD_SECTION_TEXT }],
    });

    const first = await service.runForDocument(document.id);
    expect(first.membersCreated).toBe(3);

    const second = await service.runForDocument(document.id);
    expect(second.membersCreated).toBe(0);
    expect(second.membersUpdated).toBe(3);

    const count = await prisma.boardMember.count({ where: { brfId: brf.id } });
    expect(count).toBe(3);
  });

  it('samma person/roll i OLIKA reportingYear blir två separata rader (DEL 12/13)', async () => {
    const brf = await createTestBrf(Date.now() + 3);
    const doc2024 = await createDocumentWithText({
      brfId: brf.id,
      fiscalYear: 2024,
      pages: [{ pageNumber: 1, rawText: BOARD_SECTION_TEXT }],
    });
    const doc2025 = await createDocumentWithText({
      brfId: brf.id,
      fiscalYear: 2025,
      pages: [{ pageNumber: 1, rawText: BOARD_SECTION_TEXT }],
    });

    await service.runForDocument(doc2024.id);
    await service.runForDocument(doc2025.id);

    const anderssonRows = await prisma.boardMember.findMany({
      where: { brfId: brf.id, name: 'Anna Andersson' },
      orderBy: { reportingYear: 'asc' },
    });
    expect(anderssonRows).toHaveLength(2);
    expect(anderssonRows.map((r) => r.reportingYear)).toEqual([2024, 2025]);
    expect(anderssonRows[0].documentId).toBe(doc2024.id);
    expect(anderssonRows[1].documentId).toBe(doc2025.id);
  });

  it('en oklar rolltext ger inget fynd - ingen gissning', async () => {
    const brf = await createTestBrf(Date.now() + 4);
    const document = await createDocumentWithText({
      brfId: brf.id,
      fiscalYear: 2025,
      pages: [
        {
          pageNumber: 1,
          rawText: 'Styrelsen: Anna Andersson, Peter Karlsson.',
        },
      ],
    });

    const result = await service.runForDocument(document.id);
    expect(result.membersFound).toBe(0);

    const count = await prisma.boardMember.count({ where: { brfId: brf.id } });
    expect(count).toBe(0);
  });

  it('ett OCR_REQUIRED-dokument (ingen extraherad text) ger ärligt noll fynd, ingen gissning, inget kastat fel', async () => {
    const brf = await createTestBrf(Date.now() + 5);
    const document = await createDocumentWithText({
      brfId: brf.id,
      fiscalYear: 2020,
      status: DocumentStatus.OCR_REQUIRED,
      pages: [],
    });

    const result = await service.runForDocument(document.id);
    expect(result.sectionFound).toBe(false);
    expect(result.membersFound).toBe(0);
    expect(result.reportingYear).toBe(2020);

    const count = await prisma.boardMember.count({ where: { brfId: brf.id } });
    expect(count).toBe(0);
  });

  it('blockerar extraktion från ett dokument som inte är en årsredovisning (dokumentidentitet/typ-mismatch)', async () => {
    const brf = await createTestBrf(Date.now() + 6);
    const document = await createDocumentWithText({
      brfId: brf.id,
      documentType: DocumentType.BYLAWS,
      pages: [{ pageNumber: 1, rawText: BOARD_SECTION_TEXT }],
    });

    await expect(service.runForDocument(document.id)).rejects.toThrow(
      UnprocessableEntityException,
    );

    const count = await prisma.boardMember.count({ where: { brfId: brf.id } });
    expect(count).toBe(0);
  });

  // -----------------------------------------------------------------
  // BRF-044 DEL 7: styrelsens gemensamma/delade kontaktväg (BrfContact,
  // category BOARD_ROLE/BRF_GENERAL) samt personbunden (samlokaliserad)
  // e-post/telefon på själva BoardMember-raden.
  // -----------------------------------------------------------------
  describe('BRF-044 DEL 7: kontaktuppgifter', () => {
    it('en delad "styrelsen@..."-adress skapas som en BRF_GENERAL BrfContact med provenance', async () => {
      const brf = await createTestBrf(Date.now() + 7);
      const document = await createDocumentWithText({
        brfId: brf.id,
        fiscalYear: 2025,
        pages: [
          {
            pageNumber: 2,
            rawText:
              'Vid frågor kan styrelsen nås på styrelsen@brfextraktionstest.se.',
          },
        ],
      });

      const result = await service.runForDocument(document.id);
      expect(result.contactsFound).toBe(1);
      expect(result.contactsCreated).toBe(1);
      expect(result.contactsUpdated).toBe(0);

      const contacts = await prisma.brfContact.findMany({
        where: { brfId: brf.id },
        include: { sourceReference: { include: { source: true } } },
      });
      expect(contacts).toHaveLength(1);
      expect(contacts[0].category).toBe('BRF_GENERAL');
      expect(contacts[0].role).toBeNull();
      expect(contacts[0].email).toBe('styrelsen@brfextraktionstest.se');
      expect(contacts[0].documentId).toBe(document.id);
      expect(contacts[0].dataQuality).toBe(DataQuality.INFERRED);
      expect(contacts[0].verificationStatus).toBe(
        VerificationStatus.UNVERIFIED,
      );
      expect(contacts[0].sourceReference?.source.documentId).toBe(document.id);
    });

    it('en rollbaserad "ordforande@..."-adress skapas som en BOARD_ROLE BrfContact', async () => {
      const brf = await createTestBrf(Date.now() + 8);
      const document = await createDocumentWithText({
        brfId: brf.id,
        fiscalYear: 2025,
        pages: [
          {
            pageNumber: 2,
            rawText:
              'Styrelsens ordförande nås på ordforande@brfextraktionstest.se.',
          },
        ],
      });

      await service.runForDocument(document.id);

      const contacts = await prisma.brfContact.findMany({
        where: { brfId: brf.id },
      });
      expect(contacts).toHaveLength(1);
      expect(contacts[0].category).toBe('BOARD_ROLE');
      expect(contacts[0].role).toBe('ORDFORANDE');
    });

    it('förvaltarens kontaktuppgift ("Ekonomisk förvaltning: Nabo, ...") blir ALDRIG en styrelsekontakt', async () => {
      const brf = await createTestBrf(Date.now() + 9);
      const document = await createDocumentWithText({
        brfId: brf.id,
        fiscalYear: 2025,
        pages: [
          {
            pageNumber: 2,
            rawText:
              'Styrelsen har under året anlitat en extern förvaltare. Ekonomisk förvaltning: Nabo, 010-234 56 78.',
          },
        ],
      });

      const result = await service.runForDocument(document.id);
      expect(result.contactsFound).toBe(0);

      const count = await prisma.brfContact.count({ where: { brfId: brf.id } });
      expect(count).toBe(0);
    });

    it('är idempotent: en andra körning på samma dokument skapar ingen dubblett-BrfContact', async () => {
      const brf = await createTestBrf(Date.now() + 10);
      const document = await createDocumentWithText({
        brfId: brf.id,
        fiscalYear: 2025,
        pages: [
          {
            pageNumber: 1,
            rawText: 'Styrelsen nås på styrelsen@brfextraktionstest.se.',
          },
        ],
      });

      const first = await service.runForDocument(document.id);
      expect(first.contactsCreated).toBe(1);

      const second = await service.runForDocument(document.id);
      expect(second.contactsCreated).toBe(0);
      expect(second.contactsUpdated).toBe(1);

      const count = await prisma.brfContact.count({ where: { brfId: brf.id } });
      expect(count).toBe(1);
    });

    it('personbunden (samlokaliserad) e-post sparas direkt på BoardMember-raden', async () => {
      const brf = await createTestBrf(Date.now() + 11);
      const document = await createDocumentWithText({
        brfId: brf.id,
        fiscalYear: 2025,
        pages: [
          {
            pageNumber: 3,
            rawText:
              'Styrelsen har under året bestått av Anna Andersson, ordförande (anna.andersson@brfextraktionstest.se).',
          },
        ],
      });

      await service.runForDocument(document.id);

      const member = await prisma.boardMember.findFirst({
        where: { brfId: brf.id, name: 'Anna Andersson' },
      });
      expect(member?.email).toBe('anna.andersson@brfextraktionstest.se');
    });
  });
});
