import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { ScbCoverageService } from './scb-coverage.service';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  BrfPopulationSource,
  BrfPopulationRunMode,
  BrfPopulationRunStatus,
} from '../../generated/prisma/client';

/**
 * BRF-024B DEL 6/7/10/13/14/2/3/4/21/22/25: batchgodkännande/
 * batch-promotion (ovanpå de OFÖRÄNDRADE approve()/promote()), samt de nya
 * additiva läsmodellerna `sourceObservations`/`discrepancyCheck` på
 * BrfCandidateResponse. Riktigt integrationstest mot dev-databasen, samma
 * mönster som brf-candidate-promote.integration.spec.ts.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_200_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('BrfCandidateService: batchApprove()/batchPromote()/proveniens (BRF-024B, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfCandidateService;
  let coverage: ScbCoverageService;
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];
  const createdRunIds: string[] = [];
  const createdDiscrepancyCheckIds: string[] = [];
  const createdMunicipalityIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const discrepancy = new ScbDiscrepancyService(prisma, null);
    service = new BrfCandidateService(prisma, discrepancy);
    coverage = new ScbCoverageService(prisma, discrepancy);
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.brfCandidateEvidence.deleteMany({
        where: { candidateId: { in: createdCandidateIds } },
      });
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdDiscrepancyCheckIds.length > 0) {
      await prisma.scbPopulationDiscrepancyCheck.deleteMany({
        where: { id: { in: createdDiscrepancyCheckIds } },
      });
    }
    if (createdRunIds.length > 0) {
      await prisma.brfPopulationDiscoveryRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    if (createdMunicipalityIds.length > 0) {
      await prisma.municipality.deleteMany({
        where: { id: { in: createdMunicipalityIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestCandidate(overrides: {
    seed: number;
    candidateStatus?: BrfCandidateStatus;
    verificationOutcome?: BrfCandidateVerificationOutcome | null;
    organisationNumber?: string | null;
    municipality?: string;
    municipalityCode?: string | null;
    nameConflict?: boolean;
  }) {
    const orgNumber =
      overrides.organisationNumber === undefined
        ? uniqueOrgNumber(overrides.seed)
        : overrides.organisationNumber;
    const candidate = await prisma.brfCandidate.create({
      data: {
        name: `Brf Batch-test ${overrides.seed}`,
        organisationNumber: orgNumber,
        municipality: overrides.municipality ?? 'Testkommun-Batch',
        municipalityCode: overrides.municipalityCode ?? null,
        candidateStatus:
          overrides.candidateStatus ?? BrfCandidateStatus.PENDING,
        verificationOutcome:
          overrides.verificationOutcome === undefined
            ? BrfCandidateVerificationOutcome.VERIFIED_BRF
            : overrides.verificationOutcome,
        nameConflict: overrides.nameConflict ?? false,
        bolagsverketName: `Bostadsrättsföreningen Batch-test ${overrides.seed}`,
        bolagsverketOrganisationForm: 'Bostadsrättsförening',
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  async function createRunWithSample(params: {
    source: BrfPopulationSource;
    scopeValue: string;
    municipalityCode: string;
    organisationNumber: string;
    matchResult: string;
    name?: string;
  }) {
    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: params.source,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeValue: params.scopeValue,
        municipalityCode: params.municipalityCode,
        municipalityName: params.scopeValue,
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
      },
    });
    createdRunIds.push(run.id);
    await prisma.brfPopulationRunSample.create({
      data: {
        runId: run.id,
        kind: 'MATCH',
        matchResult: params.matchResult,
        organisationNumber: params.organisationNumber,
        name: params.name ?? `Källobservation ${params.organisationNumber}`,
      },
    });
    return run;
  }

  describe('batchApprove()', () => {
    it('DEL 7: godkänner en PENDING-kandidat', async () => {
      const seed = Date.now() + 1;
      const candidate = await createTestCandidate({ seed });
      const results = await service.batchApprove([candidate.id]);
      expect(results).toHaveLength(1);
      expect(results[0].outcome).toBe('APPROVED');
      expect(results[0].candidate?.candidateStatus).toBe('APPROVED');
    });

    it('DEL 7: hoppar över (SKIPPED) en redan APPROVED-kandidat - skriver aldrig om en redan beslutad status', async () => {
      const seed = Date.now() + 2;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });
      const results = await service.batchApprove([candidate.id]);
      expect(results[0].outcome).toBe('SKIPPED');
      const fresh = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(fresh.candidateStatus).toBe('APPROVED');
    });

    it('DEL 7: en okänd kandidat-id ger FAILED, en giltig i samma batch påverkas inte', async () => {
      const seed = Date.now() + 3;
      const candidate = await createTestCandidate({ seed });
      const results = await service.batchApprove([
        'does-not-exist',
        candidate.id,
      ]);
      const unknown = results.find((r) => r.candidateId === 'does-not-exist');
      const known = results.find((r) => r.candidateId === candidate.id);
      expect(unknown?.outcome).toBe('FAILED');
      expect(known?.outcome).toBe('APPROVED');
    });

    it('DEL 7/8: batchgodkännande skapar ALDRIG en Brf', async () => {
      const seed = Date.now() + 4;
      const candidate = await createTestCandidate({ seed });
      const brfCountBefore = await prisma.brf.count();
      await service.batchApprove([candidate.id]);
      const brfCountAfter = await prisma.brf.count();
      expect(brfCountAfter).toBe(brfCountBefore);
    });
  });

  describe('batchPromote()', () => {
    it('DEL 10: promoverar en APPROVED + VERIFIED_BRF-kandidat (CREATED)', async () => {
      const seed = Date.now() + 10;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });
      const results = await service.batchPromote([candidate.id]);
      expect(results[0].outcome).toBe('CREATED');
      if (results[0].brfId) createdBrfIds.push(results[0].brfId);
      const fresh = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(fresh.candidateStatus).toBe('IMPORTED');
      expect(fresh.linkedBrfId).not.toBeNull();
    });

    it('DEL 10: en PENDING-kandidat i batchen SKIPPAS (promote() kräver APPROVED)', async () => {
      const seed = Date.now() + 11;
      const candidate = await createTestCandidate({ seed });
      const results = await service.batchPromote([candidate.id]);
      expect(results[0].outcome).toBe('SKIPPED');
    });

    it('DEL 10: en APPROVED men ej VERIFIED_BRF-kandidat SKIPPAS', async () => {
      const seed = Date.now() + 12;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
        verificationOutcome: BrfCandidateVerificationOutcome.NOT_FOUND,
      });
      const results = await service.batchPromote([candidate.id]);
      expect(results[0].outcome).toBe('SKIPPED');
    });

    it('DEL 10: en APPROVED + VERIFIED_BRF men med olöst namnkonflikt SKIPPAS', async () => {
      const seed = Date.now() + 13;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
        nameConflict: true,
      });
      const results = await service.batchPromote([candidate.id]);
      expect(results[0].outcome).toBe('SKIPPED');
    });

    it('DEL 13: partiell isolering - ett SKIPPED-fall i batchen hindrar inte en giltig kandidat från att promoveras', async () => {
      const seedOk = Date.now() + 14;
      const seedBad = Date.now() + 15;
      const okCandidate = await createTestCandidate({
        seed: seedOk,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });
      const badCandidate = await createTestCandidate({
        seed: seedBad,
        candidateStatus: BrfCandidateStatus.PENDING,
      });
      const results = await service.batchPromote([
        badCandidate.id,
        okCandidate.id,
      ]);
      const okResult = results.find((r) => r.candidateId === okCandidate.id);
      const badResult = results.find((r) => r.candidateId === badCandidate.id);
      expect(okResult?.outcome).toBe('CREATED');
      if (okResult?.brfId) createdBrfIds.push(okResult.brfId);
      expect(badResult?.outcome).toBe('SKIPPED');
    });

    it('DEL 14: idempotent - samma batch (med redan IMPORTED-kandidat) kört en andra gång ger ALREADY_EXISTS_LINKED, 0 nya dubbletter', async () => {
      const seed = Date.now() + 16;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });
      const first = await service.batchPromote([candidate.id]);
      expect(first[0].outcome).toBe('CREATED');
      if (first[0].brfId) createdBrfIds.push(first[0].brfId);

      const brfCountBefore = await prisma.brf.count();
      const second = await service.batchPromote([candidate.id]);
      expect(second[0].outcome).toBe('ALREADY_EXISTS_LINKED');
      const brfCountAfter = await prisma.brf.count();
      expect(brfCountAfter).toBe(brfCountBefore);
    });

    it('DEL 29: en promoverad kandidat raderas aldrig - candidateStatus=IMPORTED, linkedBrfId satt, raden finns kvar', async () => {
      const seed = Date.now() + 17;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });
      const results = await service.batchPromote([candidate.id]);
      if (results[0].brfId) createdBrfIds.push(results[0].brfId);
      const fresh = await prisma.brfCandidate.findUnique({
        where: { id: candidate.id },
      });
      expect(fresh).not.toBeNull();
      expect(fresh?.candidateStatus).toBe('IMPORTED');
      expect(fresh?.linkedBrfId).toBe(results[0].brfId);
    });

    it('DEL 34: batchPromote skapar aldrig BrfContact/BoardMember/BrfWorkItem', async () => {
      const seed = Date.now() + 18;
      const candidate = await createTestCandidate({
        seed,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });
      const [contactBefore, boardBefore, workItemBefore] = await Promise.all([
        prisma.brfContact.count(),
        prisma.boardMember.count(),
        prisma.brfWorkItem.count(),
      ]);
      const results = await service.batchPromote([candidate.id]);
      if (results[0].brfId) createdBrfIds.push(results[0].brfId);
      const [contactAfter, boardAfter, workItemAfter] = await Promise.all([
        prisma.brfContact.count(),
        prisma.boardMember.count(),
        prisma.brfWorkItem.count(),
      ]);
      expect(contactAfter).toBe(contactBefore);
      expect(boardAfter).toBe(boardBefore);
      expect(workItemAfter).toBe(workItemBefore);
    });
  });

  describe('sourceObservations (DEL 2/3/4)', () => {
    it('en kandidat observerad från ENDAST en källa visar en enda sourceObservation', async () => {
      const seed = Date.now() + 20;
      const orgNumber = uniqueOrgNumber(seed);
      const municipality = `Testkommun-Batch-Prov-${seed}`;
      const municipalityCode = `98${String(seed).slice(-2)}`;
      await createRunWithSample({
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        scopeValue: municipality,
        municipalityCode,
        organisationNumber: orgNumber,
        matchResult: 'NEW_CANDIDATE_POTENTIAL',
      });
      const candidate = await createTestCandidate({
        seed,
        organisationNumber: orgNumber,
        municipality,
        municipalityCode,
      });
      const found = await service.findOne(candidate.id);
      expect(found.sourceObservations).toHaveLength(1);
      expect(found.sourceObservations[0].source).toBe('SCB_BUSINESS_REGISTRY');
    });

    it('DEL 2: en kandidat observerad från BÅDA källorna visar BÅDA - ingen sammanslagning, ingen dubblettkandidat', async () => {
      const seed = Date.now() + 21;
      const orgNumber = uniqueOrgNumber(seed);
      const municipality = `Testkommun-Batch-Prov2-${seed}`;
      const municipalityCode = `97${String(seed).slice(-2)}`;
      await createRunWithSample({
        source: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeValue: municipality,
        municipalityCode,
        organisationNumber: orgNumber,
        matchResult: 'NEW',
      });
      await createRunWithSample({
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        scopeValue: municipality,
        municipalityCode,
        organisationNumber: orgNumber,
        matchResult: 'EXISTING_CANDIDATE',
      });
      const candidate = await createTestCandidate({
        seed,
        organisationNumber: orgNumber,
        municipality,
        municipalityCode,
      });
      const found = await service.findOne(candidate.id);
      const sources = found.sourceObservations.map((o) => o.source).sort();
      expect(sources).toEqual(
        ['SCB_BUSINESS_REGISTRY', 'SVENSKBRF_DIRECTORY'].sort(),
      );

      // Bekräftar också att list() ger SAMMA proveniens (batchad, samma väg).
      const listed = await service.list({ municipality, pageSize: 10 });
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0].sourceObservations).toHaveLength(2);
    });
  });

  describe('discrepancyCheck (DEL 21/22)', () => {
    it('en kandidat med en persisterad avvikelsekontroll exponerar den, utan att ändra candidateStatus', async () => {
      const seed = Date.now() + 30;
      const orgNumber = uniqueOrgNumber(seed);
      const municipalityCode = `96${String(seed).slice(-2)}`;
      const candidate = await createTestCandidate({
        seed,
        organisationNumber: orgNumber,
        municipalityCode,
      });
      const check = await prisma.scbPopulationDiscrepancyCheck.create({
        data: {
          organisationNumber: orgNumber,
          municipalityCode,
          reasonCode: 'DIFFERENT_MUNICIPALITY',
          reason: 'Annan säteskommun',
          detail: 'SCB anger en annan säteskommun än portalens.',
        },
      });
      createdDiscrepancyCheckIds.push(check.id);

      const found = await service.findOne(candidate.id);
      expect(found.discrepancyCheck?.reasonCode).toBe('DIFFERENT_MUNICIPALITY');
      // DEL 22: en riskflagga är INFORMATION - ändrar aldrig status automatiskt.
      expect(found.candidateStatus).toBe('PENDING');
    });

    it('en kandidat utan kontroll har discrepancyCheck=null (aldrig en gissning)', async () => {
      const seed = Date.now() + 31;
      const candidate = await createTestCandidate({ seed });
      const found = await service.findOne(candidate.id);
      expect(found.discrepancyCheck).toBeNull();
    });

    it('DEL 19-22 regression: en äldre kandidat UTAN eget municipalityCode (t.ex. en SvenskBRF-post) hittar ändå sin kontroll via kommunregistret (namn → kod)', async () => {
      const seed = Date.now() + 32;
      const orgNumber = uniqueOrgNumber(seed);
      const municipalityName = `Testkommun-Batch-Fallback-${seed}`;
      const municipalityCode = `94${String(seed).slice(-2)}`;
      const municipality = await prisma.municipality.create({
        data: {
          code: municipalityCode,
          name: municipalityName,
          normalizedName: municipalityName,
          active: true,
          fetchedAt: new Date(),
        },
      });
      createdMunicipalityIds.push(municipality.id);

      // INGEN municipalityCode satt på kandidaten - exakt det verkliga
      // läget för äldre SvenskBRF-kandidater (BRF-019B, före BRF-023B).
      const candidate = await createTestCandidate({
        seed,
        organisationNumber: orgNumber,
        municipality: municipalityName,
        municipalityCode: null,
      });
      const check = await prisma.scbPopulationDiscrepancyCheck.create({
        data: {
          organisationNumber: orgNumber,
          municipalityCode,
          reasonCode: 'INACTIVE',
          reason: 'Inte längre verksam',
          detail: 'SCB anger företagsstatus "Har aldrig varit verksam".',
        },
      });
      createdDiscrepancyCheckIds.push(check.id);

      const found = await service.findOne(candidate.id);
      expect(found.discrepancyCheck?.reasonCode).toBe('INACTIVE');

      // Samma väg (batchad) via list().
      const listed = await service.list({
        municipality: municipalityName,
        pageSize: 10,
      });
      expect(listed.items[0]?.discrepancyCheck?.reasonCode).toBe('INACTIVE');
    });
  });

  describe('DEL 17/25: coverage kräver en FÄRSK preview för att reflektera en promotion', () => {
    it('en promoverad KNOWN_CANDIDATE fortsätter visas som KNOWN_CANDIDATE på en GAMMAL preview, men blir REGISTERED_BRF på en NY preview - registeredCoverage ökar, knownCoverage bevaras', async () => {
      const seed = Date.now() + 40;
      const orgNumber = uniqueOrgNumber(seed);
      const municipality = `Testkommun-Batch-Cov-${seed}`;
      const municipalityCode = `95${String(seed).slice(-2)}`;

      const oldRun = await createRunWithSample({
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        scopeValue: municipality,
        municipalityCode,
        organisationNumber: orgNumber,
        matchResult: 'EXISTING_CANDIDATE',
      });
      await prisma.brfPopulationDiscoveryRun.update({
        where: { id: oldRun.id },
        data: {
          totalSourceRecords: 1,
          totalBrfRecords: 1,
          existingCandidates: 1,
        },
      });

      const candidate = await createTestCandidate({
        seed,
        organisationNumber: orgNumber,
        municipality,
        municipalityCode,
        candidateStatus: BrfCandidateStatus.APPROVED,
      });

      const before = await coverage.getDetail(municipalityCode);
      expect(before.candidateCount).toBe(1);
      expect(before.registeredBrfCount).toBe(0);
      const beforeRecord = before.records.find(
        (r) => r.organisationNumber === orgNumber,
      );
      expect(beforeRecord?.status).toBe('KNOWN_CANDIDATE');

      const promoted = await service.batchPromote([candidate.id]);
      expect(promoted[0].outcome).toBe('CREATED');
      if (promoted[0].brfId) createdBrfIds.push(promoted[0].brfId);

      // Fortfarande GAMLA previewn - oförändrad ögonblicksbild (BRF-024A:s
      // redan dokumenterade begränsning, som DEL 15/16/17 löser i UI:t
      // genom att köra om en NY preview - inte genom att göra denna
      // metod live).
      const stillOld = await coverage.getDetail(municipalityCode);
      expect(stillOld.registeredBrfCount).toBe(0);
      expect(stillOld.candidateCount).toBe(1);

      // En NY preview klassificerar org.nr:t på nytt - nu mot en Brf som
      // faktiskt finns.
      const newRun = await createRunWithSample({
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        scopeValue: municipality,
        municipalityCode,
        organisationNumber: orgNumber,
        matchResult: 'EXISTING_BRF',
      });
      await prisma.brfPopulationDiscoveryRun.update({
        where: { id: newRun.id },
        data: { totalSourceRecords: 1, totalBrfRecords: 1, exactMatches: 1 },
      });

      const after = await coverage.getDetail(municipalityCode);
      expect(after.runId).toBe(newRun.id);
      // DEL 17: registeredCoverage ökar.
      expect(after.registeredBrfCount).toBe(1);
      expect(after.registeredCoveragePercent).toBe(100);
      // DEL 17: knownCoverage BEVARAS (flyttades från candidate till brf,
      // föll aldrig).
      expect(after.knownTotal).toBe(1);
      expect(after.knownCoveragePercent).toBe(100);
      const afterRecord = after.records.find(
        (r) => r.organisationNumber === orgNumber,
      );
      expect(afterRecord?.status).toBe('REGISTERED_BRF');
    });
  });
});
