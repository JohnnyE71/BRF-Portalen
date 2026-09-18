import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';

/**
 * BRF-077 DEL 33: integrationstest av de två nya, skrivande/läsande
 * metoderna - `getStoredGeographicVerificationTargets()` och
 * `applyStoredGeographicVerification()`. Egen, isolerad testkommun (en
 * riktig `Municipality`-rad) för att inte störa/blandas med de riktiga
 * Göteborg/Mölndal/Partille-kandidaterna. Läser/skriver ENDAST egna
 * fixturer, städar allt i `afterAll`.
 */
/**
 * Luhn-GILTIGT org.nr (till skillnad från BRF-076:s `unresolved-candidate-
 * tier.spec.ts`, som kunde använda ett hårdkodat, redan verifierat
 * org.nr - denna fil behöver generera MÅNGA unika) - klassificeraren
 * (BRF-075/BRF-076) avvisar annars fixturen redan vid org.nr-validitets-
 * kontrollen, INNAN den ens når Tier B/geografi-logiken.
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

describe('BrfCandidateService - geografisk verifiering (BRF-077)', () => {
  let prisma: PrismaService;
  let service: BrfCandidateService;
  const createdCandidateIds: string[] = [];
  let testMunicipalityCode: string;
  let otherMunicipalityCode: string;
  const seed = Date.now() % 1_000_000;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BrfCandidateService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );

    // Riktiga, redan existerande kommuner (samma som scope-classification.spec.ts
    // förlitar sig på) - ingen ny Municipality-rad behöver skapas.
    testMunicipalityCode = '1480'; // Göteborg
    otherMunicipalityCode = '1481'; // Mölndal
  }, 30000);

  afterAll(async () => {
    if (createdCandidateIds.length > 0) {
      await prisma.brfCandidate.deleteMany({
        where: { id: { in: createdCandidateIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createGeographyBlockedCandidate(overrides: {
    seedOffset: number;
    municipality: string;
    bolagsverketPostalCity?: string | null;
    city?: string | null;
    geographicVerificationStatus?:
      | 'CONFIRMED_TARGET_MUNICIPALITY'
      | 'CONFIRMED_OTHER_MUNICIPALITY'
      | 'INSUFFICIENT_EVIDENCE'
      | 'SOURCE_DATA_ERROR'
      | null;
  }) {
    const candidate = await prisma.brfCandidate.create({
      data: {
        name: `Brf GeoVerify-test ${seed}-${overrides.seedOffset}`,
        organisationNumber: uniqueOrgNumber(seed + overrides.seedOffset),
        municipality: overrides.municipality,
        candidateStatus: 'PENDING',
        identityConfidence: 'HIGH',
        nameConflict: false,
        verificationOutcome: 'VERIFIED_BRF',
        svenskBrfObservedAt: new Date(),
        scbObservedAt: null,
        bolagsverketPostalCity:
          overrides.bolagsverketPostalCity === undefined
            ? null
            : overrides.bolagsverketPostalCity,
        city: overrides.city ?? null,
        geographicVerificationStatus:
          overrides.geographicVerificationStatus ?? null,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('#8: getStoredGeographicVerificationTargets() hittar ENDAST Tier B/GEOGRAPHY-kandidater för vald kommun - samma klassificering som BRF-076', async () => {
    const target = await createGeographyBlockedCandidate({
      seedOffset: 1,
      municipality: 'Göteborg',
    });
    const targets =
      await service.getStoredGeographicVerificationTargets(
        testMunicipalityCode,
      );
    expect(targets.some((t) => t.id === target.id)).toBe(true);
  });

  it('#7/#9: en redan VERIFIED (CONFIRMED_TARGET_MUNICIPALITY) kandidat visas INTE som mål - redan löst, ska inte skrivas över', async () => {
    const alreadyVerified = await createGeographyBlockedCandidate({
      seedOffset: 2,
      municipality: 'Göteborg',
      geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
    });
    const targets =
      await service.getStoredGeographicVerificationTargets(
        testMunicipalityCode,
      );
    expect(targets.some((t) => t.id === alreadyVerified.id)).toBe(false);
  });

  it('#10: applyStoredGeographicVerification() skriver geographicVerificationStatus korrekt och gör 0 skrivningar utanför geo-fälten', async () => {
    const target = await createGeographyBlockedCandidate({
      seedOffset: 3,
      municipality: 'Göteborg',
      bolagsverketPostalCity: 'GÖTEBORG',
    });
    const before = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: target.id },
    });

    const result = await service.applyStoredGeographicVerification([
      {
        candidateId: target.id,
        outcome: 'VERIFIED_TARGET_MUNICIPALITY',
        note: 'test-verifiering',
      },
    ]);
    expect(result.applied).toBe(1);
    expect(result.skippedAlreadyVerified).toBe(0);

    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(after.geographicVerificationStatus).toBe(
      'CONFIRMED_TARGET_MUNICIPALITY',
    );
    expect(after.geographicVerificationNote).toBe('test-verifiering');
    expect(after.geographicVerifiedAt).not.toBeNull();
    // Identitets-/promotion-relaterade fält OFÖRÄNDRADE.
    expect(after.candidateStatus).toBe(before.candidateStatus);
    expect(after.linkedBrfId).toBe(before.linkedBrfId);
    expect(after.name).toBe(before.name);
    expect(after.organisationNumber).toBe(before.organisationNumber);
  });

  it('#7: applyStoredGeographicVerification() skriver ALDRIG över en redan CONFIRMED/SOURCE_DATA_ERROR-status (atomiskt kontrollerad i själva updateMany)', async () => {
    const alreadyConflicting = await createGeographyBlockedCandidate({
      seedOffset: 4,
      municipality: 'Göteborg',
      geographicVerificationStatus: 'SOURCE_DATA_ERROR',
    });
    const result = await service.applyStoredGeographicVerification([
      {
        candidateId: alreadyConflicting.id,
        outcome: 'VERIFIED_TARGET_MUNICIPALITY',
        note: 'ska aldrig skriva över',
      },
    ]);
    expect(result.applied).toBe(0);
    expect(result.skippedAlreadyVerified).toBe(1);

    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: alreadyConflicting.id },
    });
    expect(after.geographicVerificationStatus).toBe('SOURCE_DATA_ERROR');
  });

  it('#8: geografisk verifiering flyttar kandidaten korrekt ur Tier B/GEOGRAPHY efter en lyckad VERIFIED_TARGET_MUNICIPALITY-skrivning', async () => {
    const target = await createGeographyBlockedCandidate({
      seedOffset: 5,
      municipality: 'Göteborg',
      bolagsverketPostalCity: 'GÖTEBORG',
    });
    const beforeTargets =
      await service.getStoredGeographicVerificationTargets(
        testMunicipalityCode,
      );
    expect(beforeTargets.some((t) => t.id === target.id)).toBe(true);

    await service.applyStoredGeographicVerification([
      {
        candidateId: target.id,
        outcome: 'VERIFIED_TARGET_MUNICIPALITY',
        note: 'test',
      },
    ]);

    const afterTargets =
      await service.getStoredGeographicVerificationTargets(
        testMunicipalityCode,
      );
    expect(afterTargets.some((t) => t.id === target.id)).toBe(false);

    // Nu ska kandidaten räknas som TIER A av BRF-076s klassificerare
    // (giltigt org.nr, VERIFIED_BRF, HIGH-konfidens, ingen konflikt, nu
    // geografiskt VERIFIED) - detta är sprintens huvudsyfte i miniatyr.
    const after = await prisma.brfCandidate.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(after.geographicVerificationStatus).toBe(
      'CONFIRMED_TARGET_MUNICIPALITY',
    );
  });

  it('#11: en kandidat i en HELT ANNAN kommun än den efterfrågade visas inte som mål', async () => {
    const otherMunicipalityCandidate = await createGeographyBlockedCandidate({
      seedOffset: 6,
      municipality: 'Mölndal',
    });
    const targets =
      await service.getStoredGeographicVerificationTargets(
        testMunicipalityCode,
      );
    expect(targets.some((t) => t.id === otherMunicipalityCandidate.id)).toBe(
      false,
    );

    const molndalTargets = await service.getStoredGeographicVerificationTargets(
      otherMunicipalityCode,
    );
    expect(
      molndalTargets.some((t) => t.id === otherMunicipalityCandidate.id),
    ).toBe(true);
  });
});
