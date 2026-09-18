import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { ActivityClassification } from '../bolagsverket/activity-classification';

/**
 * BRF-078 DEL 36: integrationstest av `applyActivityVerification()` - den
 * enda skrivvägen för aktivitetsstatus. Egen fixtur, städas i afterAll.
 */
function uniqueOrgNumber(seed: number): string {
  const base = String(Math.abs(seed) % 1_000_000_000).padStart(9, '0');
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
  return `${base}${checkDigit}`;
}

describe('BrfCandidateService.applyActivityVerification (BRF-078)', () => {
  let prisma: PrismaService;
  let service: BrfCandidateService;
  const createdCandidateIds: string[] = [];
  const seed = Date.now() % 1_000_000;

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
    await prisma.$disconnect();
  }, 30000);

  async function createCandidate(seedOffset: number) {
    const candidate = await prisma.brfCandidate.create({
      data: {
        name: `Brf ActivityVerify-test ${seed}-${seedOffset}`,
        organisationNumber: uniqueOrgNumber(seed + seedOffset),
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
        verificationOutcome: 'VERIFIED_BRF',
        sourceStatus: null,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('#1: ACTIVE -> sourceStatus satt till null, verifiedAt uppdaterad, verificationOutcome OFÖRÄNDRAT (fortsatt VERIFIED_BRF)', async () => {
    const c = await createCandidate(1);
    const classification: ActivityClassification = {
      status: 'ACTIVE',
      reason: 'REGISTERED_ACTIVE',
      rawStatus: null,
      detail: 'test',
    };
    const result = await service.applyActivityVerification([
      { candidateId: c.id, classification },
    ]);
    expect(result.applied).toBe(1);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.sourceStatus).toBeNull();
    expect(after.verifiedAt).not.toBeNull();
    expect(after.verificationOutcome).toBe('VERIFIED_BRF');
    expect(after.candidateStatus).toBe('PENDING');
    expect(after.linkedBrfId).toBeNull();
  });

  it('#2: INACTIVE -> sourceStatus satt till Bolagsverkets råa text, identitet/status i övrigt orört', async () => {
    const c = await createCandidate(2);
    const classification: ActivityClassification = {
      status: 'INACTIVE',
      reason: 'DEREGISTERED_BANKRUPTCY',
      rawStatus: 'Konkurs',
      detail: 'test',
    };
    await service.applyActivityVerification([
      { candidateId: c.id, classification },
    ]);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.sourceStatus).toBe('Konkurs');
    expect(after.name).toBe(c.name);
    expect(after.organisationNumber).toBe(c.organisationNumber);
  });

  it('#4: IDENTITY_CONFLICT -> verificationOutcome nedgraderas till IDENTITY_CONFLICT, sourceStatus OFÖRÄNDRAT', async () => {
    const c = await createCandidate(3);
    const classification: ActivityClassification = {
      status: 'IDENTITY_CONFLICT',
      reason: 'IDENTITY_MISMATCH',
      rawStatus: null,
      detail: 'test',
    };
    await service.applyActivityVerification([
      { candidateId: c.id, classification },
    ]);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.verificationOutcome).toBe('IDENTITY_CONFLICT');
    expect(after.sourceStatus).toBeNull();
  });

  it('UNCERTAIN/STATUS_MISSING (NOT_FOUND) -> verificationOutcome satt till NOT_FOUND', async () => {
    const c = await createCandidate(4);
    const classification: ActivityClassification = {
      status: 'UNCERTAIN',
      reason: 'STATUS_MISSING',
      rawStatus: null,
      detail: 'test',
    };
    await service.applyActivityVerification([
      { candidateId: c.id, classification },
    ]);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.verificationOutcome).toBe('NOT_FOUND');
  });

  it('#12: UNCERTAIN/STATUS_UNCLEAR -> INGEN skrivning (för lågt förtroende, ingen "skipped" räknas som applied)', async () => {
    const c = await createCandidate(5);
    const before = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    const classification: ActivityClassification = {
      status: 'UNCERTAIN',
      reason: 'STATUS_UNCLEAR',
      rawStatus: null,
      detail: 'test',
    };
    const result = await service.applyActivityVerification([
      { candidateId: c.id, classification },
    ]);
    expect(result.applied).toBe(0);
    expect(result.skipped).toBe(1);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.verifiedAt).toBe(before.verifiedAt);
    expect(after.verificationOutcome).toBe(before.verificationOutcome);
  });

  it('#12: FETCH_ERROR -> INGEN skrivning (transient tekniskt fel bär ingen ny information)', async () => {
    const c = await createCandidate(6);
    const before = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    const classification: ActivityClassification = {
      status: 'FETCH_ERROR',
      reason: 'FETCH_FAILED',
      rawStatus: null,
      detail: 'test',
    };
    const result = await service.applyActivityVerification([
      { candidateId: c.id, classification },
    ]);
    expect(result.applied).toBe(0);
    expect(result.skipped).toBe(1);
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.verifiedAt).toBe(before.verifiedAt);
  });

  it('#10: append-only mot identitet - name/organisationNumber/candidateStatus/linkedBrfId ALDRIG rörda av någon klassificering', async () => {
    const c = await createCandidate(7);
    for (const classification of [
      {
        status: 'ACTIVE',
        reason: 'REGISTERED_ACTIVE',
        rawStatus: null,
        detail: 't',
      },
      {
        status: 'INACTIVE',
        reason: 'DEREGISTERED_OTHER',
        rawStatus: 'Något',
        detail: 't',
      },
      {
        status: 'IDENTITY_CONFLICT',
        reason: 'IDENTITY_MISMATCH',
        rawStatus: null,
        detail: 't',
      },
    ] as ActivityClassification[]) {
      await service.applyActivityVerification([
        { candidateId: c.id, classification },
      ]);
    }
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(after.name).toBe(c.name);
    expect(after.organisationNumber).toBe(c.organisationNumber);
    expect(after.candidateStatus).toBe('PENDING');
    expect(after.linkedBrfId).toBeNull();
  });
});
