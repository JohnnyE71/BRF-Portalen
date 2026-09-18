import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AddressSourceConflictReviewService } from './address-source-conflict-review.service';

async function createConflictFixture(
  prisma: PrismaService,
  opts: {
    suffix: string;
    brfStreet: string;
    brfPostalCode?: string;
    brfPostalCity?: string;
    bolagsverketStreet: string;
    bolagsverketPostalCode?: string;
    bolagsverketPostalCity?: string;
  },
) {
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-145 Testfixtur ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF145-${opts.suffix}-${Date.now()}`,
      correspondenceStreet: opts.brfStreet,
      correspondencePostalCode: opts.brfPostalCode ?? '41135',
      correspondencePostalCity: opts.brfPostalCity ?? 'GÖTEBORG',
    },
  });
  await prisma.bolagsverketOrganisation.create({
    data: {
      brfId: brf.id,
      organisationNumber: brf.organisationNumber!,
      correspondenceStreet: opts.bolagsverketStreet,
      correspondencePostalCode: opts.bolagsverketPostalCode ?? '41135',
      correspondencePostalCity: opts.bolagsverketPostalCity ?? 'GÖTEBORG',
      fetchedAt: new Date(),
    },
  });
  return brf.id;
}

async function cleanup(prisma: PrismaService, brfId: string) {
  await prisma.addressSourceConflictReview.deleteMany({ where: { brfId } });
  await prisma.brf.delete({ where: { id: brfId } });
}

describe('BRF-145: AddressSourceConflictReviewService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: AddressSourceConflictReviewService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AddressSourceConflictReviewService(prisma);
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('discoverConflicts() / recordConflict() (STEG 19/20)', () => {
    it('previewConflicts() (STEG 34 dry-run) hittar samma konflikt men skriver INGENTING', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'preview-dry-run',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        const preview = await service.previewConflicts([brfId]);
        expect(preview.conflicts).toHaveLength(1);
        expect(preview.conflicts[0].brfId).toBe(brfId);
        const reviews = await service.getReviewsForBrf(brfId);
        expect(reviews).toHaveLength(0); // 0 skrivningar
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('skapar ett OPEN-objekt för en genuin, kvarvarande källkonflikt', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'discover-1',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const reviews = await service.getReviewsForBrf(brfId);
        expect(reviews).toHaveLength(1);
        expect(reviews[0].status).toBe('OPEN');
        expect(reviews[0].conflictReason).toMatch(/Stampgatan/);
        expect(reviews[0].conflictReason).toMatch(/Godhemsgatan/);
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('skapar INGEN review när adresserna endast skiljer sig i postnummer (BRF-145 Del A-fixen gäller identiskt här)', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'discover-postal-tolerant',
        brfStreet: 'Kristinelundsgatan 5',
        brfPostalCode: '41135',
        bolagsverketStreet: 'Kristinelundsgatan 5',
        bolagsverketPostalCode: '41137',
      });
      try {
        await service.discoverConflicts([brfId]);
        const reviews = await service.getReviewsForBrf(brfId);
        expect(reviews).toHaveLength(0);
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('idempotent: en andra discoverConflicts()-körning mot en OFÖRÄNDRAD konflikt skapar INGEN dubblett', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'discover-idempotent',
        brfStreet: 'Åbybergsgatan 47',
        bolagsverketStreet: 'Åbybergsgatan 49',
      });
      try {
        await service.discoverConflicts([brfId]);
        const first = await service.getReviewsForBrf(brfId);
        expect(first).toHaveLength(1);
        const firstId = first[0].id;
        const firstFingerprintProxy = first[0].reviewVersion;

        await service.discoverConflicts([brfId]);
        const second = await service.getReviewsForBrf(brfId);
        expect(second).toHaveLength(1); // 0 dubbletter
        expect(second[0].id).toBe(firstId); // samma objekt återanvänt
        expect(second[0].reviewVersion).toBe(firstFingerprintProxy);
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('en ÄNDRAD konflikt superseder det gamla OPEN-objektet och skapar ett nytt', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'discover-supersede',
        brfStreet: 'Vestagatan 5',
        bolagsverketStreet: 'Vestagatan 3',
      });
      try {
        await service.discoverConflicts([brfId]);
        const first = await service.getReviewsForBrf(brfId);
        expect(first).toHaveLength(1);
        const oldId = first[0].id;

        await prisma.brf.update({
          where: { id: brfId },
          data: { correspondenceStreet: 'Vestagatan 7' },
        });
        await service.discoverConflicts([brfId]);

        const after = await service.getReviewsForBrf(brfId);
        expect(after).toHaveLength(2);
        const old = after.find((r) => r.id === oldId)!;
        const fresh = after.find((r) => r.id !== oldId)!;
        expect(old.status).toBe('SUPERSEDED');
        expect(fresh.status).toBe('OPEN');
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('skapar ingen review när endast en källa bär en fysisk adress (t.ex. c/o hos den andra) - detta är inte en BRF_RECORD-vs-BOLAGSVERKET-konflikt', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'discover-not-both-physical',
        brfStreet: 'Kristinelundsgatan 5',
        bolagsverketStreet: 'c/o Riksbyggen',
      });
      try {
        await service.discoverConflicts([brfId]);
        const reviews = await service.getReviewsForBrf(brfId);
        expect(reviews).toHaveLength(0);
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);
  });

  describe('beslut: useBrfSourceAddress/useBolagsverketSourceAddress/keepUnresolved (STEG 16/20/21/22)', () => {
    it('useBrfSourceAddress() markerar RESOLVED, sätter decision, skriver ALDRIG physical identity', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-use-brf',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);
        const detail = await service.useBrfSourceAddress(review.id, {
          reviewVersion: review.reviewVersion,
          decisionNote: 'Test: BRF-postens adress bekräftad korrekt.',
        });
        expect(detail.status).toBe('RESOLVED');
        expect(detail.decision).toBe('USE_BRF_SOURCE_ADDRESS');

        const physicalAddressRow = await prisma.brfPhysicalAddress.findUnique({
          where: { brfId },
        });
        expect(physicalAddressRow).toBeNull(); // STEG 16: review ≠ VERIFIED, ingen skrivning

        const effective = await service.getEffectivePhysicalAddress(brfId);
        expect(effective?.street).toBe('Stampgatan 46');
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('useBolagsverketSourceAddress() ger effectivePhysicalAddress = Bolagsverkets adress', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-use-bv',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);
        await service.useBolagsverketSourceAddress(review.id, {
          reviewVersion: review.reviewVersion,
          decisionNote: 'Test: Bolagsverkets adress bekräftad korrekt.',
        });
        const effective = await service.getEffectivePhysicalAddress(brfId);
        expect(effective?.street).toBe('Godhemsgatan 13');
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('keepUnresolved() ger ALDRIG en effectivePhysicalAddress - fortsätter blockera nedströms', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-keep-unresolved',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);
        const detail = await service.keepUnresolved(review.id, {
          reviewVersion: review.reviewVersion,
          decisionNote: 'Test: genuint olöst, kräver mer evidens.',
        });
        expect(detail.status).toBe('RESOLVED');
        expect(detail.decision).toBe('KEEP_UNRESOLVED');
        const effective = await service.getEffectivePhysicalAddress(brfId);
        expect(effective).toBeNull();
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('ett redan RESOLVED objekt kan inte beslutas igen (state machine: inget dolt återöppnande)', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-terminal',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);
        await service.useBrfSourceAddress(review.id, {
          reviewVersion: review.reviewVersion,
          decisionNote: 'Första beslutet.',
        });
        await expect(
          service.useBolagsverketSourceAddress(review.id, {
            reviewVersion: review.reviewVersion,
            decisionNote: 'Andra, sena försöket.',
          }),
        ).rejects.toThrow();
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('stale källdata: BRF-adressen ändras efter granskningsobjektets skapande ⇒ beslutet avvisas och objektet markeras STALE', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-stale-source',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);

        await prisma.brf.update({
          where: { id: brfId },
          data: { correspondenceStreet: 'Helt Annan Gata 1' },
        });

        await expect(
          service.useBrfSourceAddress(review.id, {
            reviewVersion: review.reviewVersion,
            decisionNote: 'Försök mot inaktuellt underlag.',
          }),
        ).rejects.toThrow();

        const reloaded = await prisma.addressSourceConflictReview.findUnique({
          where: { id: review.id },
        });
        expect(reloaded?.status).toBe('STALE');
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('stale reviewVersion (klientens token är inaktuellt): avvisas med tydligt fel, ingen blind skrivning', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-stale-version',
        brfStreet: 'Stampgatan 46',
        bolagsverketStreet: 'Godhemsgatan 13',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);
        await expect(
          service.useBrfSourceAddress(review.id, {
            reviewVersion: 'ett-helt-fel-token',
            decisionNote: 'Test.',
          }),
        ).rejects.toThrow();
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);

    it('en STALE/SUPERSEDED reviews decision konsumeras aldrig av getEffectivePhysicalAddress()', async () => {
      const brfId = await createConflictFixture(prisma, {
        suffix: 'decide-invalid-not-consumed',
        brfStreet: 'Vestagatan 5',
        bolagsverketStreet: 'Vestagatan 3',
      });
      try {
        await service.discoverConflicts([brfId]);
        const [review] = await service.getReviewsForBrf(brfId);
        // Superseda den manuellt (simulerar att en ny discoverConflicts()-körning hittat en ändrad konflikt).
        await prisma.addressSourceConflictReview.update({
          where: { id: review.id },
          data: { status: 'SUPERSEDED' },
        });
        const effective = await service.getEffectivePhysicalAddress(brfId);
        expect(effective).toBeNull();
      } finally {
        await cleanup(prisma, brfId);
      }
    }, 60000);
  });
});
