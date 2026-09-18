import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AnnualReportExtractionService } from './annual-report-extraction.service';
import { AnnualReportFindingsService } from './annual-report-findings.service';
import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * BRF-042 DEL 3: regressionstester som bevisar att FRAMTIDA extraktion
 * (inte bara masterdata-backfillen i DEL 4, som bara rättar REDAN
 * PERSISTERADE fynd) korrekt kopplar `identifiedManagingAgentId` för
 * samtliga fem kanoniska förvaltarnamn - de tre som redan hade en
 * `ManagingAgent`-rad innan denna sprint (HSB/Riksbyggen/SBC) och de två
 * nya (Nabo/Bredablick Förvaltning i Sverige AB, DEL 1). Kör den RIKTIGA
 * `AnnualReportExtractionService.analyzeAndPersist()` mot en egen
 * dokumentfixtur med verklig, tidigare verifierad mönstertext (BRF-041A/B)
 * - inte en handkonstruerad `ExtractedFinding`-rad - för att faktiskt
 * bevisa hela extraktions→matchningskedjan, inte bara matchningsdelen i
 * isolering.
 */
describe('BRF-042 DEL 3: framtida extraktion kanner igen samtliga fem kanoniska forvaltarnamn', () => {
  let prisma: PrismaService;
  let service: AnnualReportExtractionService;
  let findingsService: AnnualReportFindingsService;
  const createdBrfIds: string[] = [];

  async function createFixtureBrf() {
    const brf = await prisma.brf.create({
      data: {
        name: `BRF-042 Testfixtur ${Date.now()}-${Math.random().toString(36).slice(2)}`,
        organisationNumber: `BRF042-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      },
    });
    createdBrfIds.push(brf.id);
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning',
        fiscalYear: 2024,
        originalFileName: 'test.pdf',
        storagePath: `test/brf042-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-brf042-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    return { brf, document };
  }

  async function runExtractionAndGetFinding(rawText: string) {
    const { document } = await createFixtureBrf();
    await prisma.documentText.create({
      data: {
        documentId: document.id,
        pageNumber: 1,
        rawText,
        extractionMethod: 'PDF_TEXT_LAYER',
      },
    });
    await service.analyzeAndPersist(document.id);
    const findings = await prisma.extractedFinding.findMany({
      where: {
        findingType: 'MANAGEMENT_COMPANY_MENTION',
        documentText: { documentId: document.id },
      },
      include: { identifiedManagingAgent: { select: { name: true } } },
    });
    return findings;
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AnnualReportExtractionService(prisma);
    findingsService = new AnnualReportFindingsService(prisma);
  }, 30000);

  afterAll(async () => {
    for (const brfId of createdBrfIds) {
      // Samma ordning som BRF-040/041B:s apply-integrationstester -
      // extracted_finding_apply.brf_field_evidence_id har ON DELETE
      // RESTRICT, måste städas explicit FÖRE brf.delete().
      await prisma.extractedFindingApply.deleteMany({ where: { brfId } });
      await prisma.brfFieldEvidence.deleteMany({ where: { brfId } });
      await prisma.brf.delete({ where: { id: brfId } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  }, 30000);

  it('HSB: "Teknisk förvaltare byttes till HSB den 1 januari 2024." matchar den befintliga HSB-raden', async () => {
    const findings = await runExtractionAndGetFinding(
      'Förändringar i avtal Teknisk förvaltare byttes till HSB den 1 januari 2024. Medlemsinformation.',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].managementCompanyName).toBe('HSB');
    expect(findings[0].identifiedManagingAgentId).not.toBeNull();
    expect(findings[0].identifiedManagingAgent?.name).toBe('HSB');
  });

  it('Riksbyggen: "X har biträtt styrelsen..." matchar den befintliga Riksbyggen-raden', async () => {
    const findings = await runExtractionAndGetFinding(
      'Taxeringsvärde 100 000 000 kr Riksbyggen har biträtt styrelsen med föreningens förvaltning enligt tecknat avtal. Teknisk status.',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].managementCompanyName).toBe('Riksbyggen');
    expect(findings[0].identifiedManagingAgentId).not.toBeNull();
    expect(findings[0].identifiedManagingAgent?.name).toBe('Riksbyggen');
  });

  it('SBC: "Ekonomisk förvaltning SBC" (TABLE_ROW_INLINE, utan radbrytning) matchar den befintliga SBC-raden', async () => {
    const findings = await runExtractionAndGetFinding(
      'Avtal med leverantörer Ekonomisk förvaltning SBC Parkeringstjänst Aimo Park Väsentliga händelser.',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].managementCompanyName).toBe('SBC');
    expect(findings[0].identifiedManagingAgentId).not.toBeNull();
    expect(findings[0].identifiedManagingAgent?.name).toBe('SBC');
  });

  it('Nabo: "Avtalet med Nabo avseende teknisk förvaltning" matchar den NYA Nabo-raden (BRF-042 DEL 1)', async () => {
    const findings = await runExtractionAndGetFinding(
      'Avtalet med Nabo avseende teknisk förvaltning omförhandlades och en ny teknisk förvaltare tillsattes.',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].managementCompanyName).toBe('Nabo');
    expect(findings[0].identifiedManagingAgentId).not.toBeNull();
    expect(findings[0].identifiedManagingAgent?.name).toBe('Nabo');
  });

  it('Bredablick: "X har biträtt styrelsen..." matchar den NYA Bredablick-raden (BRF-042 DEL 1)', async () => {
    const findings = await runExtractionAndGetFinding(
      'Taxeringsvärde 50 000 000 kr Bredablick Förvaltning i Sverige AB har biträtt styrelsen med föreningens ekonomiska förvaltning enligt tecknat avtal. Teknisk status.',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].managementCompanyName).toBe(
      'Bredablick Förvaltning i Sverige AB',
    );
    expect(findings[0].identifiedManagingAgentId).not.toBeNull();
    expect(findings[0].identifiedManagingAgent?.name).toBe(
      'Bredablick Förvaltning i Sverige AB',
    );
  });

  it('ett OKÄNT bolag (ingen ManagingAgent-rad) extraheras fortfarande, men identifiedManagingAgentId förblir null - ingen ny rad skapas automatiskt', async () => {
    const findings = await runExtractionAndGetFinding(
      'Avtalet med Ett Helt Okänt Förvaltningsbolag AB avseende ekonomisk förvaltning omförhandlades under året.',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].identifiedManagingAgentId).toBeNull();
  });

  describe('DEL 4-8: Nabo/Bredablick apply-eligibility mot de RIKTIGA masterdatarradorna (inte syntetiska agenter)', () => {
    it('DEL 4/6: ett nyextraherat, GODKÄNT Nabo-fynd (ECONOMIC) blir apply-eligible och skriver korrekt till Brf.managingAgentId', async () => {
      const findings = await runExtractionAndGetFinding(
        'Avtal med leverantörer Ekonomisk förvaltning Nabo Fastighetsskötsel Städbolaget.',
      );
      expect(findings).toHaveLength(1);
      const finding = findings[0];
      expect(finding.managementCompanyName).toBe('Nabo');

      await findingsService.reviewFinding(finding.id, { action: 'approve' });
      const result = await findingsService.applyFinding(finding.id, {
        field: 'managingAgentId',
      });
      expect(result.status).toBe('APPLIED');
      expect(result.newValue).toBe('Nabo');

      const brf = await prisma.brf.findUniqueOrThrow({
        where: { id: finding.brfId },
      });
      expect(brf.managingAgentId).toBe(finding.identifiedManagingAgentId);
    });

    it('DEL 6: ett nyextraherat, GODKÄNT Bredablick-fynd med TEKNISK typ förblir ALDRIG apply-eligible (regeln kvarstår oförändrad efter masterdata-tillägget)', async () => {
      const findings = await runExtractionAndGetFinding(
        'Teknisk förvaltare byttes till Bredablick Förvaltning i Sverige AB den 1 januari 2024. Medlemsinformation.',
      );
      expect(findings).toHaveLength(1);
      const finding = findings[0];
      expect(finding.managementCompanyName).toBe(
        'Bredablick Förvaltning i Sverige AB',
      );
      expect(finding.identifiedManagingAgentId).not.toBeNull();

      await findingsService.reviewFinding(finding.id, { action: 'approve' });
      await expect(
        findingsService.applyFinding(finding.id, { field: 'managingAgentId' }),
      ).rejects.toThrow(BadRequestException);

      const brf = await prisma.brf.findUniqueOrThrow({
        where: { id: finding.brfId },
      });
      expect(brf.managingAgentId).toBeNull();
    });

    it('DEL 5/7: ett godkänt, apply-eligible Nabo-fynd appliceras ALDRIG automatiskt - kräver ett explicit apply-anrop', async () => {
      const findings = await runExtractionAndGetFinding(
        'Avtalet med Nabo avseende ekonomisk förvaltning omförhandlades under året.',
      );
      const finding = findings[0];
      await findingsService.reviewFinding(finding.id, { action: 'approve' });

      // Ingen apply har anropats ännu - Brf.managingAgentId ska fortfarande vara null.
      const brfBeforeApply = await prisma.brf.findUniqueOrThrow({
        where: { id: finding.brfId },
      });
      expect(brfBeforeApply.managingAgentId).toBeNull();
    });

    it('DEL 8: en ANNAN förvaltare redan satt på Brf blockerar en Nabo-apply - ingen confirmOverwrite erbjuds/krävs för att blockera', async () => {
      const { brf: fixtureBrf, document } = await createFixtureBrf();
      const sbc = await prisma.managingAgent.findUniqueOrThrow({
        where: { name: 'SBC' },
      });
      await prisma.brf.update({
        where: { id: fixtureBrf.id },
        data: { managingAgentId: sbc.id },
      });
      await prisma.documentText.create({
        data: {
          documentId: document.id,
          pageNumber: 1,
          rawText:
            'Avtalet med Nabo avseende ekonomisk förvaltning omförhandlades under året.',
          extractionMethod: 'PDF_TEXT_LAYER',
        },
      });
      await service.analyzeAndPersist(document.id);
      const finding = await prisma.extractedFinding.findFirstOrThrow({
        where: {
          findingType: 'MANAGEMENT_COMPANY_MENTION',
          brfId: fixtureBrf.id,
        },
      });
      await findingsService.reviewFinding(finding.id, { action: 'approve' });

      await expect(
        findingsService.applyFinding(finding.id, { field: 'managingAgentId' }),
      ).rejects.toThrow(ConflictException);

      const reloadedBrf = await prisma.brf.findUniqueOrThrow({
        where: { id: fixtureBrf.id },
      });
      expect(reloadedBrf.managingAgentId).toBe(sbc.id);
    });
  });
});
