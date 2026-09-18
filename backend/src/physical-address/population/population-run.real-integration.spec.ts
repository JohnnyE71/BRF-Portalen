import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PhysicalIdentityExceptionService } from '../physical-identity-exception/physical-identity-exception.service';
import { PhysicalIdentityReviewService } from '../physical-identity-review/physical-identity-review.service';
import { NoopLantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import { PhysicalIdentity } from '../physical-identity-types';
import { PhysicalIdentityReverificationService } from '../reverification/physical-identity-reverification.service';
import { RegisterUnitReverificationService } from '../register-unit-reverification/register-unit-reverification.service';
import { PopulationRunService } from './population-run.service';

/**
 * BRF-134 — EN genuint end-to-end-integrationstest mot den RIKTIGA BRF-131-
 * tjänsten (samma `FakeResolver`-mönster som BRF-131s egen svit, inget
 * Lantmäteriet-anrop), för att bevisa att orkestreringslagret faktiskt
 * fungerar ihop med en oförändrad runner OCH BRF-133s granskningskö -
 * inte bara mot en fejkad runner (se `population-run.service.integration.spec.ts`
 * för den isolerade orkestreringssviten).
 */
class FakeResolver {
  private queue: Array<PhysicalIdentity | Error> = [];
  push(x: PhysicalIdentity | Error) {
    this.queue.push(x);
  }
  resolve = jest.fn((brfId: string): Promise<PhysicalIdentity> => {
    const next = this.queue.shift();
    if (!next)
      return Promise.reject(new Error(`FakeResolver: inget köat för ${brfId}`));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve({ ...next, brfId });
  });
}

const ADDRESS_BASED_SOURCE = 'Lantmäteriet Belägenhetsadress Direkt v4.2';

async function createVerifiedFixture(
  prisma: PrismaService,
  opts: {
    suffix: string;
    building?: {
      isMainBuilding: boolean | null;
      constructionYear: number | null;
    } | null;
  },
) {
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-134 RealFixtur ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF134R-${opts.suffix}-${Date.now()}`,
    },
  });
  const propertyObjectId = `prop-${opts.suffix}-${Date.now()}`;
  const buildingObjectId = `bldg-${opts.suffix}-${Date.now()}`;
  await prisma.brfPhysicalAddress.create({
    data: {
      brfId: brf.id,
      status: 'VERIFIED',
      addressSource: ADDRESS_BASED_SOURCE,
      lastCheckOutcome: 'VERIFIED',
      firstVerifiedAt: new Date(),
      lastVerifiedAt: new Date(),
      properties: {
        create: [
          {
            lantmaterietObjectId: propertyObjectId,
            designation: `Testtrakt ${opts.suffix}`,
            ...(opts.building !== null
              ? {
                  buildings: {
                    create: [
                      {
                        lantmaterietObjectId: buildingObjectId,
                        isMainBuilding: opts.building?.isMainBuilding ?? null,
                        constructionYear:
                          opts.building?.constructionYear ?? null,
                      },
                    ],
                  },
                }
              : {}),
          },
        ],
      },
    },
  });
  return { brfId: brf.id, propertyObjectId, buildingObjectId };
}

async function cleanup(prisma: PrismaService, brfId: string) {
  // Se motsvarande kommentar i population-run.service.integration.spec.ts -
  // en `PopulationRun` har ingen egen FK mot `Brf` och lämnas annars kvar
  // som en föräldralös rad i den delade utvecklingsdatabasen.
  await prisma.populationRun.deleteMany({
    where: { targets: { some: { brfId } } },
  });
  await prisma.brf.delete({ where: { id: brfId } });
}

/**
 * Skapar ett `PopulationRun` med EXAKT ett, redan känt mål - kringgår
 * `prepare()`s RIKTIGA `findEligibleCandidates()` (som annars skulle slå
 * mot HELA den verkliga, ~1249 stora eligible-poolen och inte pålitligt
 * innehålla just denna testfixtur bland de första 25). Detta testar
 * fortfarande den FAKTISKA `runDryRun()`/`runApply()`-orkestreringen mot
 * en riktig BRF-131-tjänst - bara inte den redan separat, uttömmande
 * testade `findEligibleCandidates()`-frågan självständigt.
 */
async function seedSingleTargetRun(prisma: PrismaService, brfId: string) {
  return prisma.populationRun.create({
    data: {
      mode: 'ADDRESS_BASED',
      status: 'PREPARED',
      batchSize: 1,
      targetCount: 1,
      targets: { create: [{ brfId, ordinal: 0, eligibilityReason: 'Test' }] },
    },
    include: { targets: true },
  });
}

function freshIdentity(
  overrides: Partial<PhysicalIdentity> = {},
): PhysicalIdentity {
  return {
    brfId: '',
    status: 'VERIFIED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource: ADDRESS_BASED_SOURCE,
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt v3',
      resolvedAt: new Date().toISOString(),
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('BRF-134: PopulationRunService — genuint end-to-end mot RIKTIG BRF-131 + BRF-133', () => {
  let prisma: PrismaService;
  let fakeResolver: FakeResolver;
  let addressRunner: PhysicalIdentityReverificationService;
  let service: PopulationRunService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakeResolver = new FakeResolver();
    const persistence = new PhysicalIdentityPersistenceService(
      prisma,
      fakeResolver as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );
    const exceptionService = new PhysicalIdentityExceptionService(
      prisma,
      persistence,
    );
    const reviewService = new PhysicalIdentityReviewService(
      prisma,
      persistence,
    );
    addressRunner = new PhysicalIdentityReverificationService(
      prisma,
      persistence,
      fakeResolver as unknown as PhysicalIdentityService,
      exceptionService,
      reviewService,
    );
    service = new PopulationRunService(
      prisma,
      addressRunner,
      {} as unknown as RegisterUnitReverificationService,
      persistence,
    );
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('ATTRIBUTE_ENRICHMENT: prepare→dry-run→apply skriver verkligen canonical fysisk identitet via oförändrad BRF-131', async () => {
    const { brfId, propertyObjectId, buildingObjectId } =
      await createVerifiedFixture(prisma, {
        suffix: 'e2e-enrich',
        building: { isMainBuilding: null, constructionYear: null },
      });
    try {
      fakeResolver.push(
        freshIdentity({
          properties: [
            {
              objectId: propertyObjectId,
              designation: 'X',
              municipality: 'M',
              geometry: null,
              centroid: { lat: 57.1, lng: 12.1 },
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: buildingObjectId,
              propertyObjectId,
              centroid: { lat: 57.1, lng: 12.1 },
              geometry: null,
              isMainBuilding: true,
              constructionYear: 1975,
            },
          ],
        }),
      );

      // Bekräftar ändå att fixturen genuint ÄR eligible enligt BRF-131s
      // RIKTIGA findEligibleCandidates() (utan att förlita oss på att den
      // hamnar bland de första `limit` i den ~1249 stora, verkliga poolen).
      const allEligible = await addressRunner.findEligibleCandidates();
      expect(allEligible.some((c) => c.brfId === brfId)).toBe(true);

      const prepared = await seedSingleTargetRun(prisma, brfId);

      await service.runDryRun(prepared.id);
      // Vår fixtur har redan sitt (enda) FakeResolver-svar konsumerat av
      // dry-run - koa upp SAMMA svar igen för apply-fasen (BRF-131 gör
      // alltid ett NYTT resolve()-anrop per fas, aldrig en cache).
      fakeResolver.push(
        freshIdentity({
          properties: [
            {
              objectId: propertyObjectId,
              designation: 'X',
              municipality: 'M',
              geometry: null,
              centroid: { lat: 57.1, lng: 12.1 },
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: buildingObjectId,
              propertyObjectId,
              centroid: { lat: 57.1, lng: 12.1 },
              geometry: null,
              isMainBuilding: true,
              constructionYear: 1975,
            },
          ],
        }),
      );
      const finalRun = await service.runApply(prepared.id);
      const finalTarget = finalRun.targets.find((t) => t.brfId === brfId)!;
      expect(finalTarget.applyClassification).toBe('ATTRIBUTE_ENRICHMENT');
      expect(finalTarget.applied).toBe(true);

      const stored = await prisma.brfProperty.findFirstOrThrow({
        where: { physicalAddress: { brfId } },
        include: { buildings: true },
      });
      expect(stored.buildings[0].isMainBuilding).toBe(true);
      expect(stored.buildings[0].constructionYear).toBe(1975);
    } finally {
      await cleanup(prisma, brfId);
    }
  }, 30000);

  it('STRUCTURAL_CHANGE: apply skapar ett RIKTIGT PhysicalIdentityReviewItem via BRF-133s oförändrade wiring', async () => {
    const { brfId, propertyObjectId, buildingObjectId } =
      await createVerifiedFixture(prisma, {
        suffix: 'e2e-structural',
        building: { isMainBuilding: true, constructionYear: 1990 },
      });
    try {
      const changedIdentity = () =>
        freshIdentity({
          properties: [
            {
              objectId: propertyObjectId,
              designation: 'X',
              municipality: 'M',
              geometry: null,
              centroid: null,
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: buildingObjectId,
              propertyObjectId,
              centroid: null,
              geometry: null,
              isMainBuilding: true,
              constructionYear: 2001,
            },
          ],
        });
      fakeResolver.push(changedIdentity());

      const prepared = await seedSingleTargetRun(prisma, brfId);
      await service.runDryRun(prepared.id);
      fakeResolver.push(changedIdentity());
      const finalRun = await service.runApply(prepared.id);
      const finalTarget = finalRun.targets.find((t) => t.brfId === brfId)!;
      expect(finalTarget.applyClassification).toBe('STRUCTURAL_CHANGE');
      expect(finalTarget.applied).toBe(false);

      const reviewItem = await prisma.physicalIdentityReviewItem.findFirst({
        where: { brfId },
      });
      expect(reviewItem).not.toBeNull();
      expect(reviewItem?.classification).toBe('STRUCTURAL_CHANGE');
      expect(reviewItem?.status).toBe('OPEN');

      // Canonical fysisk identitet rördes ALDRIG - byggåret är fortfarande 1990.
      const stored = await prisma.brfProperty.findFirstOrThrow({
        where: { physicalAddress: { brfId } },
        include: { buildings: true },
      });
      expect(stored.buildings[0].constructionYear).toBe(1990);
    } finally {
      await cleanup(prisma, brfId);
    }
  }, 30000);
});
