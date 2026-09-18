import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AgreementsService } from '../agreement/agreement.service';
import { SupplierService } from '../supplier/supplier.service';
import {
  TV_BROADBAND_FINDING_TYPES,
  TvBroadbandExtractionService,
} from './tv-broadband-extraction.service';

/**
 * BRF-025B DEL 41 (#9/13/17/18/19/20): integrationstest mot dev-databasen
 * - verifierar HELA kedjan (persist → idempotens → godkännande skapar
 * evidens med INFERRED → avvisning rör aldrig Agreement → delvis
 * godkännande skriver ENDAST godkända fält) med en riktig, egen
 * testfixtur (Document + DocumentText), städar bort allt i afterAll.
 */
describe('TvBroadbandExtractionService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: TvBroadbandExtractionService;
  let brfId: string;
  let documentId: string;
  const testRunStartedAt = new Date();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const agreementsService = new AgreementsService(prisma);
    const supplierService = new SupplierService(prisma);
    service = new TvBroadbandExtractionService(
      prisma,
      agreementsService,
      supplierService,
    );

    const brf = await prisma.brf.create({
      data: {
        name: `BRF-025B Testfixtur ${Date.now()}`,
        organisationNumber: `BRF025B-${Date.now()}`,
      },
    });
    brfId = brf.id;

    const document = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning 2025',
        fiscalYear: 2025,
        originalFileName: 'test.pdf',
        storagePath: `test/brf025b-${Date.now()}.pdf`,
        fileHash: `hash-brf025b-${Date.now()}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    documentId = document.id;

    await prisma.documentText.create({
      data: {
        documentId,
        pageNumber: 1,
        rawText: 'Föreningen har gruppavtal med Testleverantören för bredband.',
        extractionMethod: 'PDF_TEXT_LAYER',
      },
    });
    await prisma.documentText.create({
      data: {
        documentId,
        pageNumber: 2,
        rawText: 'TV-paket Bas ingår i månadsavgiften.',
        extractionMethod: 'PDF_TEXT_LAYER',
      },
    });
  }, 30000);

  afterAll(async () => {
    // cascade: brf -> document -> document_text -> extracted_finding,
    // brf -> agreement -> agreement_service -> agreement_service_field_evidence.
    await prisma.brf.delete({ where: { id: brfId } });
    await prisma.supplier.deleteMany({
      where: {
        name: { contains: 'Testleverantören' },
        createdAt: { gte: testRunStartedAt },
      },
    });
    await prisma.sourceReference.deleteMany({
      where: {
        agreementServiceFieldEvidences: { none: {} },
        extractedFindings: { none: {} },
        source: { type: { in: ['DOCUMENT', 'MANUAL_ENTRY'] } },
        createdAt: { gte: testRunStartedAt },
      },
    });
    // BRF-091 DEL "sourceId-reversion"-incidenten: `type` läggs nu till här
    // (samma typer SourceReference-städningen ovan redan filtrerar på) - se
    // brf-bolagsverket-compare.service.integration.spec.ts för bakgrunden.
    await prisma.source.deleteMany({
      where: {
        type: { in: ['DOCUMENT', 'MANUAL_ENTRY'] },
        references: { none: {} },
        createdAt: { gte: testRunStartedAt },
      },
    });
    await prisma.$disconnect();
  }, 30000);

  it('DEL 32: analyzeBrfReadOnly hittar observationer utan att skriva något', async () => {
    const before = await prisma.extractedFinding.count({ where: { brfId } });
    const reports = await service.analyzeBrfReadOnly(brfId);
    const after = await prisma.extractedFinding.count({ where: { brfId } });
    expect(after).toBe(before);
    expect(reports).toHaveLength(1);
    expect(reports[0].observations.length).toBeGreaterThanOrEqual(2);
    expect(reports[0].currency).toBe('CURRENT_PRIORITY');
  });

  it('DEL 34/20: persistFindingsForBrf skapar findings, en omkörning skapar INGA dubletter', async () => {
    const first = await service.persistFindingsForBrf(brfId);
    expect(first.created).toBeGreaterThanOrEqual(2);
    expect(first.skippedDuplicates).toBe(0);

    const countAfterFirst = await prisma.extractedFinding.count({
      where: { brfId },
    });

    const second = await service.persistFindingsForBrf(brfId);
    expect(second.created).toBe(0);
    expect(second.skippedDuplicates).toBe(first.created);

    const countAfterSecond = await prisma.extractedFinding.count({
      where: { brfId },
    });
    expect(countAfterSecond).toBe(countAfterFirst);
  });

  it('BRF-063 DEL 19/22: en omkörning mot en OCR-omextraherad sida med BEVARADE radbrytningar (samma innehåll, annan whitespace-formatering) skapar INGEN dubblettrad - verkligt fynd från en riktig 150-BRF-körning (18 dubblettrader/9 sidor upptäckta systemomfattande, se DOKUMENTATION.md)', async () => {
    const ocrDocument = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning 2025 (OCR-omformatering)',
        fiscalYear: 2025,
        originalFileName: 'test-ocr.pdf',
        storagePath: `test/brf063-ocr-${Date.now()}.pdf`,
        fileHash: `hash-brf063-ocr-${Date.now()}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    await prisma.documentText.create({
      data: {
        documentId: ocrDocument.id,
        pageNumber: 1,
        rawText: 'TV-paket Bas ingår i månadsavgiften för samtliga lägenheter.',
        extractionMethod: 'OCR',
        ocrEngine: 'tesseract.js 7 (swe)',
      },
    });

    const first = await service.persistFindingsForBrf(brfId, [ocrDocument.id]);
    expect(first.created).toBe(1);
    expect(first.skippedDuplicates).toBe(0);

    // Samma innehåll, men en förnyad OCR-körning har bevarat en radbrytning
    // istället för mellanslaget mellan "ingår" och "i" - exakt det empiriskt
    // observerade mönstret (BRF-063 DEL 19), inte en konstruerad extremfall.
    await prisma.documentText.update({
      where: {
        documentId_pageNumber: { documentId: ocrDocument.id, pageNumber: 1 },
      },
      data: {
        rawText:
          'TV-paket Bas ingår\ni månadsavgiften för samtliga lägenheter.',
      },
    });

    const second = await service.persistFindingsForBrf(brfId, [ocrDocument.id]);
    expect(second.created).toBe(0);
    expect(second.skippedDuplicates).toBe(1);

    const totalForPage = await prisma.extractedFinding.count({
      where: { documentText: { documentId: ocrDocument.id } },
    });
    expect(totalForPage).toBe(1);
  });

  it('BRF-064 DEL 6: dedup-nyckeln är whitespace-oberoende oavsett VILKEN whitespace-variant (flera mellanslag, tabbar, radbrytningar) - verifierat innan 300-BRF-körningen', async () => {
    const ocrDocument = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning 2025 (whitespace-varianter)',
        fiscalYear: 2025,
        originalFileName: 'test-ws.pdf',
        storagePath: `test/brf064-ws-${Date.now()}.pdf`,
        fileHash: `hash-brf064-ws-${Date.now()}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    await prisma.documentText.create({
      data: {
        documentId: ocrDocument.id,
        pageNumber: 1,
        rawText: 'TV och bredband ingår i månadsavgiften för föreningen.',
        extractionMethod: 'OCR',
        ocrEngine: 'tesseract.js 7 (swe)',
      },
    });

    const first = await service.persistFindingsForBrf(brfId, [ocrDocument.id]);
    expect(first.created).toBe(1);

    // Variant 1: flera mellanslag istället för ett.
    await prisma.documentText.update({
      where: {
        documentId_pageNumber: { documentId: ocrDocument.id, pageNumber: 1 },
      },
      data: {
        rawText: 'TV  och   bredband ingår i månadsavgiften för föreningen.',
      },
    });
    const afterMultiSpace = await service.persistFindingsForBrf(brfId, [
      ocrDocument.id,
    ]);
    expect(afterMultiSpace.created).toBe(0);
    expect(afterMultiSpace.skippedDuplicates).toBe(1);

    // Variant 2: tabbar.
    await prisma.documentText.update({
      where: {
        documentId_pageNumber: { documentId: ocrDocument.id, pageNumber: 1 },
      },
      data: {
        rawText: 'TV\toch\tbredband ingår i månadsavgiften för föreningen.',
      },
    });
    const afterTabs = await service.persistFindingsForBrf(brfId, [
      ocrDocument.id,
    ]);
    expect(afterTabs.created).toBe(0);
    expect(afterTabs.skippedDuplicates).toBe(1);

    // Variant 3: blandade radbrytningar/tabbar/flera mellanslag.
    await prisma.documentText.update({
      where: {
        documentId_pageNumber: { documentId: ocrDocument.id, pageNumber: 1 },
      },
      data: {
        rawText: 'TV och bredband\n\tingår   i månadsavgiften för föreningen.',
      },
    });
    const afterMixed = await service.persistFindingsForBrf(brfId, [
      ocrDocument.id,
    ]);
    expect(afterMixed.created).toBe(0);
    expect(afterMixed.skippedDuplicates).toBe(1);

    const totalForPage = await prisma.extractedFinding.count({
      where: { documentText: { documentId: ocrDocument.id } },
    });
    expect(totalForPage).toBe(1); // fortfarande bara EN rad genom alla fyra körningarna
  });

  it('DEL 17/18/19/25/26: godkännande skapar Agreement/AgreementService/Supplier + INFERRED-evidens ENDAST för godkända fält', async () => {
    const findings = await service.listFindings({ brfId });
    const groupAgreementFinding = findings.find((f) =>
      f.excerpt?.includes('gruppavtal med Testleverantören'),
    );
    expect(groupAgreementFinding).toBeDefined();

    const approved = await service.approveFinding(groupAgreementFinding!.id, {
      approvedFields: {
        serviceType: 'BROADBAND',
        supplierName: 'Testleverantören',
        groupAgreement: true,
        // DEL 25: speed/price INTE angivna - ska INTE skrivas.
      },
      validFrom: '2025-01-01',
    });

    expect(approved.verificationStatus).toBe('VERIFIED');
    expect(approved.linkedAgreementService).not.toBeNull();

    const service_ = await prisma.agreementService.findUnique({
      where: { id: approved.linkedAgreementService!.id },
      include: { fieldEvidence: true, supplier: true },
    });
    expect(service_?.supplier?.name).toBe('Testleverantören');
    expect(service_?.groupAgreement).toBe(true);
    // DEL 25: INGA hastighetsfält godkändes -> förblir null.
    expect(service_?.speedDownMbps).toBeNull();
    expect(service_?.speedUpMbps).toBeNull();

    // DEL 18: samtliga skapade evidensrader ska vara INFERRED, ALDRIG VERIFIED.
    expect(service_!.fieldEvidence.length).toBeGreaterThan(0);
    for (const evidence of service_!.fieldEvidence) {
      expect(evidence.dataQuality).toBe('INFERRED');
    }
    // DEL 25: exakt de godkända fälten fick evidens - inte fler.
    const evidencedFields = service_!.fieldEvidence
      .map((e) => e.fieldName)
      .sort();
    expect(evidencedFields).toEqual(['GROUP_AGREEMENT', 'SUPPLIER_ID']);
  });

  it('DEL 24: en andra godkänd tjänst för SAMMA BRF återanvänder samma Agreement', async () => {
    const findings = await service.listFindings({ brfId });
    const tvFinding = findings.find((f) => f.excerpt?.includes('TV-paket Bas'));
    expect(tvFinding).toBeDefined();

    const firstAgreementCountBefore = await prisma.agreement.count({
      where: { brfId },
    });

    const approved = await service.approveFinding(tvFinding!.id, {
      approvedFields: {
        serviceType: 'TV',
        tvPackageName: 'Bas',
        includedInFee: true,
      },
      validFrom: '2025-01-01',
    });

    const agreementCountAfter = await prisma.agreement.count({
      where: { brfId },
    });
    expect(agreementCountAfter).toBe(firstAgreementCountBefore); // INGET nytt Agreement skapades
    expect(approved.linkedAgreementService?.serviceType).toBe('TV');
  });

  it('DEL 22/23: avvisning sätter REJECTED och rör ALDRIG Agreement/AgreementService', async () => {
    // Skapa ett tredje, fristående fynd att avvisa (utan att påverka de redan godkända).
    await prisma.documentText.create({
      data: {
        documentId,
        pageNumber: 3,
        rawText: 'Kabel-TV och bredband 55 000 kr under året.',
        extractionMethod: 'PDF_TEXT_LAYER',
      },
    });
    await service.persistFindingsForBrf(brfId);
    const findings = await service.listFindings({
      brfId,
      status: 'UNVERIFIED',
    });
    const rejectable = findings.find((f) => f.excerpt?.includes('55 000'));
    expect(rejectable).toBeDefined();

    const agreementServiceCountBefore = await prisma.agreementService.count({
      where: { agreement: { brfId } },
    });

    const rejected = await service.rejectFinding(rejectable!.id);
    expect(rejected.verificationStatus).toBe('REJECTED');
    expect(rejected.linkedAgreementService).toBeNull();

    const agreementServiceCountAfter = await prisma.agreementService.count({
      where: { agreement: { brfId } },
    });
    expect(agreementServiceCountAfter).toBe(agreementServiceCountBefore);
  });

  it('BRF-116: listFindings utan typfilter listar ENDAST TV-/bredbandsfynd - aldrig styrelse-/nyckeltalsobservationer för samma BRF', async () => {
    const page = await prisma.documentText.findFirst({
      where: { documentId },
      orderBy: { pageNumber: 'asc' },
    });
    const source = await prisma.source.create({
      data: {
        type: 'DOCUMENT',
        description: 'BRF-116 testkälla (styrelseobservation)',
      },
    });
    const ref = await prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        pageNumber: 1,
        excerpt: 'Anna Andersson Ordförande',
      },
    });
    const foreign = await prisma.extractedFinding.create({
      data: {
        brfId,
        documentTextId: page!.id,
        sourceReferenceId: ref.id,
        findingType: 'BOARD_MEMBER_MENTION',
        verificationStatus: 'UNVERIFIED',
        proposedFields: { name: 'Anna Andersson', role: 'ORDFORANDE' },
      },
    });
    try {
      const all = await service.listFindings({ brfId });
      expect(all.some((f) => f.id === foreign.id)).toBe(false);
      expect(
        all.every((f) =>
          (TV_BROADBAND_FINDING_TYPES as readonly string[]).includes(
            f.findingType,
          ),
        ),
      ).toBe(true);
      // Ett uttryckligt typfilter fungerar fortfarande.
      const explicit = await service.listFindings({
        brfId,
        findingType: 'BOARD_MEMBER_MENTION',
      });
      expect(explicit.map((f) => f.id)).toEqual([foreign.id]);
    } finally {
      await prisma.extractedFinding.delete({ where: { id: foreign.id } });
      await prisma.sourceReference.delete({ where: { id: ref.id } });
      await prisma.source.delete({ where: { id: source.id } });
    }
  });
});
