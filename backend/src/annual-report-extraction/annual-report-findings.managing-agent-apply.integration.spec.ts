import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AnnualReportFindingsService } from './annual-report-findings.service';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ManagementType } from './management-company-extractor';

/**
 * BRF-041B DEL 16: integrationstest mot dev-databasen för den dedikerade
 * managingAgentId-apply-vägen (`applyManagingAgentFinding`, dispatchad via
 * `applyFinding`). Mirrorar exakt samma fixtur-/städningsprincip som
 * BRF-040:s annual-report-findings.apply.integration.spec.ts (egen Brf +
 * Document + DocumentText/ExtractedFinding, städat i `afterAll`). Täcker
 * uppdragets uttryckliga A-L (M/N täcks redan av
 * management-company-extractor.spec.ts - TABLE_ROW_INLINE-testerna
 * respektive de befintliga "namngivet men inte förvaltare"-testerna).
 */
describe('AnnualReportFindingsService managingAgentId-apply (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: AnnualReportFindingsService;

  const createdBrfIds: string[] = [];
  const createdAgentIds: string[] = [];

  async function createFixtureBrf(managingAgentId: string | null = null) {
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-041B Testfixtur ${Date.now()}-${Math.random().toString(36).slice(2)}`,
        organisationNumber: `BRF041B-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        managingAgentId,
      },
    });
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning',
        fiscalYear: 2024,
        originalFileName: 'test.pdf',
        storagePath: `test/brf041b-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-brf041b-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    return { brf, document };
  }

  async function createAgent(name: string) {
    const agent = await prisma.managingAgent.create({ data: { name } });
    createdAgentIds.push(agent.id);
    return agent;
  }

  async function createManagementFinding(params: {
    brfId: string;
    documentId: string;
    pageNumber: number;
    normalizedName: string;
    managementType: ManagementType;
    identifiedManagingAgentId?: string | null;
  }) {
    const rawText = `Ekonomisk förvaltning ${params.normalizedName}`;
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
        rawText,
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
        description: 'BRF-041B testfixtur',
      },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        pageNumber: params.pageNumber,
        excerpt: rawText,
      },
    });
    return prisma.extractedFinding.create({
      data: {
        documentTextId: documentText.id,
        brfId: params.brfId,
        findingType: 'MANAGEMENT_COMPANY_MENTION',
        proposedFields: {
          providerNameRaw: params.normalizedName,
          normalizedName: params.normalizedName,
          managementType: params.managementType,
          sourcePattern: 'TABLE_ROW_INLINE',
        },
        identifiedManagingAgentId: params.identifiedManagingAgentId ?? null,
        managementCompanyName: params.normalizedName,
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AnnualReportFindingsService(prisma);
  }, 30000);

  afterAll(async () => {
    for (const brfId of createdBrfIds) {
      await prisma.extractedFindingApply.deleteMany({ where: { brfId } });
      await prisma.brfFieldEvidence.deleteMany({ where: { brfId } });
      // BRF.managingAgentId måste nollställas INNAN en ManagingAgent-rad
      // kan raderas (FK), och innan brf.delete() (annars inget hinder,
      // men görs explicit och tydligt i rätt ordning här).
      await prisma.brf
        .update({ where: { id: brfId }, data: { managingAgentId: null } })
        .catch(() => undefined);
      await prisma.brf.delete({ where: { id: brfId } }).catch(() => undefined);
    }
    for (const agentId of createdAgentIds) {
      await prisma.managingAgent
        .delete({ where: { id: agentId } })
        .catch(() => undefined);
    }
    await prisma.sourceReference.deleteMany({
      where: {
        extractedFindings: { none: {} },
        source: { description: 'BRF-041B testfixtur' },
      },
    });
    await prisma.source.deleteMany({
      where: { description: 'BRF-041B testfixtur', references: { none: {} } },
    });
    await prisma.$disconnect();
  }, 30000);

  it('A. godkänn ett förvaltarfynd - status blir VERIFIED', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const agent = await createAgent(`TestAgentA-${Date.now()}`);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agent.id,
    });

    const review = await service.reviewFinding(finding.id, {
      action: 'approve',
    });
    expect(review.status).toBe('VERIFIED');
  });

  it('B. avvisa ett förvaltarfynd - status blir REJECTED', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: 'Ej förvaltare AB',
      managementType: 'UNKNOWN',
    });

    const review = await service.reviewFinding(finding.id, {
      action: 'reject',
    });
    expect(review.status).toBe('REJECTED');
  });

  it('C. korrigera ett förvaltarfynd (fel typklassificering) - originalvärdet bevaras i proposedFields', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const agent = await createAgent(`TestAgentC-${Date.now()}`);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'TECHNICAL',
      identifiedManagingAgentId: agent.id,
    });

    const review = await service.reviewFinding(finding.id, {
      action: 'correct',
      correctedFields: { managementType: 'ECONOMIC' },
      comment:
        'Feltolkad som teknisk - texten gäller faktiskt ekonomisk förvaltning.',
    });
    expect(review.status).toBe('CORRECTED');
    expect(review.correctedFields).toEqual({ managementType: 'ECONOMIC' });

    const reloaded = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });
    const reloadedProposed = reloaded.proposedFields as {
      managementType?: string;
    };
    expect(reloadedProposed.managementType).toBe('TECHNICAL');
  });

  it('D. APPROVED + matchad förvaltare → apply-eligible och applies korrekt', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const agent = await createAgent(`TestAgentD-${Date.now()}`);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agent.id,
    });
    await service.reviewFinding(finding.id, { action: 'approve' });

    const result = await service.applyFinding(finding.id, {
      field: 'managingAgentId',
    });
    expect(result.status).toBe('APPLIED');
    expect(result.newValue).toBe(agent.name);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.managingAgentId).toBe(agent.id);
  });

  it('E. ounmatchad förvaltare (identifiedManagingAgentId=null) → INTE apply-eligible, ingen ny ManagingAgent skapas', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: 'Okänt Förvaltningsbolag AB',
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: null,
    });
    await service.reviewFinding(finding.id, { action: 'approve' });

    const countBefore = await prisma.managingAgent.count();
    await expect(
      service.applyFinding(finding.id, { field: 'managingAgentId' }),
    ).rejects.toThrow(BadRequestException);
    const countAfter = await prisma.managingAgent.count();
    expect(countAfter).toBe(countBefore);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.managingAgentId).toBeNull();
  });

  it('F. PENDING (ogranskat) → INTE apply-eligible', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const agent = await createAgent(`TestAgentF-${Date.now()}`);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agent.id,
    });

    await expect(
      service.applyFinding(finding.id, { field: 'managingAgentId' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('G. REJECTED → INTE apply-eligible', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const agent = await createAgent(`TestAgentG-${Date.now()}`);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agent.id,
    });
    await service.reviewFinding(finding.id, { action: 'reject' });

    await expect(
      service.applyFinding(finding.id, { field: 'managingAgentId' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('H. Brf har redan en ANNAN förvaltare satt → apply blockeras, ingen confirmOverwrite denna sprint', async () => {
    const existingAgent = await createAgent(
      `TestAgentH-existing-${Date.now()}`,
    );
    const { brf, document } = await createFixtureBrf(existingAgent.id);
    createdBrfIds.push(brf.id);
    const newAgent = await createAgent(`TestAgentH-new-${Date.now()}`);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: newAgent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: newAgent.id,
    });
    await service.reviewFinding(finding.id, { action: 'approve' });

    await expect(
      service.applyFinding(finding.id, { field: 'managingAgentId' }),
    ).rejects.toThrow(ConflictException);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.managingAgentId).toBe(existingAgent.id);
  });

  it('I. identisk förvaltare redan satt → apply-anropet är idempotent (andra försöket ALREADY_APPLIED)', async () => {
    const agent = await createAgent(`TestAgentI-${Date.now()}`);
    const { brf, document } = await createFixtureBrf(agent.id);
    createdBrfIds.push(brf.id);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agent.id,
    });
    await service.reviewFinding(finding.id, { action: 'approve' });

    const first = await service.applyFinding(finding.id, {
      field: 'managingAgentId',
    });
    expect(first.status).toBe('APPLIED');
    expect(first.previousValue).toBe(agent.name);
    expect(first.newValue).toBe(agent.name);

    const second = await service.applyFinding(finding.id, {
      field: 'managingAgentId',
    });
    expect(second.status).toBe('ALREADY_APPLIED');

    const applyRows = await prisma.extractedFindingApply.findMany({
      where: { findingId: finding.id, targetField: 'managingAgentId' },
    });
    expect(applyRows).toHaveLength(1);
  });

  it('J. två OLIKA godkända förvaltare för samma Brf → MULTIPLE_MANAGING_AGENTS blockerar (ingen automatisk vinnare)', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const agentA = await createAgent(`TestAgentJ-A-${Date.now()}`);
    const agentB = await createAgent(`TestAgentJ-B-${Date.now()}`);
    const findingA = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agentA.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agentA.id,
    });
    const findingB = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 2,
      normalizedName: agentB.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: agentB.id,
    });
    await service.reviewFinding(findingA.id, { action: 'approve' });
    await service.reviewFinding(findingB.id, { action: 'approve' });

    await expect(
      service.applyFinding(findingA.id, { field: 'managingAgentId' }),
    ).rejects.toThrow(ConflictException);

    const reloadedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(reloadedBrf.managingAgentId).toBeNull();
  });

  it('K. ekonomisk/teknisk semantik: en TEKNISK förvaltare är INTE apply-eligible, men blockerar heller INTE en samtidig EKONOMISK förvaltares apply', async () => {
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const economicAgent = await createAgent(
      `TestAgentK-economic-${Date.now()}`,
    );
    const technicalAgent = await createAgent(
      `TestAgentK-technical-${Date.now()}`,
    );
    const economicFinding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: economicAgent.name,
      managementType: 'ECONOMIC',
      identifiedManagingAgentId: economicAgent.id,
    });
    const technicalFinding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 2,
      normalizedName: technicalAgent.name,
      managementType: 'TECHNICAL',
      identifiedManagingAgentId: technicalAgent.id,
    });
    await service.reviewFinding(economicFinding.id, { action: 'approve' });
    await service.reviewFinding(technicalFinding.id, { action: 'approve' });

    // Den tekniska förvaltaren kan aldrig appliceras till managingAgentId.
    await expect(
      service.applyFinding(technicalFinding.id, { field: 'managingAgentId' }),
    ).rejects.toThrow(BadRequestException);

    // Den EKONOMISKA förvaltaren blockeras INTE av den tekniska sibling-findingen -
    // TECHNICAL räknas aldrig som en konkurrerande MULTIPLE_MANAGING_AGENTS-kandidat.
    const result = await service.applyFinding(economicFinding.id, {
      field: 'managingAgentId',
    });
    expect(result.status).toBe('APPLIED');
    expect(result.newValue).toBe(economicAgent.name);
  });

  it('L. provenance/audit: BrfFieldEvidence (fieldName=MANAGING_AGENT) + ExtractedFindingApply skapas korrekt, appliedAt/appliedTargetField sätts', async () => {
    const agent = await createAgent(`TestAgentL-${Date.now()}`);
    const { brf, document } = await createFixtureBrf();
    createdBrfIds.push(brf.id);
    const finding = await createManagementFinding({
      brfId: brf.id,
      documentId: document.id,
      pageNumber: 1,
      normalizedName: agent.name,
      managementType: 'BOTH',
      identifiedManagingAgentId: agent.id,
    });
    await service.reviewFinding(finding.id, { action: 'approve' });
    const findingBefore = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });

    await service.applyFinding(finding.id, { field: 'managingAgentId' });

    const applyRow = await prisma.extractedFindingApply.findUniqueOrThrow({
      where: {
        findingId_targetField: {
          findingId: finding.id,
          targetField: 'managingAgentId',
        },
      },
    });
    expect(applyRow.targetModel).toBe('Brf');
    expect(applyRow.brfId).toBe(brf.id);
    expect(applyRow.previousValue).toBeNull();
    expect(applyRow.newValue).toBe(agent.name);

    const evidence = await prisma.brfFieldEvidence.findUniqueOrThrow({
      where: { id: applyRow.brfFieldEvidenceId },
    });
    expect(evidence.fieldName).toBe('MANAGING_AGENT');
    expect(evidence.valueText).toBe(agent.name);
    expect(evidence.dataQuality).toBe('INFERRED');
    expect(evidence.sourceReferenceId).toBe(findingBefore.sourceReferenceId);

    const reloadedFinding = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: finding.id },
    });
    expect(reloadedFinding.appliedAt).not.toBeNull();
    expect(reloadedFinding.appliedTargetField).toBe('managingAgentId');
  });

  it('okänt finding-id ger 404', async () => {
    await expect(
      service.applyFinding('does-not-exist-id', { field: 'managingAgentId' }),
    ).rejects.toThrow(NotFoundException);
  });
});
