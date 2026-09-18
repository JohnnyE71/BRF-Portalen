import 'dotenv/config';
import { ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PropertyChainOutcome } from '../lantmateriet-property-lookup';
import {
  PhysicalIdentityExceptionService,
  EXCEPTION_OUTCOMES,
} from './physical-identity-exception.service';

/** Samma stub-mönster som physical-identity-persistence.service.integration.spec.ts - inget nätverksanrop. */
class FakePropertyLookup {
  readonly enabled = true;
  private next: PropertyChainOutcome | null = null;

  queue(outcome: PropertyChainOutcome) {
    this.next = outcome;
  }
  resolveChain(): Promise<PropertyChainOutcome> {
    throw new Error('FakePropertyLookup: resolveChain() ska inte anropas.');
  }
  resolveChainFromRegisterenhet(): Promise<PropertyChainOutcome> {
    if (!this.next) throw new Error('FakePropertyLookup: inget resultat köat');
    return Promise.resolve(this.next);
  }
}

function resolvedChain(
  overrides: Partial<PropertyChainOutcome & { kind: 'RESOLVED' }> = {},
): PropertyChainOutcome {
  return {
    kind: 'RESOLVED',
    chain: {
      addressPoint: null,
      registerenhet: { objektidentitet: 'reg-129-1', designation: 'Dalén 26' },
      municipality: 'Mölndal',
      properties: [
        {
          objektidentitet: 'reg-129-1',
          designation: 'Dalén 26',
          municipality: 'Mölndal',
          geometry: null,
          arealSqm: null,
        },
      ],
      buildings: [],
      addresses: [],
      warnings: [],
      requests: 1,
    },
    ...overrides,
  };
}

/** Ingen fysisk identitetsupplösning behövs för dessa test - alla anrop går via `verifyAndPersistFromRegisterenhet()`. */
class UnusedIdentityResolver {
  resolve(): Promise<never> {
    throw new Error('UnusedIdentityResolver: resolve() ska inte anropas.');
  }
}

async function createBrfWithLookup(
  prisma: PrismaService,
  opts: {
    suffix: string;
    normalizedDesignation: string;
    outcome: (typeof EXCEPTION_OUTCOMES)[number];
  },
) {
  const brf = await prisma.brf.create({
    data: {
      name: `BRF-129 Test ${opts.suffix} ${Date.now()}`,
      organisationNumber: `BRF129-${opts.suffix}-${Date.now()}`,
      municipality: 'MÖLNDAL',
    },
  });
  const lookup = await prisma.propertyDesignationLookup.create({
    data: {
      brfId: brf.id,
      sourceEvidenceText: `Föreningen äger fastigheten ${opts.normalizedDesignation}.`,
      rawDesignation: opts.normalizedDesignation,
      normalizedDesignation: opts.normalizedDesignation,
      lookupMunicipality: 'MÖLNDAL',
      outcome: opts.outcome,
      method: 'BRF-129-test-fixture',
    },
  });
  return { brf, lookup };
}

async function cleanup(prisma: PrismaService, brfId: string) {
  await prisma.brf.delete({ where: { id: brfId } });
}

