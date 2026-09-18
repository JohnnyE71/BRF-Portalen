import 'dotenv/config';

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { PrismaService } from '../../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../../storage/local-filesystem-storage.provider';
import { BrfResetPlanService } from './brf-reset-plan.service';
import { BrfResetService } from './brf-reset.service';

/**
 * BRF-104 - integrationstester mot dev-databasen.
 *
 * FIXTURE-ISOLATION (sprintuppdraget punkt 21, CLAUDE.md/BRF-092):
 * varje test skapar sin EGEN BRF via `withScopedBrf()` och städar exakt de
 * id:n testet självt skapat. Ingen delad fil-nivå-fixtur används - dessa
 * tester är destruktiva, och en delad fixtur skulle ändra förutsättningarna
 * för varje annat test i sviten.
 *
 * Städningen filtrerar bort undefined före varje `deleteMany({ in: [...] })`
 * (CLAUDE.md/BRF-068) och avgränsar Source-städningen på både ID-lista och
 * typ (CLAUDE.md/BRF-091) - aldrig på ett "ser föräldralös ut"-villkor.
 */

const prisma = new PrismaService();

/** Unik markör så att inget testobjekt kan förväxlas med riktig data. */
const RUN_MARKER = `BRF104-${randomUUID()}`;

let tempStorageDir: string;
let storage: LocalFilesystemStorageProvider;
let planService: BrfResetPlanService;
let resetService: BrfResetService;

/** Alla id:n som skapats, för exakt städning. */
interface CreatedIds {
  brfIds: string[];
  sourceIds: string[];
  supplierIds: string[];
  managingAgentIds: string[];
  candidateIds: string[];
}
const created: CreatedIds = {
  brfIds: [],
  sourceIds: [],
  supplierIds: [],
  managingAgentIds: [],
  candidateIds: [],
};

function uniqueOrgNumber(): string {
  // 10 siffror, alltid unikt inom körningen, aldrig ett riktigt org.nr.
  const n = Math.floor(Math.random() * 9_000_000) + 1_000_000;
  return `7699${String(n).padStart(6, '0')}`;
}

beforeAll(async () => {
  await prisma.$connect();
  tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'brf104-'));
  storage = new LocalFilesystemStorageProvider(tempStorageDir);
  planService = new BrfResetPlanService(prisma);
  resetService = new BrfResetService(prisma, planService, storage);
});

afterAll(async () => {
  const brfIds = created.brfIds.filter((id): id is string => !!id);
  const sourceIds = created.sourceIds.filter((id): id is string => !!id);
  const supplierIds = created.supplierIds.filter((id): id is string => !!id);
  const agentIds = created.managingAgentIds.filter((id): id is string => !!id);
  const candidateIds = created.candidateIds.filter((id): id is string => !!id);

  if (candidateIds.length) {
    await prisma.brfCandidate.deleteMany({
      where: { id: { in: candidateIds } },
    });
  }
  for (const brfId of brfIds) {
    // Återanvänder produktionsvägen för städningen: den är transaktionell
    // och exakt brfId-scopad, vilket är precis vad en testcleanup behöver.
    await prisma.brf.deleteMany({ where: { id: brfId } });
  }
  if (sourceIds.length) {
    await prisma.sourceReference.deleteMany({
      where: { sourceId: { in: sourceIds } },
    });
    await prisma.source.deleteMany({
      where: { id: { in: sourceIds }, type: 'DOCUMENT' },
    });
  }
  if (supplierIds.length) {
    await prisma.supplier.deleteMany({ where: { id: { in: supplierIds } } });
  }
  if (agentIds.length) {
    await prisma.managingAgent.deleteMany({ where: { id: { in: agentIds } } });
  }

  await fs.rm(tempStorageDir, { recursive: true, force: true });
  await prisma.$disconnect();
});

interface ScopedBrf {
  brfId: string;
  organisationNumber: string;
  sourceId: string;
  sourceReferenceId: string;
  documentId: string;
  storagePath: string;
  supplierId: string;
  managingAgentId: string;
  candidateId: string;
}

