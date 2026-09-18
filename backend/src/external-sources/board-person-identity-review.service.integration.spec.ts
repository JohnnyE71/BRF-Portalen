import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardPersonIdentityReviewService } from './board-person-identity-review.service';
import { BoardRole, VerificationStatus } from '../../generated/prisma/client';

/**
 * BRF-145 (Board Person Identity Review) — integrationstest mot
 * dev-databasen. Varje test bygger sin EGEN, isolerade Brf+BoardMember-
 * fixtur och städar exakt sina egna rader (BRF-091-lärdomen: aldrig ett
 * oscopat/villkorsbaserat "ser oanvänd ut"-DELETE).
 */

async function createBrf(prisma: PrismaService, suffix: string) {
  return prisma.brf.create({
    data: {
      name: `BRF-145 (Board Person Identity Review) Testfixtur ${suffix} ${Date.now()}-${Math.random()}`,
      municipality: 'Testkommun-BoardPersonIdentityReview',
    },
  });
}

async function createSourceRef(prisma: PrismaService) {
  const source = await prisma.source.create({
    data: { type: 'MANUAL_ENTRY', capturedAt: new Date() },
  });
  const ref = await prisma.sourceReference.create({
    data: { sourceId: source.id },
  });
  return { sourceId: source.id, sourceReferenceId: ref.id };
}

interface CreateMemberOpts {
  brfId: string;
  name: string;
  role: BoardRole;
  reportingYear: number;
  sourceReferenceId: string;
  personKey?: string | null;
  verificationStatus?: VerificationStatus;
  phone?: string;
  email?: string;
}

async function createMember(prisma: PrismaService, opts: CreateMemberOpts) {
  return prisma.boardMember.create({
    data: {
      brfId: opts.brfId,
      name: opts.name,
      role: opts.role,
      reportingYear: opts.reportingYear,
      sourceReferenceId: opts.sourceReferenceId,
      personKey: opts.personKey ?? null,
      verificationStatus: opts.verificationStatus ?? 'UNVERIFIED',
      phone: opts.phone,
      email: opts.email,
      dataQuality: 'INFERRED',
    },
  });
}

async function cleanup(
  prisma: PrismaService,
  brfIds: string[],
  sourceIds: string[],
) {
  await prisma.boardPersonIdentityReviewAuditEvent.deleteMany({
    where: { reviewItem: { brfId: { in: brfIds } } },
  });
  await prisma.boardPersonIdentityReview.deleteMany({
    where: { brfId: { in: brfIds } },
  });
  await prisma.boardMember.deleteMany({ where: { brfId: { in: brfIds } } });
  await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
  await prisma.sourceReference.deleteMany({
    where: { sourceId: { in: sourceIds } },
  });
  await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
}