describe('BRF-129: PhysicalIdentityExceptionService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let fakePropertyLookup: FakePropertyLookup;
  let persistence: PhysicalIdentityPersistenceService;
  let service: PhysicalIdentityExceptionService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    fakePropertyLookup = new FakePropertyLookup();
    persistence = new PhysicalIdentityPersistenceService(
      prisma,
      new UnusedIdentityResolver() as unknown as PhysicalIdentityService,
      fakePropertyLookup,
    );
    service = new PhysicalIdentityExceptionService(prisma, persistence);
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('listExceptions() listar en AMBIGUOUS-kandidat och tar bort den igen efter ett APPROVE_EXACT_MATCH-beslut', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'list-ambiguous',
      normalizedDesignation: 'Testtrakt 1:1',
      outcome: 'AMBIGUOUS',
    });
    try {
      const before = await service.listExceptions();
      expect(before.some((e) => e.brfId === brf.id)).toBe(true);

      const detail = await service.getExceptionDetail(brf.id, 'Testtrakt 1:1');
      fakePropertyLookup.queue(resolvedChain());
      const result = await service.submitDecision({
        brfId: brf.id,
        normalizedDesignation: 'Testtrakt 1:1',
        reviewVersion: detail.reviewVersion,
        decision: 'APPROVE_EXACT_MATCH',
        reason: 'MULTIPLE_LANTMATERIET_MATCHES',
        decisionNote: 'Test: manuellt bekräftad registerenhet.',
        resolvedRegisterenhetsreferens: 'reg-129-1',
      });
      expect(result.populated).toBe(true);
      expect(result.physicalIdentityStatus).toBe('VERIFIED');

      const after = await service.listExceptions();
      expect(after.some((e) => e.brfId === brf.id)).toBe(false);
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('submitDecision() avvisar ett beslut med en inaktuell reviewVersion (stale-write-skydd)', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'stale',
      normalizedDesignation: 'Testtrakt 2:2',
      outcome: 'NO_MATCH',
    });
    try {
      await expect(
        service.submitDecision({
          brfId: brf.id,
          normalizedDesignation: 'Testtrakt 2:2',
          reviewVersion: 'not-the-real-version',
          decision: 'KEEP_UNRESOLVED',
          reason: 'NO_LANTMATERIET_MATCH',
          decisionNote: 'Test.',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('submitDecision() blockerar APPROVE_EXACT_MATCH när BRF:en redan har en olöst CONFLICT-status (CLAUDE.md: CONFLICT löses aldrig av detta flöde)', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'conflict-guard',
      normalizedDesignation: 'Testtrakt 3:3',
      outcome: 'AMBIGUOUS',
    });
    try {
      await prisma.brfPhysicalAddress.create({
        data: {
          brfId: brf.id,
          status: 'CONFLICT',
          addressSource: 'Test',
          lastCheckOutcome: 'CONFLICT',
        },
      });
      const detail = await service.getExceptionDetail(brf.id, 'Testtrakt 3:3');
      await expect(
        service.submitDecision({
          brfId: brf.id,
          normalizedDesignation: 'Testtrakt 3:3',
          reviewVersion: detail.reviewVersion,
          decision: 'APPROVE_EXACT_MATCH',
          reason: 'MULTIPLE_LANTMATERIET_MATCHES',
          decisionNote: 'Test.',
          resolvedRegisterenhetsreferens: 'reg-should-never-be-used',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Ingen skrivning ska ha skett - identiteten är fortfarande CONFLICT.
      const row = await prisma.brfPhysicalAddress.findUniqueOrThrow({
        where: { brfId: brf.id },
      });
      expect(row.status).toBe('CONFLICT');
      const propertyCount = await prisma.brfProperty.count({
        where: { physicalAddressId: row.id },
      });
      expect(propertyCount).toBe(0);
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('submitDecision() MARK_CANONICAL_EQUIVALENT kräver en redan LÖST canonicalDesignation - avvisas annars', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'canonical-invalid',
      normalizedDesignation: 'Testtrakt 4:4',
      outcome: 'NO_MATCH',
    });
    try {
      const detail = await service.getExceptionDetail(brf.id, 'Testtrakt 4:4');
      await expect(
        service.submitDecision({
          brfId: brf.id,
          normalizedDesignation: 'Testtrakt 4:4',
          reviewVersion: detail.reviewVersion,
          decision: 'MARK_CANONICAL_EQUIVALENT',
          reason: 'ALREADY_VERIFIED_VARIANT',
          decisionNote: 'Test.',
          canonicalDesignation: 'Ett påhittat, aldrig löst namn',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('submitDecision() MARK_CANONICAL_EQUIVALENT lyckas mot en genuint redan löst beteckning och skriver ALDRIG fysisk identitet', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'canonical-valid',
      normalizedDesignation: 'Testtrakt 5:5',
      outcome: 'NO_MATCH',
    });
    try {
      // En redan löst (EXACT_MATCH) beteckning för SAMMA BRF - detta är den
      // "redan kända" beteckningen som exceptionen ska markeras som equivalent till.
      await prisma.propertyDesignationLookup.create({
        data: {
          brfId: brf.id,
          sourceEvidenceText: 'Föreningen äger fastigheten Inom Testtrakt 5:5.',
          rawDesignation: 'Inom Testtrakt 5:5',
          normalizedDesignation: 'Inom Testtrakt 5:5',
          lookupMunicipality: 'MÖLNDAL',
          outcome: 'EXACT_MATCH',
          method: 'BRF-129-test-fixture',
        },
      });

      const detail = await service.getExceptionDetail(brf.id, 'Testtrakt 5:5');
      const result = await service.submitDecision({
        brfId: brf.id,
        normalizedDesignation: 'Testtrakt 5:5',
        reviewVersion: detail.reviewVersion,
        decision: 'MARK_CANONICAL_EQUIVALENT',
        reason: 'ALREADY_VERIFIED_VARIANT',
        decisionNote: 'Test: samma fastighet som Inom Testtrakt 5:5.',
        canonicalDesignation: 'Inom Testtrakt 5:5',
      });
      expect(result.populated).toBe(false);

      const physicalRow = await prisma.brfPhysicalAddress.findUnique({
        where: { brfId: brf.id },
      });
      expect(physicalRow).toBeNull();

      const review =
        await prisma.physicalIdentityExceptionReview.findUniqueOrThrow({
          where: { id: result.reviewId },
        });
      expect(review.classification).toBe('CANONICAL_EQUIVALENT');
      expect(review.canonicalDesignation).toBe('Inom Testtrakt 5:5');
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('submitDecision() REJECT_FINDING skriver ALDRIG över eller raderar källevidensen (ExtractedFinding/PropertyDesignationLookup)', async () => {
    const { brf, lookup } = await createBrfWithLookup(prisma, {
      suffix: 'reject',
      normalizedDesignation: 'Testtrakt 6:6',
      outcome: 'NO_MATCH',
    });
    try {
      const detail = await service.getExceptionDetail(brf.id, 'Testtrakt 6:6');
      await service.submitDecision({
        brfId: brf.id,
        normalizedDesignation: 'Testtrakt 6:6',
        reviewVersion: detail.reviewVersion,
        decision: 'REJECT_FINDING',
        reason: 'INSUFFICIENT_EVIDENCE',
        decisionNote: 'Test: falsk beteckning.',
      });

      const stillThere = await prisma.propertyDesignationLookup.findUnique({
        where: { id: lookup.id },
      });
      expect(stillThere).not.toBeNull();
      expect(stillThere?.outcome).toBe('NO_MATCH');
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('samma beslut två gånger (idempotens): andra försöket avvisas p.g.a. inaktuell reviewVersion, inga extra skrivningar', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'idempotent',
      normalizedDesignation: 'Testtrakt 7:7',
      outcome: 'NO_MATCH',
    });
    try {
      const detail = await service.getExceptionDetail(brf.id, 'Testtrakt 7:7');
      await service.submitDecision({
        brfId: brf.id,
        normalizedDesignation: 'Testtrakt 7:7',
        reviewVersion: detail.reviewVersion,
        decision: 'KEEP_UNRESOLVED',
        reason: 'NO_LANTMATERIET_MATCH',
        decisionNote: 'Första beslutet.',
      });

      // Samma (nu inaktuella) reviewVersion igen - ska avvisas, inte skapa ett andra review-beslut.
      await expect(
        service.submitDecision({
          brfId: brf.id,
          normalizedDesignation: 'Testtrakt 7:7',
          reviewVersion: detail.reviewVersion,
          decision: 'KEEP_UNRESOLVED',
          reason: 'NO_LANTMATERIET_MATCH',
          decisionNote: 'Andra (duplicerade) försöket.',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      const reviews = await prisma.physicalIdentityExceptionReview.findMany({
        where: { brfId: brf.id, normalizedDesignation: 'Testtrakt 7:7' },
      });
      expect(reviews).toHaveLength(1);
    } finally {
      await cleanup(prisma, brf.id);
    }
  });

  it('GET-vägarna (listExceptions/getExceptionDetail) gör inga Lantmäteriet-anrop - FakePropertyLookup lämnas otouched', async () => {
    const { brf } = await createBrfWithLookup(prisma, {
      suffix: 'read-only',
      normalizedDesignation: 'Testtrakt 8:8',
      outcome: 'NO_MATCH',
    });
    try {
      // queue() anropas ALDRIG - om GET-vägarna gjorde ett live-uppslag skulle
      // FakePropertyLookup kasta "inget resultat köat".
      await service.listExceptions();
      await service.getExceptionDetail(brf.id, 'Testtrakt 8:8');
    } finally {
      await cleanup(prisma, brf.id);
    }
  });
});