/**
 * Skapar en komplett, isolerad testförening med minst en rad i varje
 * modell reset-planen kan röra, plus delad data (Supplier, ManagingAgent)
 * och en länkad BrfCandidate.
 */
async function createScopedBrf(label: string): Promise<ScopedBrf> {
  const organisationNumber = uniqueOrgNumber();

  const supplier = await prisma.supplier.create({
    data: { name: `${RUN_MARKER}-supplier-${label}` },
  });
  created.supplierIds.push(supplier.id);

  const managingAgent = await prisma.managingAgent.create({
    data: { name: `${RUN_MARKER}-agent-${label}` },
  });
  created.managingAgentIds.push(managingAgent.id);

  const source = await prisma.source.create({
    data: { type: 'DOCUMENT', description: `${RUN_MARKER} källa ${label}` },
  });
  created.sourceIds.push(source.id);

  const sourceReference = await prisma.sourceReference.create({
    data: { sourceId: source.id, excerpt: `${RUN_MARKER} utdrag ${label}` },
  });

  const brf = await prisma.brf.create({
    data: {
      organisationNumber,
      name: `${RUN_MARKER} ${label}`,
      municipality: 'Testköping',
      county: 'Testlän',
      website: 'https://exempel.invalid',
      apartmentCount: 42,
      correspondenceStreet: 'Testgatan 1',
      correspondencePostalCode: '12345',
      correspondencePostalCity: 'TESTKÖPING',
      organisationForm: 'Bostadsrättsförening',
      status: 'Aktiv',
      businessDescription: 'Testbeskrivning',
      buildYear: 1965,
      email: 'test@exempel.invalid',
      managingAgentId: managingAgent.id,
      sourceReferenceId: sourceReference.id,
    },
  });
  created.brfIds.push(brf.id);

  // Dokument + fysisk fil via den riktiga storage-providern.
  const documentId = randomUUID().replace(/-/g, '');
  const storagePath = await storage.save({
    brfId: brf.id,
    documentId,
    fileName: 'original.pdf',
    data: Buffer.from(`${RUN_MARKER} pdf ${label}`),
  });
  const document = await prisma.document.create({
    data: {
      id: documentId,
      brfId: brf.id,
      documentType: 'ANNUAL_REPORT',
      title: `${RUN_MARKER} årsredovisning`,
      originalFileName: 'ar.pdf',
      storagePath,
      fileHash: randomUUID(),
      fileSizeBytes: 100,
      mimeType: 'application/pdf',
      status: 'TEXT_EXTRACTED',
      sourceId: source.id,
    },
  });

  const documentText = await prisma.documentText.create({
    data: {
      documentId: document.id,
      pageNumber: 1,
      rawText: `${RUN_MARKER} sidtext`,
      extractionMethod: 'PDF_TEXT_LAYER',
    },
  });

  await prisma.extractedFinding.create({
    data: {
      documentTextId: documentText.id,
      brfId: brf.id,
      findingType: 'SUPPLIER_MENTION',
      verificationStatus: 'UNVERIFIED',
      sourceReferenceId: sourceReference.id,
      identifiedSupplierId: supplier.id,
    },
  });

  await prisma.brfFieldEvidence.create({
    data: {
      brfId: brf.id,
      fieldName: 'NAME',
      dataQuality: 'VERIFIED',
      sourceReferenceId: sourceReference.id,
      valueText: `${RUN_MARKER} ${label}`,
    },
  });

  await prisma.boardMember.create({
    data: {
      brfId: brf.id,
      name: `${RUN_MARKER} Ordförande`,
      role: 'ORDFORANDE',
      firstObservedAt: new Date(),
      lastObservedAt: new Date(),
      dataQuality: 'INFERRED',
      verificationStatus: 'UNVERIFIED',
      sourceReferenceId: sourceReference.id,
    },
  });

  await prisma.brfContact.create({
    data: {
      brfId: brf.id,
      category: 'BRF_GENERAL',
      firstObservedAt: new Date(),
      lastObservedAt: new Date(),
      dataQuality: 'INFERRED',
      verificationStatus: 'UNVERIFIED',
      sourceReferenceId: sourceReference.id,
      managingAgentId: managingAgent.id,
    },
  });

  const agreement = await prisma.agreement.create({
    data: { brfId: brf.id, status: 'ACTIVE', name: `${RUN_MARKER} avtal` },
  });
  await prisma.agreementService.create({
    data: {
      agreementId: agreement.id,
      serviceType: 'BROADBAND',
      validFrom: new Date(),
      supplierId: supplier.id,
    },
  });

  const externalCandidate = await prisma.externalSourceCandidate.create({
    data: {
      brfId: brf.id,
      url: `https://exempel.invalid/${label}`,
      domain: 'exempel.invalid',
      kind: 'BRF_WEBSITE',
      discoveryMethod: 'BRF_WEBSITE',
      status: 'PENDING',
      identityConfidence: 'MEDIUM',
    },
  });
  await prisma.externalSourceCandidateEvidence.create({
    data: {
      candidateId: externalCandidate.id,
      type: 'ORGANISATION_NUMBER_ON_PAGE',
    },
  });

  await prisma.documentCandidate.create({
    data: {
      brfId: brf.id,
      url: `https://exempel.invalid/${label}/ar.pdf`,
      sourceDomain: 'exempel.invalid',
      suggestedDocumentType: 'ANNUAL_REPORT',
      discoveryMethod: 'BRF_WEBSITE',
      status: 'PENDING',
      identityConfidence: 'MEDIUM',
    },
  });

  await prisma.discoveryRun.create({
    data: {
      brfId: brf.id,
      startedAt: new Date(),
      status: 'COMPLETED',
      candidatesFound: 1,
    },
  });

  await prisma.brfDeepCheckRun.create({
    data: { brfId: brf.id, status: 'COMPLETED' },
  });

  // Länkad kandidat - får ALDRIG raderas av RESET_DATA.
  const candidate = await prisma.brfCandidate.create({
    data: {
      name: `${RUN_MARKER} kandidat ${label}`,
      identityConfidence: 'HIGH',
      candidateStatus: 'APPROVED',
      discoveredAt: new Date(),
      lastObservedAt: new Date(),
      nameConflict: false,
      linkedBrfId: brf.id,
    },
  });
  created.candidateIds.push(candidate.id);

  return {
    brfId: brf.id,
    organisationNumber,
    sourceId: source.id,
    sourceReferenceId: sourceReference.id,
    documentId: document.id,
    storagePath,
    supplierId: supplier.id,
    managingAgentId: managingAgent.id,
    candidateId: candidate.id,
  };
}

