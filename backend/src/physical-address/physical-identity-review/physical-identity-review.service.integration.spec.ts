import 'dotenv/config';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { NoopLantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import { PhysicalIdentity } from '../physical-identity-types';
import { PhysicalIdentityReviewService } from './physical-identity-review.service';
import { computeIdentityFingerprint } from './physical-identity-review-fingerprint';

const ADDRESS_BASED_SOURCE = 'Lantmäteriet Belägenhetsadress Direkt v4.2';

async function createFixture(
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
      name: `BRF-133 Testfixtur ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF133-${opts.suffix}-${Date.now()}`,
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
  await prisma.brf.delete({ where: { id: brfId } });
}

function withOneMoreBuilding(
  identity: PhysicalIdentity,
  propertyObjectId: string,
): PhysicalIdentity {
  return {
    ...identity,
    buildings: [
      ...identity.buildings,
      {
        objectId: `extra-bldg-${Date.now()}`,
        propertyObjectId,
        geometry: null,
        centroid: null,
        isMainBuilding: false,
        constructionYear: 2005,
      },
    ],
  };
}

/**
 * BRF-140 STEG 4/13 — en fixtur med FLERA fastigheter (till skillnad från
 * `createFixture()`s alltid-en-fastighet), för att reproducera/testa
 * multi-property-byggnadsmatchningen. `registerenhetIds` är valfria - `null`
 * simulerar det VANLIGA verkliga fallet (ingen registerenhetId känd/lika
 * för fastigheten), en sträng simulerar en känd, stabil relation (BRF-140
 * Tier 2).
 */
async function createMultiPropertyFixture(
  prisma: PrismaService,
  opts: {
    suffix: string;
    properties: { registerenhetId: string | null }[];
  },
) {
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-140 Testfixtur ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF140-${opts.suffix}-${Date.now()}`,
    },
  });
  const propertyObjectIds = opts.properties.map(
    (_, i) => `prop-${opts.suffix}-${i}-${Date.now()}`,
  );
  await prisma.brfPhysicalAddress.create({
    data: {
      brfId: brf.id,
      status: 'VERIFIED',
      addressSource: ADDRESS_BASED_SOURCE,
      lastCheckOutcome: 'VERIFIED',
      firstVerifiedAt: new Date(),
      lastVerifiedAt: new Date(),
      properties: {
        create: propertyObjectIds.map((objectId, i) => ({
          lantmaterietObjectId: objectId,
          designation: `Testtrakt ${opts.suffix} ${i}`,
        })),
      },
    },
  });
  return { brfId: brf.id, propertyObjectIds };
}

function withDisjointProperty(identity: PhysicalIdentity): PhysicalIdentity {
  return {
    ...identity,
    properties: [
      {
        objectId: 'helt-annan-fastighet',
        designation: 'Y 9:9',
        municipality: 'Annan kommun',
        geometry: null,
        centroid: null,
        arealSqm: null,
        addresses: [],
      },
    ],
    buildings: [],
  };
}

describe('BRF-133: PhysicalIdentityReviewService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let persistence: PhysicalIdentityPersistenceService;
  let service: PhysicalIdentityReviewService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    persistence = new PhysicalIdentityPersistenceService(
      prisma,
      {} as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );
    service = new PhysicalIdentityReviewService(prisma, persistence);
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('recordBlockedChange() (STEG 2)', () => {
    it('skapar ett OPEN-objekt för STRUCTURAL_CHANGE', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'create-structural',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const result = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        expect(result.created).toBe(true);
        const item = await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
          where: { id: result.reviewItemId },
        });
        expect(item.status).toBe('OPEN');
        expect(item.classification).toBe('STRUCTURAL_CHANGE');
        expect(item.verificationMode).toBe('ADDRESS_BASED');
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('skapar ett OPEN-objekt för IDENTITY_CONFLICT (REGISTER_UNIT_BASED)', async () => {
      const { brfId } = await createFixture(prisma, {
        suffix: 'create-conflict',
        building: { isMainBuilding: true, constructionYear: 1990 },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withDisjointProperty(current);
        const result = await service.recordBlockedChange({
          brfId,
          verificationMode: 'REGISTER_UNIT_BASED',
          classification: 'IDENTITY_CONFLICT',
          reason: 'Test',
          current,
          proposed,
        });
        const item = await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
          where: { id: result.reviewItemId },
        });
        expect(item.classification).toBe('IDENTITY_CONFLICT');
        expect(item.verificationMode).toBe('REGISTER_UNIT_BASED');
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('dedupe: identiskt fynd upprepat ⇒ SAMMA objekt, ingen dubblett', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'dedupe',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test (annan text, samma fynd)',
          current,
          proposed,
        });
        expect(second.created).toBe(false);
        expect(second.reviewItemId).toBe(first.reviewItemId);
        const count = await prisma.physicalIdentityReviewItem.count({
          where: { brfId },
        });
        expect(count).toBe(1);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('ett ÄNDRAT fynd för samma BRF ⇒ det gamla objektet SUPERSEDED, ett nytt OPEN skapas', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'supersede',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const firstProposed = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Första fyndet',
          current,
          proposed: firstProposed,
        });

        const secondProposed = withDisjointProperty(current);
        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'IDENTITY_CONFLICT',
          reason: 'Ett annat, senare fynd',
          current,
          proposed: secondProposed,
        });

        expect(second.created).toBe(true);
        expect(second.superseded).toBe(true);
        expect(second.reviewItemId).not.toBe(first.reviewItemId);

        const oldItem =
          await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
            where: { id: first.reviewItemId },
          });
        expect(oldItem.status).toBe('SUPERSEDED');
        expect(oldItem.supersededById).toBe(second.reviewItemId);

        const newItem =
          await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
            where: { id: second.reviewItemId },
          });
        expect(newItem.status).toBe('OPEN');
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('approve() / keepCurrent() / defer() (STEG 4/5)', () => {
    it('approve() applicerar det föreslagna resultatet via canonical persistence, markerar APPROVED', async () => {
      const { brfId, propertyObjectId, buildingObjectId } = await createFixture(
        prisma,
        {
          suffix: 'approve',
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed: PhysicalIdentity = {
          ...current,
          buildings: current.buildings.map((b) =>
            b.objectId === buildingObjectId
              ? { ...b, isMainBuilding: true, constructionYear: 1975 }
              : b,
          ),
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);

        const result = await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänt i test',
        });
        expect(result.status).toBe('APPROVED');
        expect(result.decision).toBe('APPROVE_PROPOSED');

        const stored = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        expect(stored.buildings[0].isMainBuilding).toBe(true);
        expect(stored.buildings[0].constructionYear).toBe(1975);

        const auditEvents =
          await prisma.physicalIdentityReviewAuditEvent.findMany({
            where: { reviewItemId },
          });
        expect(auditEvents).toHaveLength(1);
        expect(auditEvents[0].applyResult).toBe('APPLIED');
        void propertyObjectId;
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('keepCurrent() markerar REJECTED, gör ALDRIG en canonical-skrivning', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'keep-current',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        const before = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });

        const result = await service.keepCurrent(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behåll nuvarande',
        });
        expect(result.status).toBe('REJECTED');
        expect(result.decision).toBe('KEEP_CURRENT');

        const after = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
        });
        expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('defer() lämnar OPEN, ackumulerar en notering, gör ingen canonical-skrivning', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'defer',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);

        const result = await service.defer(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behöver mer underlag innan beslut',
        });
        expect(result.status).toBe('OPEN');
        expect(result.decision).toBeNull();
        expect(result.deferNotes).toEqual([
          'Behöver mer underlag innan beslut',
        ]);

        // en andra defer ackumulerar - ersätter inte den första.
        const detail2 = await service.getReviewItemDetail(reviewItemId);
        const result2 = await service.defer(reviewItemId, {
          reviewVersion: detail2.reviewVersion,
          decisionNote: 'Fortfarande osäker',
        });
        expect(result2.deferNotes).toEqual([
          'Behöver mer underlag innan beslut',
          'Fortfarande osäker',
        ]);
        expect(result2.status).toBe('OPEN');
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('stale/concurrency-skydd (STEG 4/13)', () => {
    it('canonical identitet ändras EFTER att objektet skapades ⇒ approve() ger 409, objektet markeras STALE, ingen skrivning', async () => {
      const { brfId, propertyObjectId, buildingObjectId } = await createFixture(
        prisma,
        {
          suffix: 'stale',
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);

        // Canonical identitet ändras genom en HELT ANNAN väg (simulerar en
        // samtidig, oberoende skrivning) EFTER att granskningsobjektet skapades.
        await prisma.brfProperty.updateMany({
          where: { physicalAddress: { brfId } },
          data: { centroidLat: 57.5, centroidLng: 12.5 },
        });

        await expect(
          service.approve(reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Försök godkänna mot inaktuellt underlag',
          }),
        ).rejects.toBeInstanceOf(ConflictException);

        const after = await prisma.physicalIdentityReviewItem.findUniqueOrThrow(
          {
            where: { id: reviewItemId },
          },
        );
        expect(after.status).toBe('STALE');

        const stored = await prisma.brfProperty.findFirstOrThrow({
          where: { physicalAddress: { brfId } },
          include: { buildings: true },
        });
        // Endast den simulerade externa ändringen (centroid) syns - INGET
        // från det (nu inaktuella) förslaget applicerades.
        expect(stored.buildings[0].isMainBuilding).toBeNull();
        void buildingObjectId;
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('fel reviewVersion (optimistic locking) ⇒ 409, ingen skrivning', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'wrong-version',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });

        await expect(
          service.approve(reviewItemId, {
            reviewVersion: 'fel-version-helt-fel',
            decisionNote: 'Test',
          }),
        ).rejects.toBeInstanceOf(ConflictException);

        const item = await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
          where: { id: reviewItemId },
        });
        expect(item.status).toBe('OPEN'); // ren version-mismatch degraderar inte till STALE.
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('ett redan terminalt objekt (APPROVED) kan ALDRIG beslutas igen implicit', async () => {
      const { brfId, propertyObjectId, buildingObjectId } = await createFixture(
        prisma,
        {
          suffix: 'terminal',
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed: PhysicalIdentity = {
          ...current,
          buildings: current.buildings.map((b) =>
            b.objectId === buildingObjectId
              ? { ...b, isMainBuilding: true, constructionYear: 2000 }
              : b,
          ),
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Första beslutet',
        });

        await expect(
          service.approve(reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Andra försöket',
          }),
        ).rejects.toBeInstanceOf(ConflictException);
        await expect(
          service.keepCurrent(reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Tredje försöket',
          }),
        ).rejects.toBeInstanceOf(ConflictException);

        const item = await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
          where: { id: reviewItemId },
        });
        expect(item.status).toBe('APPROVED'); // oförändrat - inte omskrivet av det avvisade försöket.

        // BRF-140 STEG 12 - idempotens: de avvisade andra/tredje försöken
        // (loadAndRevalidate()s statuskontroll stoppar INNAN någon
        // apply-transaktion ens öppnas för ett icke-OPEN objekt) har inte
        // duplicerat canonical-data eller skapat extra audit-rader.
        const properties = await prisma.brfProperty.findMany({
          where: { physicalAddress: { brfId } },
        });
        expect(properties).toHaveLength(1);
        const auditEvents =
          await prisma.physicalIdentityReviewAuditEvent.findMany({
            where: { reviewItemId },
          });
        expect(auditEvents).toHaveLength(1);
        expect(auditEvents[0].applyResult).toBe('APPLIED');
        void propertyObjectId;
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('apply-fel lämnar objektet OPEN (STEG 16)', () => {
    it('en kastande persistence.applyPreResolved() ⇒ APPLY_FAILED loggas, objektet förblir OPEN', async () => {
      const { brfId, propertyObjectId, buildingObjectId } = await createFixture(
        prisma,
        {
          suffix: 'apply-throws',
          building: { isMainBuilding: null, constructionYear: null },
        },
      );
      try {
        const throwingPersistence = {
          getStored: (id: string) => persistence.getStored(id),
          applyPreResolvedInTransaction: () =>
            Promise.reject(new Error('Simulerat skrivfel')),
        } as unknown as PhysicalIdentityPersistenceService;
        const throwingService = new PhysicalIdentityReviewService(
          prisma,
          throwingPersistence,
        );

        const current = await persistence.getStored(brfId);
        const proposed: PhysicalIdentity = {
          ...current,
          buildings: current.buildings.map((b) =>
            b.objectId === buildingObjectId
              ? { ...b, isMainBuilding: true, constructionYear: 2000 }
              : b,
          ),
        };
        const { reviewItemId } = await throwingService.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await throwingService.getReviewItemDetail(reviewItemId);

        await expect(
          throwingService.approve(reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Test',
          }),
        ).rejects.toBeInstanceOf(ConflictException);

        const item = await prisma.physicalIdentityReviewItem.findUniqueOrThrow({
          where: { id: reviewItemId },
        });
        expect(item.status).toBe('OPEN');
        const auditEvents =
          await prisma.physicalIdentityReviewAuditEvent.findMany({
            where: { reviewItemId },
          });
        expect(auditEvents.some((e) => e.applyResult === 'APPLY_FAILED')).toBe(
          true,
        );
        void propertyObjectId;
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('listReviewItems() (STEG 8, filter/pagination)', () => {
    it('filtrerar på status/classification/verificationMode och paginerar', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'list-filter',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        await service.recordBlockedChange({
          brfId,
          verificationMode: 'REGISTER_UNIT_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });

        const filtered = await service.listReviewItems({
          filter: {
            brfId,
            status: 'OPEN',
            classification: 'STRUCTURAL_CHANGE',
            verificationMode: 'REGISTER_UNIT_BASED',
          },
        });
        expect(filtered.items.some((i) => i.brfId === brfId)).toBe(true);

        const wrongMode = await service.listReviewItems({
          filter: { brfId, verificationMode: 'ADDRESS_BASED' },
        });
        expect(wrongMode.items.some((i) => i.brfId === brfId)).toBe(false);

        const paged = await service.listReviewItems({
          filter: { brfId },
          page: 1,
          pageSize: 1,
        });
        expect(paged.items.length).toBeLessThanOrEqual(1);
        expect(paged.total).toBeGreaterThanOrEqual(1);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('getReviewItemsForBrf() returnerar endast objekt för DEN förening', async () => {
      const a = await createFixture(prisma, {
        suffix: 'for-brf-a',
        building: { isMainBuilding: null, constructionYear: null },
      });
      const b = await createFixture(prisma, {
        suffix: 'for-brf-b',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const currentA = await persistence.getStored(a.brfId);
        await service.recordBlockedChange({
          brfId: a.brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current: currentA,
          proposed: withOneMoreBuilding(currentA, a.propertyObjectId),
        });
        const items = await service.getReviewItemsForBrf(a.brfId);
        expect(items.every((i) => i.brfId === a.brfId)).toBe(true);
        expect(items.length).toBeGreaterThan(0);
        const itemsB = await service.getReviewItemsForBrf(b.brfId);
        expect(itemsB).toHaveLength(0);
      } finally {
        await cleanup(prisma, a.brfId);
        await cleanup(prisma, b.brfId);
      }
    });
  });

  describe('BRF-139 STEG 3/19: reject-loop - EXACT_REJECTED_PROPOSAL suppression', () => {
    it('STEG 3: samma (current, proposed)-par efter KEEP_CURRENT ⇒ suppressed, INGET nytt OPEN skapas (reject-loopen är fixad)', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);

        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        expect(first.created).toBe(true);
        expect(first.suppressed).toBe(false);

        const detail = await service.getReviewItemDetail(first.reviewItemId);
        await service.keepCurrent(first.reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behåll nuvarande - förslaget är fel',
        });

        // Samma reverification körs igen: current fortfarande A, proposal fortfarande B.
        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test (samma fynd igen)',
          current,
          proposed,
        });

        // STEG 4/6/DoD#5/11/12: suppression, INGET nytt OPEN, INGEN approval, INGEN canonical-skrivning.
        expect(second.suppressed).toBe(true);
        expect(second.created).toBe(false);
        expect(second.reviewItemId).toBe(first.reviewItemId);

        const items = await service.getReviewItemsForBrf(brfId);
        expect(items).toHaveLength(1);
        expect(items[0].status).toBe('REJECTED');

        const finalDetail = await service.getReviewItemDetail(
          first.reviewItemId,
        );
        expect(finalDetail.status).toBe('REJECTED');
        const suppressionEvent = finalDetail.auditEvents.find(
          (e) => e.applyResult === 'SUPPRESSED_EXACT_REJECTED_PROPOSAL',
        );
        expect(suppressionEvent).toBeDefined();
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STEG 5: ändrad proposal (samma current) efter REJECTED ⇒ NY OPEN review tillåts', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-new-proposal',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposedB = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed: proposedB,
        });
        const detail = await service.getReviewItemDetail(first.reviewItemId);
        await service.keepCurrent(first.reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behåll nuvarande',
        });

        const proposedC = withOneMoreBuilding(
          withOneMoreBuilding(current, propertyObjectId),
          propertyObjectId,
        );
        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test - nytt förslag',
          current,
          proposed: proposedC,
        });

        expect(second.suppressed).toBe(false);
        expect(second.created).toBe(true);
        expect(second.reviewItemId).not.toBe(first.reviewItemId);

        const items = await service.getReviewItemsForBrf(brfId);
        const open = items.filter((i) => i.status === 'OPEN');
        expect(open).toHaveLength(1);
        expect(open[0].id).toBe(second.reviewItemId);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STEG 5: ändrad current (samma proposal) efter REJECTED ⇒ NY OPEN review tillåts', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-new-current',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const currentA = await persistence.getStored(brfId);
        const proposedB = withOneMoreBuilding(currentA, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current: currentA,
          proposed: proposedB,
        });
        const detail = await service.getReviewItemDetail(first.reviewItemId);
        await service.keepCurrent(first.reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behåll nuvarande',
        });

        // Ett annat "current" (t.ex. canonical identity har fysiskt ändrats
        // sedan dess) men SAMMA proposal-innehåll som tidigare avvisades.
        const currentD = withOneMoreBuilding(currentA, propertyObjectId);
        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test - ändrad current',
          current: currentD,
          proposed: proposedB,
        });

        expect(second.suppressed).toBe(false);
        expect(second.created).toBe(true);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STEG 5/DoD#7: annan verification mode ⇒ INTE suppressad (mode-isolering)', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-mode',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(first.reviewItemId);
        await service.keepCurrent(first.reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behåll nuvarande',
        });

        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'REGISTER_UNIT_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test - annan mode',
          current,
          proposed,
        });

        expect(second.suppressed).toBe(false);
        expect(second.created).toBe(true);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STEG 5/DoD#8: annan classification (IDENTITY_CONFLICT vs STRUCTURAL_CHANGE) ⇒ INTE suppressad', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-classification',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(first.reviewItemId);
        await service.keepCurrent(first.reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Behåll nuvarande',
        });

        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'IDENTITY_CONFLICT',
          reason: 'Test - annan klassificering',
          current,
          proposed,
        });

        expect(second.suppressed).toBe(false);
        expect(second.created).toBe(true);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('DoD#9: en APPROVED post behandlas ALDRIG som REJECTED (ingen suppression)', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-approved',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(first.reviewItemId);
        await service.approve(first.reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänn förslaget',
        });

        // Efter approve är canonical identity nu = det tidigare proposed.
        // En reverification som (av någon anledning) hittar exakt samma
        // "current"/"proposed"-par igen ska INTE tolkas som en tidigare
        // avvisad dubblett - APPROVED är inte REJECTED.
        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test efter approve',
          current,
          proposed,
        });

        expect(second.suppressed).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('DoD#9: STALE behandlas ALDRIG som REJECTED (ingen suppression)', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-stale',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const first = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(first.reviewItemId);

        // Canonical identity ändras UTANFÖR review-flödet innan beslut fattas.
        await prisma.brfBuilding.create({
          data: {
            propertyId: (
              await prisma.brfProperty.findFirstOrThrow({
                where: { physicalAddress: { brfId } },
              })
            ).id,
            lantmaterietObjectId: `stale-bldg-${Date.now()}`,
          },
        });

        await expect(
          service.approve(first.reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Godkänn (kommer bli STALE)',
          }),
        ).rejects.toThrow();

        const staleDetail = await service.getReviewItemDetail(
          first.reviewItemId,
        );
        expect(staleDetail.status).toBe('STALE');

        const second = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test efter stale',
          current,
          proposed,
        });
        expect(second.suppressed).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('DoD#9: SUPERSEDED behandlas ALDRIG som REJECTED (ingen suppression)', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'reject-loop-superseded',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        // Ett ändrat fynd superseder det första OPEN-objektet (befintlig BRF-133-semantik).
        const changedProposed = withOneMoreBuilding(proposed, propertyObjectId);
        const supersedeResult = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test - ändrat fynd',
          current,
          proposed: changedProposed,
        });
        expect(supersedeResult.superseded).toBe(true);

        // Ett tredje anrop med EXAKT det ursprungliga (nu SUPERSEDED) paret
        // ska inte suppressas - SUPERSEDED är inte REJECTED.
        const third = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test efter superseded',
          current,
          proposed,
        });
        expect(third.suppressed).toBe(false);
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('BRF-140 STEG 3/21: transaktionell apply - fingerprint mismatch rullar tillbaka ALLT', () => {
    it('STEG 3: en missmatchande skrivning rullas tillbaka helt - canonical state EFTER = canonical state FÖRE, review förblir OPEN', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'txn-rollback',
        building: { isMainBuilding: null, constructionYear: null },
      });
      try {
        const before = await persistence.getStored(brfId);
        const beforeFingerprint = computeIdentityFingerprint(before);
        const beforeRow = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });

        const proposedB = withOneMoreBuilding(before, propertyObjectId);
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current: before,
          proposed: proposedB,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);

        // STEG 21: simulera (utan ett verkligt, avsiktligt trasigt BRF) att
        // det som FAKTISKT skulle skrivas (C) INTE är det som
        // `proposedFingerprint` en gång beräknades från (B) - en
        // kontrollerad testuppställning, inte en gissning om en verklig bugg.
        const proposedC = withOneMoreBuilding(proposedB, propertyObjectId);
        await prisma.physicalIdentityReviewItem.update({
          where: { id: reviewItemId },
          data: { proposedSnapshot: proposedC as unknown as object },
        });

        await expect(
          service.approve(reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Godkänn (kommer missmatcha och rullas tillbaka)',
          }),
        ).rejects.toThrow(ConflictException);

        // Canonical state MÅSTE vara EXAKT vad det var FÖRE försöket.
        const afterFingerprint = computeIdentityFingerprint(
          await persistence.getStored(brfId),
        );
        expect(afterFingerprint).toBe(beforeFingerprint);
        const afterRow = await prisma.brfPhysicalAddress.findUniqueOrThrow({
          where: { brfId },
          include: { properties: { include: { buildings: true } } },
        });
        expect(afterRow.updatedAt.getTime()).toBe(
          beforeRow.updatedAt.getTime(),
        );
        expect(
          afterRow.properties.flatMap((p) => p.buildings),
        ).toHaveLength(
          beforeRow.properties.flatMap((p) => p.buildings).length,
        );

        // Review förblir OPEN - ALDRIG APPROVED vid en rollback.
        const afterDetail = await service.getReviewItemDetail(reviewItemId);
        expect(afterDetail.status).toBe('OPEN');
        expect(afterDetail.decision).toBeNull();

        const mismatchEvent = afterDetail.auditEvents.find(
          (e) => e.applyResult === 'FINGERPRINT_MISMATCH',
        );
        expect(mismatchEvent).toBeDefined();
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('BRF-140 STEG 4/6/13/14: multi-property byggnadsmatchning', () => {
    it('C: flera fastigheter, EXAKT external ID - godkänns korrekt, 0 byggnader tappas', async () => {
      const { brfId, propertyObjectIds } = await createMultiPropertyFixture(
        prisma,
        {
          suffix: 'exact-id',
          properties: [{ registerenhetId: null }, { registerenhetId: null }],
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed: PhysicalIdentity = {
          ...current,
          buildings: [
            {
              objectId: 'b1',
              propertyObjectId: propertyObjectIds[0],
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1970,
            },
            {
              objectId: 'b2',
              propertyObjectId: propertyObjectIds[1],
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1980,
            },
          ],
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        const result = await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänn',
        });
        expect(result.status).toBe('APPROVED');

        const stored = await persistence.getStored(brfId);
        expect(stored.buildings).toHaveLength(2);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('D: flera fastigheter, stabil registerenhetId-relation (INGEN exakt objectId-träff) - godkänns korrekt via Tier 2', async () => {
      const { brfId, propertyObjectIds } = await createMultiPropertyFixture(
        prisma,
        {
          suffix: 'stable-relation',
          properties: [
            { registerenhetId: 'reg-A' },
            { registerenhetId: 'reg-B' },
          ],
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed: PhysicalIdentity = {
          ...current,
          properties: current.properties.map((p, i) => ({
            ...p,
            registerenhetId: i === 0 ? 'reg-A' : 'reg-B',
          })),
          buildings: [
            {
              objectId: 'b1',
              propertyObjectId: 'reg-A',
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1970,
            },
            {
              objectId: 'b2',
              propertyObjectId: 'reg-B',
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1980,
            },
            {
              objectId: 'b3',
              propertyObjectId: 'reg-B',
              geometry: null,
              centroid: null,
              isMainBuilding: false,
              constructionYear: 1980,
            },
          ],
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'REGISTER_UNIT_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        const result = await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänn',
        });
        expect(result.status).toBe('APPROVED');

        const stored = await persistence.getStored(brfId);
        expect(stored.buildings).toHaveLength(3);
        expect(
          stored.properties.find((p) => p.objectId === propertyObjectIds[1])
            ?.addresses,
        ).toBeDefined();
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('F: building saknar entydig property-relation (2+ fastigheter delar SAMMA registerenhetId) ⇒ MAPPING_CONFLICT, 0 writes', async () => {
      const { brfId, propertyObjectIds } = await createMultiPropertyFixture(
        prisma,
        {
          suffix: 'ambiguous',
          properties: [
            { registerenhetId: 'reg-shared' },
            { registerenhetId: 'reg-shared' },
          ],
        },
      );
      try {
        const before = await persistence.getStored(brfId);
        const beforeFingerprint = computeIdentityFingerprint(before);

        const proposed: PhysicalIdentity = {
          ...before,
          properties: before.properties.map((p) => ({
            ...p,
            registerenhetId: 'reg-shared',
          })),
          buildings: [
            {
              objectId: 'b1',
              propertyObjectId: 'reg-shared',
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1970,
            },
          ],
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'REGISTER_UNIT_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current: before,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);

        await expect(
          service.approve(reviewItemId, {
            reviewVersion: detail.reviewVersion,
            decisionNote: 'Godkänn (kommer bli MAPPING_CONFLICT)',
          }),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'PHYSICAL_IDENTITY_REVIEW_MAPPING_CONFLICT',
          }),
        });

        // 0 writes - canonical identity exakt oförändrad.
        const afterFingerprint = computeIdentityFingerprint(
          await persistence.getStored(brfId),
        );
        expect(afterFingerprint).toBe(beforeFingerprint);

        const afterDetail = await service.getReviewItemDetail(reviewItemId);
        expect(afterDetail.status).toBe('OPEN');
        const conflictEvent = afterDetail.auditEvents.find(
          (e) => e.applyResult === 'MAPPING_CONFLICT',
        );
        expect(conflictEvent).toBeDefined();
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });

  describe('BRF-140 STEG 13/15: matris-kompletteringar (B/H, G, I) och proveniensbevarande', () => {
    it('B/H: en fastighet får en YTTERLIGARE byggnad tillagd - godkänns, båda byggnaderna persisteras entydigt', async () => {
      const { brfId, propertyObjectId, buildingObjectId } = await createFixture(
        prisma,
        {
          suffix: 'add-building',
          building: { isMainBuilding: true, constructionYear: 1960 },
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed = withOneMoreBuilding(current, propertyObjectId);
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        const result = await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänn',
        });
        expect(result.status).toBe('APPROVED');

        const stored = await persistence.getStored(brfId);
        expect(stored.properties).toHaveLength(1);
        expect(stored.buildings).toHaveLength(2);
        expect(
          stored.buildings.find((b) => b.objectId === buildingObjectId)
            ?.isMainBuilding,
        ).toBe(true);
        expect(
          stored.buildings.every((b) => b.propertyObjectId === propertyObjectId),
        ).toBe(true);
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('G: en HELT NY fastighet läggs till utöver den befintliga - godkänns, båda fastigheterna persisteras', async () => {
      const { brfId, propertyObjectId } = await createFixture(prisma, {
        suffix: 'add-property',
        building: null,
      });
      try {
        const current = await persistence.getStored(brfId);
        const newPropertyObjectId = `prop-new-${Date.now()}`;
        const proposed: PhysicalIdentity = {
          ...current,
          properties: [
            ...current.properties,
            {
              objectId: newPropertyObjectId,
              designation: 'Testtrakt ny 2:2',
              municipality: 'Göteborg',
              geometry: null,
              centroid: null,
              arealSqm: null,
              addresses: [],
            },
          ],
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'REGISTER_UNIT_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        const result = await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänn',
        });
        expect(result.status).toBe('APPROVED');

        const stored = await persistence.getStored(brfId);
        expect(stored.properties.map((p) => p.objectId).sort()).toEqual(
          [propertyObjectId, newPropertyObjectId].sort(),
        );
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('I: en byggnad flyttas från EN fastighet till en ANNAN (exakt objectId-koppling ändras) - godkänns, ny koppling persisteras', async () => {
      const { brfId, propertyObjectIds } = await createMultiPropertyFixture(
        prisma,
        {
          suffix: 'move-building',
          properties: [{ registerenhetId: null }, { registerenhetId: null }],
        },
      );
      try {
        const current = await persistence.getStored(brfId);
        const proposed: PhysicalIdentity = {
          ...current,
          buildings: [
            {
              objectId: 'movable-building',
              propertyObjectId: propertyObjectIds[0],
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1990,
            },
          ],
        };
        const { reviewItemId: firstReviewId } =
          await service.recordBlockedChange({
            brfId,
            verificationMode: 'REGISTER_UNIT_BASED',
            classification: 'STRUCTURAL_CHANGE',
            reason: 'Placera byggnaden första gången',
            current,
            proposed,
          });
        const firstDetail = await service.getReviewItemDetail(firstReviewId);
        await service.approve(firstReviewId, {
          reviewVersion: firstDetail.reviewVersion,
          decisionNote: 'Godkänn placering',
        });

        const afterFirst = await persistence.getStored(brfId);
        expect(
          afterFirst.buildings.find((b) => b.objectId === 'movable-building')
            ?.propertyObjectId,
        ).toBe(propertyObjectIds[0]);

        const movedProposed: PhysicalIdentity = {
          ...afterFirst,
          buildings: [
            {
              objectId: 'movable-building',
              propertyObjectId: propertyObjectIds[1],
              geometry: null,
              centroid: null,
              isMainBuilding: true,
              constructionYear: 1990,
            },
          ],
        };
        const { reviewItemId: secondReviewId } =
          await service.recordBlockedChange({
            brfId,
            verificationMode: 'REGISTER_UNIT_BASED',
            classification: 'STRUCTURAL_CHANGE',
            reason: 'Flytta byggnaden till andra fastigheten',
            current: afterFirst,
            proposed: movedProposed,
          });
        const secondDetail = await service.getReviewItemDetail(secondReviewId);
        const result = await service.approve(secondReviewId, {
          reviewVersion: secondDetail.reviewVersion,
          decisionNote: 'Godkänn flytt',
        });
        expect(result.status).toBe('APPROVED');

        const afterMove = await persistence.getStored(brfId);
        expect(afterMove.buildings).toHaveLength(1);
        expect(afterMove.buildings[0].propertyObjectId).toBe(
          propertyObjectIds[1],
        );
      } finally {
        await cleanup(prisma, brfId);
      }
    });

    it('STEG 15: proveniens (addressSource/propertySource/buildingSource) bevaras oförändrad genom den transaktionella apply-vägen', async () => {
      const { brfId } = await createFixture(prisma, {
        suffix: 'provenance',
        building: { isMainBuilding: true, constructionYear: 1955 },
      });
      try {
        const current = await persistence.getStored(brfId);
        expect(current.provenance.addressSource).toBe(ADDRESS_BASED_SOURCE);

        const proposed: PhysicalIdentity = {
          ...current,
          properties: current.properties.map((p) => ({
            ...p,
            arealSqm: 1234,
          })),
        };
        const { reviewItemId } = await service.recordBlockedChange({
          brfId,
          verificationMode: 'ADDRESS_BASED',
          classification: 'STRUCTURAL_CHANGE',
          reason: 'Test',
          current,
          proposed,
        });
        const detail = await service.getReviewItemDetail(reviewItemId);
        await service.approve(reviewItemId, {
          reviewVersion: detail.reviewVersion,
          decisionNote: 'Godkänn',
        });

        const stored = await persistence.getStored(brfId);
        expect(stored.provenance.addressSource).toBe(ADDRESS_BASED_SOURCE);
        expect(stored.properties[0].arealSqm).toBe(1234);
      } finally {
        await cleanup(prisma, brfId);
      }
    });
  });
});
