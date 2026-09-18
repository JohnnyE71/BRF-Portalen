import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PhysicalIdentityExceptionService } from '../physical-identity-exception/physical-identity-exception.service';
import { PhysicalIdentityReviewService } from '../physical-identity-review/physical-identity-review.service';
import {
  LantmaterietPropertyLookup,
  PropertyChainOutcome,
} from '../lantmateriet-property-lookup';
import {
  RegisterUnitReverificationService,
  MAX_BATCH_SIZE,
} from './register-unit-reverification.service';

const ADDRESS_BASED_SOURCE = 'Lantmäteriet Belägenhetsadress Direkt v4.2';
const REGISTER_UNIT_BASED_SOURCE =
  'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)';

/** Fejkad fastighets-/byggnadskedja - en kö av förberedda svar, inget nätverksanrop. */
class FakePropertyLookup implements LantmaterietPropertyLookup {
  readonly enabled: boolean;
  private queue: Array<PropertyChainOutcome | Error> = [];
  constructor(enabled = true) {
    this.enabled = enabled;
  }
  push(x: PropertyChainOutcome | Error) {
    this.queue.push(x);
  }
  resolveChain = jest.fn((): Promise<PropertyChainOutcome> =>
    Promise.resolve({ kind: 'NOT_ENABLED' }),
  );
  resolveChainFromRegisterenhet = jest.fn(
    (registerenhetId: string): Promise<PropertyChainOutcome> => {
      const next = this.queue.shift();
      if (!next)
        return Promise.reject(
          new Error(`FakePropertyLookup: inget köat för ${registerenhetId}`),
        );
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    },
  );
}

function resolvedOutcome(
  propertyObjectId: string,
  building: {
    isMainBuilding: boolean | null;
    constructionYear: number | null;
    centroid?: { lat: number; lng: number } | null;
  } | null,
  propertyCentroid?: { lat: number; lng: number } | null,
): PropertyChainOutcome {
  return {
    kind: 'RESOLVED',
    chain: {
      addressPoint: null,
      registerenhet: { objektidentitet: propertyObjectId, designation: null },
      municipality: 'Testkommun',
      properties: [
        {
          objektidentitet: propertyObjectId,
          designation: 'Testtrakt X',
          municipality: 'Testkommun',
          // `asWgsGeometry()`/`wgsGeometryCentroid()` stödjer ENDAST Polygon/
          // MultiPolygon (Point ignoreras, ger alltid centroid=null) - en
          // liten, symmetrisk kvadrat centrerad exakt på `propertyCentroid`
          // ger en EXAKT, förutsägbar centroidberäkning (medelvärde av 4
          // symmetriska hörn, ingen upprepad stängningspunkt som skulle
          // förskjuta medelvärdet).
          geometry: propertyCentroid
            ? {
                type: 'Polygon',
                coordinates: [
                  [
                    [
                      propertyCentroid.lng - 0.0001,
                      propertyCentroid.lat - 0.0001,
                    ],
                    [
                      propertyCentroid.lng + 0.0001,
                      propertyCentroid.lat - 0.0001,
                    ],
                    [
                      propertyCentroid.lng + 0.0001,
                      propertyCentroid.lat + 0.0001,
                    ],
                    [
                      propertyCentroid.lng - 0.0001,
                      propertyCentroid.lat + 0.0001,
                    ],
                  ],
                ],
              }
            : null,
          arealSqm: null,
        },
      ],
      buildings: building
        ? [
            {
              objektidentitet: `bldg-${propertyObjectId}`,
              propertyObjectId,
              geometry: null,
              isMainBuilding: building.isMainBuilding,
              constructionYear: building.constructionYear,
            },
          ]
        : [],
      addresses: [],
      warnings: [],
      requests: 3,
    },
  };
}