/** Radräkning över de tabeller ett test behöver jämföra. */
async function snapshotCounts(): Promise<Record<string, number>> {
  const [
    brf,
    document,
    documentText,
    extractedFinding,
    sourceReference,
    source,
    supplier,
    managingAgent,
    brfCandidate,
    boardMember,
  ] = await Promise.all([
    prisma.brf.count(),
    prisma.document.count(),
    prisma.documentText.count(),
    prisma.extractedFinding.count(),
    prisma.sourceReference.count(),
    prisma.source.count(),
    prisma.supplier.count(),
    prisma.managingAgent.count(),
    prisma.brfCandidate.count(),
    prisma.boardMember.count(),
  ]);
  return {
    brf,
    document,
    documentText,
    extractedFinding,
    sourceReference,
    source,
    supplier,
    managingAgent,
    brfCandidate,
    boardMember,
  };
}

describe('BRF-104: Single-BRF Reset (integration mot dev-databasen)', () => {
  describe('A + W: preview är fullständigt read-only', () => {
    it('två previews i rad ändrar inte en enda rad i någon tabell', async () => {
      const scoped = await createScopedBrf('preview-readonly');

      const before = await snapshotCounts();
      await planService.buildPlan(scoped.brfId, 'RESET_DATA');
      await planService.buildPlan(scoped.brfId, 'DELETE_BRF');
      const after = await snapshotCounts();

      expect(after).toEqual(before);
    });

    it('preview gör inga externa anrop (tjänsten har inget nätverksberoende)', () => {
      // Strukturellt bevis, samma princip som BRF-103A: kan koden inte nå
      // nätverket kan den heller inte råka göra ett anrop.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fsSync = require('node:fs') as typeof import('node:fs');
      const code = fsSync.readFileSync(
        path.join(__dirname, 'brf-reset-plan.service.ts'),
        'utf8',
      );
      expect(code).not.toMatch(/fetch\(|axios|node:https|node:http\b/);
    });
  });

  describe('B + U: preview beskriver dependency-grafen korrekt', () => {
    it('counts matchar faktiska rader och innehåller fält som behålls/nollas', async () => {
      const scoped = await createScopedBrf('preview-counts');
      const plan = await planService.buildPlan(scoped.brfId, 'RESET_DATA');

      expect(plan).not.toBeNull();
      const byModel = Object.fromEntries(
        plan!.modelCounts.map((c) => [c.model, c.count]),
      );

      expect(byModel.document).toBe(1);
      expect(byModel.documentText).toBe(1);
      expect(byModel.extractedFinding).toBe(1);
      expect(byModel.boardMember).toBe(1);
      expect(byModel.brfContact).toBe(1);
      expect(byModel.brfFieldEvidence).toBe(1);
      expect(byModel.agreement).toBe(1);
      expect(byModel.agreementService).toBe(1);
      expect(byModel.externalSourceCandidate).toBe(1);
      expect(byModel.documentCandidate).toBe(1);
      expect(byModel.discoveryRun).toBe(1);
      expect(byModel.brfDeepCheckRun).toBe(1);

      // Fält som behålls respektive nollas ska redovisas explicit.
      const retained = plan!.fieldsRetained.map((f) => f.field);
      const reset = plan!.fieldsReset.map((f) => f.field);
      expect(retained).toContain('organisationNumber');
      expect(retained).toContain('municipality');
      expect(reset).toContain('website');
      expect(reset).toContain('apartmentCount');
      expect(reset).not.toContain('organisationNumber');

      // Delad/länkad data redovisas som skyddad.
      const protectedModelNames = plan!.protectedRows.map((r) => r.model);
      expect(protectedModelNames).toContain('supplier');
      expect(protectedModelNames).toContain('managingAgent');
      expect(protectedModelNames).toContain('brfCandidate');

      expect(plan!.totalAffectedRows).toBeGreaterThan(10);
    });

    it('preview pekar ut den fysiska filen som inom BRF:ens scope', async () => {
      const scoped = await createScopedBrf('preview-files');
      const plan = await planService.buildPlan(scoped.brfId, 'RESET_DATA');

      expect(plan!.physicalFiles).toHaveLength(1);
      expect(plan!.physicalFiles[0].storagePath).toBe(scoped.storagePath);
      expect(plan!.physicalFiles[0].withinBrfScope).toBe(true);
      expect(plan!.physicalFiles[0].storagePath).toContain(
        `brfs/${scoped.brfId}/documents/`,
      );
    });
  });

  describe('C + S: confirmation krävs av backend även om frontend kringgås', () => {
    it('fel org.nr ger CONFIRMATION_MISMATCH och NOLL skrivningar', async () => {
      const scoped = await createScopedBrf('wrong-confirmation');
      const before = await snapshotCounts();

      const result = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        '0000000000',
      );

      expect(result.outcome).toBe('CONFIRMATION_MISMATCH');
      expect(result.totalDeletedRows).toBe(0);
      expect(await snapshotCounts()).toEqual(before);
    });

    it('saknad confirmation ger CONFIRMATION_MISMATCH och NOLL skrivningar', async () => {
      const scoped = await createScopedBrf('missing-confirmation');
      const before = await snapshotCounts();

      const result = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        undefined,
      );

      expect(result.outcome).toBe('CONFIRMATION_MISMATCH');
      expect(await snapshotCounts()).toEqual(before);
    });

    it('DELETE_BRF avvisar enbart org.nr - kräver RADERA-frasen', async () => {
      const scoped = await createScopedBrf('delete-weak-confirmation');
      const before = await snapshotCounts();

      const result = await resetService.execute(
        scoped.brfId,
        'DELETE_BRF',
        scoped.organisationNumber,
      );

      expect(result.outcome).toBe('CONFIRMATION_MISMATCH');
      expect(await snapshotCounts()).toEqual(before);
    });
  });

  describe('D + E + J + K: RESET_DATA', () => {
    it('behåller CORE_IDENTITY, nollar enrichment, rensar beroenden och filen', async () => {
      const scoped = await createScopedBrf('reset-happy');
      const fileExistedBefore = await storage.exists(scoped.storagePath);
      expect(fileExistedBefore).toBe(true);

      const result = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        scoped.organisationNumber,
      );

      expect(result.outcome).toBe('COMPLETED');
      expect(result.totalDeletedRows).toBeGreaterThan(0);
      expect(result.physicalFilesDeleted).toBe(1);

      // D: CORE_IDENTITY intakt.
      const after = await prisma.brf.findUnique({
        where: { id: scoped.brfId },
      });
      expect(after).not.toBeNull();
      expect(after!.organisationNumber).toBe(scoped.organisationNumber);
      expect(after!.name).toContain(RUN_MARKER);
      expect(after!.municipality).toBe('Testköping');
      expect(after!.county).toBe('Testlän');

      // E: enrichment/derived nollat.
      expect(after!.website).toBeNull();
      expect(after!.apartmentCount).toBeNull();
      expect(after!.correspondenceStreet).toBeNull();
      expect(after!.organisationForm).toBeNull();
      expect(after!.managingAgentId).toBeNull();
      expect(after!.sourceReferenceId).toBeNull();

      // Icke-återupptäckbara Excel-fält behålls.
      expect(after!.buildYear).toBe(1965);
      expect(after!.email).toBe('test@exempel.invalid');

      // J: dokumentberoenden borta.
      expect(
        await prisma.document.count({ where: { brfId: scoped.brfId } }),
      ).toBe(0);
      expect(
        await prisma.documentText.count({
          where: { documentId: scoped.documentId },
        }),
      ).toBe(0);
      expect(
        await prisma.extractedFinding.count({ where: { brfId: scoped.brfId } }),
      ).toBe(0);
      expect(
        await prisma.boardMember.count({ where: { brfId: scoped.brfId } }),
      ).toBe(0);
      expect(
        await prisma.agreement.count({ where: { brfId: scoped.brfId } }),
      ).toBe(0);

      // K: filen borta.
      expect(await storage.exists(scoped.storagePath)).toBe(false);
    });
  });

  describe('F + G + H + I + R: ingenting utanför den valda BRF:en påverkas', () => {
    it('en annan BRF, delad Supplier/ManagingAgent och länkad kandidat överlever', async () => {
      const target = await createScopedBrf('isolation-target');
      const other = await createScopedBrf('isolation-other');

      // H/I: en delad SourceReference som BÅDA BRF:erna refererar.
      const sharedSource = await prisma.source.create({
        data: { type: 'DOCUMENT', description: `${RUN_MARKER} delad källa` },
      });
      created.sourceIds.push(sharedSource.id);
      const sharedRef = await prisma.sourceReference.create({
        data: { sourceId: sharedSource.id, excerpt: `${RUN_MARKER} delad` },
      });
      await prisma.brfFieldEvidence.create({
        data: {
          brfId: target.brfId,
          fieldName: 'MUNICIPALITY',
          dataQuality: 'INFERRED',
          sourceReferenceId: sharedRef.id,
        },
      });
      await prisma.brfFieldEvidence.create({
        data: {
          brfId: other.brfId,
          fieldName: 'MUNICIPALITY',
          dataQuality: 'INFERRED',
          sourceReferenceId: sharedRef.id,
        },
      });

      const plan = await planService.buildPlan(target.brfId, 'RESET_DATA');
      // Den delade referensen får INTE räknas som exklusivt ägd.
      expect(plan!.exclusiveSourceReferenceIds).not.toContain(sharedRef.id);
      expect(plan!.protectedSourceReferenceCount).toBeGreaterThan(0);

      const result = await resetService.execute(
        target.brfId,
        'RESET_DATA',
        target.organisationNumber,
      );
      expect(result.outcome).toBe('COMPLETED');

      // F/R: den andra BRF:en är helt orörd.
      const otherAfter = await prisma.brf.findUnique({
        where: { id: other.brfId },
      });
      expect(otherAfter!.website).toBe('https://exempel.invalid');
      expect(otherAfter!.apartmentCount).toBe(42);
      expect(
        await prisma.document.count({ where: { brfId: other.brfId } }),
      ).toBe(1);
      expect(
        await prisma.brfFieldEvidence.count({ where: { brfId: other.brfId } }),
      ).toBe(2);

      // H/I: delad Source OCH delad SourceReference finns kvar.
      expect(
        await prisma.sourceReference.count({ where: { id: sharedRef.id } }),
      ).toBe(1);
      expect(
        await prisma.source.count({ where: { id: sharedSource.id } }),
      ).toBe(1);

      // G: delad Supplier och ManagingAgent orörda.
      expect(
        await prisma.supplier.count({ where: { id: target.supplierId } }),
      ).toBe(1);
      expect(
        await prisma.managingAgent.count({
          where: { id: target.managingAgentId },
        }),
      ).toBe(1);

      // BrfCandidate överlever OCH behåller sin länk.
      const candidate = await prisma.brfCandidate.findUnique({
        where: { id: target.candidateId },
      });
      expect(candidate).not.toBeNull();
      expect(candidate!.linkedBrfId).toBe(target.brfId);
    });
  });

  describe('L: fel mitt i reset ger full rollback', () => {
    it('ingen rad försvinner när transaktionen avbryts', async () => {
      const scoped = await createScopedBrf('rollback');
      const before = await snapshotCounts();

      // Får plan-byggnaden INUTI transaktionen att kasta, efter att
      // preflight-anropet utanför transaktionen redan lyckats. Den riktiga
      // implementationen binds först, så att anrop 1 kör som vanligt.
      // En separat, omockad instans står för det riktiga arbetet, så att
      // mocken kan delegera utan att anropa sig själv.
      const realPlanService = new BrfResetPlanService(prisma);
      let calls = 0;
      jest
        .spyOn(planService, 'buildPlan')
        .mockImplementation((id, mode, client) => {
          calls += 1;
          if (calls === 2) {
            throw new Error('BRF-104 testfel mitt i transaktionen');
          }
          return realPlanService.buildPlan(id, mode, client);
        });

      await expect(
        resetService.execute(
          scoped.brfId,
          'RESET_DATA',
          scoped.organisationNumber,
        ),
      ).rejects.toThrow('BRF-104 testfel');

      jest.restoreAllMocks();

      // Allt ska stå kvar exakt som före.
      expect(await snapshotCounts()).toEqual(before);
      const brf = await prisma.brf.findUnique({ where: { id: scoped.brfId } });
      expect(brf!.website).toBe('https://exempel.invalid');
      expect(brf!.apartmentCount).toBe(42);
      expect(await storage.exists(scoped.storagePath)).toBe(true);
    });
  });

  describe('M + N + O: aktiva processer blockerar', () => {
    it('pågående OCR blockerar och gör noll skrivningar', async () => {
      const scoped = await createScopedBrf('blocker-ocr');
      await prisma.document.update({
        where: { id: scoped.documentId },
        data: { status: 'OCR_RUNNING' },
      });
      const before = await snapshotCounts();

      const result = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        scoped.organisationNumber,
      );

      expect(result.outcome).toBe('RESET_BLOCKED_ACTIVE_PROCESS');
      expect(result.message).toContain('OCR');
      expect(await snapshotCounts()).toEqual(before);

      const plan = await planService.buildPlan(scoped.brfId, 'RESET_DATA');
      expect(plan!.blockers.length).toBeGreaterThan(0);
      expect(plan!.activeProcesses[0].code).toBe(
        'RESET_BLOCKED_ACTIVE_PROCESS',
      );
    });

    it('pågående Deep Check blockerar', async () => {
      const scoped = await createScopedBrf('blocker-deepcheck');
      await prisma.brfDeepCheckRun.create({
        data: { brfId: scoped.brfId, status: 'RUNNING' },
      });
      const before = await snapshotCounts();

      const result = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        scoped.organisationNumber,
      );

      expect(result.outcome).toBe('RESET_BLOCKED_ACTIVE_PROCESS');
      expect(result.message).toContain('Deep Check');
      expect(await snapshotCounts()).toEqual(before);
    });

    it('pågående discovery blockerar', async () => {
      const scoped = await createScopedBrf('blocker-discovery');
      await prisma.discoveryRun.create({
        data: {
          brfId: scoped.brfId,
          startedAt: new Date(),
          status: 'RUNNING',
          candidatesFound: 0,
        },
      });
      const before = await snapshotCounts();

      const result = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        scoped.organisationNumber,
      );

      expect(result.outcome).toBe('RESET_BLOCKED_ACTIVE_PROCESS');
      expect(result.message).toContain('discovery');
      expect(await snapshotCounts()).toEqual(before);
    });
  });

  describe('P: RESET_DATA är idempotent', () => {
    it('en andra körning ger 0 rader utan FK-fel och rör inte identiteten', async () => {
      const scoped = await createScopedBrf('idempotent');

      const first = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        scoped.organisationNumber,
      );
      expect(first.outcome).toBe('COMPLETED');
      expect(first.totalDeletedRows).toBeGreaterThan(0);

      // Preview efter första körningen ska visa noll för det som redan är borta.
      const plan = await planService.buildPlan(scoped.brfId, 'RESET_DATA');
      expect(plan!.totalAffectedRows).toBe(0);

      const second = await resetService.execute(
        scoped.brfId,
        'RESET_DATA',
        scoped.organisationNumber,
      );
      expect(second.outcome).toBe('COMPLETED');
      expect(second.totalDeletedRows).toBe(0);

      const brf = await prisma.brf.findUnique({ where: { id: scoped.brfId } });
      expect(brf).not.toBeNull();
      expect(brf!.organisationNumber).toBe(scoped.organisationNumber);
      expect(brf!.municipality).toBe('Testköping');
    });
  });

  describe('Q: DELETE_BRF', () => {
    it('raderar endast vald BRF och lämnar delad data och kandidatraden kvar', async () => {
      const target = await createScopedBrf('delete-target');
      const other = await createScopedBrf('delete-other');

      const result = await resetService.execute(
        target.brfId,
        'DELETE_BRF',
        `RADERA ${target.organisationNumber}`,
      );

      expect(result.outcome).toBe('COMPLETED');
      expect(await prisma.brf.count({ where: { id: target.brfId } })).toBe(0);

      // Den andra BRF:en är orörd.
      expect(await prisma.brf.count({ where: { id: other.brfId } })).toBe(1);
      expect(
        await prisma.document.count({ where: { brfId: other.brfId } }),
      ).toBe(1);

      // Delad data kvar.
      expect(
        await prisma.supplier.count({ where: { id: target.supplierId } }),
      ).toBe(1);
      expect(
        await prisma.managingAgent.count({
          where: { id: target.managingAgentId },
        }),
      ).toBe(1);

      // Kandidaten överlever, men länken har nollats av databasen.
      const candidate = await prisma.brfCandidate.findUnique({
        where: { id: target.candidateId },
      });
      expect(candidate).not.toBeNull();
      expect(candidate!.linkedBrfId).toBeNull();
    });

    it('DELETE_BRF mot ett redan borttaget brfId ger NOT_FOUND', async () => {
      const scoped = await createScopedBrf('delete-twice');
      await resetService.execute(
        scoped.brfId,
        'DELETE_BRF',
        `RADERA ${scoped.organisationNumber}`,
      );

      const second = await resetService.execute(
        scoped.brfId,
        'DELETE_BRF',
        `RADERA ${scoped.organisationNumber}`,
      );
      expect(second.outcome).toBe('NOT_FOUND');

      const plan = await planService.buildPlan(scoped.brfId, 'DELETE_BRF');
      expect(plan).toBeNull();
    });
  });

  describe('V: reset gör ingen extern trafik', () => {
    it('reset-tjänsten har inget nätverksberoende i koden', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fsSync = require('node:fs') as typeof import('node:fs');
      const code = fsSync.readFileSync(
        path.join(__dirname, 'brf-reset.service.ts'),
        'utf8',
      );
      expect(code).not.toMatch(/fetch\(|axios|node:https|node:http\b/);
    });
  });
});
