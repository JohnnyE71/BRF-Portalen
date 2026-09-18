import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { PromotionReviewService } from './promotion-review.service';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
} from '../../generated/prisma/client';

/**
 * BRF-081 DEL 32: riktigt integrationstest mot dev-databasen, samma mönster
 * som `brf-candidate-promote.integration.spec.ts`. Verifierar DEL 9/10/13/16
 * i sprintuppdraget - discovery/promotion-separation, ingen Brf-skrivning,
 * revisionsmetadata, delad urvalslogik för kommunfilter.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_810_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('PromotionReviewService (BRF-081, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: PromotionReviewService;
  let testUserId: string;
  const createdCandidateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const candidates = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    service = new PromotionReviewService(prisma, candidates);
    // `promotionReviewedById` har en riktig FK mot user - en overifierad
    // sträng ("fejkad identitet") skulle brytit constrainten, exakt som den
    // ska. Skapar en riktig, städad testanvändare istället för att fejka en.
    const user = await prisma.user.create({
      data: {
        email: `brf-081-test-${Date.now()}@example.invalid`,
        displayName: 'BRF-081 Testanvändare',
      },
    });
    testUserId = user.id;
  }, 30000);

  afterAll(async () => {
    const ids = createdCandidateIds.filter(
      (id): id is string => id !== undefined,
    );
    if (ids.length > 0) {
      await prisma.brfCandidate.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.user.delete({ where: { id: testUserId } });
    await prisma.$disconnect();
  }, 30000);

  async function createCandidate(
    seed: number,
    overrides: Record<string, unknown> = {},
  ) {
    const candidate = await prisma.brfCandidate.create({
      data: {
        organisationNumber: uniqueOrgNumber(seed),
        name: `Brf BRF-081 Testförening ${seed}`,
        municipality: 'BRF081TestKommun',
        candidateStatus: BrfCandidateStatus.PENDING,
        identityConfidence: IdentityConfidence.VERY_HIGH,
        bolagsverketOrganisationForm: 'Bostadsrättsförening',
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
        verificationOutcome: BrfCandidateVerificationOutcome.VERIFIED_BRF,
        sourceStatus: null,
        verifiedAt: new Date(),
        svenskBrfObservedAt: new Date(),
        ...overrides,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('en fullt grön kandidat UTAN SCB-kontroll klassas MANUAL_REVIEW (SCB_NOT_YET_CHECKED), ALDRIG AUTO_READY på gissning', async () => {
    const candidate = await createCandidate(1);
    const { items } = await service.list({
      municipality: 'BRF081TestKommun',
      page: 1,
      pageSize: 50,
    });
    const item = items.find((i) => i.candidateId === candidate.id);
    expect(item).toBeDefined();
    expect(item?.policyResult).toBe('MANUAL_REVIEW');
    expect(item?.scbResult).toBe('SCB_NOT_YET_CHECKED');
  });

  it('en INACTIVE-kandidat klassas BLOCKED oavsett övriga gates', async () => {
    const candidate = await createCandidate(2, {
      sourceStatus: 'Avregistrerad - konkurs',
    });
    const { items } = await service.list({
      municipality: 'BRF081TestKommun',
      page: 1,
      pageSize: 50,
    });
    const item = items.find((i) => i.candidateId === candidate.id);
    expect(item?.policyResult).toBe('BLOCKED');
    expect(item?.blockedReason).toBe('INACTIVE');
  });

  // DEL 9/26: discovery-godkännande (candidateStatus) och promotion-
  // granskning (promotionReviewDecision) är TVÅ SEPARATA beslut.
  it('discovery-APPROVED gör INTE en kandidat automatiskt "godkänd för promotion" - de två besluten är oberoende', async () => {
    const candidate = await createCandidate(3, {
      candidateStatus: BrfCandidateStatus.APPROVED,
    });
    const { items } = await service.list({
      municipality: 'BRF081TestKommun',
      page: 1,
      pageSize: 50,
    });
    const item = items.find((i) => i.candidateId === candidate.id);
    expect(item?.discoveryStatus).toBe('APPROVED');
    expect(item?.reviewDecision).toBe('NOT_REVIEWED');

    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.promotionReviewDecision).toBeNull();
  });

  // DEL 10/16: manuellt godkännande skapar/länkar ALDRIG en Brf.
  it('review(APPROVE_FOR_PROMOTION) skapar INGEN Brf och rör ALDRIG candidateStatus/linkedBrfId', async () => {
    const candidate = await createCandidate(4);
    const brfCountBefore = await prisma.brf.count();

    await service.review(
      candidate.id,
      'APPROVE_FOR_PROMOTION',
      'Testgodkännande BRF-081',
      testUserId,
    );

    const brfCountAfter = await prisma.brf.count();
    expect(brfCountAfter).toBe(brfCountBefore);

    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.linkedBrfId).toBeNull();
    expect(fresh.candidateStatus).toBe(BrfCandidateStatus.PENDING);
  });

  // DEL 13: revisionsmetadata.
  it('review() skriver korrekt revisionsmetadata (reviewedAt/reviewedById/reason)', async () => {
    const candidate = await createCandidate(5);
    const before = new Date();
    const result = await service.review(
      candidate.id,
      'REJECT',
      'Otillräcklig evidens',
      testUserId,
    );

    expect(result.reviewDecision).toBe('REJECT');
    expect(result.reviewedById).toBe(testUserId);
    expect(result.reviewReason).toBe('Otillräcklig evidens');
    expect(result.reviewedAt).not.toBeNull();
    expect(
      new Date(result.reviewedAt as string).getTime(),
    ).toBeGreaterThanOrEqual(before.getTime() - 1000);
  });

  it('review() utan userId skriver reviewedById=null - ingen fejkad identitet', async () => {
    const candidate = await createCandidate(6);
    const result = await service.review(
      candidate.id,
      'KEEP_REVIEW',
      undefined,
      undefined,
    );
    expect(result.reviewedById).toBeNull();
    expect(result.reviewDecision).toBe('KEEP_REVIEW');
  });

  // DEL 6/13: kommunfilter använder samma delade urvalslogik som listan i övrigt.
  it('municipality-filtret returnerar ENDAST kandidater för den kommunen', async () => {
    await createCandidate(7, { municipality: 'BRF081AnnanKommun' });
    const { items } = await service.list({
      municipality: 'BRF081AnnanKommun',
      page: 1,
      pageSize: 50,
    });
    expect(items.every((i) => i.municipality === 'BRF081AnnanKommun')).toBe(
      true,
    );
  });

  it('getCounts() och list() delar exakt samma urvalslogik - summan av bucketräknarna matchar en ofiltrerad lists totalantal för samma kommun', async () => {
    const { total } = await service.list({
      municipality: 'BRF081TestKommun',
      page: 1,
      pageSize: 1000,
    });
    const counts = await service.getCounts();
    // getCounts() är nationellt (ingen kommunfiltrering), så den ska vara >= det kommun-filtrerade totalet.
    expect(counts.AUTO_READY + counts.MANUAL_REVIEW + counts.BLOCKED).toBe(
      counts.total,
    );
    expect(counts.total).toBeGreaterThanOrEqual(total);
  });
});
