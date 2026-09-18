import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { WorkQueueService } from './work-queue.service';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-022A DEL 24: integrationstester mot dev-databasen. Egna, unikt
 * namngivna testfixturer (raderas i afterAll) - påverkar ALDRIG de 202
 * riktiga BRF:erna. Väderkvarnen-testet är UTTRYCKLIGEN read-only (DEL 26 -
 * ingen work item skapas mot riktig produktionsdata i denna testfil, det
 * hör till den separat rapporterade livepiloten, DEL 25).
 */

function generateValidOrgNumber(seed: number): string {
  const base = String(Math.abs(seed) % 1000000000).padStart(9, '0');
  let total = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  const checkDigit = (10 - (total % 10)) % 10;
  const digits = `${base}${checkDigit}`;
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

const VADERKVARNEN_BRF_ID = 'cmt1m622u0000q0ohmqvyh2fw';

describe('WorkQueueService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let completenessService: BrfCompletenessService;
  let service: WorkQueueService;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    completenessService = new BrfCompletenessService(prisma);
    service = new WorkQueueService(prisma, completenessService);
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      // BRF-113 (§25): Source har ingen BRF-FK och överlever cascaden - samla
      // fixturernas egna Source-id:n FÖRE raderingen och ta bort exakt dem EFTER.
      const ownedSourceIds = await collectSourceIdsOwnedByBrfs(
        prisma,
        createdBrfIds,
      );
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
      await deleteSourcesByIds(prisma, ownedSourceIds);
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(
    name: string,
    overrides: Partial<{
      hasBolagsverket: boolean;
    }> = {},
  ) {
    const brf = await prisma.brf.create({
      data: {
        name,
        organisationNumber: generateValidOrgNumber(
          Date.now() + Math.random() * 1_000_000,
        ),
      },
    });
    createdBrfIds.push(brf.id);
    if (overrides.hasBolagsverket) {
      await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: brf.id,
          organisationNumber: brf.organisationNumber!,
          fetchedAt: new Date(),
        },
      });
    }
    return brf;
  }

  async function createAnnualReportDocument(
    brfId: string,
    status: 'OCR_REQUIRED' | 'TEXT_EXTRACTED' | 'EXTRACTION_FAILED',
    // BRF-024F DEL 3/18: ett TEXT_EXTRACTED-dokument behöver ett KÄNT,
    // AKTUELLT årtal för att räknas som "klart" - default 2025
    // (CURRENT_PRIORITY_YEAR) matchar de flesta befintliga testers
    // avsikt ("detta steg är klart"). OCR_REQUIRED/EXTRACTION_FAILED
    // når aldrig aktualitetsgrenen, fiscalYear är irrelevant där.
    fiscalYear: number | null = 2025,
  ) {
    return prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning',
        originalFileName: 'test.pdf',
        storagePath: `test/${brfId}-${Date.now()}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 1000,
        fileHash: `hash-${brfId}-${Date.now()}-${Math.random()}`,
        status,
        fiscalYear,
      },
    });
  }

  async function addUnverifiedBoardMember(brfId: string, documentId: string) {
    const source = await prisma.source.create({
      data: { type: 'DOCUMENT', capturedAt: new Date(), reliability: 'HIGH' },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id },
    });
    return prisma.boardMember.create({
      data: {
        brfId,
        name: 'Test Testsson',
        role: 'LEDAMOT',
        documentId,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  // -----------------------------------------------------------------
  // Skapa/dedup/validering
  // -----------------------------------------------------------------

  it('skapar ett work item för BRF:ens rekommenderade åtgärd när ingen actionType anges', async () => {
    const brf = await createTestBrf('Brf 022A Rekommenderad', {
      hasBolagsverket: true,
    });
    const item = await service.create(brf.id, {});
    expect(item.status).toBe('PENDING');
    expect(item.actionType).toBe('FIND_WEBSITE');
    expect(item.reason.length).toBeGreaterThan(0);
  });

  it('blockerar ett duplicerat aktivt work item för samma (BRF, actionType)', async () => {
    const brf = await createTestBrf('Brf 022A Dubblett');
    await service.create(brf.id, { actionType: 'FIND_WEBSITE' });
    await expect(
      service.create(brf.id, { actionType: 'FIND_WEBSITE' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('tillåter ett nytt work item efter att det tidigare avbrutits', async () => {
    const brf = await createTestBrf('Brf 022A Avbruten Kan Skapas Igen');
    const first = await service.create(brf.id, { actionType: 'FIND_WEBSITE' });
    await service.cancel(first.id);
    const second = await service.create(brf.id, {
      actionType: 'FIND_WEBSITE',
    });
    expect(second.status).toBe('PENDING');
    expect(second.id).not.toBe(first.id);
  });

  it('blockerar RUN_OCR när inget dokument faktiskt behöver OCR', async () => {
    const brf = await createTestBrf('Brf 022A Ogiltig OCR');
    await expect(
      service.create(brf.id, { actionType: 'RUN_OCR' }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('tillåter RUN_OCR när ett dokument faktiskt kräver OCR', async () => {
    const brf = await createTestBrf('Brf 022A Giltig OCR');
    await createAnnualReportDocument(brf.id, 'OCR_REQUIRED');
    const item = await service.create(brf.id, { actionType: 'RUN_OCR' });
    expect(item.actionType).toBe('RUN_OCR');
    expect(item.isManualOverride).toBe(false); // RUN_OCR är även den rekommenderade åtgärden här
  });

  it('blockerar REVIEW_BOARD utan ett UNVERIFIED BoardMember', async () => {
    const brf = await createTestBrf('Brf 022A Ogiltig Granskning');
    await expect(
      service.create(brf.id, { actionType: 'REVIEW_BOARD' }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('tillåter REVIEW_BOARD med ett UNVERIFIED BoardMember och markerar det som manuellt override om det inte var rekommendationen', async () => {
    const brf = await createTestBrf('Brf 022A Giltig Granskning');
    const doc = await createAnnualReportDocument(brf.id, 'TEXT_EXTRACTED');
    await addUnverifiedBoardMember(brf.id, doc.id);
    // Rekommenderad åtgärd HÄR är faktiskt REVIEW_BOARD (KRAVER_GRANSKNING
    // vinner alltid), så isManualOverride ska vara false.
    const item = await service.create(brf.id, { actionType: 'REVIEW_BOARD' });
    expect(item.actionType).toBe('REVIEW_BOARD');
    expect(item.isManualOverride).toBe(false);
  });

  it('markerar isManualOverride=true när användaren väljer en ANNAN åtgärd än rekommendationen', async () => {
    const brf = await createTestBrf('Brf 022A Explicit Override');
    // Rekommendationen här är FIND_WEBSITE (allt annat SAKNAS/PÅGÅR) - men
    // TV_BREDBAND är också en giltig, om än icke-rekommenderad, kandidat.
    const item = await service.create(brf.id, {
      actionType: 'COMPLETE_BROADBAND',
    });
    expect(item.actionType).toBe('COMPLETE_BROADBAND');
    expect(item.isManualOverride).toBe(true);
  });

  it('kastar 422 om ingen rekommenderad åtgärd finns (allt redan klart)', async () => {
    const brf = await createTestBrf('Brf 022A Redan Klar', {
      hasBolagsverket: true,
    });
    await prisma.externalSourceCandidate.create({
      data: {
        brfId: brf.id,
        url: 'https://exempel-022a.invalid',
        domain: 'exempel-022a.invalid',
        kind: 'BRF_WEBSITE',
        discoveryMethod: 'MANUAL',
        status: 'APPROVED',
        identityConfidence: 'HIGH',
      },
    });
    const doc = await createAnnualReportDocument(brf.id, 'TEXT_EXTRACTED');
    const source = await prisma.source.create({
      data: { type: 'DOCUMENT', capturedAt: new Date(), reliability: 'HIGH' },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id },
    });
    await prisma.boardMember.create({
      data: {
        brfId: brf.id,
        name: 'Klar Klarsson',
        role: 'ORDFORANDE',
        documentId: doc.id,
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });
    await prisma.brfContact.create({
      data: {
        brfId: brf.id,
        email: 'kontakt@exempel-022a.invalid',
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });
    const agreement = await prisma.agreement.create({
      data: { brfId: brf.id, status: 'ACTIVE' },
    });
    // BRF-025A DEL 26: TV_BREDBAND kräver numera minst en AgreementService
    // med VERIFIED fältevidens för att räknas KLAR (inte bara ett tomt
    // Agreement-skal, se computeTvBredband()) - annars vore fixturen inte
    // längre "samtliga steg klara".
    const broadbandService = await prisma.agreementService.create({
      data: {
        agreementId: agreement.id,
        serviceType: 'BROADBAND',
        validFrom: new Date(),
      },
    });
    await prisma.agreementServiceFieldEvidence.create({
      data: {
        agreementServiceId: broadbandService.id,
        fieldName: 'SPEED_DOWN',
        valueInt: 100,
        dataQuality: 'VERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });

    await expect(service.create(brf.id, {})).rejects.toMatchObject({
      status: 422,
    });
  });

  // -----------------------------------------------------------------
  // Batch/multi-select (DEL 12/13)
  // -----------------------------------------------------------------

  it('skapar work items för flera BRF:er samtidigt och rapporterar en korrekt sammanfattning', async () => {
    const brfA = await createTestBrf('Brf 022A Batch A', {
      hasBolagsverket: true,
    });
    const brfB = await createTestBrf('Brf 022A Batch B', {
      hasBolagsverket: true,
    });
    // brfC har redan ett aktivt FIND_WEBSITE - ska räknas som dubblett.
    const brfC = await createTestBrf('Brf 022A Batch C', {
      hasBolagsverket: true,
    });
    await service.create(brfC.id, { actionType: 'FIND_WEBSITE' });

    const result = await service.createBatch([brfA.id, brfB.id, brfC.id], {});
    expect(result.summary.requested).toBe(3);
    expect(result.summary.created).toBe(2);
    expect(result.summary.skippedDuplicate).toBe(1);
    expect(result.items).toHaveLength(2);
  });

  it('batch: en explicit actionType som inte är tillämplig för EN av flera BRF:er hoppas över utan att stoppa övriga', async () => {
    const withOcr = await createTestBrf('Brf 022A Batch OCR Ja');
    await createAnnualReportDocument(withOcr.id, 'OCR_REQUIRED');
    const withoutOcr = await createTestBrf('Brf 022A Batch OCR Nej');

    const result = await service.createBatch([withOcr.id, withoutOcr.id], {
      actionType: 'RUN_OCR',
    });
    expect(result.summary.created).toBe(1);
    expect(result.summary.skippedNotApplicable).toBe(1);
    expect(result.items[0].brfId).toBe(withOcr.id);
  });

  // -----------------------------------------------------------------
  // Avbryt (DEL 16)
  // -----------------------------------------------------------------

  it('avbryter ett PENDING work item', async () => {
    const brf = await createTestBrf('Brf 022A Avbryt');
    const item = await service.create(brf.id, {});
    const cancelled = await service.cancel(item.id);
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.finishedAt).not.toBeNull();
  });

  it('kan INTE avbryta ett redan avbrutet work item igen', async () => {
    const brf = await createTestBrf('Brf 022A Dubbelavbryt');
    const item = await service.create(brf.id, {});
    await service.cancel(item.id);
    await expect(service.cancel(item.id)).rejects.toMatchObject({
      status: 409,
    });
  });

  // -----------------------------------------------------------------
  // Lista/filter (DEL 10/11)
  // -----------------------------------------------------------------

  it('listan kan filtreras på status och actionType', async () => {
    const brf = await createTestBrf('Brf 022A Filter');
    await service.create(brf.id, { actionType: 'FIND_WEBSITE' });

    const byStatus = await service.list({ status: 'PENDING', brfId: brf.id });
    expect(byStatus.items.some((i) => i.brfId === brf.id)).toBe(true);

    const byActionType = await service.list({
      actionType: 'FIND_ANNUAL_REPORT',
      brfId: brf.id,
    });
    expect(byActionType.items.some((i) => i.brfId === brf.id)).toBe(false);
  });

  it('DEL 22: isStale=true för ett PENDING item vars åtgärd inte längre är nödvändig', async () => {
    const brf = await createTestBrf('Brf 022A Stale');
    const doc = await createAnnualReportDocument(brf.id, 'TEXT_EXTRACTED');
    const boardMember = await addUnverifiedBoardMember(brf.id, doc.id);
    const item = await service.create(brf.id, { actionType: 'REVIEW_BOARD' });

    // Någon granskar styrelsemedlemmen UTANFÖR arbetskön (manuell granskning).
    await prisma.boardMember.update({
      where: { id: boardMember.id },
      data: { verificationStatus: 'VERIFIED' },
    });

    const list = await service.list({ brfId: brf.id, status: 'PENDING' });
    const found = list.items.find((i) => i.id === item.id);
    expect(found?.isStale).toBe(true);
  });

  // -----------------------------------------------------------------
  // Ingen exekvering (DEL 7)
  // -----------------------------------------------------------------

  it('ett skapat work item exekverar ALDRIG något - förblir PENDING utan startedAt/finishedAt', async () => {
    const brf = await createTestBrf('Brf 022A Ingen Exekvering');
    const item = await service.create(brf.id, {});
    expect(item.status).toBe('PENDING');
    expect(item.startedAt).toBeNull();
    expect(item.finishedAt).toBeNull();
    expect(item.errorMessage).toBeNull();

    // Ingen ExternalSourceCandidate/DiscoveryRun ska ha skapats av att lägga
    // BRF:en i kön - kön är rent deklarativ i denna sprint.
    const candidates = await prisma.externalSourceCandidate.findMany({
      where: { brfId: brf.id },
    });
    expect(candidates).toHaveLength(0);
  });

  // -----------------------------------------------------------------
  // Väderkvarnen - read-only (DEL 24/26, ingen skrivning mot riktig data)
  // -----------------------------------------------------------------

  it('Väderkvarnen (riktig produktionsdata) får en rimlig, icke-NONE rekommendation - READ-ONLY', async () => {
    const inputs = await completenessService.computeInputsForBrfIds([
      VADERKVARNEN_BRF_ID,
    ]);
    const input = inputs.get(VADERKVARNEN_BRF_ID);
    expect(input).toBeDefined();
    if (!input) return;

    const completeness =
      await completenessService.computeForBrfId(VADERKVARNEN_BRF_ID);
    expect(completeness).not.toBeNull();
    // Väderkvarnen har två kända UNVERIFIED styrelsefynd (BRF-021B3) - men
    // de är dokumentrader från årsredovisning 2020, dvs äldre än
    // reservåret i den centrala årspolicyn. BRF-113B (datacompletion sync):
    // sådana rader är ENDAST_HISTORISK och ska INTE ge "Granska styrelse"
    // (en granskning av 2020 års suppleanter ger ingen aktuell styrelse) -
    // rekommendationen går vidare till nästa åtgärdbara steg.
    const styrelse = completeness?.steps.find((s) => s.step === 'STYRELSE');
    expect(styrelse?.status).toBe('ENDAST_HISTORISK');
    expect(completeness?.recommendedAction.actionType).not.toBe('REVIEW_BOARD');
    expect(completeness?.recommendedAction.actionType).not.toBe('NONE');

    // Bekräftar att inga rader skapades/ändrades av detta test.
    const boardMemberCount = await prisma.boardMember.count({
      where: { brfId: VADERKVARNEN_BRF_ID },
    });
    expect(boardMemberCount).toBe(2);
  });
});
