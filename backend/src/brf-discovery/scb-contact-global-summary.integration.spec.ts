import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { ScbContactPreviewService } from './scb-contact-preview.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { BrfPopulationRunStatus } from '../../generated/prisma/client';

/**
 * BRF-023E DEL 26/27/28/30: `getScbContactAvailabilityForBrfIds()`
 * (`BrfCompletenessService`) och `getGlobalContactSummary()`
 * (`ScbContactPreviewService`) - båda REN LÄSNING mot redan persisterad
 * `ScbContactPreviewRun`/`ScbContactPreviewItem`-data, gör ALDRIG ett
 * SCB-anrop. Riktig PrismaService, ingen SCB-klient behövs alls här.
 */
describe('SCB contact availability & global summary - BRF-023E', () => {
  let prisma: PrismaService;
  const municipalityCode = '9240';
  const municipalityName = 'Testkommun-GlobalSummary';
  const createdMunicipalityIds: string[] = [];
  const createdRunIds: string[] = [];
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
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
  }, 30000);

  afterAll(async () => {
    await prisma.scbContactPreviewRun.deleteMany({
      where: { id: { in: createdRunIds } },
    });
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdMunicipalityIds.length > 0) {
      await prisma.municipality.deleteMany({
        where: { id: { in: createdMunicipalityIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  it('getScbContactAvailabilityForBrfIds(): true endast för en FÄRSK, COMPLETED, importerbar post - false annars, gör inget SCB-anrop', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: 'Global summary testförening',
        municipality: municipalityName,
      },
    });
    createdBrfIds.push(brf.id);

    const staleRun = await prisma.scbContactPreviewRun.create({
      data: {
        municipalityCode,
        municipalityName,
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
        populationTotal: 1,
        processed: 1,
      },
    });
    createdRunIds.push(staleRun.id);
    await prisma.scbContactPreviewItem.create({
      data: {
        runId: staleRun.id,
        organisationNumber: '1234567890',
        scbName: 'Testförening',
        brfId: brf.id,
        brfName: brf.name,
        phoneOriginal: '019213260',
        phoneStatus: 'NEW',
        phoneValidity: 'VALID',
        emailOriginal: null,
        emailStatus: 'EMPTY',
        emailValidity: null,
      },
    });

    const completeness = new BrfCompletenessService(prisma);
    const staleResult = await completeness.getScbContactAvailabilityForBrfIds([
      brf.id,
    ]);
    expect(staleResult.get(brf.id)).toBeUndefined();

    const freshRun = await prisma.scbContactPreviewRun.create({
      data: {
        municipalityCode,
        municipalityName,
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        populationTotal: 1,
        processed: 1,
      },
    });
    createdRunIds.push(freshRun.id);
    await prisma.scbContactPreviewItem.create({
      data: {
        runId: freshRun.id,
        organisationNumber: '1234567890',
        scbName: 'Testförening',
        brfId: brf.id,
        brfName: brf.name,
        phoneOriginal: '019213260',
        phoneStatus: 'NEW',
        phoneValidity: 'VALID',
        emailOriginal: null,
        emailStatus: 'EMPTY',
        emailValidity: null,
      },
    });

    const freshResult = await completeness.getScbContactAvailabilityForBrfIds([
      brf.id,
    ]);
    expect(freshResult.get(brf.id)).toBe(true);
  });

  it('getGlobalContactSummary(): SUM över senaste COMPLETED-körningen per kommun, äldre re-körningar av SAMMA kommun räknas inte dubbelt', async () => {
    // EGEN, isolerad kommunkod - delar INTE '9240' med testet ovan (som
    // redan skapat en COMPLETED-körning för den koden) för att undvika att
    // "senaste körning för denna kommun" oavsiktligt blandas mellan testen.
    const isolatedMunicipalityCode = '9241';
    const isolatedMunicipalityName = 'Testkommun-GlobalSummary-Isolerad';

    const service = new ScbContactPreviewService(prisma, null, null);
    const before = await service.getGlobalContactSummary();

    const olderRun = await prisma.scbContactPreviewRun.create({
      data: {
        municipalityCode: isolatedMunicipalityCode,
        municipalityName: isolatedMunicipalityName,
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(Date.now() - 60_000),
        populationTotal: 100,
        matchedBrfCount: 5,
        noBrfCount: 95,
        withPhoneCount: 10,
        withEmailCount: 20,
      },
    });
    const newerRun = await prisma.scbContactPreviewRun.create({
      data: {
        municipalityCode: isolatedMunicipalityCode,
        municipalityName: isolatedMunicipalityName,
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: new Date(),
        populationTotal: 17,
        matchedBrfCount: 2,
        noBrfCount: 15,
        withPhoneCount: 5,
        withEmailCount: 12,
      },
    });
    createdRunIds.push(olderRun.id, newerRun.id);

    const after = await service.getGlobalContactSummary();

    // Delta mot "before" isolerar EXAKT vad denna testkommun bidrog med -
    // om äldre körningen (population=100) felaktigt räknades med hade
    // deltat blivit 117, inte 17. `analyzedMunicipalities` ökar med
    // EXAKT 1 (en NY kommun, inte en per körning).
    expect(after.populationTotalSum - before.populationTotalSum).toBe(17);
    expect(after.matchedBrfSum - before.matchedBrfSum).toBe(2);
    expect(after.noBrfSum - before.noBrfSum).toBe(15);
    expect(after.withPhoneSum - before.withPhoneSum).toBe(5);
    expect(after.withEmailSum - before.withEmailSum).toBe(12);
    expect(after.analyzedMunicipalities - before.analyzedMunicipalities).toBe(
      1,
    );
  });
});
