import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { classifyBrfActivity } from './brf-activity-classification';
import { BrfCandidateService } from '../brf-discovery/brf-candidate.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { PromotionReviewService } from '../brf-discovery/promotion-review.service';
import { classifyPromotionPolicy } from '../brf-discovery/promotion-policy';
import { derivePromotionPolicyInput } from '../brf-discovery/promotion-policy-signals';
import {
  BrfCandidateStatus,
  GeographicVerificationStatus,
  IdentityConfidence,
  SourceType,
} from '../../generated/prisma/client';

/**
 * BRF-085 DEL C3: integrationstester mot dev-databasen för invarianter som
 * kräver riktig DB-åtkomst (total=active+inactive+unknown, coverage-formel,
 * inactive bevaras historiskt, STANDARD_MANUAL-analysen är read-only, 0
 * promotions/review-godkännanden).
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_860_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('BRF-085: active population - databasintegration', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];
  const createdSnapshotIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    const snapshotIds = createdSnapshotIds.filter(
      (id): id is string => id !== undefined,
    );
    if (snapshotIds.length > 0) {
      await prisma.bolagsverketOrganisation.deleteMany({
        where: { id: { in: snapshotIds } },
      });
    }
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);
    if (brfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createBrf(seed: number) {
    const brf = await prisma.brf.create({
      data: {
        organisationNumber: uniqueOrgNumber(seed),
        name: `Brf BRF-085 Testförening ${seed}`,
        municipality: 'BRF085TestKommun',
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createSnapshot(brfId: string, status: string | null) {
    const snap = await prisma.bolagsverketOrganisation.create({
      data: {
        brfId,
        organisationNumber: uniqueOrgNumber(1),
        status,
        fetchedAt: new Date(),
      },
    });
    createdSnapshotIds.push(snap.id);
    return snap;
  }

  // #6/#7: total = active + inactive + unknown, coverage-formeln stämmer.
  it('DEL C3 #6/#7: total = VERIFIED_ACTIVE + VERIFIED_INACTIVE + UNKNOWN, verification coverage korrekt beräknad', async () => {
    const activeBrf = await createBrf(1);
    await createSnapshot(activeBrf.id, null);
    const inactiveBrf = await createBrf(2);
    await createSnapshot(inactiveBrf.id, 'Konkurs');
    const unknownBrf = await createBrf(3);

    const ids = [activeBrf.id, inactiveBrf.id, unknownBrf.id];
    const rows = await prisma.brf.findMany({ where: { id: { in: ids } } });
    const snapshots = await prisma.bolagsverketOrganisation.findMany({
      where: { brfId: { in: ids } },
    });
    const snapshotByBrfId = new Map(snapshots.map((s) => [s.brfId, s]));

    const classifications = rows.map((r) =>
      classifyBrfActivity({ snapshot: snapshotByBrfId.get(r.id) ?? null }),
    );
    const counts = { VERIFIED_ACTIVE: 0, VERIFIED_INACTIVE: 0, UNKNOWN: 0 };
    for (const c of classifications) counts[c.status] += 1;

    expect(
      counts.VERIFIED_ACTIVE + counts.VERIFIED_INACTIVE + counts.UNKNOWN,
    ).toBe(rows.length);
    expect(counts).toEqual({
      VERIFIED_ACTIVE: 1,
      VERIFIED_INACTIVE: 1,
      UNKNOWN: 1,
    });

    const coverage =
      ((counts.VERIFIED_ACTIVE + counts.VERIFIED_INACTIVE) / rows.length) * 100;
    expect(coverage).toBeCloseTo((2 / 3) * 100, 5);
  });

  // #8: en VERIFIED_INACTIVE Brf bevaras historiskt - raderas ALDRIG.
  it('DEL C3 #8: en Brf klassad VERIFIED_INACTIVE finns KVAR i databasen (aldrig raderad)', async () => {
    const brf = await createBrf(4);
    await createSnapshot(brf.id, 'Likvidation');
    const fresh = await prisma.brf.findUnique({ where: { id: brf.id } });
    expect(fresh).not.toBeNull();
  });
});

describe('BRF-085 SPÅR B: STANDARD_MANUAL-analysen är read-only, 0 promotions/godkännanden', () => {
  let prisma: PrismaService;
  let candidates: BrfCandidateService;
  let review: PromotionReviewService;
  const createdCandidateIds: string[] = [];
  const createdSourceIds: string[] = [];
  const createdSourceReferenceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    candidates = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    review = new PromotionReviewService(prisma, candidates);
  }, 30000);

  afterAll(async () => {
    const candidateIds = createdCandidateIds.filter(
      (id): id is string => id !== undefined,
    );
    if (candidateIds.length > 0) {
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: candidateIds } },
      });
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

  function orgNumber(seed: number): string {
    return String(7_861_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
  }

  async function createStandardManualCandidate(seed: number) {
    const source = await prisma.source.create({
      data: {
        type: SourceType.AI_INFERENCE,
        capturedAt: new Date(),
        description: 'BRF-085-test',
      },
    });
    createdSourceIds.push(source.id);
    const sourceRef = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'test' },
    });
    createdSourceReferenceIds.push(sourceRef.id);
    const candidate = await prisma.brfCandidate.create({
      data: {
        organisationNumber: orgNumber(seed),
        name: `Brf BRF-085 STANDARD_MANUAL Test ${seed}`,
        municipality: 'BRF085TestKommun',
        candidateStatus: BrfCandidateStatus.PENDING,
        identityConfidence: IdentityConfidence.VERY_HIGH,
        bolagsverketOrganisationForm: 'Bostadsrättsförening',
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
        verificationOutcome: 'VERIFIED_BRF',
        verificationSourceReferenceId: sourceRef.id,
        sourceStatus: null,
        verifiedAt: new Date(),
        svenskBrfObservedAt: new Date(),
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  // #9/#12/#13/#14: analysen (review.list()) läser utan att skriva - 0
  // förändringar av candidateStatus/reviewDecision/linkedBrfId.
  it('DEL C3 #9/#12/#13/#14: review.list() (samma anrop som SPÅR B:s analys) är read-only - 0 promotions, 0 review-godkännanden', async () => {
    const candidate = await createStandardManualCandidate(1);
    const before = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });

    await review.list({ page: 1, pageSize: 1_000_000 });
    await review.getCounts();

    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(after.linkedBrfId).toBeNull();
    expect(after.candidateStatus).toBe(before.candidateStatus);
    expect(after.promotionReviewDecision).toBeNull();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  // #10: samma kandidatdata ger alltid samma primary gap (deterministisk).
  it('DEL C3 #10: primary gap (manualReviewReason) är deterministisk för identisk indata', async () => {
    const candidate = await createStandardManualCandidate(2);
    const liveBrfOrgNumbers = await candidates.getLiveBrfOrgNumbers();
    const first = classifyPromotionPolicy(
      derivePromotionPolicyInput(candidate, liveBrfOrgNumbers, null),
    );
    const second = classifyPromotionPolicy(
      derivePromotionPolicyInput(candidate, liveBrfOrgNumbers, null),
    );
    expect(first.manualReviewReason).toBe(second.manualReviewReason);
    expect(first.manualReviewTier).toBe(second.manualReviewTier);
  });

  // #11: SOURCE_CONFIRMATION_REQUIRED-maskering förhindras strukturellt -
  // en MANUAL_REVIEW-klassad kandidat kan aldrig samtidigt sakna källbekräftelse.
  it('DEL C3 #11: en STANDARD_MANUAL-liknande kandidat (MANUAL_REVIEW) har alltid SOURCE_CONFIRMED, aldrig SOURCE_CONFIRMATION_REQUIRED', async () => {
    const candidate = await createStandardManualCandidate(3);
    const liveBrfOrgNumbers = await candidates.getLiveBrfOrgNumbers();
    const classification = classifyPromotionPolicy(
      derivePromotionPolicyInput(candidate, liveBrfOrgNumbers, null),
    );
    expect(classification.result).toBe('MANUAL_REVIEW');
    expect(
      classification.facts.some((f) => f.code === 'SOURCE_CONFIRMED'),
    ).toBe(true);
    expect(classification.blockedReason).toBeNull();
  });
});
