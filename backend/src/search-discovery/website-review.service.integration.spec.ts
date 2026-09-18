import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { WebsiteReviewService } from './website-review.service';
import { WebsiteCandidateRescoringService } from './website-candidate-rescoring.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { SearchIdentityChecker } from './search-identity';
import { WebsiteDeepRescoreService } from './website-deep-rescore';
import { IdentityConfidence } from '../../generated/prisma/client';

/**
 * BRF-069 DEL 25: riktigt integrationstest mot dev-databasen (samma mönster
 * som brf-bulk-approval.integration.spec.ts) - fokuserar på
 * applyCandidate()/rejectCandidate()/keepCurrent()/listQueue(), som ALDRIG
 * anropar den nätverksberoende `rescoringService`/`safeHttp` (bara
 * `getDetail()` gör det - se BRF-068:s redan täckta
 * `website-candidate-rescoring.service.spec.ts` för den delen). Fejkade,
 * aldrig-anropade beroenden räcker därför här.
 */
function uniqueOrgNumber(seed: number): string {
  const base = Date.now() % 1_000_000_000;
  return `${base}${seed}`.slice(0, 15);
}

describe('WebsiteReviewService (BRF-069, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: WebsiteReviewService;
  const createdBrfIds: string[] = [];
  const createdCandidateIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    // Aldrig anropade av apply/reject/keepCurrent/listQueue - se filkommentaren ovan.
    const neverCalledRescoring =
      {} as unknown as WebsiteCandidateRescoringService;
    const neverCalledSafeHttp = {} as unknown as SafeHttpClient;
    const neverCalledDeepRescore = {} as unknown as WebsiteDeepRescoreService;
    service = new WebsiteReviewService(
      prisma,
      neverCalledRescoring,
      neverCalledSafeHttp,
      neverCalledDeepRescore,
    );
  }, 30000);

  afterAll(async () => {
    // BRF-068/CLAUDE.md permanent regel: filtrera undefined FÖRST, annars
    // kan en enda ogiltig post hindra städningen av ALLA övriga.
    const candidateIds = createdCandidateIds.filter(
      (id): id is string => id !== undefined,
    );
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);
    if (candidateIds.length > 0) {
      await prisma.externalSourceCandidate.deleteMany({
        where: { id: { in: candidateIds } },
      });
    }
    if (brfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(
    seed: number,
    overrides: { website?: string | null } = {},
  ) {
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Website-review-test ${seed}`,
        organisationNumber: uniqueOrgNumber(seed),
        municipality: 'Testkommun-WR',
        website: overrides.website ?? null,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createTestCandidate(
    brfId: string,
    overrides: {
      url?: string;
      identityConfidence?: IdentityConfidence;
      status?: 'PENDING' | 'APPROVED' | 'REJECTED';
      appliedAt?: Date | null;
    } = {},
  ) {
    const candidate = await prisma.externalSourceCandidate.create({
      data: {
        brfId,
        url:
          overrides.url ??
          `https://example-wr-test.invalid/${Date.now()}-${Math.random()}`,
        domain: 'example-wr-test.invalid',
        kind: 'BRF_WEBSITE',
        discoveryMethod: 'SEARCH',
        identityConfidence:
          overrides.identityConfidence ?? IdentityConfidence.VERY_HIGH,
        status: overrides.status ?? 'PENDING',
        appliedAt: overrides.appliedAt ?? null,
        notes: 'ursprunglig provenience-notis',
      },
    });
    createdCandidateIds.push(candidate.id);
    return candidate;
  }

  it('HIGH/VERY_HIGH: en kandidat utan befintlig Brf.website appliceras direkt', async () => {
    const brf = await createTestBrf(1);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://apply-ok.invalid/',
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });

    const result = await service.applyCandidate(candidate.id, {});

    expect(result).toEqual({
      outcome: 'APPLIED',
      website: 'https://apply-ok.invalid/',
    });
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBe('https://apply-ok.invalid/');
    const updatedCandidate =
      await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
    expect(updatedCandidate.status).toBe('APPROVED');
    expect(updatedCandidate.appliedAt).not.toBeNull();
  });

  it('CONFLICT blockeras alltid, oavsett övriga förhållanden', async () => {
    const brf = await createTestBrf(2);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://conflict-test.invalid/',
      identityConfidence: IdentityConfidence.CONFLICT,
    });

    await expect(service.applyCandidate(candidate.id, {})).rejects.toThrow(
      /CONFLICT/,
    );
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBeNull();
  });

  it('DEL 4: en känd katalog-/aggregatordomän kan ALDRIG appliceras, även med historisk VERY_HIGH-konfidens', async () => {
    const brf = await createTestBrf(3);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://www.hittabrf.se/Brf.asp?Organisationsnr=123',
      identityConfidence: IdentityConfidence.VERY_HIGH,
      status: 'APPROVED',
    });

    await expect(service.applyCandidate(candidate.id, {})).rejects.toThrow(
      /katalog/,
    );
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBeNull();
  });

  it('DEL 7: en redan satt Brf.website skrivs ALDRIG över tyst utan replace:true', async () => {
    const brf = await createTestBrf(4, {
      website: 'https://old-site.invalid/',
    });
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://new-site.invalid/',
      identityConfidence: IdentityConfidence.HIGH,
    });

    await expect(service.applyCandidate(candidate.id, {})).rejects.toThrow(
      /replace/,
    );
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBe('https://old-site.invalid/'); // OFÖRÄNDRAD
  });

  it('DEL 7: replace:true ersätter explicit den gamla webbplatsen', async () => {
    const brf = await createTestBrf(5, {
      website: 'https://old-site-2.invalid/',
    });
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://new-site-2.invalid/',
      identityConfidence: IdentityConfidence.HIGH,
    });

    const result = await service.applyCandidate(candidate.id, {
      replace: true,
    });

    expect(result).toEqual({
      outcome: 'APPLIED',
      website: 'https://new-site-2.invalid/',
    });
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBe('https://new-site-2.invalid/');
  });

  it('DEL 16: idempotent - ett andra apply-anrop mot samma redan applicerade kandidat är ett no-op', async () => {
    const brf = await createTestBrf(6);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://idempotent-test.invalid/',
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });

    const first = await service.applyCandidate(candidate.id, {});
    const second = await service.applyCandidate(candidate.id, {});

    expect(first).toEqual({
      outcome: 'APPLIED',
      website: 'https://idempotent-test.invalid/',
    });
    expect(second).toEqual({
      outcome: 'ALREADY_APPLIED',
      website: 'https://idempotent-test.invalid/',
    });
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBe('https://idempotent-test.invalid/');
  });

  it('DEL 17: två SAMTIDIGA apply-försök mot samma kandidat ger exakt EN APPLIED och EN ALREADY_APPLIED - aldrig två skrivningar', async () => {
    const brf = await createTestBrf(7);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://concurrent-test.invalid/',
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });

    const [a, b] = await Promise.all([
      service.applyCandidate(candidate.id, {}),
      service.applyCandidate(candidate.id, {}),
    ]);

    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).toEqual(['ALREADY_APPLIED', 'APPLIED']);
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBe('https://concurrent-test.invalid/');
  });

  it('DEL 9: proveniens (discoveryMethod/notes/discoveredAt) bevaras oförändrad efter apply', async () => {
    const brf = await createTestBrf(8);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://provenance-test.invalid/',
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });
    const before = await prisma.externalSourceCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });

    await service.applyCandidate(candidate.id, {});

    const after = await prisma.externalSourceCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(after.discoveryMethod).toBe(before.discoveryMethod);
    expect(after.notes).toBe(before.notes);
    expect(after.discoveredAt).toEqual(before.discoveredAt);
    expect(after.appliedAt).not.toBeNull();
  });

  it('DEL 14: reject bevarar kandidaten och dess evidence-notis, raderar ALDRIG raden', async () => {
    const brf = await createTestBrf(9);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://reject-test.invalid/',
      identityConfidence: IdentityConfidence.LOW,
    });

    const rejected = await service.rejectCandidate(candidate.id, {
      reason: 'testad avvisningsanledning',
    });

    expect(rejected.status).toBe('REJECTED');
    expect(rejected.notes).toContain('testad avvisningsanledning');
    expect(rejected.notes).toContain('ursprunglig provenience-notis'); // aldrig skriven över
    const stillExists = await prisma.externalSourceCandidate.findUnique({
      where: { id: candidate.id },
    });
    expect(stillExists).not.toBeNull();
  });

  it('DEL 15: KEEP CURRENT raderar aldrig kandidaten, markerar den avvisad, och lämnar Brf.website orörd', async () => {
    const brf = await createTestBrf(10, {
      website: 'https://keep-current.invalid/',
    });
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://not-chosen.invalid/',
      identityConfidence: IdentityConfidence.HIGH,
    });

    const kept = await service.keepCurrent(candidate.id, {});

    expect(kept.status).toBe('REJECTED');
    expect(kept.notes).toContain('KEEP CURRENT');
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBe('https://keep-current.invalid/'); // orörd
    const stillExists = await prisma.externalSourceCandidate.findUnique({
      where: { id: candidate.id },
    });
    expect(stillExists).not.toBeNull();
  });

  it('en REJECTED kandidat kan inte appliceras', async () => {
    const brf = await createTestBrf(11);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://already-rejected.invalid/',
      identityConfidence: IdentityConfidence.VERY_HIGH,
      status: 'REJECTED',
    });

    await expect(service.applyCandidate(candidate.id, {})).rejects.toThrow();
    const updatedBrf = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    expect(updatedBrf.website).toBeNull();
  });

  it('listQueue: LOW-konfidens-kandidater rekommenderas REVIEW, inte APPROVE', async () => {
    const brf = await createTestBrf(12);
    await createTestCandidate(brf.id, {
      url: 'https://low-confidence-listqueue.invalid/',
      identityConfidence: IdentityConfidence.LOW,
    });

    const queue = await service.listQueue({
      municipality: 'Testkommun-WR',
      pageSize: 100,
    });
    const item = queue.items.find((i) => i.brfId === brf.id);

    expect(item).toBeDefined();
    expect(item?.recommendation).toBe('REVIEW');
  });

  it('listQueue: en känd katalogdomän rekommenderas ALLTID REJECT, oavsett lagrad konfidens', async () => {
    const brf = await createTestBrf(13);
    await createTestCandidate(brf.id, {
      url: 'https://www.northdata.com/some-brf',
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });

    const queue = await service.listQueue({
      municipality: 'Testkommun-WR',
      pageSize: 100,
    });
    const item = queue.items.find((i) => i.brfId === brf.id);

    expect(item).toBeDefined();
    expect(item?.isDirectoryHost).toBe(true);
    expect(item?.recommendation).toBe('REJECT');
  });

  it('BRF-070 DEL 10/19: deepRescoreCandidate() är read-only - Brf.website förblir OFÖRÄNDRAT (null) och kandidatens appliedAt/status rörs aldrig', async () => {
    // Riktiga (inte fejkade) tjänsteinstanser krävs här eftersom testet
    // faktiskt anropar dem - en känd katalogdomän gör dock att INGET
    // nätverksanrop någonsin görs (directory-kollen kommer alltid först,
    // se WebsiteDeepRescoreService/WebsiteCandidateRescoringService).
    const realSafeHttp = new SafeHttpClient();
    const realPdfInspector = new PdfIdentityInspector(realSafeHttp);
    const realSearchIdentityChecker = new SearchIdentityChecker(
      realSafeHttp,
      realPdfInspector,
    );
    const realRescoring = new WebsiteCandidateRescoringService(
      prisma,
      realSearchIdentityChecker,
    );
    const realDeepRescore = new WebsiteDeepRescoreService(realSafeHttp);
    const realService = new WebsiteReviewService(
      prisma,
      realRescoring,
      realSafeHttp,
      realDeepRescore,
    );

    const brf = await createTestBrf(14);
    const candidate = await createTestCandidate(brf.id, {
      url: 'https://www.hittabrf.se/Brf.asp?Organisationsnr=123',
      identityConfidence: IdentityConfidence.VERY_HIGH,
    });

    const report = await realService.deepRescoreCandidate(candidate.id);

    expect(report.deepReview.isDirectoryHost).toBe(true);
    expect(report.deepReview.requestCount).toBe(0);

    const brfAfter = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    const candidateAfter =
      await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
    expect(brfAfter.website).toBeNull(); // OFÖRÄNDRAT
    expect(candidateAfter.appliedAt).toBeNull(); // OFÖRÄNDRAT
    expect(candidateAfter.status).toBe('PENDING'); // OFÖRÄNDRAT
  });

  describe('BRF-072A DEL 25: reconciliation (SAME_AS_CURRENT/DIRECTORY) och queue-klassificering', () => {
    it('previewSameAsCurrentReconciliation hittar ENDAST kandidater vars URL redan motsvarar Brf.website (icke-katalog)', async () => {
      const brf = await createTestBrf(20, {
        website: 'https://reconcile-sac.invalid/',
      });
      const sameAsCurrent = await createTestCandidate(brf.id, {
        url: 'https://www.reconcile-sac.invalid',
      });
      const realReview = await createTestCandidate(brf.id, {
        url: 'https://helt-annan-kandidat.invalid/',
      });

      const preflight = await service.previewSameAsCurrentReconciliation();
      const ids = preflight.items.map((i) => i.candidateId);

      expect(ids).toContain(sameAsCurrent.id);
      expect(ids).not.toContain(realReview.id);
    });

    it('reconcileSameAsCurrent sätter status=SAME_AS_CURRENT, rör ALDRIG Brf.website, och bevarar tidigare notes', async () => {
      const brf = await createTestBrf(21, {
        website: 'https://reconcile-sac-2.invalid/',
      });
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://reconcile-sac-2.invalid',
      });

      const result = await service.reconcileSameAsCurrent();

      expect(result.reconciledIds).toContain(candidate.id);
      const after = await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(after.status).toBe('SAME_AS_CURRENT');
      expect(after.appliedAt).toBeNull(); // aldrig fabricerad - se DEL 9
      expect(after.reviewedAt).toBeNull(); // ingen människa har granskat raden
      expect(after.notes).toContain('ursprunglig provenience-notis');
      expect(after.notes).toContain('Automatiskt reconcilerad');
      const brfAfter = await prisma.brf.findUniqueOrThrow({
        where: { id: brf.id },
      });
      expect(brfAfter.website).toBe('https://reconcile-sac-2.invalid/'); // OFÖRÄNDRAT
    });

    it('en andra reconcileSameAsCurrent-körning är ett no-op för en redan reconcilerad rad (klassificeras nu ALREADY_APPLIED)', async () => {
      const brf = await createTestBrf(22, {
        website: 'https://reconcile-sac-3.invalid/',
      });
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://reconcile-sac-3.invalid',
      });

      const first = await service.reconcileSameAsCurrent();
      expect(first.reconciledIds).toContain(candidate.id);

      const second = await service.reconcileSameAsCurrent();
      expect(second.reconciledIds).not.toContain(candidate.id);
    });

    it('previewDirectoryReconciliation hittar ENDAST kandidater på en känd katalogdomän', async () => {
      const brf = await createTestBrf(23);
      const directory = await createTestCandidate(brf.id, {
        url: 'https://www.northdata.com/brf-reconcile-test',
      });
      const realReview = await createTestCandidate(brf.id, {
        url: 'https://en-riktig-kandidat.invalid/',
      });

      const preflight = await service.previewDirectoryReconciliation();
      const ids = preflight.items.map((i) => i.candidateId);

      expect(ids).toContain(directory.id);
      expect(ids).not.toContain(realReview.id);
    });

    it('BUGFIX (upptäckt vid DEL 26 browserverifiering): listQueue({pendingReviewOnly:true}) hittar en REAL_REVIEW-rad ÄVEN när dess literala status inte är PENDING (t.ex. APPROVED utan appliedAt) - status:["PENDING"] hade missat den helt', async () => {
      const brf = await createTestBrf(32);
      // Simulerar en verklig, observerad datapunkt: en rad med literal status
      // APPROVED men appliedAt fortfarande null (aldrig faktiskt applicerad) -
      // klassificeras korrekt som REAL_REVIEW (varken avvisad/reconcilerad/
      // applicerad), men skulle ALDRIG hittas av ett status:["PENDING"]-filter.
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://pendingreviewonly-bugfix-test.invalid/',
        status: 'APPROVED',
      });

      const viaLiteralPendingStatus = await service.listQueue({
        status: 'PENDING',
        pageSize: 500,
      });
      expect(
        viaLiteralPendingStatus.items.some(
          (i) => i.candidateId === candidate.id,
        ),
      ).toBe(false);

      const viaPendingReviewOnly = await service.listQueue({
        pendingReviewOnly: true,
        pageSize: 500,
      });
      const item = viaPendingReviewOnly.items.find(
        (i) => i.candidateId === candidate.id,
      );
      expect(item).toBeDefined();
      expect(item?.classification).toBe('REAL_REVIEW');
    });

    it('reconcileDirectory sätter status=REJECTED med DIRECTORY_REJECT_REASON, rör ALDRIG Brf.website eller appliedAt', async () => {
      const brf = await createTestBrf(24, {
        website: 'https://oberord-website.invalid/',
      });
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://www.northdata.com/brf-reconcile-apply-test',
      });

      const result = await service.reconcileDirectory();

      expect(result.reconciledIds).toContain(candidate.id);
      const after = await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(after.status).toBe('REJECTED');
      expect(after.appliedAt).toBeNull();
      expect(after.notes).toContain('känd katalog/aggregator');
      const brfAfter = await prisma.brf.findUniqueOrThrow({
        where: { id: brf.id },
      });
      expect(brfAfter.website).toBe('https://oberord-website.invalid/'); // OFÖRÄNDRAT
    });

    it('en redan manuellt REJECTED katalogkandidat lämnas orörd av reconcileDirectory (status:{not:REJECTED}-claim)', async () => {
      const brf = await createTestBrf(25);
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://www.northdata.com/redan-avvisad',
        status: 'REJECTED',
      });

      const result = await service.reconcileDirectory();

      expect(result.reconciledIds).not.toContain(candidate.id);
      const after = await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(after.notes).toBe('ursprunglig provenience-notis'); // helt orörd
    });

    it('DEL 16: listQueue({status: PENDING}) exkluderar en SAME_AS_CURRENT-klassificerad rad även INNAN reconciliation körts (säkerhetsnät)', async () => {
      const brf = await createTestBrf(26, {
        website: 'https://safety-net-test.invalid/',
      });
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://safety-net-test.invalid',
      });

      const pendingOnly = await service.listQueue({
        status: 'PENDING',
        pageSize: 500,
      });
      expect(
        pendingOnly.items.some((i) => i.candidateId === candidate.id),
      ).toBe(false);

      const all = await service.listQueue({
        pageSize: 500,
        municipality: 'Testkommun-WR',
      });
      const item = all.items.find((i) => i.candidateId === candidate.id);
      expect(item?.classification).toBe('SAME_AS_CURRENT');
    });

    it('DEL 6/16: en LEGACY_CONFLICT-rad (samma URL som Brf.website MEN på en känd katalogdomän) förblir synlig under PENDING', async () => {
      const legacyUrl = 'https://www.northdata.com/legacy-conflict-test';
      const brf = await createTestBrf(27, { website: legacyUrl });
      const candidate = await createTestCandidate(brf.id, { url: legacyUrl });

      const pendingOnly = await service.listQueue({
        status: 'PENDING',
        pageSize: 500,
      });
      const item = pendingOnly.items.find(
        (i) => i.candidateId === candidate.id,
      );

      expect(item).toBeDefined();
      expect(item?.classification).toBe('LEGACY_CONFLICT');

      // Och: reconciliation rör den ALDRIG automatiskt (kräver mänskligt beslut).
      const sacResult = await service.reconcileSameAsCurrent();
      const dirResult = await service.reconcileDirectory();
      expect(sacResult.reconciledIds).not.toContain(candidate.id);
      expect(dirResult.reconciledIds).not.toContain(candidate.id);
    });

    it('getQueueCounts: pending/approvedOrApplied/rejected/directory/all summerar korrekt över en känd delmängd', async () => {
      const before = await service.getQueueCounts();

      const brfA = await createTestBrf(28);
      await createTestCandidate(brfA.id, {
        url: 'https://counts-real-review.invalid/',
      }); // REAL_REVIEW -> pending
      const brfB = await createTestBrf(29, {
        website: 'https://counts-sac.invalid/',
      });
      const sameAsCurrentCandidate = await createTestCandidate(brfB.id, {
        url: 'https://counts-sac.invalid',
      }); // klassificeras SAME_AS_CURRENT, men status är fortfarande RÅ PENDING (ej reconcilerad) - se nästa kommentar.
      const brfC = await createTestBrf(30);
      await createTestCandidate(brfC.id, {
        url: 'https://www.northdata.com/counts-directory-test',
      }); // DIRECTORY -> pending (ej reconcilerad än) + directory
      const brfD = await createTestBrf(31);
      await createTestCandidate(brfD.id, {
        url: 'https://counts-rejected.invalid/',
        status: 'REJECTED',
      }); // ALREADY_REJECTED -> rejected

      const afterCreate = await service.getQueueCounts();

      expect(afterCreate.all).toBe(before.all + 4);
      // OBS: en klassificerad-men-EJ-ÄNNU-reconcilerad SAME_AS_CURRENT-rad
      // (status fortfarande bokstavligen PENDING) räknas INTE i "pending"
      // (döljs där av DEL 16:s säkerhetsnät) OCH INTE i "approvedOrApplied"
      // (den räknar bara literal status=SAME_AS_CURRENT/APPROVED+appliedAt) -
      // den syns bara i "all" tills reconciliation faktiskt körs. Samma gäller
      // DIRECTORY - en egen flik/räknare (DEL 18), aldrig "pending".
      expect(afterCreate.pending).toBe(before.pending + 1); // REAL_REVIEW
      expect(afterCreate.approvedOrApplied).toBe(before.approvedOrApplied); // oförändrad tills reconciliation körs
      expect(afterCreate.rejected).toBe(before.rejected + 1);
      expect(afterCreate.directory).toBe(before.directory + 1);

      // Efter en explicit reconciliation av just denna SAME_AS_CURRENT-rad
      // flyttas den in i "approvedOrApplied" - "pending" och "all" oförändrade.
      await service.reconcileSameAsCurrent();
      const afterReconcile = await service.getQueueCounts();
      const reconciled = await prisma.externalSourceCandidate.findUniqueOrThrow(
        {
          where: { id: sameAsCurrentCandidate.id },
        },
      );
      expect(reconciled.status).toBe('SAME_AS_CURRENT');
      expect(afterReconcile.approvedOrApplied).toBe(
        afterCreate.approvedOrApplied + 1,
      );
      expect(afterReconcile.pending).toBe(afterCreate.pending);
      expect(afterReconcile.all).toBe(afterCreate.all);
    });
  });

  describe('BRF-072B DEL 13: OFFICIAL_HOSTED_WEBSITE-reconciliation (verified-hosted-websites.ts)', () => {
    it('DEL 13.2/13.3: en hsb.se-kandidat som INTE finns i den manuellt verifierade listan förblir LEGACY_CONFLICT - reconcileVerifiedHostedWebsites() rör den ALDRIG (skydd mot blanket-godkännande av hela hsb.se, DEL 6)', async () => {
      const url =
        'https://www.hsb.se/goteborg/ett-helt-ofiktivt-test-som-aldrig-verifierats';
      const brf = await createTestBrf(40, { website: url });
      const candidate = await createTestCandidate(brf.id, { url });

      const preflight =
        await service.previewVerifiedHostedWebsiteReconciliation();
      expect(preflight.items.map((i) => i.candidateId)).not.toContain(
        candidate.id,
      );

      const result = await service.reconcileVerifiedHostedWebsites();
      expect(result.reconciledIds).not.toContain(candidate.id);

      const after = await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(after.status).toBe('PENDING'); // OFÖRÄNDRAT - fortfarande LEGACY_CONFLICT vid klassificering
      expect(after.appliedAt).toBeNull();
      const brfAfter = await prisma.brf.findUniqueOrThrow({
        where: { id: brf.id },
      });
      expect(brfAfter.website).toBe(url); // OFÖRÄNDRAT

      // Klassificeringen är fortsatt LEGACY_CONFLICT (kräver mänskligt beslut), inte auto-godkänd.
      const queue = await service.listQueue({
        status: 'PENDING',
        pageSize: 500,
      });
      const item = queue.items.find((i) => i.candidateId === candidate.id);
      expect(item?.classification).toBe('LEGACY_CONFLICT');
    });

    it('DEL 13.10: en DIRECTORY-kandidat (icke-hsb, t.ex. northdata.com) utan matchande Brf.website påverkas inte av reconcileVerifiedHostedWebsites() - endast LEGACY_CONFLICT-kandidater är i scope', async () => {
      const brf = await createTestBrf(41);
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://www.northdata.com/brf-072b-directory-safety-test',
      });

      const result = await service.reconcileVerifiedHostedWebsites();

      expect(result.reconciledIds).not.toContain(candidate.id);
      const after = await prisma.externalSourceCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(after.status).toBe('PENDING'); // orörd - reconcileDirectory() (redan testad ovan) hanterar detta fall, inte denna metod
    });

    it('DEL 6: en HELT NY hsb.se-kandidat (ingen matchande Brf.website) klassificeras fortsatt DIRECTORY, inte automatiskt OFFICIAL_HOSTED - isKnownDirectoryHost() är oförändrad för hsb.se generellt', async () => {
      const brf = await createTestBrf(42);
      const candidate = await createTestCandidate(brf.id, {
        url: 'https://www.hsb.se/goteborg/en-helt-ny-aldrig-sedd-forening',
      });

      const queue = await service.listQueue({
        pageSize: 500,
        municipality: 'Testkommun-WR',
      });
      const item = queue.items.find((i) => i.candidateId === candidate.id);

      expect(item?.isDirectoryHost).toBe(true);
      expect(item?.classification).toBe('DIRECTORY');
      expect(item?.recommendation).toBe('REJECT');
    });
  });
});
