import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AnnualReportFindingsService } from './annual-report-findings.service';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';

/**
 * BRF-039 DEL 13: integrationstest mot dev-databasen för review-flödet
 * (approve/reject/correct) - egen testfixtur (Brf + 2 Document/år +
 * DocumentText + ExtractedFinding-rader), städas bort i afterAll. Täcker
 * uppdragets uttryckliga A-J.
 */
describe('AnnualReportFindingsService.reviewFinding (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: AnnualReportFindingsService;
  let brfId: string;
  let document2024Id: string;
  let document2023Id: string;

  async function createFinding(params: {
    documentId: string;
    pageNumber: number;
    rawText: string;
    findingType: 'PROPERTY_FACTS_MENTION' | 'KEY_METRICS_MENTION';
    proposedFields: Record<string, unknown>;
    excerpt: string;
  }) {
    // DocumentText har unik constraint (documentId, pageNumber) - flera
    // findings på SAMMA sida (t.ex. test G/H nedan) delar samma
    // DocumentText-rad, precis som i verkliga dokument. upsert gör detta
    // idempotent oavsett anropsordning.
    const documentText = await prisma.documentText.upsert({
      where: {
        documentId_pageNumber: {
          documentId: params.documentId,
          pageNumber: params.pageNumber,
        },
      },
      create: {
        documentId: params.documentId,
        pageNumber: params.pageNumber,
        rawText: params.rawText,
        extractionMethod: 'PDF_TEXT_LAYER',
      },
      update: {},
    });
    const source = await prisma.source.create({
      data: {
        type: 'DOCUMENT',
        documentId: params.documentId,
        capturedAt: new Date(),
        reliability: 'MEDIUM',
        description: 'BRF-039 testfixtur',
      },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        pageNumber: params.pageNumber,
        excerpt: params.excerpt,
      },
    });
    return prisma.extractedFinding.create({
      data: {
        documentTextId: documentText.id,
        brfId,
        findingType: params.findingType,
        proposedFields: params.proposedFields as Prisma.InputJsonValue,
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AnnualReportFindingsService(prisma);

    const brf = await prisma.brf.create({
      data: {
        name: `BRF-039 Testfixtur ${Date.now()}`,
        organisationNumber: `BRF039-${Date.now()}`,
      },
    });
    brfId = brf.id;

    const doc2024 = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning 2024',
        fiscalYear: 2024,
        originalFileName: 'test-2024.pdf',
        storagePath: `test/brf039-2024-${Date.now()}.pdf`,
        fileHash: `hash-brf039-2024-${Date.now()}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    document2024Id = doc2024.id;

    const doc2023 = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning 2023',
        fiscalYear: 2023,
        originalFileName: 'test-2023.pdf',
        storagePath: `test/brf039-2023-${Date.now()}.pdf`,
        fileHash: `hash-brf039-2023-${Date.now()}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    document2023Id = doc2023.id;
  }, 30000);

  afterAll(async () => {
    // cascade: brf -> document -> document_text -> extracted_finding -> extracted_finding_review.
    await prisma.brf.delete({ where: { id: brfId } });
    await prisma.sourceReference.deleteMany({
      where: {
        extractedFindings: { none: {} },
        source: { description: 'BRF-039 testfixtur' },
      },
    });
    await prisma.source.deleteMany({
      where: { description: 'BRF-039 testfixtur', references: { none: {} } },
    });
    await prisma.$disconnect();
  }, 30000);

  it('A. PENDING → APPROVED (verificationStatus blir VERIFIED)', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 2,
      rawText: 'Soliditet (%) 58',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { soliditetPercent: 58 },
      excerpt: 'Soliditet (%) 58',
    });
    expect(finding.verificationStatus).toBe('UNVERIFIED');

    const result = await service.reviewFinding(finding.id, {
      action: 'approve',
    });
    expect(result.status).toBe('VERIFIED');

    const reloaded = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });
    expect(reloaded.verificationStatus).toBe('VERIFIED');
    expect(reloaded.verifiedAt).not.toBeNull();
  });

  it('B. PENDING → REJECTED (verificationStatus blir REJECTED)', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 3,
      rawText: 'Irrelevant text som råkade matcha.',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { soliditetPercent: 999 },
      excerpt: 'Irrelevant text',
    });
    const result = await service.reviewFinding(finding.id, {
      action: 'reject',
      comment: 'Felaktig extraktion - matchade fel rad.',
    });
    expect(result.status).toBe('REJECTED');
    expect(result.comment).toBe('Felaktig extraktion - matchade fel rad.');
  });

  it('C. PENDING → CORRECTED (verificationStatus blir CORRECTED, correctedFields sätts)', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 4,
      rawText: 'Resultat efter finansiella poster 24 414 1 969',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: {
        resultAfterFinancialItemsKr: 24414000,
        resultUnit: 'tkr',
      },
      excerpt: 'Resultat efter finansiella poster 24 414 1 969',
    });
    const result = await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { resultAfterFinancialItemsKr: 23894, resultUnit: 'kr' },
      comment:
        'Verifierat mot resultaträkningen sida 8: 956052 + -932158 = 23894.',
    });
    expect(result.status).toBe('CORRECTED');
    expect(result.correctedFields).toEqual({
      resultAfterFinancialItemsKr: 23894,
      resultUnit: 'kr',
    });
  });

  it('D. en korrigering ändrar ALDRIG originalvärdet (proposedFields)', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 5,
      rawText: 'Soliditet (%) 12',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { soliditetPercent: 12 },
      excerpt: 'Soliditet (%) 12',
    });
    await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { soliditetPercent: 21 },
    });
    const reloaded = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });
    expect(reloaded.proposedFields).toEqual({ soliditetPercent: 12 });
    expect(reloaded.correctedFields).toEqual({ soliditetPercent: 21 });
  });

  it('E. provenance (dokument/sida/källutdrag) består oförändrad efter granskning', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 6,
      rawText: 'Skuldsättning per kvm totalyta, kr 5000',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { debtPerSqm: 5000 },
      excerpt: 'Skuldsättning per kvm totalyta, kr 5000',
    });
    const before = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
      include: { sourceReference: true, documentText: true },
    });
    await service.reviewFinding(finding.id, { action: 'approve' });
    const after = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
      include: { sourceReference: true, documentText: true },
    });
    expect(after.sourceReferenceId).toBe(before.sourceReferenceId);
    expect(after.sourceReference.excerpt).toBe(before.sourceReference.excerpt);
    expect(after.sourceReference.pageNumber).toBe(
      before.sourceReference.pageNumber,
    );
    expect(after.documentTextId).toBe(before.documentTextId);
  });

  it('F. review av ett fynd i räkenskapsår 2024 påverkar INTE motsvarande fynd i 2023', async () => {
    const finding2024 = await createFinding({
      documentId: document2024Id,
      pageNumber: 7,
      rawText: 'Skuldsättning, kr/kvm 4000',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { debtPerSqm: 4000 },
      excerpt: 'Skuldsättning, kr/kvm 4000',
    });
    const finding2023 = await createFinding({
      documentId: document2023Id,
      pageNumber: 7,
      rawText: 'Skuldsättning, kr/kvm 3800',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { debtPerSqm: 3800 },
      excerpt: 'Skuldsättning, kr/kvm 3800',
    });
    await service.reviewFinding(finding2024.id, { action: 'approve' });
    const reloaded2023 = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding2023.id },
    });
    expect(reloaded2023.verificationStatus).toBe('UNVERIFIED');
  });

  it('G. review av ETT fynd påverkar inte ett ANNAT, orelaterat fynd på samma sida', async () => {
    const findingA = await createFinding({
      documentId: document2024Id,
      pageNumber: 8,
      rawText: 'Fynd A',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { soliditetPercent: 40 },
      excerpt: 'Fynd A',
    });
    const findingB = await createFinding({
      documentId: document2024Id,
      pageNumber: 8,
      rawText: 'Fynd B',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { propertyDesignation: 'Testgatan 1:1' },
      excerpt: 'Fynd B',
    });
    await service.reviewFinding(findingA.id, { action: 'reject' });
    const reloadedB = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: findingB.id },
    });
    expect(reloadedB.verificationStatus).toBe('UNVERIFIED');
  });

  it('H. en additionalDesignation-finding kan granskas separat från huvudfyndet', async () => {
    const main = await createFinding({
      documentId: document2024Id,
      pageNumber: 9,
      rawText: 'Majorna 122:10 ...',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: {
        propertyDesignation: 'Majorna 122:10',
        apartmentCountResidential: 578,
      },
      excerpt: 'Majorna 122:10 ...',
    });
    const extra = await createFinding({
      documentId: document2024Id,
      pageNumber: 9,
      rawText: 'Majorna 123:18 ...',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: {
        propertyDesignation: 'Majorna 123:18',
        additionalDesignation: true,
      },
      excerpt: 'Majorna 123:18 ...',
    });
    await service.reviewFinding(extra.id, { action: 'approve' });
    const reloadedMain = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: main.id },
    });
    const reloadedExtra = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: extra.id },
    });
    expect(reloadedMain.verificationStatus).toBe('UNVERIFIED');
    expect(reloadedExtra.verificationStatus).toBe('VERIFIED');
  });

  it('I. konfliktfynd (två skilda värden för samma fält) kan granskas individuellt - ingen automatisk vinnare', async () => {
    const findingLow = await createFinding({
      documentId: document2024Id,
      pageNumber: 10,
      rawText: 'Flerårsöversikt: -78 121 tkr',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: {
        resultAfterFinancialItemsKr: -78121000,
        resultUnit: 'tkr',
      },
      excerpt: 'Flerårsöversikt: -78 121 tkr',
    });
    const findingExact = await createFinding({
      documentId: document2024Id,
      pageNumber: 11,
      rawText: 'Resultaträkning: -77 744 120 kr',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: {
        resultAfterFinancialItemsKr: -77744120,
        resultUnit: 'kr',
      },
      excerpt: 'Resultaträkning: -77 744 120 kr',
    });
    const summary = await service.getSummary(brfId, 2024);
    const conflictField = summary.keyMetrics.find(
      (f) =>
        f.field === 'resultAfterFinancialItemsKr' &&
        f.observations.some((o) => o.findingId === findingLow.id) &&
        f.observations.some((o) => o.findingId === findingExact.id),
    );
    expect(conflictField?.conflicting).toBe(true);

    await service.reviewFinding(findingExact.id, { action: 'approve' });
    const reloadedLow = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: findingLow.id },
    });
    const reloadedExact = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: findingExact.id },
    });
    expect(reloadedExact.verificationStatus).toBe('VERIFIED');
    expect(reloadedLow.verificationStatus).toBe('UNVERIFIED');
  });

  it('J. otillåten action nekas (400), okänt fältnamn i correctedFields nekas (400), okänt finding-id ger 404', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 12,
      rawText: 'Soliditet (%) 33',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { soliditetPercent: 33 },
      excerpt: 'Soliditet (%) 33',
    });

    await expect(
      service.reviewFinding(finding.id, {
        // @ts-expect-error avsiktligt otillåten action för testet
        action: 'delete_everything',
      }),
    ).rejects.toBeDefined();

    await expect(
      service.reviewFinding(finding.id, {
        action: 'correct',
        correctedFields: { madeUpFieldThatDoesNotExist: 123 },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.reviewFinding('does-not-exist-id', { action: 'approve' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('en audit-rad skapas för varje granskningsåtgärd (status före/efter bevarat)', async () => {
    const finding = await createFinding({
      documentId: document2024Id,
      pageNumber: 13,
      rawText: 'Soliditet (%) 44',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: { soliditetPercent: 44 },
      excerpt: 'Soliditet (%) 44',
    });
    await service.reviewFinding(finding.id, {
      action: 'reject',
      comment: 'Fel rad',
    });
    await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { soliditetPercent: 45 },
      comment: 'Ändå rätt, bara feltolkad',
    });

    const reviews = await prisma.extractedFindingReview.findMany({
      where: { findingId: finding.id },
      orderBy: { reviewedAt: 'asc' },
    });
    expect(reviews).toHaveLength(2);
    expect(reviews[0].statusBefore).toBe('UNVERIFIED');
    expect(reviews[0].statusAfter).toBe('REJECTED');
    expect(reviews[0].reviewedById).toBeNull();
    expect(reviews[1].statusBefore).toBe('REJECTED');
    expect(reviews[1].statusAfter).toBe('CORRECTED');
    expect(reviews[1].correctedFields).toEqual({ soliditetPercent: 45 });
  });
});
