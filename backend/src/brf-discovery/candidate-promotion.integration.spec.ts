import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { CandidatePromotionService } from './candidate-promotion.service';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
  SourceType,
} from '../../generated/prisma/client';

/**
 * BRF-082 DEL 35: riktigt integrationstest mot dev-databasen för den
 * SKARPA promotion-skrivvägen - komplement till
 * `promotion-review.integration.spec.ts` (som endast testar `review()`,
 * ALDRIG en Brf-skrivning). Täcker DEL 35:s namngivna scenarier 1-18/20.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_820_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('CandidatePromotionService (BRF-082, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: CandidatePromotionService;
  const createdCandidateIds: string[] = [];
  const createdBrfIds: string[] = [];
  const createdSourceIds: string[] = [];
  const createdSourceReferenceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const candidates = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    service = new CandidatePromotionService(prisma, candidates);
  }, 30000);

  afterAll(async () => {
    const candidateIds = createdCandidateIds.filter(
      (id): id is string => id !== undefined,
    );
    // Lösgör länken FÖRST - annars kan Brf-raderingen nedan lämna en
    // trasig `linkedBrfId` kvar på en rad som inte städas (candidate-radet
    // skapades separat, se BRF-068s "filtrera bort undefined"-lärdom).
    if (candidateIds.length > 0) {
      await prisma.brfCandidate.updateMany({
        where: { id: { in: candidateIds } },
        data: { linkedBrfId: null },
      });
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: candidateIds } },
      });
    }
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);
    if (brfIds.length > 0) {
      await prisma.brfFieldEvidence.deleteMany({
        where: { brfId: { in: brfIds } },
      });
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    const sourceReferenceIds = createdSourceReferenceIds.filter(
      (id): id is string => id !== undefined,
    );
    if (sourceReferenceIds.length > 0) {
      await prisma.sourceReference.deleteMany({
        where: { id: { in: sourceReferenceIds } },
      });
    }
    const sourceIds = createdSourceIds.filter(
      (id): id is string => id !== undefined,
    );
    if (sourceIds.length > 0) {
      await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createVerificationSourceReference(): Promise<string> {
    const source = await prisma.source.create({
      data: {
        type: SourceType.AI_INFERENCE,
        capturedAt: new Date(),
        description: 'BRF-082-test-verifiering',
      },
    });
    createdSourceIds.push(source.id);
    const sourceRef = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'test-verifiering' },
    });
    createdSourceReferenceIds.push(sourceRef.id);
    return sourceRef.id;
  }

  /** Ett "Policy C-fullt grönt" fixture som standard - varje test overridear ENDAST det fält som testet gäller. */
  async function createPolicyReadyCandidate(
    seed: number,
    overrides: Record<string, unknown> = {},
  ) {
    const verificationSourceReferenceId =
      await createVerificationSourceReference();
    const candidate = await prisma.brfCandidate.create({
      data: {
        organisationNumber: uniqueOrgNumber(seed),
        name: `Brf BRF-082 Testförening ${seed}`,
        municipality: 'BRF082TestKommun',
        candidateStatus: BrfCandidateStatus.PENDING,
        identityConfidence: IdentityConfidence.VERY_HIGH,
        bolagsverketName: `Bostadsrättsföreningen BRF-082 Testförening ${seed}`,
        bolagsverketOrganisationForm: 'Bostadsrättsförening',
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
        verificationOutcome: BrfCandidateVerificationOutcome.VERIFIED_BRF,
        verificationSourceReferenceId,
        sourceStatus: null,
        verifiedAt: new Date(),
        svenskBrfObservedAt: new Date(),
        promotionReviewDecision: 'APPROVE_FOR_PROMOTION',
        promotionReviewedAt: new Date(),
        ...overrides,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  // DEL 35 #1/#2: MANUAL_REVIEW/HIGH_CONFIDENCE_MANUAL allena kan aldrig promota.
  it('#1/#2: ingen promotionReviewDecision satt -> BLOCKED (NOT_APPROVED_FOR_PROMOTION), 0 Brf skapad', async () => {
    const candidate = await createPolicyReadyCandidate(1, {
      promotionReviewDecision: null,
      promotionReviewedAt: null,
    });
    const result = await service.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('NOT_APPROVED_FOR_PROMOTION');
    expect(result.brfId).toBeNull();
    const brfCount = await prisma.brf.count({
      where: { organisationNumber: candidate.organisationNumber! },
    });
    expect(brfCount).toBe(0);
  });

  // DEL 35 #4
  it('#4: KEEP_REVIEW blockerar promotion', async () => {
    const candidate = await createPolicyReadyCandidate(2, {
      promotionReviewDecision: 'KEEP_REVIEW',
    });
    const result = await service.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('NOT_APPROVED_FOR_PROMOTION');
  });

  // DEL 35 #5
  it('#5: REJECT blockerar promotion', async () => {
    const candidate = await createPolicyReadyCandidate(3, {
      promotionReviewDecision: 'REJECT',
    });
    const result = await service.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('NOT_APPROVED_FOR_PROMOTION');
  });

  // DEL 35 #3/#20
  it('#3/#20: APPROVE_FOR_PROMOTION + samtliga gates gröna -> CREATED, exakt 1 ny Brf', async () => {
    const candidate = await createPolicyReadyCandidate(4);
    const brfCountBefore = await prisma.brf.count();

    const result = await service.promote(candidate.id);
    if (result.brfId) createdBrfIds.push(result.brfId);

    expect(result.outcome).toBe('CREATED');
    expect(result.brfId).not.toBeNull();
    const brfCountAfter = await prisma.brf.count();
    expect(brfCountAfter).toBe(brfCountBefore + 1);
  });

  // DEL 35 #6: sharp gate omvärderas VID SKRIVÖGONBLICKET - INACTIVE blockerar trots APPROVE_FOR_PROMOTION.
  it('#6: INACTIVE (sourceStatus satt) blockerar promotion trots APPROVE_FOR_PROMOTION', async () => {
    const candidate = await createPolicyReadyCandidate(5, {
      sourceStatus: 'Avregistrerad - konkurs',
    });
    const result = await service.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('INACTIVE');
    const brfCount = await prisma.brf.count({
      where: { organisationNumber: candidate.organisationNumber! },
    });
    expect(brfCount).toBe(0);
  });

  // DEL 35 #7
  it('#7: geografisk CONFIRMED_OTHER_MUNICIPALITY blockerar promotion trots APPROVE_FOR_PROMOTION', async () => {
    const candidate = await createPolicyReadyCandidate(6, {
      geographicVerificationStatus:
        GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY,
    });
    const result = await service.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('BLOCKED_MUNICIPALITY_MISMATCH');
  });

  // DEL 35 #8: den centrala Policy C-principen - SCB-exkludering blockerar ALDRIG en explicit godkänd kandidat.
  it('#8: SCB_STATUS_POPULATION_EXCLUDED blockerar ALDRIG en explicit godkänd Policy C-kandidat', async () => {
    const candidate = await createPolicyReadyCandidate(7);
    await prisma.scbPopulationDiscrepancyCheck.create({
      data: {
        organisationNumber: candidate.organisationNumber!,
        municipalityCode: '0000',
        reasonCode: 'INACTIVE',
        reason: 'Inte längre verksam',
        detail: 'Test: SCB Företagsstatus != 1',
      },
    });
    const result = await service.promote(candidate.id);
    if (result.brfId) createdBrfIds.push(result.brfId);
    expect(result.outcome).toBe('CREATED');
  });

  // DEL 35 #9
  it('#9: ogiltigt organisationsnummer blockerar promotion', async () => {
    const candidate = await createPolicyReadyCandidate(8, {
      organisationNumber: null,
    });
    const result = await service.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('INVALID_ORGNR');
  });

  // DEL 35 #10
  it('#10: ett org.nr som redan matchar en befintlig Brf ger ALREADY_REGISTERED - länkar, skapar ALDRIG en dublett', async () => {
    const seed = 9;
    const orgNumber = uniqueOrgNumber(seed);
    const existingBrf = await prisma.brf.create({
      data: {
        organisationNumber: orgNumber,
        name: 'Redan registrerad testförening',
      },
    });
    createdBrfIds.push(existingBrf.id);
    const candidate = await createPolicyReadyCandidate(seed, {
      organisationNumber: orgNumber,
    });

    const brfCountBefore = await prisma.brf.count();
    const result = await service.promote(candidate.id);
    const brfCountAfter = await prisma.brf.count();

    expect(result.outcome).toBe('ALREADY_REGISTERED');
    expect(result.brfId).toBe(existingBrf.id);
    expect(brfCountAfter).toBe(brfCountBefore);
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.linkedBrfId).toBe(existingBrf.id);
  });

  // DEL 35 #11
  it('#11: samtidiga promotion-anrop för SAMMA kandidat skapar HÖGST EN Brf', async () => {
    const candidate = await createPolicyReadyCandidate(10);
    const [a, b, c] = await Promise.all([
      service.promote(candidate.id),
      service.promote(candidate.id),
      service.promote(candidate.id),
    ]);
    const outcomes = [a, b, c];
    for (const r of outcomes) if (r.brfId) createdBrfIds.push(r.brfId);
    const created = outcomes.filter((r) => r.outcome === 'CREATED');
    expect(created.length).toBe(1);
    const brfCount = await prisma.brf.count({
      where: { organisationNumber: candidate.organisationNumber! },
    });
    expect(brfCount).toBe(1);
  });

  // DEL 35 #12
  it('#12: upprepad promotion efter lyckad promotion är idempotent - 0 nya Brf, ALREADY_PROMOTED', async () => {
    const candidate = await createPolicyReadyCandidate(11);
    const first = await service.promote(candidate.id);
    if (first.brfId) createdBrfIds.push(first.brfId);
    expect(first.outcome).toBe('CREATED');

    const brfCountBefore = await prisma.brf.count();
    const second = await service.promote(candidate.id);
    const brfCountAfter = await prisma.brf.count();

    expect(second.outcome).toBe('ALREADY_PROMOTED');
    expect(second.brfId).toBe(first.brfId);
    expect(brfCountAfter).toBe(brfCountBefore);
  });

  // DEL 35 #13: en blockerad kandidat lämnar 0 mutationer.
  it('#13: en BLOCKED-utvärdering (rollback-ekvivalent) rör varken Brf eller candidate', async () => {
    const candidate = await createPolicyReadyCandidate(12, {
      promotionReviewDecision: 'KEEP_REVIEW',
    });
    const before = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    await service.promote(candidate.id);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(after.linkedBrfId).toBeNull();
    expect(after.candidateStatus).toBe(before.candidateStatus);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  // DEL 35 #14: fältallowlista.
  it('#14: skapad Brf innehåller ENDAST de tillåtna fälten - inga enrichment-fält gissas fram', async () => {
    const candidate = await createPolicyReadyCandidate(13, {
      address: 'Testgatan 1',
      postalCode: '41103',
      city: 'BRF082TestKommun',
      registrationDate: new Date('2015-01-01T00:00:00Z'),
    });
    const result = await service.promote(candidate.id);
    if (result.brfId) createdBrfIds.push(result.brfId);
    const brf = await prisma.brf.findUniqueOrThrow({
      where: { id: result.brfId! },
    });

    expect(brf.organisationNumber).toBe(candidate.organisationNumber);
    expect(brf.name).toBe(candidate.bolagsverketName);
    expect(brf.organisationForm).toBe(candidate.bolagsverketOrganisationForm);
    expect(brf.municipality).toBe(candidate.municipality);
    expect(brf.correspondenceStreet).toBe('Testgatan 1');
    expect(brf.correspondencePostalCode).toBe('41103');
    expect(brf.correspondencePostalCity).toBe('BRF082TestKommun');
    // Fält som ALDRIG ska kopieras från enrichment/andra källor - förblir null vid en ren promotion.
    expect(brf.website).toBeNull();
    expect(brf.email).toBeNull();
    expect(brf.apartmentCount).toBeNull();
    expect(brf.managingAgentId).toBeNull();
  });

  // DEL 35 #15: append-only proveniens.
  it('#15: promotion skapar BrfFieldEvidence som pekar på den REDAN BEFINTLIGA verifieringskällan - kandidatens egen SourceReference ändras aldrig', async () => {
    const candidate = await createPolicyReadyCandidate(14);
    const originalVerificationSourceReferenceId =
      candidate.verificationSourceReferenceId;
    const result = await service.promote(candidate.id);
    if (result.brfId) createdBrfIds.push(result.brfId);

    const evidence = await prisma.brfFieldEvidence.findMany({
      where: { brfId: result.brfId! },
    });
    expect(evidence.length).toBeGreaterThan(0);
    for (const e of evidence) {
      expect(e.sourceReferenceId).toBe(originalVerificationSourceReferenceId);
    }
    const sourceRefStillExists = await prisma.sourceReference.findUnique({
      where: { id: originalVerificationSourceReferenceId! },
    });
    expect(sourceRefStillExists).not.toBeNull();
  });

  // DEL 35 #16
  it('#16: candidate raderas ALDRIG vid promotion - finns kvar, länkad', async () => {
    const candidate = await createPolicyReadyCandidate(15);
    const result = await service.promote(candidate.id);
    if (result.brfId) createdBrfIds.push(result.brfId);

    const fresh = await prisma.brfCandidate.findUnique({
      where: { id: candidate.id },
    });
    expect(fresh).not.toBeNull();
    expect(fresh!.linkedBrfId).toBe(result.brfId);
    expect(fresh!.candidateStatus).toBe(BrfCandidateStatus.IMPORTED);
  });

  // DEL 35 #17
  it('#17: en promoverad kandidat räknas inte längre som unresolved', async () => {
    const service2 = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    const candidate = await createPolicyReadyCandidate(16);

    const beforeIds = await service2.getUnresolvedCandidateIds();
    expect(beforeIds).toContain(candidate.id);

    const result = await service.promote(candidate.id);
    if (result.brfId) createdBrfIds.push(result.brfId);

    const afterIds = await service2.getUnresolvedCandidateIds();
    expect(afterIds).not.toContain(candidate.id);
  });

  // DEL 35 #18
  it('#18: dry-run (promotion-preview) skapar 0 Brf och lämnar candidate helt orörd', async () => {
    const candidate = await createPolicyReadyCandidate(17);
    const before = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    const brfCountBefore = await prisma.brf.count();

    const dryRunResult = await service.dryRun(candidate.id);

    const brfCountAfter = await prisma.brf.count();
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });

    expect(dryRunResult.outcome).toBe('WOULD_PROMOTE');
    expect(brfCountAfter).toBe(brfCountBefore);
    expect(after.linkedBrfId).toBeNull();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it('dry-run rapporterar BLOCKED korrekt utan att skriva något', async () => {
    const candidate = await createPolicyReadyCandidate(18, {
      promotionReviewDecision: 'KEEP_REVIEW',
    });
    const dryRunResult = await service.dryRun(candidate.id);
    expect(dryRunResult.outcome).toBe('BLOCKED');
    expect(dryRunResult.blockReason).toBe('NOT_APPROVED_FOR_PROMOTION');
  });
});
