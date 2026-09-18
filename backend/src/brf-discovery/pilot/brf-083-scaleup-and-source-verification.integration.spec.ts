import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { CandidatePromotionService } from '../candidate-promotion.service';
import { classifyOrganisation } from '../verification/classify-bolagsverket-verification';
import { classifyActivityFromLookup } from '../../bolagsverket/activity-classification';
import { createBolagsverketSource } from '../../bolagsverket/provenance/bolagsverket-source';
import { classifyPromotionPolicy } from '../promotion-policy';
import { derivePromotionPolicyInput } from '../promotion-policy-signals';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  GeographicVerificationStatus,
  IdentityConfidence,
  SourceType,
} from '../../../generated/prisma/client';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';

/**
 * BRF-083 DEL C7: regressionstester för de två nya arbetsflödena denna
 * sprint byggde ovanpå redan existerande, testade primitiver:
 *
 * SPÅR A (scale-up-batch): `scaleup-batch.pilot.cli.ts` återanvänder
 * `PromotionReviewService.review()` + `CandidatePromotionService.promote()`
 * ORÖRDA (ingen ny write-path) - de scenarierna har redan fullständig
 * täckning i `candidate-promotion.integration.spec.ts` (BRF-082 #1-18/20)
 * och `promotion-review.integration.spec.ts` (BRF-081). Denna fils SPÅR
 * A-block täcker ENDAST det GENUINT nya: en sekventiell batch-loop-
 * simulering (flera kandidater i följd, samma mönster som skript et)
 * och tillståndsdrift UPPTÄCKT MELLAN review och promote inom en batch.
 *
 * SPÅR B (source-confirmation-verification): täcker den GENUINT nya
 * kompositionslogiken i `source-confirmation-verification.pilot.cli.ts`
 * - `classifyOrganisation()` + `classifyActivityFromLookup()` körda på
 * SAMMA syntetiska Bolagsverket-svar, med särskilt fokus på den
 * medvetet undvikna "tyst ACTIVE"-fällan (sourceStatus-härledning).
 * Inga riktiga nätverksanrop - syntetiska `BolagsverketOrganisation`-
 * objekt, exakt samma mönster som CLI:t konsumerar.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_830_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

function fakeOrganisation(
  overrides: Partial<BolagsverketOrganisation> & {
    organisationFormKod?: string | null;
  } = {},
): BolagsverketOrganisation {
  const { organisationFormKod, ...rest } = overrides;
  return {
    organisationNumber: '0000000000',
    rawOrganisationNumber: null,
    name: 'Bostadsrättsföreningen BRF-083 Test',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '2010-01-01',
    careOf: null,
    street: 'Testgatan 1',
    postalCode: '41103',
    postalCity: 'Göteborg',
    municipality: 'Göteborg',
    businessDescription: null,
    raw: {
      organisationsform: { kod: organisationFormKod ?? 'BRF' },
    },
    ...rest,
  };
}

describe('BRF-083: scale-up-batch och source-confirmation-verification (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let candidates: BrfCandidateService;
  let review: PromotionReviewService;
  let promotion: CandidatePromotionService;
  const createdCandidateIds: string[] = [];
  const createdBrfIds: string[] = [];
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
    promotion = new CandidatePromotionService(prisma, candidates);
  }, 30000);

  afterAll(async () => {
    const candidateIds = createdCandidateIds.filter(
      (id): id is string => id !== undefined,
    );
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
        description: 'BRF-083-test-verifiering',
      },
    });
    createdSourceIds.push(source.id);
    const sourceRef = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'test-verifiering' },
    });
    createdSourceReferenceIds.push(sourceRef.id);
    return sourceRef.id;
  }

  async function createPolicyReadyCandidate(
    seed: number,
    overrides: Record<string, unknown> = {},
  ) {
    const verificationSourceReferenceId =
      await createVerificationSourceReference();
    const candidate = await prisma.brfCandidate.create({
      data: {
        organisationNumber: uniqueOrgNumber(seed),
        name: `Brf BRF-083 Testförening ${seed}`,
        municipality: 'BRF083TestKommun',
        candidateStatus: BrfCandidateStatus.PENDING,
        identityConfidence: IdentityConfidence.VERY_HIGH,
        bolagsverketName: `Bostadsrättsföreningen BRF-083 Testförening ${seed}`,
        bolagsverketOrganisationForm: 'Bostadsrättsförening',
        geographicVerificationStatus:
          GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
        verificationOutcome: BrfCandidateVerificationOutcome.VERIFIED_BRF,
        verificationSourceReferenceId,
        sourceStatus: null,
        verifiedAt: new Date(),
        svenskBrfObservedAt: new Date(),
        ...overrides,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  // ===== SPÅR A: batch-loop-mönstret =====

  it('SPÅR A: en sekventiell batch-loop (review+promote per kandidat, samma primitiver som scaleup-batch.pilot.cli.ts) skapar exakt N Brf, 0 dubbletter', async () => {
    const seeds = [101, 102, 103];
    const created = await Promise.all(
      seeds.map((s) =>
        createPolicyReadyCandidate(s, { promotionReviewDecision: null }),
      ),
    );
    for (const c of created) {
      await review.review(
        c.id,
        'APPROVE_FOR_PROMOTION',
        'BRF-083 batch-loop-test',
        undefined,
      );
      const result = await promotion.promote(c.id);
      expect(result.outcome).toBe('CREATED');
      if (result.brfId) createdBrfIds.push(result.brfId);
    }
    const orgNumbers = created.map((c) => c.organisationNumber!);
    const brfCount = await prisma.brf.count({
      where: { organisationNumber: { in: orgNumbers } },
    });
    expect(brfCount).toBe(seeds.length);
  });

  it('SPÅR A: tillståndsdrift MELLAN review och promote (inom samma batch-iteration) blockerar promotion - candidate förblir ogranskad-till-Brf, ingen ny rad skapas', async () => {
    const candidate = await createPolicyReadyCandidate(104, {
      promotionReviewDecision: null,
    });
    await review.review(
      candidate.id,
      'APPROVE_FOR_PROMOTION',
      'BRF-083 batch-loop-test',
      undefined,
    );
    // Simulerar drift EFTER review, FÖRE promote (samma DEL A4/A9-scenario
    // som en riktig batch måste tåla utan att smyga in en dublett).
    await prisma.brfCandidate.update({
      where: { id: candidate.id },
      data: { sourceStatus: 'Avregistrerad - konkurs' },
    });
    const result = await promotion.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('INACTIVE');
    const brfCount = await prisma.brf.count({
      where: { organisationNumber: candidate.organisationNumber! },
    });
    expect(brfCount).toBe(0);
  });

  // ===== SPÅR B: identitets-/aktivitetsverifiering =====

  it('SPÅR B: VERIFIED_BRF + ACTIVE (inget avregistrerings-status) -> sourceStatus skrivs explicit till null, INTE lämnad implicit', async () => {
    const candidate = await createPolicyReadyCandidate(105, {
      verificationOutcome: null,
      verifiedAt: null,
      sourceStatus: null,
    });
    const org = fakeOrganisation({
      rawOrganisationNumber: candidate.organisationNumber,
      status: null,
    });
    const identity = classifyOrganisation(candidate.organisationNumber!, org);
    const activity = classifyActivityFromLookup(candidate.organisationNumber!, {
      ok: true,
      organisation: org,
    });
    expect(identity.outcome).toBe('VERIFIED_BRF');
    expect(activity.status).toBe('ACTIVE');

    await createBolagsverketSource(prisma, {
      organisationNumber: candidate.organisationNumber!,
      requestUrl: `bolagsverket://organisationer/${candidate.organisationNumber}`,
      fetchedAt: new Date(),
      excerpt: 'BRF-083-test',
    }).then(({ sourceId, sourceReferenceId }) => {
      createdSourceIds.push(sourceId);
      createdSourceReferenceIds.push(sourceReferenceId);
    });

    await prisma.brfCandidate.update({
      where: { id: candidate.id },
      data: {
        verificationOutcome: identity.outcome,
        sourceStatus:
          activity.status === 'INACTIVE' ? activity.rawStatus : null,
        verifiedAt: new Date(),
      },
    });
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.verificationOutcome).toBe('VERIFIED_BRF');
    expect(fresh.sourceStatus).toBeNull();
  });

  it('SPÅR B: VERIFIED_BRF + INACTIVE (avregistrerad) -> sourceStatus skrivs till den RÅA avregistreringstexten, ALDRIG tyst null (undviker den kända "tyst ACTIVE"-fällan)', async () => {
    const candidate = await createPolicyReadyCandidate(106, {
      verificationOutcome: null,
      verifiedAt: null,
      sourceStatus: null,
    });
    const org = fakeOrganisation({
      rawOrganisationNumber: candidate.organisationNumber,
      status: 'Avregistrerad - konkurs',
    });
    const identity = classifyOrganisation(candidate.organisationNumber!, org);
    const activity = classifyActivityFromLookup(candidate.organisationNumber!, {
      ok: true,
      organisation: org,
    });
    expect(identity.outcome).toBe('VERIFIED_BRF');
    expect(activity.status).toBe('INACTIVE');
    expect(activity.rawStatus).toBe('Avregistrerad - konkurs');

    await prisma.brfCandidate.update({
      where: { id: candidate.id },
      data: {
        verificationOutcome: identity.outcome,
        sourceStatus:
          activity.status === 'INACTIVE' ? activity.rawStatus : null,
        verifiedAt: new Date(),
      },
    });
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.sourceStatus).toBe('Avregistrerad - konkurs');

    // Reklassificering EFTER verifiering: ska nu blockeras av INACTIVE,
    // ALDRIG felaktigt tolkas som redo för granskning/promotion.
    const liveBrfOrgNumbers = await candidates.getLiveBrfOrgNumbers();
    const policyInput = derivePromotionPolicyInput(
      fresh,
      liveBrfOrgNumbers,
      null,
    );
    const classification = classifyPromotionPolicy(policyInput);
    expect(classification.result).toBe('BLOCKED');
    expect(classification.blockedReason).toBe('INACTIVE');
  });

  it('SPÅR B: identitetskonflikt skriver ENDAST verificationOutcome+verifiedAt - övriga bolagsverket*/sourceStatus-fält förblir helt orörda', async () => {
    const candidate = await createPolicyReadyCandidate(107, {
      verificationOutcome: null,
      verifiedAt: null,
      sourceStatus: null,
      bolagsverketStreet: null,
    });
    const org = fakeOrganisation({
      rawOrganisationNumber: '9999999999',
      street: 'Ett helt annat gatunamn 99',
    });
    const activity = classifyActivityFromLookup(candidate.organisationNumber!, {
      ok: true,
      organisation: org,
    });
    expect(activity.status).toBe('IDENTITY_CONFLICT');

    // Exakt samma, smala skrivning som CLI:t gör vid IDENTITY_CONFLICT.
    await prisma.brfCandidate.update({
      where: { id: candidate.id },
      data: {
        verificationOutcome: BrfCandidateVerificationOutcome.IDENTITY_CONFLICT,
        verifiedAt: new Date(),
      },
    });
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.verificationOutcome).toBe('IDENTITY_CONFLICT');
    expect(fresh.bolagsverketStreet).toBeNull();
    expect(fresh.sourceStatus).toBeNull();
  });

  it('SPÅR B: identitetsverifiering (identity confirmation) sätter ALDRIG promotionReviewDecision - verifiering och granskningsgodkännande förblir helt separata lager', async () => {
    const candidate = await createPolicyReadyCandidate(108, {
      verificationOutcome: null,
      verifiedAt: null,
      sourceStatus: null,
      promotionReviewDecision: null,
    });
    const org = fakeOrganisation({
      rawOrganisationNumber: candidate.organisationNumber,
      status: null,
    });
    const identity = classifyOrganisation(candidate.organisationNumber!, org);
    await prisma.brfCandidate.update({
      where: { id: candidate.id },
      data: { verificationOutcome: identity.outcome, verifiedAt: new Date() },
    });
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.promotionReviewDecision).toBeNull();
    // En verifierad men ogranskad kandidat kan därför INTE promoveras.
    const result = await promotion.promote(candidate.id);
    expect(result.outcome).toBe('BLOCKED');
    expect(result.blockReason).toBe('NOT_APPROVED_FOR_PROMOTION');
  });

  it('SPÅR B: NOT_BRF (redan avgjort negativt resultat) klassificeras korrekt som BLOCKED, aldrig som redo för granskning', async () => {
    const candidate = await createPolicyReadyCandidate(109, {
      verificationOutcome: BrfCandidateVerificationOutcome.NOT_BRF,
      verifiedAt: new Date(),
      sourceStatus: null,
    });
    const liveBrfOrgNumbers = await candidates.getLiveBrfOrgNumbers();
    const policyInput = derivePromotionPolicyInput(
      candidate,
      liveBrfOrgNumbers,
      null,
    );
    const classification = classifyPromotionPolicy(policyInput);
    expect(classification.result).toBe('BLOCKED');
  });

  it('SPÅR B: en lyckad verifiering (VERIFIED_BRF+ACTIVE) med alla övriga Policy C-grindar redan gröna omklassificerar kandidaten BORT FRÅN SOURCE_CONFIRMATION_REQUIRED, in i MANUAL_REVIEW - reklassificeringen fungerar end-to-end', async () => {
    // Startläge: exakt den situation SOURCE_CONFIRMATION_REQUIRED beskriver -
    // identitet aldrig kontrollerad (verifieringsutfall null).
    const candidate = await createPolicyReadyCandidate(110, {
      verificationOutcome: null,
      verifiedAt: null,
      sourceStatus: null,
    });
    const liveBrfOrgNumbers = await candidates.getLiveBrfOrgNumbers();
    const before = classifyPromotionPolicy(
      derivePromotionPolicyInput(candidate, liveBrfOrgNumbers, null),
    );
    expect(before.result).toBe('BLOCKED');
    expect(before.blockedReason).toBe('SOURCE_CONFIRMATION_REQUIRED');

    const org = fakeOrganisation({
      rawOrganisationNumber: candidate.organisationNumber,
      status: null,
    });
    const identity = classifyOrganisation(candidate.organisationNumber!, org);
    const activity = classifyActivityFromLookup(candidate.organisationNumber!, {
      ok: true,
      organisation: org,
    });
    await prisma.brfCandidate.update({
      where: { id: candidate.id },
      data: {
        verificationOutcome: identity.outcome,
        sourceStatus:
          activity.status === 'INACTIVE' ? activity.rawStatus : null,
        verifiedAt: new Date(),
      },
    });
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    const after = classifyPromotionPolicy(
      derivePromotionPolicyInput(fresh, liveBrfOrgNumbers, null),
    );
    expect(after.result).toBe('MANUAL_REVIEW');
    expect(after.blockedReason).toBeNull();
  });

  it('SPÅR B: provenance är append-only - en ny Bolagsverket-verifiering skapar en NY Source/SourceReference, rör aldrig en tidigare skapad', async () => {
    const first = await createBolagsverketSource(prisma, {
      organisationNumber: uniqueOrgNumber(111),
      requestUrl: 'bolagsverket://organisationer/test-111',
      fetchedAt: new Date('2026-01-01T00:00:00Z'),
      excerpt: 'första verifieringen',
    });
    createdSourceIds.push(first.sourceId);
    createdSourceReferenceIds.push(first.sourceReferenceId);

    const second = await createBolagsverketSource(prisma, {
      organisationNumber: uniqueOrgNumber(111),
      requestUrl: 'bolagsverket://organisationer/test-111',
      fetchedAt: new Date('2026-02-01T00:00:00Z'),
      excerpt: 'andra verifieringen (omkontroll)',
    });
    createdSourceIds.push(second.sourceId);
    createdSourceReferenceIds.push(second.sourceReferenceId);

    expect(second.sourceId).not.toBe(first.sourceId);
    expect(second.sourceReferenceId).not.toBe(first.sourceReferenceId);
    const firstStillExists = await prisma.sourceReference.findUnique({
      where: { id: first.sourceReferenceId },
    });
    expect(firstStillExists).not.toBeNull();
    expect(firstStillExists!.excerpt).toBe('första verifieringen');
  });
});