describe('BRF-145 (Board Person Identity Review): BoardPersonIdentityReviewService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BoardPersonIdentityReviewService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BoardPersonIdentityReviewService(prisma);
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('syncReviewQueue() skapar ett OPEN-objekt för en genuin SAME_YEAR_ROLE_CONFLICT-grupp', async () => {
    const brf = await createBrf(prisma, 'sync-open');
    const ref = await createSourceRef(prisma);
    try {
      const m1 = await createMember(prisma, {
        brfId: brf.id,
        name: 'Test Person',
        role: 'ORDFORANDE',
        reportingYear: 2025,
        sourceReferenceId: ref.sourceReferenceId,
      });
      const m2 = await createMember(prisma, {
        brfId: brf.id,
        name: 'Test Person',
        role: 'LEDAMOT',
        reportingYear: 2025,
        sourceReferenceId: ref.sourceReferenceId,
      });

      const result = await service.syncReviewQueue([brf.id]);
      expect(result.created).toBe(1);

      const reviews = await service.getReviewsForBrf(brf.id);
      expect(reviews).toHaveLength(1);
      expect(reviews[0].status).toBe('OPEN');
      expect(reviews[0].candidatePersonKey).toBe('test person');
      expect(new Set(reviews[0].boardMemberIds)).toEqual(
        new Set([m1.id, m2.id]),
      );
      expect(reviews[0].roleConflictCategory).toBe(
        'COMPATIBLE_ROLE_COMBINATION',
      );
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('syncReviewQueue() är idempotent: en andra körning utan förändring skapar 0 nya', async () => {
    const brf = await createBrf(prisma, 'sync-idempotent');
    const ref = await createSourceRef(prisma);
    try {
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Idempotent Person',
        role: 'SUPPLEANT',
        reportingYear: 2020,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Idempotent Person',
        role: 'SUPPLEANT',
        reportingYear: 2020,
        sourceReferenceId: ref.sourceReferenceId,
      });

      const first = await service.syncReviewQueue([brf.id]);
      expect(first.created).toBe(1);
      const second = await service.syncReviewQueue([brf.id]);
      expect(second.created).toBe(0);
      expect(second.unchanged).toBe(1);

      const reviews = await service.getReviewsForBrf(brf.id);
      expect(reviews).toHaveLength(1);
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('grupperar ALDRIG över BRF-gränser - samma namn i två BRF ger två skilda reviews', async () => {
    const brfA = await createBrf(prisma, 'cross-brf-a');
    const brfB = await createBrf(prisma, 'cross-brf-b');
    const ref = await createSourceRef(prisma);
    try {
      for (const brfId of [brfA.id, brfB.id]) {
        await createMember(prisma, {
          brfId,
          name: 'Delat Namn',
          role: 'ORDFORANDE',
          reportingYear: 2024,
          sourceReferenceId: ref.sourceReferenceId,
        });
        await createMember(prisma, {
          brfId,
          name: 'Delat Namn',
          role: 'LEDAMOT',
          reportingYear: 2024,
          sourceReferenceId: ref.sourceReferenceId,
        });
      }

      await service.syncReviewQueue([brfA.id, brfB.id]);
      const reviewsA = await service.getReviewsForBrf(brfA.id);
      const reviewsB = await service.getReviewsForBrf(brfB.id);
      expect(reviewsA).toHaveLength(1);
      expect(reviewsB).toHaveLength(1);
      expect(reviewsA[0].id).not.toBe(reviewsB[0].id);
      const idsA = new Set(reviewsA[0].boardMemberIds);
      const idsB = new Set(reviewsB[0].boardMemberIds);
      expect([...idsA].every((id) => !idsB.has(id))).toBe(true);
    } finally {
      await cleanup(prisma, [brfA.id, brfB.id], [ref.sourceId]);
    }
  }, 60000);

  it('SAME_PERSON: decide() sätter PENDING_APPLY, apply() skriver EXAKT candidatePersonKey och lämnar övriga fält orörda', async () => {
    const brf = await createBrf(prisma, 'same-person-flow');
    const ref = await createSourceRef(prisma);
    try {
      const m1 = await createMember(prisma, {
        brfId: brf.id,
        name: 'Samma Person',
        role: 'KASSOR',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
        phone: '0701112222',
      });
      const m2 = await createMember(prisma, {
        brfId: brf.id,
        name: 'Samma Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);
      const [review] = await service.getReviewsForBrf(brf.id);

      const decided = await service.decideSamePerson(review.id, {
        reviewVersion: review.reviewVersion,
        decisionNote: 'Samma person, kassör är även formellt ledamot.',
      });
      expect(decided.status).toBe('PENDING_APPLY');
      expect(decided.decision).toBe('SAME_PERSON');

      const applied = await service.apply(review.id, {
        reviewVersion: decided.reviewVersion,
      });
      expect(applied.status).toBe('RESOLVED');
      expect(applied.appliedAt).not.toBeNull();

      const rows = await prisma.boardMember.findMany({
        where: { id: { in: [m1.id, m2.id] } },
        orderBy: { id: 'asc' },
      });
      for (const row of rows) {
        expect(row.personKey).toBe('samma person');
      }
      // Servern beräknar personKey själv - identiskt med computePersonKey(name).
      expect(rows.every((r) => r.personKey === 'samma person')).toBe(true);

      // Övriga fält oförändrade (provenance/kontakt/roll/namn).
      const kassor = rows.find((r) => r.id === m1.id)!;
      expect(kassor.role).toBe('KASSOR');
      expect(kassor.phone).toBe('0701112222');
      expect(kassor.name).toBe('Samma Person');
      expect(kassor.sourceReferenceId).toBe(ref.sourceReferenceId);

      // En andra apply() ska avvisas - ingen ny skrivning.
      await expect(
        service.apply(review.id, { reviewVersion: decided.reviewVersion }),
      ).rejects.toMatchObject({
        response: { code: 'BOARD_PERSON_IDENTITY_REVIEW_ALREADY_RESOLVED' },
      });
      const rowsAfterSecondApply = await prisma.boardMember.findMany({
        where: { id: { in: [m1.id, m2.id] } },
      });
      expect(
        rowsAfterSecondApply.every((r) => r.personKey === 'samma person'),
      ).toBe(true);
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('DIFFERENT_PERSONS: löser direkt (RESOLVED), rör aldrig personKey, och en oförändrad omkörning suppressas', async () => {
    const brf = await createBrf(prisma, 'different-persons');
    const ref = await createSourceRef(prisma);
    try {
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Olika Personer',
        role: 'SUPPLEANT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Olika Personer',
        role: 'ORDFORANDE',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);
      const [review] = await service.getReviewsForBrf(brf.id);

      const decided = await service.decideDifferentPersons(review.id, {
        reviewVersion: review.reviewVersion,
        decisionNote: 'Suppleant respektive ordförande är olika personer.',
      });
      expect(decided.status).toBe('RESOLVED');
      expect(decided.decision).toBe('DIFFERENT_PERSONS');

      const rows = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
      });
      expect(rows.every((r) => r.personKey === null)).toBe(true);

      // Regenerering: en oförändrad omkörning ska SUPPRESSAS, inte återöppna.
      const resync = await service.syncReviewQueue([brf.id]);
      expect(resync.created).toBe(0);
      expect(resync.suppressed).toBe(1);
      const reviewsAfter = await service.getReviewsForBrf(brf.id);
      expect(reviewsAfter.filter((r) => r.status === 'OPEN')).toHaveLength(0);
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('KEEP_SEPARATE_UNRESOLVED: löser direkt, personKey förblir null, suppressas vid oförändrad omkörning', async () => {
    const brf = await createBrf(prisma, 'keep-separate');
    const ref = await createSourceRef(prisma);
    try {
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Osäker Identitet',
        role: 'SUPPLEANT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Osäker Identitet',
        role: 'VALBEREDNING',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);
      const [review] = await service.getReviewsForBrf(brf.id);

      const decided = await service.decideKeepSeparateUnresolved(review.id, {
        reviewVersion: review.reviewVersion,
        decisionNote: 'Evidensen räcker inte för ett säkert beslut.',
      });
      expect(decided.status).toBe('RESOLVED');
      expect(decided.decision).toBe('KEEP_SEPARATE_UNRESOLVED');

      const rows = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
      });
      expect(rows.every((r) => r.personKey === null)).toBe(true);

      const resync = await service.syncReviewQueue([brf.id]);
      expect(resync.suppressed).toBe(1);
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('REJECT_REVIEW: löser direkt, personKey oförändrad', async () => {
    const brf = await createBrf(prisma, 'reject-review');
    const ref = await createSourceRef(prisma);
    try {
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Felaktigt Förslag',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Felaktigt Förslag',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);
      const [review] = await service.getReviewsForBrf(brf.id);

      const decided = await service.decideRejectReview(review.id, {
        reviewVersion: review.reviewVersion,
        decisionNote: 'Granskningsförslaget är irrelevant.',
      });
      expect(decided.status).toBe('RESOLVED');
      expect(decided.decision).toBe('REJECT_REVIEW');

      const rows = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
      });
      expect(rows.every((r) => r.personKey === null)).toBe(true);
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('stale review: en ändring av underlaget efter skapande blockerar decide(), markerar STALE, och en omkörning ger ett FÄRSKT granskningsunderlag', async () => {
    const brf = await createBrf(prisma, 'stale-review');
    const ref = await createSourceRef(prisma);
    try {
      const m1 = await createMember(prisma, {
        brfId: brf.id,
        name: 'Föränderlig Person',
        role: 'ORDFORANDE',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Föränderlig Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);
      const [review] = await service.getReviewsForBrf(brf.id);

      // Underlaget ändras EFTER att granskningen skapades (t.ex. en
      // korrigering av rollen) - review.fingerprint blir nu inaktuell.
      await prisma.boardMember.update({
        where: { id: m1.id },
        data: { role: 'VICE_ORDFORANDE' },
      });

      await expect(
        service.decideSamePerson(review.id, {
          reviewVersion: review.reviewVersion,
          decisionNote: 'Ska blockeras.',
        }),
      ).rejects.toMatchObject({
        response: { code: 'BOARD_PERSON_IDENTITY_REVIEW_STALE' },
      });

      const staleReview = await service.getReviewDetail(review.id);
      expect(staleReview.status).toBe('STALE');

      // personKey ska INTE ha skrivits av det blockerade försöket.
      const rows = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
      });
      expect(rows.every((r) => r.personKey === null)).toBe(true);

      // Omkörning ska ge ett NYTT, färskt OPEN-underlag (annan fingerprint).
      const resync = await service.syncReviewQueue([brf.id]);
      expect(resync.created).toBe(1);
      const freshReviews = await service.getReviewsForBrf(brf.id);
      const freshOpen = freshReviews.find((r) => r.status === 'OPEN');
      expect(freshOpen).toBeDefined();
      expect(freshOpen!.id).not.toBe(review.id);
      expect(freshOpen!.reviewVersion).not.toBe(review.reviewVersion);
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('en felaktig reviewVersion avvisas (VERSION_MISMATCH) utan att ändra status', async () => {
    const brf = await createBrf(prisma, 'version-mismatch');
    const ref = await createSourceRef(prisma);
    try {
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Version Mismatch',
        role: 'ORDFORANDE',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Version Mismatch',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);
      const [review] = await service.getReviewsForBrf(brf.id);

      await expect(
        service.decideSamePerson(review.id, {
          reviewVersion: 'fel-version',
          decisionNote: 'Ska avvisas.',
        }),
      ).rejects.toMatchObject({
        response: { code: 'BOARD_PERSON_IDENTITY_REVIEW_VERSION_MISMATCH' },
      });

      const stillOpen = await service.getReviewDetail(review.id);
      expect(stillOpen.status).toBe('OPEN');
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);

  it('BRF-144:s redan säkert länkade population (ALREADY_LINKED) förblir helt opåverkad', async () => {
    const brf = await createBrf(prisma, 'brf144-safe-population');
    const ref = await createSourceRef(prisma);
    try {
      const safeMember = await createMember(prisma, {
        brfId: brf.id,
        name: 'Redan Säker Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
        personKey: 'redan säker person',
      });
      // Lägg samtidigt till en genuin REVIEW_REQUIRED-grupp i SAMMA BRF, för
      // att bevisa att de två hanteras helt oberoende av varandra.
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Blockerad Person',
        role: 'ORDFORANDE',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });
      await createMember(prisma, {
        brfId: brf.id,
        name: 'Blockerad Person',
        role: 'LEDAMOT',
        reportingYear: 2024,
        sourceReferenceId: ref.sourceReferenceId,
      });

      await service.syncReviewQueue([brf.id]);

      const reviews = await service.getReviewsForBrf(brf.id);
      expect(reviews).toHaveLength(1);
      expect(reviews[0].candidatePersonKey).toBe('blockerad person');

      const safeRowAfter = await prisma.boardMember.findUnique({
        where: { id: safeMember.id },
      });
      expect(safeRowAfter?.personKey).toBe('redan säker person');
    } finally {
      await cleanup(prisma, [brf.id], [ref.sourceId]);
    }
  }, 60000);
});
