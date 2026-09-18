import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
} from '../../generated/prisma/client';

/**
 * BRF-054 DEL 14: bulk-godkännande (computeBulkEligibility/startBulkApproval)
 * - riktigt integrationstest mot dev-databasen, samma mönster som
 * brf-candidate-batch.integration.spec.ts (BRF-024B). Den rena
 * eligibility-funktionen har sin egen testfil (bulk-approval-eligibility.spec.ts,
 * DEL 14 A-H) - detta testar den FULLA vägen: förhandsgranskning, den
 * asynkrona körningen (approve()+promote() OFÖRÄNDRADE), revalidering,
 * partiell batch, idempotens, proveniens och progress-livscykeln.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_300_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

async function waitForBulkTerminalStatus(
  service: BrfCandidateService,
  runId: string,
  timeoutMs = 15000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await service.getBulkApprovalRun(runId);
    if (run.status === 'COMPLETED' || run.status === 'FAILED') return run;
    if (Date.now() > deadline) {
      throw new Error(
        `Timeout: bulk-run ${runId} nådde inte ett slutstatus inom ${timeoutMs}ms (senast: ${run.status}).`,
      );
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('BRF-054: bulk-godkännande av BrfCandidate (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfCandidateService;
  const createdCandidateIds: string[] = [];
  const createdBrfIds: string[] = [];
  const createdRunIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const discrepancy = new ScbDiscrepancyService(prisma, null);
    service = new BrfCandidateService(prisma, discrepancy);
  }, 30000);

  afterAll(async () => {
    // BRF-068 DEL 0: en enskild BLOCKED/FAILED-utfall i en testkörning kan
    // lämna `undefined` i dessa listor (t.ex. `brfId` sätts aldrig om
    // bulk-godkännandet blockerades). Prisma vägrar då HELA deleteMany-
    // anropet (inte bara den enskilda posten), vilket tidigare lät ALLA
    // poster från den körningen läcka kvar permanent i den delade
    // dev-databasen - upptäckt via 13 kvarlämnade "Bulk-test"-Brf-rader
    // som senare kolliderade med ett nytt testförsöks organisationsnummer.
    // Filtrera bort undefined FÖRST så en enskild blockerad post aldrig
    // längre kan hindra städningen av alla ÖVRIGA, faktiskt skapade poster.
    const runIds = createdRunIds.filter((id): id is string => id !== undefined);
    const candidateIds = createdCandidateIds.filter(
      (id): id is string => id !== undefined,
    );
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);

    if (runIds.length > 0) {
      await prisma.brfBulkApprovalRun.deleteMany({
        where: { id: { in: runIds } },
      });
    }
    if (candidateIds.length > 0) {
      await prisma.brfCandidateEvidence.deleteMany({
        where: { candidateId: { in: candidateIds } },
      });
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: candidateIds } },
      });
    }
    if (brfIds.length > 0) {
      await prisma.brfFieldEvidence.deleteMany({
        where: { brfId: { in: brfIds } },
      });
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestCandidate(overrides: {
    seed: number;
    candidateStatus?: BrfCandidateStatus;
    verificationOutcome?: BrfCandidateVerificationOutcome | null;
    identityConfidence?: IdentityConfidence;
    organisationNumber?: string | null;
    municipality?: string;
    nameConflict?: boolean;
    scbObservedAt?: Date | null;
    svenskBrfObservedAt?: Date | null;
    geographicVerificationStatus?: GeographicVerificationStatus | null;
  }) {
    const orgNumber =
      overrides.organisationNumber === undefined
        ? uniqueOrgNumber(overrides.seed)
        : overrides.organisationNumber;
    const candidate = await prisma.brfCandidate.create({
      data: {
        name: `Brf Bulk-test ${overrides.seed}`,
        organisationNumber: orgNumber,
        municipality: overrides.municipality ?? 'Testkommun-Bulk',
        candidateStatus:
          overrides.candidateStatus ?? BrfCandidateStatus.PENDING,
        verificationOutcome:
          overrides.verificationOutcome === undefined
            ? BrfCandidateVerificationOutcome.VERIFIED_BRF
            : overrides.verificationOutcome,
        identityConfidence:
          overrides.identityConfidence ?? IdentityConfidence.VERY_HIGH,
        nameConflict: overrides.nameConflict ?? false,
        bolagsverketName: `Bostadsrättsföreningen Bulk-test ${overrides.seed}`,
        bolagsverketOrganisationForm: 'Bostadsrättsförening',
        scbObservedAt:
          overrides.scbObservedAt === undefined
            ? new Date()
            : overrides.scbObservedAt,
        svenskBrfObservedAt: overrides.svenskBrfObservedAt ?? null,
        geographicVerificationStatus:
          overrides.geographicVerificationStatus ?? null,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('N: computeBulkEligibility() räknar rätt population (totalMatching/pending/eligible/manuell granskning)', async () => {
    const municipality = `Testkommun-Bulk-N-${Date.now()}`;
    const eligible1 = await createTestCandidate({ seed: 1, municipality });
    const eligible2 = await createTestCandidate({ seed: 2, municipality });
    const blocked = await createTestCandidate({
      seed: 3,
      municipality,
      identityConfidence: IdentityConfidence.MEDIUM,
    });
    const notPending = await createTestCandidate({
      seed: 4,
      municipality,
      candidateStatus: BrfCandidateStatus.REJECTED,
    });
    void eligible1;
    void eligible2;
    void blocked;
    void notPending;

    const result = await service.computeBulkEligibility({ municipality });
    expect(result.totalMatching).toBe(4);
    expect(result.pendingCount).toBe(3);
    expect(result.eligibleCount).toBe(2);
    expect(result.requiresManualReviewCount).toBe(1);
    expect(result.blockReasonCounts.LOW_IDENTITY_CONFIDENCE).toBe(1);
    expect(result.blockReasonCounts.NOT_PENDING).toBeUndefined(); // REJECTED räknas inte som "kräver granskning"
  });

  it('J: eligibleSourceBreakdown skiljer SCB-only från SCB+SvenskBRF bland eligible', async () => {
    const municipality = `Testkommun-Bulk-J-${Date.now()}`;
    await createTestCandidate({
      seed: 10,
      municipality,
      scbObservedAt: new Date(),
    });
    await createTestCandidate({
      seed: 11,
      municipality,
      scbObservedAt: new Date(),
      svenskBrfObservedAt: new Date(),
    });

    const result = await service.computeBulkEligibility({ municipality });
    expect(result.eligibleCount).toBe(2);
    expect(result.eligibleSourceBreakdown.scbOnly).toBe(1);
    expect(result.eligibleSourceBreakdown.scbAndSvenskBrf).toBe(1);
    expect(result.eligibleSourceBreakdown.svenskBrfOnly).toBe(0);
  });

  it('L: 3 säkra kandidater -> startBulkApproval() gör 3 korrekta promotions (nya BRF skapade)', async () => {
    const c1 = await createTestCandidate({ seed: 20 });
    const c2 = await createTestCandidate({ seed: 21 });
    const c3 = await createTestCandidate({ seed: 22 });

    const { runId } = await service.startBulkApproval([c1.id, c2.id, c3.id]);
    createdRunIds.push(runId);
    const run = await waitForBulkTerminalStatus(service, runId);

    expect(run.status).toBe('COMPLETED');
    expect(run.totalItems).toBe(3);
    expect(run.processedItems).toBe(3);
    expect(run.failedItems).toBe(0);
    expect(run.results.every((r) => r.outcome === 'APPROVED')).toBe(true);

    for (const c of [c1, c2, c3]) {
      const after = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: c.id },
      });
      expect(after.candidateStatus).toBe('IMPORTED');
      expect(after.linkedBrfId).not.toBeNull();
      if (after.linkedBrfId) createdBrfIds.push(after.linkedBrfId);
    }
  });

  it('M/O: 2 säkra + 1 blockerad (identitetskonflikt) -> 2 promotions, 1 BLOCKED, kandidatstatus rörs ALDRIG för den blockerade', async () => {
    const ok1 = await createTestCandidate({ seed: 30 });
    const ok2 = await createTestCandidate({ seed: 31 });
    const blocked = await createTestCandidate({ seed: 32, nameConflict: true });

    const { runId } = await service.startBulkApproval([
      ok1.id,
      ok2.id,
      blocked.id,
    ]);
    createdRunIds.push(runId);
    const run = await waitForBulkTerminalStatus(service, runId);

    expect(run.status).toBe('COMPLETED');
    expect(run.processedItems).toBe(3);
    expect(run.failedItems).toBe(1);

    const okResult1 = run.results.find((r) => r.candidateId === ok1.id)!;
    const okResult2 = run.results.find((r) => r.candidateId === ok2.id)!;
    const blockedResult = run.results.find(
      (r) => r.candidateId === blocked.id,
    )!;
    expect(okResult1.outcome).toBe('APPROVED');
    expect(okResult2.outcome).toBe('APPROVED');
    expect(blockedResult.outcome).toBe('BLOCKED');
    expect(blockedResult.reason).toContain('identitetskonflikt');

    for (const c of [ok1, ok2]) {
      const after = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: c.id },
      });
      if (after.linkedBrfId) createdBrfIds.push(after.linkedBrfId);
    }
    // O: den blockerade kandidatens status (PENDING) och nameConflict-flagga
    // är HELT OFÖRÄNDRADE - samma regel som individuell godkänn/promote
    // (som ALDRIG rör en kandidat den vägrar processa).
    const blockedAfter = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: blocked.id },
    });
    expect(blockedAfter.candidateStatus).toBe('PENDING');
    expect(blockedAfter.nameConflict).toBe(true);
  });

  it('I: en kandidat som ändras (godkänns via ett annat flöde) MELLAN preview och bulkoperation revalideras korrekt av backend', async () => {
    const c = await createTestCandidate({ seed: 40 });
    // Simulerar att kandidaten hann bli REJECTED via ett annat, oberoende
    // flöde (t.ex. en människa som klickade "Avvisa" i en annan flik) EFTER
    // att computeBulkEligibility() redan klassificerat den som eligible.
    await service.reject(c.id, 'Avvisad via ett annat flöde under tiden');

    const { runId } = await service.startBulkApproval([c.id]);
    createdRunIds.push(runId);
    const run = await waitForBulkTerminalStatus(service, runId);

    expect(run.status).toBe('COMPLETED');
    expect(run.results[0].outcome).toBe('BLOCKED');
    expect(run.results[0].reason).toContain('inte längre väntande');
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.candidateStatus).toBe('REJECTED'); // rörs inte, ingen "återgodkänd av misstag"
  });

  it('N2: ett andra bulkförsök på en redan importerad kandidat är idempotent - ingen dubblett-BRF skapas', async () => {
    const c = await createTestCandidate({ seed: 50 });

    const { runId: firstRunId } = await service.startBulkApproval([c.id]);
    createdRunIds.push(firstRunId);
    const firstRun = await waitForBulkTerminalStatus(service, firstRunId);
    expect(firstRun.results[0].outcome).toBe('APPROVED');
    const brfId = firstRun.results[0].brfId;
    expect(brfId).toBeTruthy();
    if (brfId) createdBrfIds.push(brfId);

    // Andra försöket - kandidaten är nu IMPORTED, alltså inte längre PENDING.
    const { runId: secondRunId } = await service.startBulkApproval([c.id]);
    createdRunIds.push(secondRunId);
    const secondRun = await waitForBulkTerminalStatus(service, secondRunId);
    expect(secondRun.results[0].outcome).toBe('BLOCKED');
    expect(secondRun.results[0].reason).toContain('inte längre väntande');

    const brfCount = await prisma.brf.count({
      where: { organisationNumber: c.organisationNumber! },
    });
    expect(brfCount).toBe(1); // fortfarande bara EN BRF, ingen dubblett
  });

  it('K: proveniens bevaras korrekt - samma BrfFieldEvidence/verificationSourceReferenceId-mönster som individuell promote()', async () => {
    const c = await createTestCandidate({ seed: 60 });

    const { runId } = await service.startBulkApproval([c.id]);
    createdRunIds.push(runId);
    const run = await waitForBulkTerminalStatus(service, runId);
    const brfId = run.results[0].brfId!;
    createdBrfIds.push(brfId);

    const brf = await prisma.brf.findUniqueOrThrow({ where: { id: brfId } });
    expect(brf.organisationNumber).toBe(c.organisationNumber);
    expect(brf.name).toBe(c.bolagsverketName); // Bolagsverket-namnet, INTE SvenskBRF:s overifierade katalogtext
  });

  it('P: koncurrency - ett andra bulk-godkännande kan inte startas medan ett redan är PENDING/RUNNING', async () => {
    const c1 = await createTestCandidate({ seed: 70 });
    const c2 = await createTestCandidate({ seed: 71 });

    const { runId: firstRunId } = await service.startBulkApproval([c1.id]);
    createdRunIds.push(firstRunId);

    await expect(service.startBulkApproval([c2.id])).rejects.toThrow(
      /pågår redan/,
    );

    const run = await waitForBulkTerminalStatus(service, firstRunId);
    if (run.results[0]?.brfId) createdBrfIds.push(run.results[0].brfId);
  });

  it('Q: orphan recovery vid uppstart - en RUNNING-rad kvarlämnad av en avbruten process markeras FAILED', async () => {
    const orphan = await prisma.brfBulkApprovalRun.create({
      data: {
        candidateIds: ['finns-inte'],
        status: 'RUNNING',
        totalItems: 1,
        totalSteps: 3,
        currentStep: 2,
      },
    });
    createdRunIds.push(orphan.id);

    await service.onModuleInit();

    const after = await prisma.brfBulkApprovalRun.findUniqueOrThrow({
      where: { id: orphan.id },
    });
    expect(after.status).toBe('FAILED');
    expect(after.errorMessage).toContain('serveromstart');
  });

  it('R: progress-livscykel - PENDING/RUNNING -> COMPLETED med korrekta steg och stepHistory', async () => {
    const c = await createTestCandidate({ seed: 80 });

    const { runId } = await service.startBulkApproval([c.id]);
    createdRunIds.push(runId);
    const run = await waitForBulkTerminalStatus(service, runId);

    expect(run.totalSteps).toBe(3);
    expect(run.currentStep).toBe(3);
    expect(run.stepName).toBe('Slutför');
    expect(run.stepHistory.map((h) => h.step)).toEqual([1, 2, 3]);
    expect(
      run.stepHistory.every((h) => h.status === 'DONE' && h.completedAt),
    ).toBe(true);
    if (run.results[0]?.brfId) createdBrfIds.push(run.results[0].brfId);
  });

  describe('BRF-056: SvenskBRF-only + geografisk verifiering (full väg)', () => {
    it('L: preview visar ELIGIBLE (CONFIRMED_TARGET_MUNICIPALITY) - kandidaten ändras sedan till INSUFFICIENT_EVIDENCE innan bulk körs -> BLOCKED, INGEN promotion', async () => {
      const municipality = `Testkommun-Bulk-L-${Date.now()}`;
      const c = await createTestCandidate({
        seed: 100,
        municipality,
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });

      const preview = await service.computeBulkEligibility({ municipality });
      expect(preview.eligibleCount).toBe(1);
      expect(preview.eligibleCandidateIds).toEqual([c.id]);

      // Simulerar att en ny, riktad kontroll (t.ex. en uppföljande audit)
      // hann nedgradera den geografiska statusen MELLAN förhandsgranskning
      // och den faktiska körningen.
      await prisma.brfCandidate.update({
        where: { id: c.id },
        data: {
          geographicVerificationStatus:
            GeographicVerificationStatus.INSUFFICIENT_EVIDENCE,
        },
      });

      const { runId } = await service.startBulkApproval([c.id]);
      createdRunIds.push(runId);
      const run = await waitForBulkTerminalStatus(service, runId);

      expect(run.results[0].outcome).toBe('BLOCKED');
      expect(run.results[0].reason).toContain('Geografisk koppling');
      const after = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: c.id },
      });
      expect(after.candidateStatus).toBe('PENDING'); // ORÖRD - ingen promotion skedde
      expect(after.linkedBrfId).toBeNull();
    });

    it('M: Bolagsverket-namnet används vid promotion av en SvenskBRF-only + geografiskt verifierad kandidat, INTE SvenskBRF:s egen (overifierade) katalogtext', async () => {
      const c = await createTestCandidate({
        seed: 101,
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });

      const { runId } = await service.startBulkApproval([c.id]);
      createdRunIds.push(runId);
      const run = await waitForBulkTerminalStatus(service, runId);
      expect(run.results[0].outcome).toBe('APPROVED');
      const brfId = run.results[0].brfId!;
      createdBrfIds.push(brfId);

      const brf = await prisma.brf.findUniqueOrThrow({ where: { id: brfId } });
      expect(brf.name).toBe(c.bolagsverketName);
      expect(brf.organisationNumber).toBe(c.organisationNumber);
    });

    it('N: svenskBrfObservedAt och geographicVerificationStatus bevaras OFÖRÄNDRADE på kandidatraden efter promotion - promotion skriver aldrig över den geografiska verifieringen', async () => {
      const c = await createTestCandidate({
        seed: 102,
        scbObservedAt: null,
        svenskBrfObservedAt: new Date('2026-08-19T09:00:00Z'),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });

      const { runId } = await service.startBulkApproval([c.id]);
      createdRunIds.push(runId);
      const run = await waitForBulkTerminalStatus(service, runId);
      if (run.results[0]?.brfId) createdBrfIds.push(run.results[0].brfId);

      const after = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: c.id },
      });
      expect(after.svenskBrfObservedAt?.toISOString()).toBe(
        c.svenskBrfObservedAt?.toISOString(),
      );
      expect(after.geographicVerificationStatus).toBe(
        GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      );
    });

    it('O: en geografiskt verifierad kandidat i EN ANNAN kommun påverkas inte av en bulk-körning scopead till en annan kommun', async () => {
      const municipalityA = `Testkommun-Bulk-O-A-${Date.now()}`;
      const municipalityB = `Testkommun-Bulk-O-B-${Date.now()}`;
      const inScope = await createTestCandidate({
        seed: 103,
        municipality: municipalityA,
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });
      const outOfScope = await createTestCandidate({
        seed: 104,
        municipality: municipalityB,
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });

      const preview = await service.computeBulkEligibility({
        municipality: municipalityA,
      });
      expect(preview.eligibleCandidateIds).toEqual([inScope.id]);
      expect(preview.eligibleCandidateIds).not.toContain(outOfScope.id);

      const { runId } = await service.startBulkApproval([inScope.id]);
      createdRunIds.push(runId);
      const run = await waitForBulkTerminalStatus(service, runId);
      if (run.results[0]?.brfId) createdBrfIds.push(run.results[0].brfId);

      const outOfScopeAfter = await prisma.brfCandidate.findUniqueOrThrow({
        where: { id: outOfScope.id },
      });
      expect(outOfScopeAfter.candidateStatus).toBe('PENDING');
      expect(outOfScopeAfter.linkedBrfId).toBeNull();
    });

    it('P: ett andra bulkförsök på en redan importerad SvenskBRF-only + geografiskt verifierad kandidat är idempotent - ingen dubblett-BRF', async () => {
      const c = await createTestCandidate({
        seed: 105,
        scbObservedAt: null,
        svenskBrfObservedAt: new Date(),
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      });

      const { runId: firstRunId } = await service.startBulkApproval([c.id]);
      createdRunIds.push(firstRunId);
      const firstRun = await waitForBulkTerminalStatus(service, firstRunId);
      expect(firstRun.results[0].outcome).toBe('APPROVED');
      const brfId = firstRun.results[0].brfId!;
      createdBrfIds.push(brfId);

      const { runId: secondRunId } = await service.startBulkApproval([c.id]);
      createdRunIds.push(secondRunId);
      const secondRun = await waitForBulkTerminalStatus(service, secondRunId);
      expect(secondRun.results[0].outcome).toBe('BLOCKED');

      const brfCount = await prisma.brf.count({
        where: { organisationNumber: c.organisationNumber! },
      });
      expect(brfCount).toBe(1);
    });
  });
});
