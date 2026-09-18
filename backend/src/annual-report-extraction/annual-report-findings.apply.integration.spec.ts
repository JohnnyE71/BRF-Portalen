import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AnnualReportFindingsService } from './annual-report-findings.service';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';

/**
 * BRF-040 DEL 17: integrationstest mot dev-databasen för
 * Extraction→Review→Apply-flödet (`applyFinding`). Egen testfixtur (Brf +
 * Document + DocumentText/ExtractedFinding), städat i `afterAll`. Täcker
 * uppdragets uttryckliga A-K.
 */
describe('AnnualReportFindingsService.applyFinding (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: AnnualReportFindingsService;

  async function createFixtureBrf(apartmentCount: number | null = null) {
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-040 Testfixtur ${Date.now()}-${Math.random().toString(36).slice(2)}`,
        organisationNumber: `BRF040-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        apartmentCount,
      },
    });
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning',
        fiscalYear: 2024,
        originalFileName: 'test.pdf',
        storagePath: `test/brf040-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-brf040-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    return { brf, document };
  }

  async function createFinding(params: {
    brfId: string;
    documentId: string;
    pageNumber: number;
    rawText: string;
    findingType: 'PROPERTY_FACTS_MENTION' | 'KEY_METRICS_MENTION';
    proposedFields: Record<string, unknown>;
    excerpt: string;
  }) {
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
        description: 'BRF-040 testfixtur',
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
        brfId: params.brfId,
        findingType: params.findingType,
        proposedFields: params.proposedFields as Prisma.InputJsonValue,
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AnnualReportFindingsService(prisma);
  }, 30000);

  afterAll(async () => {
    for (const brfId of createdBrfIds) {
      // extracted_finding_apply.brf_field_evidence_id har ON DELETE
      // RESTRICT (medvetet - en apply-rad ska ALDRIG bli föräldralös utan
      // att man vet om det). Måste därför städas EXPLICIT och FÖRE
      // brf_field_evidence, annars stoppar RESTRICT-constrainten
      // brf.delete()s cascade. brf.delete() cascadar sedan resten
      // (document -> document_text -> extracted_finding ->
      // extracted_finding_review) automatiskt.
      await prisma.extractedFindingApply.deleteMany({ where: { brfId } });
      await prisma.brfFieldEvidence.deleteMany({ where: { brfId } });
      await prisma.brf.delete({ where: { id: brfId } }).catch(() => undefined);
    }
    await prisma.sourceReference.deleteMany({
      where: {
        extractedFindings: { none: {} },
        source: { description: 'BRF-040 testfixtur' },
      },
    });
    await prisma.source.deleteMany({
      where: { description: 'BRF-040 testfixtur', references: { none: {} } },
    });
    await prisma.$disconnect();
  }, 30000);

  async function makeVerifiedFinding(
    apartmentCountTotal: number,
    brfApartmentCount: number | null = null,
  ) {
    const { brf, document } = await createFixtureBrf(brfApartmentCount);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 2,
      rawText: `Antal lägenheter (totalt) ${apartmentCountTotal}`,
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal },
      excerpt: `Antal lägenheter (totalt) ${apartmentCountTotal}`,
    });
    await service.reviewFinding(finding.id, { action: 'approve' });
    return { brf, document, finding };
  }

  it('A. APPROVED eligible finding → apply skriver till Brf.apartmentCount', async () => {
    const { brf, finding } = await makeVerifiedFinding(154);

    const result = await service.applyFinding(finding.id, {
      field: 'apartmentCountTotal',
    });
    expect(result.status).toBe('APPLIED');
    expect(result.previousValue).toBeNull();
    expect(result.newValue).toBe('154');

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.apartmentCount).toBe(154);
  });

  it('B. CORRECTED eligible finding → det korrigerade värdet används, inte originalvärdet', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 3,
      rawText: 'Antal lägenheter (totalt) 999',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 999 },
      excerpt: 'Antal lägenheter (totalt) 999',
    });
    await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { apartmentCountTotal: 154 },
      comment: 'Felläst - korrekt värde är 154 enligt sida 3.',
    });

    const result = await service.applyFinding(finding.id, {
      field: 'apartmentCountTotal',
    });
    expect(result.newValue).toBe('154');

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.apartmentCount).toBe(154);
  });

  it('C. PENDING nekas', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 4,
      rawText: 'Antal lägenheter (totalt) 50',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 50 },
      excerpt: 'Antal lägenheter (totalt) 50',
    });

    await expect(
      service.applyFinding(finding.id, { field: 'apartmentCountTotal' }),
    ).rejects.toThrow(BadRequestException);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.apartmentCount).toBeNull();
  });

  it('D. REJECTED nekas', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 5,
      rawText: 'Antal lägenheter (totalt) 50',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 50 },
      excerpt: 'Antal lägenheter (totalt) 50',
    });
    await service.reviewFinding(finding.id, { action: 'reject' });

    await expect(
      service.applyFinding(finding.id, { field: 'apartmentCountTotal' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('E. icke-eligible fält (propertyDesignation - ingen Brf-kolumn existerar) nekas trots APPROVED', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 6,
      rawText: 'Masthugget 6:18',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { propertyDesignation: 'Masthugget 6:18' },
      excerpt: 'Masthugget 6:18',
    });
    await service.reviewFinding(finding.id, { action: 'approve' });

    await expect(
      service.applyFinding(finding.id, { field: 'propertyDesignation' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('F. konflikt mellan två APPROVED-fynd med olika värden stoppar apply (ingen automatisk vinnare)', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const findingA = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 7,
      rawText: 'Antal lägenheter (totalt) 150',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 150 },
      excerpt: 'Antal lägenheter (totalt) 150',
    });
    const findingB = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 8,
      rawText: 'Antal lägenheter (totalt) 160',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 160 },
      excerpt: 'Antal lägenheter (totalt) 160',
    });
    await service.reviewFinding(findingA.id, { action: 'approve' });
    await service.reviewFinding(findingB.id, { action: 'approve' });

    await expect(
      service.applyFinding(findingA.id, { field: 'apartmentCountTotal' }),
    ).rejects.toThrow(ConflictException);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.apartmentCount).toBeNull();
  });

  it('F2. två APPROVED-fynd med SAMMA värde skapar INGEN konflikt', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const findingA = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 7,
      rawText: 'Antal lägenheter (totalt) 150',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 150 },
      excerpt: 'Antal lägenheter (totalt) 150',
    });
    const findingB = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 8,
      rawText: 'Antal lägenheter (totalt) 150',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 150 },
      excerpt: 'Antal lägenheter (totalt) 150',
    });
    await service.reviewFinding(findingA.id, { action: 'approve' });
    await service.reviewFinding(findingB.id, { action: 'approve' });

    const result = await service.applyFinding(findingA.id, {
      field: 'apartmentCountTotal',
    });
    expect(result.status).toBe('APPLIED');
  });

  it('G. befintlig masterdata skyddas - kräver confirmOverwrite för att skrivas över', async () => {
    const { brf, finding } = await makeVerifiedFinding(154, 100);

    await expect(
      service.applyFinding(finding.id, { field: 'apartmentCountTotal' }),
    ).rejects.toThrow(ConflictException);
    let reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.apartmentCount).toBe(100);

    const result = await service.applyFinding(finding.id, {
      field: 'apartmentCountTotal',
      confirmOverwrite: true,
    });
    expect(result.status).toBe('APPLIED');
    expect(result.previousValue).toBe('100');
    expect(result.newValue).toBe('154');
    reloadedBrf = await prisma.brf.findUniqueOrThrow({ where: { id: brf.id } });
    expect(reloadedBrf.apartmentCount).toBe(154);
  });

  it('H. provenance skapas och bevaras (BrfFieldEvidence + ExtractedFindingApply)', async () => {
    const { brf, finding } = await makeVerifiedFinding(154);
    const findingBefore = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });

    await service.applyFinding(finding.id, { field: 'apartmentCountTotal' });

    const applyRow = await prisma.extractedFindingApply.findUniqueOrThrow({
      where: {
        findingId_targetField: {
          findingId: finding.id,
          targetField: 'apartmentCountTotal',
        },
      },
    });
    expect(applyRow.brfId).toBe(brf.id);
    expect(applyRow.previousValue).toBeNull();
    expect(applyRow.newValue).toBe('154');

    const evidence = await prisma.brfFieldEvidence.findUniqueOrThrow({
      where: { id: applyRow.brfFieldEvidenceId },
    });
    expect(evidence.fieldName).toBe('APARTMENT_COUNT');
    expect(evidence.valueText).toBe('154');
    expect(evidence.dataQuality).toBe('INFERRED');
    // Provenance återanvänd - INGEN ny Source/SourceReference skapad, samma
    // källpost som fyndet självt redan pekade på.
    expect(evidence.sourceReferenceId).toBe(findingBefore.sourceReferenceId);

    const reloadedFinding = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });
    expect(reloadedFinding.appliedAt).not.toBeNull();
    expect(reloadedFinding.appliedTargetField).toBe('apartmentCountTotal');
  });

  it('H2. CORRECTED apply ger BrfFieldEvidence.dataQuality=VERIFIED (människan läste källan)', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 9,
      rawText: 'Antal lägenheter (totalt) 999',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { apartmentCountTotal: 999 },
      excerpt: 'Antal lägenheter (totalt) 999',
    });
    await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { apartmentCountTotal: 154 },
    });
    await service.applyFinding(finding.id, { field: 'apartmentCountTotal' });

    const applyRow = await prisma.extractedFindingApply.findUniqueOrThrow({
      where: {
        findingId_targetField: {
          findingId: finding.id,
          targetField: 'apartmentCountTotal',
        },
      },
    });
    const evidence = await prisma.brfFieldEvidence.findUniqueOrThrow({
      where: { id: applyRow.brfFieldEvidenceId },
    });
    expect(evidence.dataQuality).toBe('VERIFIED');
  });

  it('I. andra apply-försöket är idempotent (no-op, ingen ny rad/sidoeffekt)', async () => {
    const { brf, finding } = await makeVerifiedFinding(154);

    const first = await service.applyFinding(finding.id, {
      field: 'apartmentCountTotal',
    });
    expect(first.status).toBe('APPLIED');
    const second = await service.applyFinding(finding.id, {
      field: 'apartmentCountTotal',
    });
    expect(second.status).toBe('ALREADY_APPLIED');
    expect(second.newValue).toBe('154');

    const applyRows = await prisma.extractedFindingApply.findMany({
      where: { findingId: finding.id, targetField: 'apartmentCountTotal' },
    });
    expect(applyRows).toHaveLength(1);
    const evidenceRows = await prisma.brfFieldEvidence.findMany({
      where: { brfId: brf.id },
    });
    expect(evidenceRows).toHaveLength(1);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.apartmentCount).toBe(154);
  });

  it('J. multi-property-fältet propertyDesignation stoppas alltid (ingen Brf-kolumn kan hålla flera fastigheter)', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const main = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 10,
      rawText: 'Majorna 122:10',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: { propertyDesignation: 'Majorna 122:10' },
      excerpt: 'Majorna 122:10',
    });
    const extra = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 10,
      rawText: 'Majorna 123:18',
      findingType: 'PROPERTY_FACTS_MENTION',
      proposedFields: {
        propertyDesignation: 'Majorna 123:18',
        additionalDesignation: true,
      },
      excerpt: 'Majorna 123:18',
    });
    await service.reviewFinding(main.id, { action: 'approve' });
    await service.reviewFinding(extra.id, { action: 'approve' });

    await expect(
      service.applyFinding(main.id, { field: 'propertyDesignation' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.applyFinding(extra.id, { field: 'propertyDesignation' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('K. årsberoende ekonomiskt fynd (resultAfterFinancialItemsKr) nekas - även CORRECTED (Skonaren-fallet)', async () => {
    const { brf, document } = await createFixtureBrf(null);
    createdBrfIds.push(brf.id);
    const finding = await createFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 11,
      rawText: 'Resultat efter finansiella poster 24 414 000',
      findingType: 'KEY_METRICS_MENTION',
      proposedFields: {
        resultAfterFinancialItemsKr: 24414000,
        resultUnit: 'tkr',
      },
      excerpt: 'Resultat efter finansiella poster 24 414 000',
    });
    await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { resultAfterFinancialItemsKr: 23894, resultUnit: 'kr' },
      comment: 'Skonaren-fallet - se BRF-039.',
    });

    await expect(
      service.applyFinding(finding.id, {
        field: 'resultAfterFinancialItemsKr',
      }),
    ).rejects.toThrow(BadRequestException);

    // Brf-masterdata (och hela Brf-modellen) har inget ekonomiskt fält
    // överhuvudtaget att kontrollera här - just avsaknaden av en sådan
    // skrivning ÄR beviset.
  });

  it('okänt finding-id ger 404', async () => {
    await expect(
      service.applyFinding('does-not-exist-id', {
        field: 'apartmentCountTotal',
      }),
    ).rejects.toThrow(NotFoundException);
  });
});
