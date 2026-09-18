import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PhysicalIdentityExceptionService } from '../physical-identity-exception/physical-identity-exception.service';
import { PhysicalIdentityReviewService } from '../physical-identity-review/physical-identity-review.service';
import { NoopLantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import { PhysicalIdentity } from '../physical-identity-types';
import {
  PhysicalIdentityReverificationService,
  MAX_BATCH_SIZE,
} from './physical-identity-reverification.service';

/** Fejkad live-resolver - en kö av redan förberedda `PhysicalIdentity`-svar (eller fel), inget nätverksanrop. */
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

/** Måste matcha `isAddressBasedVerification()`s förväntade sträng exakt. */
const ADDRESS_BASED_SOURCE = 'Lantmäteriet Belägenhetsadress Direkt v4.2';
const REGISTERENHET_BASED_SOURCE =
  'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)';

async function createVerifiedFixture(
  prisma: PrismaService,
  opts: {
    suffix: string;
    propertyCentroid?: { lat: number; lng: number } | null;
    building?: {
      isMainBuilding: boolean | null;
      constructionYear: number | null;
      centroid?: { lat: number; lng: number } | null;
    } | null;
    addressSource?: string;
  },
) {
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-131 Testfixtur ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF131-${opts.suffix}-${Date.now()}`,
    },
  });
  const propertyObjectId = `prop-${opts.suffix}-${Date.now()}`;
  const buildingObjectId = `bldg-${opts.suffix}-${Date.now()}`;
  await prisma.brfPhysicalAddress.create({
    data: {
      brfId: brf.id,
      status: 'VERIFIED',
      addressSource: opts.addressSource ?? ADDRESS_BASED_SOURCE,
      lastCheckOutcome: 'VERIFIED',
      firstVerifiedAt: new Date(),
      lastVerifiedAt: new Date(),
      properties: {
        create: [
          {
            lantmaterietObjectId: propertyObjectId,
            designation: `Testtrakt ${opts.suffix}`,
            centroidLat: opts.propertyCentroid?.lat ?? null,
            centroidLng: opts.propertyCentroid?.lng ?? null,
            ...(opts.building !== null
              ? {
                  buildings: {
                    create: [
                      {
                        lantmaterietObjectId: buildingObjectId,
                        isMainBuilding: opts.building?.isMainBuilding ?? null,
                        constructionYear:
                          opts.building?.constructionYear ?? null,
                        centroidLat: opts.building?.centroid?.lat ?? null,
                        centroidLng: opts.building?.centroid?.lng ?? null,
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
  await prisma.brf.delete({ where: { id: brfId } });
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
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt v3',
      resolvedAt: new Date().toISOString(),
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('BRF-131: PhysicalIdentityReverificationService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let fakeResolver: FakeResolver;
  let persistence: PhysicalIdentityPersistenceService;
  let exceptionService: PhysicalIdentityExceptionService;
  let reviewService: PhysicalIdentityReviewService;
  let service: PhysicalIdentityReverificationService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakeResolver = new FakeResolver();
    persistence = new PhysicalIdentityPersistenceService(
      prisma,
      fakeResolver as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );
    exceptionService = new PhysicalIdentityExceptionService(
      prisma,
      persistence,
    );
    reviewService = new PhysicalIdentityReviewService(prisma, persistence);
    service = new PhysicalIdentityReverificationService(
      prisma,
      persistence,
      fakeResolver as unknown as PhysicalIdentityService,
      exceptionService,
      reviewService,
    );
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('findEligibleCandidates() (STEG 1)', () => {
    it('en VERIFIED BRF som saknar byggnadsattribut ⇒ kandidat', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'elig-missing',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const candidates = await service.findEligibleCandidates();
        expect(candidates.some((c) => c.brfId === brfId)).toBe(true);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('en VERIFIED BRF där ALLT redan är populerat (POPULATED) ⇒ INTE en kandidat', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'elig-populated',
        propertyCentroid: { lat: 57.7, lng: 12.0 },
        building: {
          isMainBuilding: true,
          constructionYear: 1990,
          centroid: { lat: 57.7, lng: 12.0 },
        },
      });
      try {
        const candidates = await service.findEligibleCandidates();
        expect(candidates.some((c) => c.brfId === brfId)).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('en BRF med ett ÖPPET BRF-129-fysisk-identitetsundantag exkluderas, även om den saknar BRF-130-attribut (STEG 13)', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'elig-open-exception',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        await prisma.propertyDesignationLookup.create({
          data: {
            brfId,
            sourceEvidenceText: 'Test',
            rawDesignation: 'Test 1:1',
            normalizedDesignation: 'Test 1:1',
            outcome: 'NO_MATCH',
            method: 'BRF-131-test-fixture',
          },
        });
        const candidates = await service.findEligibleCandidates();
        expect(candidates.some((c) => c.brfId === brfId)).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('en registerenhet-verifierad BRF (fastighetsbeteckning) exkluderas trots saknade BRF-130-attribut (STEG 8-pilotupptäckt)', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'elig-registerenhet',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
        addressSource: REGISTERENHET_BASED_SOURCE,
      });
      try {
        const candidates = await service.findEligibleCandidates();
        expect(candidates.some((c) => c.brfId === brfId)).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('limit kapar den REDAN beräknade, hela listan - kapar aldrig via en live offset-fråga (STEG 5-principen)', async () => {
      const full = await service.findEligibleCandidates();
      const capped = await service.findEligibleCandidates(
        Math.min(2, full.length),
      );
      expect(capped.length).toBe(Math.min(2, full.length));
      expect(capped).toEqual(full.slice(0, capped.length));
    });
  });

  describe('run() dry-run (STEG 2)', () => {
    it('dry-run skriver INGENTING - canonical DB-data är bit-för-bit oförändrad efteråt', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'dryrun',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: before.properties[0].lantmaterietObjectId,
                designation: 'X',
                municipality: 'M',
                geometry: null,
                centroid: { lat: 1, lng: 1 },
                arealSqm: null,
                addresses: [],
              },
            ],
            buildings: [
              {
                objectId:
                  before.properties[0].buildings[0].lantmaterietObjectId,
                propertyObjectId: before.properties[0].lantmaterietObjectId,
                centroid: { lat: 1, lng: 1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 1955,
              },
            ],
          }),
        );
        const report = await service.run([brfId], { apply: false });
        expect(report.mode).toBe('DRY_RUN');
        expect(report.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(report.results[0].applied).toBe(false);

        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        expect(after.properties[0].centroidLat).toBeNull();
        expect(after.properties[0].buildings[0].isMainBuilding).toBeNull();
        expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('run() sharp mode - persistence policy (STEG 3/4)', () => {
    it('ATTRIBUTE_ENRICHMENT ⇒ skrivs (applied=true), fältvärden hamnar i DB', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-enrich',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const stored = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        const propId = stored.properties[0].lantmaterietObjectId;
        const bldgId = stored.properties[0].buildings[0].lantmaterietObjectId;
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: propId,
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
                objectId: bldgId,
                propertyObjectId: propId,
                centroid: { lat: 57.1, lng: 12.1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 1961,
              },
            ],
          }),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.mode).toBe('SHARP');
        expect(report.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(report.results[0].applied).toBe(true);

        const after = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        expect(after.centroidLat).toBeCloseTo(57.1, 5);
        expect(after.buildings[0].isMainBuilding).toBe(true);
        expect(after.buildings[0].constructionYear).toBe(1961);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('NO_CHANGE ⇒ ingen skrivning (applied=false), ingen onödig canonical rewrite', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-nochange',
        propertyCentroid: { lat: 57.1, lng: 12.1 },
        building: {
          isMainBuilding: true,
          constructionYear: 1961,
          centroid: { lat: 57.1, lng: 12.1 },
        },
      });
      try {
        const stored = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        const propId = stored.properties[0].lantmaterietObjectId;
        const bldgId = stored.properties[0].buildings[0].lantmaterietObjectId;
        const beforeUpdatedAt = stored.updatedAt;
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: propId,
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
                objectId: bldgId,
                propertyObjectId: propId,
                centroid: { lat: 57.1, lng: 12.1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 1961,
              },
            ],
          }),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('NO_CHANGE');
        expect(report.results[0].applied).toBe(false);

        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.updatedAt.getTime()).toBe(beforeUpdatedAt.getTime());
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STRUCTURAL_CHANGE (ett tidigare känt byggår ändras) ⇒ ALDRIG auto-applicerat', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-structural',
        propertyCentroid: { lat: 57.1, lng: 12.1 },
        building: {
          isMainBuilding: true,
          constructionYear: 1961,
          centroid: { lat: 57.1, lng: 12.1 },
        },
      });
      try {
        const stored = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        const propId = stored.properties[0].lantmaterietObjectId;
        const bldgId = stored.properties[0].buildings[0].lantmaterietObjectId;
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: propId,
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
                objectId: bldgId,
                propertyObjectId: propId,
                centroid: { lat: 57.1, lng: 12.1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 1999,
              },
            ],
          }),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('STRUCTURAL_CHANGE');
        expect(report.results[0].applied).toBe(false);

        const after = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        expect(after.buildings[0].constructionYear).toBe(1961); // oförändrat - ingen tyst överskrivning.
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('IDENTITY_CONFLICT (fresh ger CONFLICT) ⇒ ALDRIG auto-applicerat, den befintliga identiteten degraderas ALDRIG', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-conflict',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        fakeResolver.push(
          freshIdentity({ status: 'CONFLICT', properties: [], buildings: [] }),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('IDENTITY_CONFLICT');
        expect(report.results[0].applied).toBe(false);

        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.status).toBe('VERIFIED'); // ALDRIG degraderad.
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('SOURCE_UNAVAILABLE (resolver kastar) ⇒ ALDRIG auto-applicerat, ett fel isolerar bara DETTA mål', async () => {
      const a = await createVerifiedFixture(prisma, {
        suffix: 'sharp-unavail-a',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      const b = await createVerifiedFixture(prisma, {
        suffix: 'sharp-unavail-b',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        fakeResolver.push(new Error('Timeout mot Lantmäteriet'));
        const bStored = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId: b.brfId },
          include: { properties: { include: { buildings: true } } },
        });
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: bStored.properties[0].lantmaterietObjectId,
                designation: 'X',
                municipality: 'M',
                geometry: null,
                centroid: { lat: 1, lng: 1 },
                arealSqm: null,
                addresses: [],
              },
            ],
            buildings: [
              {
                objectId:
                  bStored.properties[0].buildings[0].lantmaterietObjectId,
                propertyObjectId: bStored.properties[0].lantmaterietObjectId,
                centroid: { lat: 1, lng: 1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 2001,
              },
            ],
          }),
        );
        const report = await service.run([a.brfId, b.brfId], { apply: true });
        const resultA = report.results.find((r) => r.brfId === a.brfId)!;
        const resultB = report.results.find((r) => r.brfId === b.brfId)!;
        expect(resultA.outcome).toBe('ERROR');
        expect(resultA.applied).toBe(false);
        // Ett isolerat fel på A stoppar INTE B - B behandlas normalt i samma körning.
        expect(resultB.outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(resultB.applied).toBe(true);
      } finally {
        await cleanup(prisma, a.brfId);
        await cleanup(prisma, b.brfId);
      }
    });

    it('ett öppet BRF-129-undantag i target-listan ⇒ SKIPPED, inget Lantmäteriet-anrop görs för det målet', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-skip-exception',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        await prisma.propertyDesignationLookup.create({
          data: {
            brfId,
            sourceEvidenceText: 'Test',
            rawDesignation: 'Test 2:2',
            normalizedDesignation: 'Test 2:2',
            outcome: 'AMBIGUOUS',
            method: 'BRF-131-test-fixture',
          },
        });
        const callsBefore = fakeResolver.resolve.mock.calls.length;
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('SKIPPED');
        expect(report.results[0].applied).toBe(false);
        expect(fakeResolver.resolve.mock.calls.length).toBe(callsBefore); // inget nytt anrop.
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('en registerenhet-verifierad BRF i target-listan ⇒ SKIPPED (aldrig IDENTITY_CONFLICT), inget Lantmäteriet-anrop görs (STEG 8-pilotupptäckt)', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-skip-registerenhet',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
        addressSource: REGISTERENHET_BASED_SOURCE,
      });
      try {
        const callsBefore = fakeResolver.resolve.mock.calls.length;
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('SKIPPED');
        expect(report.results[0].applied).toBe(false);
        expect(fakeResolver.resolve.mock.calls.length).toBe(callsBefore);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('idempotent: en andra, identisk skarp körning efter en lyckad enrichment ger NO_CHANGE, ingen dubblettskrivning', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-idempotent',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const stored = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        const propId = stored.properties[0].lantmaterietObjectId;
        const bldgId = stored.properties[0].buildings[0].lantmaterietObjectId;
        const freshResult = () =>
          freshIdentity({
            properties: [
              {
                objectId: propId,
                designation: 'X',
                municipality: 'M',
                geometry: null,
                centroid: { lat: 57.2, lng: 12.2 },
                arealSqm: null,
                addresses: [],
              },
            ],
            buildings: [
              {
                objectId: bldgId,
                propertyObjectId: propId,
                centroid: { lat: 57.2, lng: 12.2 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 1975,
              },
            ],
          });

        fakeResolver.push(freshResult());
        const first = await service.run([brfId], { apply: true });
        expect(first.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(first.results[0].applied).toBe(true);

        // STEG 6 - "resume": en andra körning mot SAMMA mål (t.ex. efter ett avbrott).
        fakeResolver.push(freshResult());
        const second = await service.run([brfId], { apply: true });
        expect(second.results[0].outcome).toBe('NO_CHANGE');
        expect(second.results[0].applied).toBe(false);

        const propertyCount = await prisma.brfProperty.count({
          where: { physicalAddress: { brfId } },
        });
        expect(propertyCount).toBe(1); // ingen dubblett skapad.
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('ingen skrivning sker UTANFÖR target-listan - en annan, samtidigt eligible BRF rörs aldrig', async () => {
      const target = await createVerifiedFixture(prisma, {
        suffix: 'sharp-target',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      const bystander = await createVerifiedFixture(prisma, {
        suffix: 'sharp-bystander',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const targetStored = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId: target.brfId },
          include: { properties: { include: { buildings: true } } },
        });
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: targetStored.properties[0].lantmaterietObjectId,
                designation: 'X',
                municipality: 'M',
                geometry: null,
                centroid: { lat: 1, lng: 1 },
                arealSqm: null,
                addresses: [],
              },
            ],
            buildings: [
              {
                objectId:
                  targetStored.properties[0].buildings[0].lantmaterietObjectId,
                propertyObjectId:
                  targetStored.properties[0].lantmaterietObjectId,
                centroid: { lat: 1, lng: 1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 2010,
              },
            ],
          }),
        );
        await service.run([target.brfId], { apply: true });

        const bystanderAfter = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId: bystander.brfId } },
          include: { buildings: true },
        });
        expect(bystanderAfter.centroidLat).toBeNull();
        expect(bystanderAfter.buildings[0].isMainBuilding).toBeNull();
      } finally {
        await cleanup(prisma, target.brfId);
        await cleanup(prisma, bystander.brfId);
      }
    });

    it('provenance/firstVerifiedAt bevaras - skrivs ALDRIG över av en ren attributberikning', async () => {
      const { brfId } = await createVerifiedFixture(prisma, {
        suffix: 'sharp-provenance',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        const originalFirstVerifiedAt = before.firstVerifiedAt;
        fakeResolver.push(
          freshIdentity({
            properties: [
              {
                objectId: before.properties[0].lantmaterietObjectId,
                designation: 'X',
                municipality: 'M',
                geometry: null,
                centroid: { lat: 1, lng: 1 },
                arealSqm: null,
                addresses: [],
              },
            ],
            buildings: [
              {
                objectId:
                  before.properties[0].buildings[0].lantmaterietObjectId,
                propertyObjectId: before.properties[0].lantmaterietObjectId,
                centroid: { lat: 1, lng: 1 },
                geometry: null,
                isMainBuilding: true,
                constructionYear: 1988,
              },
            ],
          }),
        );
        await service.run([brfId], { apply: true });

        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.firstVerifiedAt!.toISOString()).toBe(
          originalFirstVerifiedAt!.toISOString(),
        );
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('batchgräns och explicit mode (STEG 9)', () => {
    it('run() utan mål ⇒ kastar, ingen implicit "alla VERIFIED"', async () => {
      await expect(service.run([], { apply: false })).rejects.toThrow();
    });

    it('--apply mot fler än MAX_BATCH_SIZE mål ⇒ kastar innan något Lantmäteriet-anrop görs', async () => {
      const tooMany = Array.from(
        { length: MAX_BATCH_SIZE + 1 },
        (_, i) => `fake-id-${i}`,
      );
      const callsBefore = fakeResolver.resolve.mock.calls.length;
      await expect(service.run(tooMany, { apply: true })).rejects.toThrow();
      expect(fakeResolver.resolve.mock.calls.length).toBe(callsBefore);
    });

    it('dry-run mot fler än MAX_BATCH_SIZE mål är TILLÅTET (endast skarpt läge har gränsen)', async () => {
      const many = Array.from(
        { length: MAX_BATCH_SIZE + 1 },
        (_, i) => `fake-id-${i}`,
      );
      const report = await service.run(many, { apply: false });
      expect(report.targets).toHaveLength(MAX_BATCH_SIZE + 1);
    });
  });
});
