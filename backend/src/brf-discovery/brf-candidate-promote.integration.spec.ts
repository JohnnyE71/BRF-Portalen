import 'dotenv/config';
import { UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  SourceType,
} from '../../generated/prisma/client';

/**
 * BRF-021A DEL 11: promote() - den enda koden i systemet som får skapa/länka
 * en Brf FRÅN en BrfCandidate. Riktigt integrationstest mot dev-databasen,
 * samma mönster som brf-discovery.integration.spec.ts.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_100_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('BrfCandidateService.promote() (BRF-021A, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfCandidateService;
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];
  const createdSourceReferenceIds: string[] = [];
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdSourceReferenceIds.length > 0) {
      await prisma.sourceReference.deleteMany({
        where: { id: { in: createdSourceReferenceIds } },
      });
    }
    if (createdSourceIds.length > 0) {
      await prisma.source.deleteMany({
        where: { id: { in: createdSourceIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  /** Skapar en Source+SourceReference som en fejkad Bolagsverket-verifiering (§13 - riktiga FK, ingen polymorf provenance). */
  async function createVerificationSourceReference(): Promise<string> {
    const source = await prisma.source.create({
      data: {
        type: SourceType.AI_INFERENCE,
        capturedAt: new Date(),
        description: 'BRF-021A-test-verifiering',
      },
    });
    createdSourceIds.push(source.id);
    const sourceRef = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'test-verifiering' },
    });
    createdSourceReferenceIds.push(sourceRef.id);
    return sourceRef.id;
  }

  async function createTestCandidate(overrides: {
    seed: number;
    candidateStatus?: BrfCandidateStatus;
    verificationOutcome?: BrfCandidateVerificationOutcome | null;
    organisationNumber?: string | null;
    nameConflict?: boolean;
    linkedBrfId?: string | null;
    withVerificationSource?: boolean;
    bolagsverketName?: string | null;
    bolagsverketOrganisationForm?: string | null;
  }) {
    const orgNumber =
      overrides.organisationNumber === undefined
        ? uniqueOrgNumber(overrides.seed)
        : overrides.organisationNumber;
    const verificationSourceReferenceId = overrides.withVerificationSource
      ? await createVerificationSourceReference()
      : null;
    const candidate = await prisma.brfCandidate.create({
      data: {
        name: `Brf Promote-test ${overrides.seed}`,
        organisationNumber: orgNumber,
        municipality: 'Testkommun-Promote',
        candidateStatus:
          overrides.candidateStatus ?? BrfCandidateStatus.APPROVED,
        verificationOutcome:
          overrides.verificationOutcome === undefined
            ? BrfCandidateVerificationOutcome.VERIFIED_BRF
            : overrides.verificationOutcome,
        nameConflict: overrides.nameConflict ?? false,
        linkedBrfId: overrides.linkedBrfId ?? null,
        verificationSourceReferenceId,
        bolagsverketName:
          overrides.bolagsverketName ??
          `Bostadsrättsföreningen Promote-test ${overrides.seed}`,
        bolagsverketOrganisationForm:
          overrides.bolagsverketOrganisationForm ?? 'Bostadsrättsförening',
        reviewedAt: new Date(),
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('PENDING kan inte promoveras', async () => {
    const seed = Date.now() + 1;
    const candidate = await createTestCandidate({
      seed,
      candidateStatus: BrfCandidateStatus.PENDING,
    });
    await expect(service.promote(candidate.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
    const brfCount = await prisma.brf.count({
      where: { organisationNumber: candidate.organisationNumber! },
    });
    expect(brfCount).toBe(0);
  });

  it('REJECTED kan inte promoveras', async () => {
    const seed = Date.now() + 2;
    const candidate = await createTestCandidate({
      seed,
      candidateStatus: BrfCandidateStatus.REJECTED,
    });
    await expect(service.promote(candidate.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('APPROVED men INTE Bolagsverket-verifierad (t.ex. NOT_FOUND) kan inte promoveras', async () => {
    const seed = Date.now() + 3;
    const candidate = await createTestCandidate({
      seed,
      candidateStatus: BrfCandidateStatus.APPROVED,
      verificationOutcome: BrfCandidateVerificationOutcome.NOT_FOUND,
    });
    await expect(service.promote(candidate.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('APPROVED + VERIFIED_BRF men med olöst namnkonflikt kan inte promoveras', async () => {
    const seed = Date.now() + 4;
    const candidate = await createTestCandidate({ seed, nameConflict: true });
    await expect(service.promote(candidate.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('APPROVED + VERIFIED_BRF utan giltigt organisationsnummer kan inte promoveras, och lämnar inget halvfärdigt tillstånd', async () => {
    const seed = Date.now() + 5;
    const candidate = await createTestCandidate({
      seed,
      organisationNumber: null,
    });
    await expect(service.promote(candidate.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.candidateStatus).toBe(BrfCandidateStatus.APPROVED);
    expect(fresh.linkedBrfId).toBeNull();
  });

  it('APPROVED + VERIFIED_BRF kan promoveras och skapar exakt en Brf, länkad via linkedBrfId', async () => {
    const seed = Date.now() + 6;
    const candidate = await createTestCandidate({
      seed,
      withVerificationSource: true,
    });
    const brfCountBefore = await prisma.brf.count();

    const result = await service.promote(candidate.id);
    createdBrfIds.push(result.linkedBrf!.id);

    expect(result.promotionOutcome).toBe('CREATED');
    expect(result.candidateStatus).toBe(BrfCandidateStatus.IMPORTED);
    expect(result.linkedBrfId).not.toBeNull();
    expect(result.linkedBrf?.name).toBe(candidate.bolagsverketName);

    const brfCountAfter = await prisma.brf.count();
    expect(brfCountAfter).toBe(brfCountBefore + 1);

    const brf = await prisma.brf.findUniqueOrThrow({
      where: { id: result.linkedBrfId! },
    });
    // §DEL 2: officiellt namn/organisationsform = Bolagsverkets verifierade
    // värde, ALDRIG källans egen (overifierade) text.
    expect(brf.name).toBe(candidate.bolagsverketName);
    expect(brf.organisationForm).toBe(candidate.bolagsverketOrganisationForm);
    expect(brf.organisationNumber).toBe(candidate.organisationNumber);
    expect(brf.status).toBeNull();
    expect(brf.businessDescription).toBeNull();

    // kandidaten bevaras - raderas ALDRIG (§20).
    const fresh = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(fresh.candidateStatus).toBe(BrfCandidateStatus.IMPORTED);
    expect(fresh.linkedBrfId).toBe(brf.id);

    // fältnivå-evidens skriven för Bolagsverket-källan (§11).
    const evidence = await prisma.brfFieldEvidence.findMany({
      where: { brfId: brf.id },
    });
    expect(evidence.map((e) => e.fieldName).sort()).toEqual(
      ['NAME', 'ORGANISATION_FORM'].sort(),
    );
    expect(evidence.every((e) => e.dataQuality === 'VERIFIED')).toBe(true);
  });

  it('ett andra promote()-anrop på samma redan promoverade kandidat skapar ingen dubblett (idempotent)', async () => {
    const seed = Date.now() + 7;
    const candidate = await createTestCandidate({
      seed,
      withVerificationSource: true,
    });

    const first = await service.promote(candidate.id);
    createdBrfIds.push(first.linkedBrf!.id);
    const brfCountAfterFirst = await prisma.brf.count();

    const second = await service.promote(candidate.id);
    const brfCountAfterSecond = await prisma.brf.count();

    expect(second.promotionOutcome).toBe('ALREADY_EXISTS_LINKED');
    expect(second.linkedBrfId).toBe(first.linkedBrfId);
    expect(brfCountAfterSecond).toBe(brfCountAfterFirst);
  });

  it('en kandidat vars organisationsnummer redan finns på en befintlig Brf länkas säkert istället för att skapa en dubblett', async () => {
    const seed = Date.now() + 8;
    const orgNumber = uniqueOrgNumber(seed);
    const existingBrf = await prisma.brf.create({
      data: {
        name: 'Brf Redan Befintlig (promote-test)',
        organisationNumber: orgNumber,
      },
    });
    createdBrfIds.push(existingBrf.id);

    const candidate = await createTestCandidate({
      seed,
      organisationNumber: orgNumber,
      withVerificationSource: true,
    });
    const brfCountBefore = await prisma.brf.count();

    const result = await service.promote(candidate.id);

    expect(result.promotionOutcome).toBe('ALREADY_EXISTS_LINKED');
    expect(result.linkedBrfId).toBe(existingBrf.id);
    const brfCountAfter = await prisma.brf.count();
    expect(brfCountAfter).toBe(brfCountBefore);

    // ingen evidens skrevs - ingen ny Brf skapades att koppla den till.
    const evidence = await prisma.brfFieldEvidence.findMany({
      where: { brfId: existingBrf.id },
    });
    expect(evidence).toHaveLength(0);
  });

  it('en Brf skapad via promote() är synlig för samma fråga som GET /brfs och dashboardens Brf-räknare använder', async () => {
    const seed = Date.now() + 9;
    const candidate = await createTestCandidate({
      seed,
      withVerificationSource: true,
    });
    const totalBrfCountBefore = await prisma.brf.count();

    const result = await service.promote(candidate.id);
    createdBrfIds.push(result.linkedBrf!.id);

    // BrfService.list()/DashboardService läser båda direkt från
    // prisma.brf.{findMany,count}() (inget separat candidate-filter) - denna
    // fråga är alltså exakt samma yta de faktiskt exponerar.
    const totalBrfCountAfter = await prisma.brf.count();
    expect(totalBrfCountAfter).toBe(totalBrfCountBefore + 1);
    const visible = await prisma.brf.findUnique({
      where: { id: result.linkedBrfId! },
    });
    expect(visible).not.toBeNull();
  });
});