function emptyOutcome(registerenhetId: string): PropertyChainOutcome {
  return {
    kind: 'RESOLVED',
    chain: {
      addressPoint: null,
      registerenhet: { objektidentitet: registerenhetId, designation: null },
      municipality: null,
      properties: [],
      buildings: [],
      addresses: [],
      warnings: [
        'Fastighetsindelning Direkt gav inga fastighetsytor för registerenheten.',
      ],
      requests: 1,
    },
  };
}

async function createRegisterUnitFixture(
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
    /** Antal fastigheter/registerenheter att skapa (STEG 2: multi-property). */
    propertyCount?: number;
    /** Om `false` skapas INGEN PropertyDesignationLookup-rad (SOURCE_UNAVAILABLE-testfallet). */
    withLookupRow?: boolean;
  },
) {
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-132 Testfixtur ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF132-${opts.suffix}-${Date.now()}`,
    },
  });
  const propertyCount = opts.propertyCount ?? 1;
  const propertyObjectIds: string[] = [];
  const registerenhetIds: string[] = [];

  for (let i = 0; i < propertyCount; i++) {
    const propertyObjectId = `prop-${opts.suffix}-${i}-${Date.now()}`;
    // Måste matcha `resolvedOutcome()`s genererade byggnads-ID
    // (`bldg-${propertyObjectId}`) exakt - annars ser klassificeraren en
    // BYGGNADSMÄNGD som skiljer sig (STRUCTURAL_CHANGE) i stället för samma
    // byggnad berikad med nya attribut (ATTRIBUTE_ENRICHMENT).
    const buildingObjectId = `bldg-${propertyObjectId}`;
    propertyObjectIds.push(propertyObjectId);
    registerenhetIds.push(`reg-${opts.suffix}-${i}-${Date.now()}`);
    await prisma.brfPhysicalAddress.upsert({
      where: { brfId: brf.id },
      create: {
        brfId: brf.id,
        status: 'VERIFIED',
        addressSource: opts.addressSource ?? REGISTER_UNIT_BASED_SOURCE,
        lastCheckOutcome: 'VERIFIED',
        firstVerifiedAt: new Date(),
        lastVerifiedAt: new Date(),
        properties: {
          create: [
            {
              lantmaterietObjectId: propertyObjectId,
              designation: `Testtrakt ${opts.suffix} ${i}`,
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
      update: {
        properties: {
          create: [
            {
              lantmaterietObjectId: propertyObjectId,
              designation: `Testtrakt ${opts.suffix} ${i}`,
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
    if (opts.withLookupRow !== false) {
      await prisma.propertyDesignationLookup.create({
        data: {
          brfId: brf.id,
          sourceEvidenceText: `Fastigheten är belägen på Testtrakt ${opts.suffix} ${i}`,
          rawDesignation: `Testtrakt ${opts.suffix} ${i}`,
          normalizedDesignation: `Testtrakt ${opts.suffix} ${i}`,
          lantmaterietObjectId: propertyObjectId,
          registerenhetsreferens: registerenhetIds[i],
          outcome: 'EXACT_MATCH',
          method: 'BRF-132-test-fixture',
        },
      });
    }
  }

  return { brfId: brf.id, propertyObjectIds, registerenhetIds };
}

async function cleanup(prisma: PrismaService, brfId: string) {
  await prisma.brf.delete({ where: { id: brfId } });
}

describe('BRF-132: RegisterUnitReverificationService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let fakeLookup: FakePropertyLookup;
  let persistence: PhysicalIdentityPersistenceService;
  let exceptionService: PhysicalIdentityExceptionService;
  let reviewService: PhysicalIdentityReviewService;
  let service: RegisterUnitReverificationService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakeLookup = new FakePropertyLookup();
    persistence = new PhysicalIdentityPersistenceService(
      prisma,
      // Adressbaserad resolver-vägen anropas aldrig av denna tjänst - fejkas
      // bara för att uppfylla konstruktörens typ.
      {} as unknown as PhysicalIdentityService,
      fakeLookup,
    );
    exceptionService = new PhysicalIdentityExceptionService(
      prisma,
      persistence,
    );
    reviewService = new PhysicalIdentityReviewService(prisma, persistence);
    service = new RegisterUnitReverificationService(
      prisma,
      persistence,
      exceptionService,
      fakeLookup,
      reviewService,
    );
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('findEligibleCandidates() (STEG 10)', () => {
    it('en REGISTER_UNIT_BASED VERIFIED BRF som saknar byggnadsattribut ⇒ kandidat', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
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

    it('en REGISTER_UNIT_BASED BRF där allt redan är populerat ⇒ INTE en kandidat', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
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

    it('en ADRESSBASERAD BRF exkluderas alltid, trots saknade BRF-130-attribut (cross-mode-isolering, STEG 14)', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'elig-address-based',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
        addressSource: ADDRESS_BASED_SOURCE,
      });
      try {
        const candidates = await service.findEligibleCandidates();
        expect(candidates.some((c) => c.brfId === brfId)).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('en BRF med ett ÖPPET BRF-129-fysisk-identitetsundantag exkluderas', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'elig-open-exception',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        await prisma.propertyDesignationLookup.create({
          data: {
            brfId,
            sourceEvidenceText: 'Test',
            rawDesignation: 'Test 9:9',
            normalizedDesignation: 'Test 9:9',
            outcome: 'NO_MATCH',
            method: 'BRF-132-test-fixture',
          },
        });
        const candidates = await service.findEligibleCandidates();
        expect(candidates.some((c) => c.brfId === brfId)).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('limit kapar den REDAN beräknade, hela listan - aldrig en live offset-fråga', async () => {
      const full = await service.findEligibleCandidates();
      const capped = await service.findEligibleCandidates(
        Math.min(2, full.length),
      );
      expect(capped.length).toBe(Math.min(2, full.length));
      expect(capped).toEqual(full.slice(0, capped.length));
    });
  });

  describe('run() dry-run (STEG 11)', () => {
    it('dry-run skriver INGENTING - canonical DB-data är bit-för-bit oförändrad efteråt', async () => {
      const { brfId, propertyObjectIds, registerenhetIds } =
        await createRegisterUnitFixture(prisma, {
          suffix: 'dryrun',
          propertyCentroid: null,
          building: { isMainBuilding: null, constructionYear: null },
        });
      try {
        const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        fakeLookup.push(
          resolvedOutcome(propertyObjectIds[0], {
            isMainBuilding: true,
            constructionYear: 1955,
            centroid: { lat: 1, lng: 1 },
          }),
        );
        const report = await service.run([brfId], { apply: false });
        expect(report.mode).toBe('DRY_RUN');
        expect(report.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(report.results[0].applied).toBe(false);
        expect(report.results[0].registerUnitsUsed).toEqual(registerenhetIds);

        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        expect(after.properties[0].buildings[0].isMainBuilding).toBeNull();
        expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('run() sharp mode - persistence policy (STEG 12)', () => {
    it('ATTRIBUTE_ENRICHMENT ⇒ skrivs (applied=true), fältvärden hamnar i DB', async () => {
      const { brfId, propertyObjectIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-enrich',
          propertyCentroid: null,
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        fakeLookup.push(
          resolvedOutcome(
            propertyObjectIds[0],
            { isMainBuilding: true, constructionYear: 1961 },
            { lat: 57.1, lng: 12.1 },
          ),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(report.results[0].applied).toBe(true);

        const after = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        expect(after.buildings[0].isMainBuilding).toBe(true);
        expect(after.buildings[0].constructionYear).toBe(1961);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('NO_CHANGE ⇒ ingen skrivning', async () => {
      // Ingen `propertyCentroid` här (varken i fixturen eller i det fejkade
      // Lantmäteriet-svaret) - property-centroid härleds ALLTID via
      // `wgsGeometryCentroid()`s flyttalsberäkning (`buildPhysicalIdentityFromRegisterenhet()`,
      // OFÖRÄNDRAD produktionskod), som inte kan garanteras bit-exakt lika en
      // manuellt satt lagrad kolumn - byggnadens `isMainBuilding`/
      // `constructionYear` (exakta heltal/booleaner, ingen flyttalsrisk)
      // räcker för att bevisa ett äkta NO_CHANGE.
      const { brfId, propertyObjectIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-nochange',
          propertyCentroid: null,
          building: {
            isMainBuilding: true,
            constructionYear: 1961,
          },
        },
      );
      try {
        const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        fakeLookup.push(
          resolvedOutcome(propertyObjectIds[0], {
            isMainBuilding: true,
            constructionYear: 1961,
          }),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('NO_CHANGE');
        expect(report.results[0].applied).toBe(false);
        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STRUCTURAL_CHANGE (byggår ändras) ⇒ ALDRIG auto-applicerat', async () => {
      const { brfId, propertyObjectIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-structural',
          propertyCentroid: { lat: 57.1, lng: 12.1 },
          building: {
            isMainBuilding: true,
            constructionYear: 1961,
            centroid: { lat: 57.1, lng: 12.1 },
          },
        },
      );
      try {
        fakeLookup.push(
          resolvedOutcome(
            propertyObjectIds[0],
            {
              isMainBuilding: true,
              constructionYear: 1999,
              centroid: { lat: 57.1, lng: 12.1 },
            },
            { lat: 57.1, lng: 12.1 },
          ),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('STRUCTURAL_CHANGE');
        expect(report.results[0].applied).toBe(false);
        const after = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        expect(after.buildings[0].constructionYear).toBe(1961);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('IDENTITY_CONFLICT (helt disjunkt fastighet) ⇒ ALDRIG auto-applicerat, VERIFIED-status degraderas ALDRIG', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-conflict',
        propertyCentroid: { lat: 1, lng: 1 },
        building: {
          isMainBuilding: true,
          constructionYear: 1990,
          centroid: { lat: 1, lng: 1 },
        },
      });
      try {
        fakeLookup.push(resolvedOutcome('helt-annan-fastighet', null));
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('IDENTITY_CONFLICT');
        expect(report.results[0].applied).toBe(false);
        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.status).toBe('VERIFIED');
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('propertyLookup.enabled=false ⇒ SOURCE_UNAVAILABLE, inget uppslag försöks', async () => {
      const disabledLookup = new FakePropertyLookup(false);
      const disabledPersistence = new PhysicalIdentityPersistenceService(
        prisma,
        {} as unknown as PhysicalIdentityService,
        disabledLookup,
      );
      const disabledExceptions = new PhysicalIdentityExceptionService(
        prisma,
        disabledPersistence,
      );
      const disabledReviewService = new PhysicalIdentityReviewService(
        prisma,
        disabledPersistence,
      );
      const disabledService = new RegisterUnitReverificationService(
        prisma,
        disabledPersistence,
        disabledExceptions,
        disabledLookup,
        disabledReviewService,
      );
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-disabled',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const report = await disabledService.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('SOURCE_UNAVAILABLE');
        expect(report.results[0].applied).toBe(false);
        expect(
          disabledLookup.resolveChainFromRegisterenhet,
        ).not.toHaveBeenCalled();
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('ingen PropertyDesignationLookup EXACT_MATCH-rad ⇒ SOURCE_UNAVAILABLE, inget uppslag försöks', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-no-provenance',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
        withLookupRow: false,
      });
      try {
        const callsBefore =
          fakeLookup.resolveChainFromRegisterenhet.mock.calls.length;
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('SOURCE_UNAVAILABLE');
        expect(report.results[0].applied).toBe(false);
        expect(fakeLookup.resolveChainFromRegisterenhet.mock.calls.length).toBe(
          callsBefore,
        );
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('resolveChainFromRegisterenhet kastar ⇒ ERROR, isolerar bara DETTA mål', async () => {
      const a = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-error-a',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      const b = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-error-b',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        fakeLookup.push(new Error('Timeout mot Lantmäteriet'));
        fakeLookup.push(
          resolvedOutcome(b.propertyObjectIds[0], {
            isMainBuilding: true,
            constructionYear: 2001,
          }),
        );
        const report = await service.run([a.brfId, b.brfId], { apply: true });
        const resultA = report.results.find((r) => r.brfId === a.brfId)!;
        const resultB = report.results.find((r) => r.brfId === b.brfId)!;
        expect(resultA.outcome).toBe('ERROR');
        expect(resultA.applied).toBe(false);
        expect(resultB.outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(resultB.applied).toBe(true);
      } finally {
        await cleanup(prisma, a.brfId);
        await cleanup(prisma, b.brfId);
      }
    });

    it('en ADRESSBASERAD BRF i target-listan ⇒ SKIPPED (cross-mode-isolering), inget uppslag görs', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-skip-address',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
        addressSource: ADDRESS_BASED_SOURCE,
      });
      try {
        const callsBefore =
          fakeLookup.resolveChainFromRegisterenhet.mock.calls.length;
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('SKIPPED');
        expect(report.results[0].applied).toBe(false);
        expect(fakeLookup.resolveChainFromRegisterenhet.mock.calls.length).toBe(
          callsBefore,
        );
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('ett öppet BRF-129-undantag i target-listan ⇒ SKIPPED, inget uppslag görs', async () => {
      const { brfId } = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-skip-exception',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        await prisma.propertyDesignationLookup.create({
          data: {
            brfId,
            sourceEvidenceText: 'Test',
            rawDesignation: 'Test 3:3',
            normalizedDesignation: 'Test 3:3',
            outcome: 'AMBIGUOUS',
            method: 'BRF-132-test-fixture',
          },
        });
        const callsBefore =
          fakeLookup.resolveChainFromRegisterenhet.mock.calls.length;
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('SKIPPED');
        expect(fakeLookup.resolveChainFromRegisterenhet.mock.calls.length).toBe(
          callsBefore,
        );
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('multi-property (2 registerenheter) ⇒ sammanfogas och skrivs korrekt, båda fastigheterna kvar', async () => {
      const { brfId, propertyObjectIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-multi',
          propertyCentroid: null,
          building: { isMainBuilding: null, constructionYear: null },
          propertyCount: 2,
        },
      );
      try {
        fakeLookup.push(
          resolvedOutcome(propertyObjectIds[0], {
            isMainBuilding: true,
            constructionYear: 1955,
          }),
        );
        fakeLookup.push(
          resolvedOutcome(propertyObjectIds[1], {
            isMainBuilding: true,
            constructionYear: 1966,
          }),
        );
        const report = await service.run([brfId], { apply: true });
        expect(report.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');
        expect(report.results[0].applied).toBe(true);
        expect(report.results[0].registerUnitsUsed).toHaveLength(2);

        const properties = await prisma.brfProperty.findMany({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        expect(properties).toHaveLength(2);
        const years = properties
          .flatMap((p) => p.buildings.map((b) => b.constructionYear))
          .sort();
        expect(years).toEqual([1955, 1966]);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('en registerenhet ger tekniskt äkta men tom yta ⇒ genuint fynd, hanteras av klassificeraren (aldrig SOURCE_UNAVAILABLE)', async () => {
      const { brfId, registerenhetIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-empty-parcel',
          propertyCentroid: { lat: 1, lng: 1 },
          building: {
            isMainBuilding: true,
            constructionYear: 1990,
            centroid: { lat: 1, lng: 1 },
          },
        },
      );
      try {
        fakeLookup.push(emptyOutcome(registerenhetIds[0]));
        const report = await service.run([brfId], { apply: true });
        // Fastigheten som tidigare fanns delar ingen identitet med det tomma
        // resultatet ⇒ IDENTITY_CONFLICT (aldrig SOURCE_UNAVAILABLE - detta
        // var ett äkta, om än tomt, Lantmäteriet-svar, inte ett tekniskt fel).
        expect(report.results[0].outcome).toBe('IDENTITY_CONFLICT');
        expect(report.results[0].applied).toBe(false);
        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.status).toBe('VERIFIED');
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('idempotent: en andra, identisk skarp körning efter en lyckad enrichment ger NO_CHANGE', async () => {
      const { brfId, propertyObjectIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-idempotent',
          propertyCentroid: null,
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        const freshOutcome = () =>
          resolvedOutcome(
            propertyObjectIds[0],
            { isMainBuilding: true, constructionYear: 1975 },
            { lat: 57.2, lng: 12.2 },
          );
        fakeLookup.push(freshOutcome());
        const first = await service.run([brfId], { apply: true });
        expect(first.results[0].outcome).toBe('ATTRIBUTE_ENRICHMENT');

        fakeLookup.push(freshOutcome());
        const second = await service.run([brfId], { apply: true });
        expect(second.results[0].outcome).toBe('NO_CHANGE');
        expect(second.results[0].applied).toBe(false);

        const propertyCount = await prisma.brfProperty.count({
          where: { physicalAddress: { brfId } },
        });
        expect(propertyCount).toBe(1);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('ingen skrivning sker UTANFÖR target-listan', async () => {
      const target = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-target',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      const bystander = await createRegisterUnitFixture(prisma, {
        suffix: 'sharp-bystander',
        propertyCentroid: null,
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        fakeLookup.push(
          resolvedOutcome(target.propertyObjectIds[0], {
            isMainBuilding: true,
            constructionYear: 2010,
          }),
        );
        await service.run([target.brfId], { apply: true });
        const bystanderAfter = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId: bystander.brfId } },
          include: { buildings: true },
        });
        expect(bystanderAfter.buildings[0].isMainBuilding).toBeNull();
      } finally {
        await cleanup(prisma, target.brfId);
        await cleanup(prisma, bystander.brfId);
      }
    });

    it('provenance/firstVerifiedAt bevaras - skrivs ALDRIG över av en ren attributberikning', async () => {
      const { brfId, propertyObjectIds } = await createRegisterUnitFixture(
        prisma,
        {
          suffix: 'sharp-provenance',
          propertyCentroid: null,
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        fakeLookup.push(
          resolvedOutcome(propertyObjectIds[0], {
            isMainBuilding: true,
            constructionYear: 1988,
          }),
        );
        await service.run([brfId], { apply: true });
        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.firstVerifiedAt!.toISOString()).toBe(
          before.firstVerifiedAt!.toISOString(),
        );
        expect(after.addressSource).toBe(REGISTER_UNIT_BASED_SOURCE);
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('batchgräns och explicit mode (STEG 9)', () => {
    it('run() utan mål ⇒ kastar, ingen implicit "alla VERIFIED"', async () => {
      await expect(service.run([], { apply: false })).rejects.toThrow();
    });

    it('--apply mot fler än MAX_BATCH_SIZE mål ⇒ kastar innan något uppslag görs', async () => {
      const tooMany = Array.from(
        { length: MAX_BATCH_SIZE + 1 },
        (_, i) => `fake-id-${i}`,
      );
      const callsBefore =
        fakeLookup.resolveChainFromRegisterenhet.mock.calls.length;
      await expect(service.run(tooMany, { apply: true })).rejects.toThrow();
      expect(fakeLookup.resolveChainFromRegisterenhet.mock.calls.length).toBe(
        callsBefore,
      );
    });

    it('dry-run mot fler än MAX_BATCH_SIZE mål är TILLÅTET', async () => {
      const many = Array.from(
        { length: MAX_BATCH_SIZE + 1 },
        (_, i) => `fake-id-${i}`,
      );
      const report = await service.run(many, { apply: false });
      expect(report.targets).toHaveLength(MAX_BATCH_SIZE + 1);
    });
  });
});
