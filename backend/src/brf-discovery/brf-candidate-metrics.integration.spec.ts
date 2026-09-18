import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';

/**
 * BRF-075 DEL 11-13/20: getCandidateMetrics() mot en riktig databas.
 * Samma "mät delta, anta aldrig en liten/tom delad population"-princip som
 * CLAUDE.md:s permanenta regel kräver (BRF-062A) - `getCandidateMetrics()`
 * summerar över HELA `BrfCandidate`/`Brf`-tabellerna (inget scope-param),
 * så varje test mäter FÖRE/EFTER och verifierar deltat, aldrig ett
 * absolut tal.
 */
function uniqueOrgNumber(seed: number): string {
  return String(7_200_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('BrfCandidateService.getCandidateMetrics() (BRF-075, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfCandidateService;
  const createdCandidateIds: string[] = [];
  const createdBrfIds: string[] = [];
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
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createCandidate(overrides: {
    seedOffset: number;
    organisationNumber?: string | null;
    linkedBrfId?: string | null;
  }) {
    const candidate = await prisma.brfCandidate.create({
      data: {
        name: `Brf CandidateMetrics-test ${seed}-${overrides.seedOffset}`,
        organisationNumber:
          overrides.organisationNumber === undefined
            ? uniqueOrgNumber(seed + overrides.seedOffset)
            : overrides.organisationNumber,
        linkedBrfId: overrides.linkedBrfId ?? null,
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  async function createBrf(organisationNumber: string) {
    const brf = await prisma.brf.create({
      data: {
        name: `Brf CandidateMetrics-test-brf ${organisationNumber}`,
        organisationNumber,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  it('DEL 13/#5: en kandidat vars org.nr matchar en LIVE Brf räknas som promotedOrAlreadyRegistered - INTE unresolved (dubbelräkning stängd)', async () => {
    const before = await service.getCandidateMetrics();
    const orgNumber = uniqueOrgNumber(seed + 1);
    await createBrf(orgNumber);
    // Kandidaten har SAMMA org.nr men (medvetet, för att reproducera
    // BRF-074:s upptäckt) INGEN linkedBrfId satt - en tidigare, mindre
    // korrekt implementation (linkedBrfId===null) hade räknat denna som
    // "unresolved" trots att den redan är en riktig, registrerad BRF.
    await createCandidate({
      seedOffset: 1,
      organisationNumber: orgNumber,
      linkedBrfId: null,
    });

    const after = await service.getCandidateMetrics();
    expect(after.totalCandidateRows - before.totalCandidateRows).toBe(1);
    expect(after.uniqueCandidates - before.uniqueCandidates).toBe(1);
    expect(
      after.promotedOrAlreadyRegistered - before.promotedOrAlreadyRegistered,
    ).toBe(1);
    expect(after.unresolvedUniqueCandidates).toBe(
      before.unresolvedUniqueCandidates,
    );
  });

  it('DEL 13/#6: en kandidat med linkedBrfId satt (klassisk promotion) räknas som promotedOrAlreadyRegistered - även utan en matchande live Brf i just detta test', async () => {
    const before = await service.getCandidateMetrics();
    const brf = await createBrf(uniqueOrgNumber(seed + 2));
    await createCandidate({ seedOffset: 3, linkedBrfId: brf.id });

    const after = await service.getCandidateMetrics();
    expect(after.uniqueCandidates - before.uniqueCandidates).toBe(1);
    expect(
      after.promotedOrAlreadyRegistered - before.promotedOrAlreadyRegistered,
    ).toBe(1);
  });

  it('DEL 13/#6: en genuint ny, olöst kandidat (inget matchande org.nr, ingen linkedBrfId) räknas i unresolvedUniqueCandidates', async () => {
    const before = await service.getCandidateMetrics();
    await createCandidate({ seedOffset: 4 });

    const after = await service.getCandidateMetrics();
    expect(after.uniqueCandidates - before.uniqueCandidates).toBe(1);
    expect(after.promotedOrAlreadyRegistered).toBe(
      before.promotedOrAlreadyRegistered,
    );
    expect(
      after.unresolvedUniqueCandidates - before.unresolvedUniqueCandidates,
    ).toBe(1);
  });

  it('DEL 12/#7: BrfCandidate.organisationNumber har en DB-nivå unik-constraint - dedup-logiken behöver aldrig hantera två rader med identiskt org.nr (schemat förhindrar det strukturellt)', async () => {
    const orgNumber = uniqueOrgNumber(seed + 5);
    await createCandidate({ seedOffset: 5, organisationNumber: orgNumber });
    await expect(
      prisma.brfCandidate.create({
        data: {
          name: `Brf CandidateMetrics-dup-test ${seed}`,
          organisationNumber: orgNumber,
        },
      }),
    ).rejects.toThrow(); // Unique constraint - bekräftar antagandet getCandidateMetrics() bygger på.
  });

  it('DEL 12/#7: flera kandidatrader med organisationNumber=null (tillåtet - NULL är aldrig unikt i Postgres) räknas var för sig i candidatesWithoutSafeIdentity, ALDRIG fuzzy-matchade ihop eller in i uniqueCandidates', async () => {
    const before = await service.getCandidateMetrics();
    await createCandidate({ seedOffset: 6, organisationNumber: null });
    await createCandidate({ seedOffset: 7, organisationNumber: null });

    const after = await service.getCandidateMetrics();
    expect(after.totalCandidateRows - before.totalCandidateRows).toBe(2);
    expect(
      after.candidatesWithoutSafeIdentity -
        before.candidatesWithoutSafeIdentity,
    ).toBe(2);
    expect(after.uniqueCandidates).toBe(before.uniqueCandidates);
  });

  it('DEL 12: hyphenated Brf.organisationNumber ("XXXXXX-XXXX") matchas korrekt mot en normaliserad kandidat-org.nr (produktionsdata är inkonsekvent formaterad)', async () => {
    const before = await service.getCandidateMetrics();
    const digits = uniqueOrgNumber(seed + 8);
    const hyphenated = `${digits.slice(0, 6)}-${digits.slice(6)}`;
    await createBrf(hyphenated);
    await createCandidate({
      seedOffset: 8,
      organisationNumber: digits,
      linkedBrfId: null,
    });

    const after = await service.getCandidateMetrics();
    expect(
      after.promotedOrAlreadyRegistered - before.promotedOrAlreadyRegistered,
    ).toBe(1);
    expect(after.unresolvedUniqueCandidates).toBe(
      before.unresolvedUniqueCandidates,
    );
  });

  it('BRF-076 DEL 1-2/#4: getUnresolvedCandidateIds() ger EXAKT samma antal som getCandidateMetrics().unresolvedUniqueCandidates - en delad räknare och lista kan aldrig komma i otakt', async () => {
    const metricsBefore = await service.getCandidateMetrics();
    const idsBefore = await service.getUnresolvedCandidateIds();
    expect(idsBefore.length).toBe(metricsBefore.unresolvedUniqueCandidates);

    // Lägg till EN ny, genuint olöst kandidat och EN redan-registrerad
    // (matchande en live Brf) - listan ska växa med exakt 1, inte 2.
    await createCandidate({ seedOffset: 9 });
    const orgNumber = uniqueOrgNumber(seed + 10);
    await createBrf(orgNumber);
    await createCandidate({
      seedOffset: 10,
      organisationNumber: orgNumber,
      linkedBrfId: null,
    });

    const metricsAfter = await service.getCandidateMetrics();
    const idsAfter = await service.getUnresolvedCandidateIds();
    expect(idsAfter.length).toBe(metricsAfter.unresolvedUniqueCandidates);
    expect(idsAfter.length - idsBefore.length).toBe(1);
  });

  it('BRF-076 DEL 31/#11: en fullständig läsning (metrics + unresolved-ID-lista) skriver 0 rader - Brf/BrfCandidate-räkningen är identisk före/efter', async () => {
    const brfCountBefore = await prisma.brf.count();
    const candidateCountBefore = await prisma.brfCandidate.count();

    await service.getCandidateMetrics();
    await service.getUnresolvedCandidateIds();

    const brfCountAfter = await prisma.brf.count();
    const candidateCountAfter = await prisma.brfCandidate.count();
    expect(brfCountAfter).toBe(brfCountBefore);
    expect(candidateCountAfter).toBe(candidateCountBefore);
  });
});
