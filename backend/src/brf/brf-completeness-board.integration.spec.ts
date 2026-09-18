import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BrfCompletenessService } from './brf-completeness.service';
import {
  buildCompletenessFilters,
  resolveCompletenessPolicy,
} from './brf-completeness-filters';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-113B (datacompletion sync) §9 - negativa/positiva fall för STYRELSE,
 * KONTAKT, ARSREDOVISNING och TV_BREDBAND mot dev-databasen, PLUS
 * konsistens (BRF-072A): motorn (`computeForBrfId`) och /brfs-filtren
 * (`buildCompletenessFilters`) ska klassificera SAMMA fixturer likadant.
 * Årtal härleds ur den centrala policyn, aldrig hårdkodade.
 */

const RUN = `brf113bsync-${Date.now()}-${process.pid}`;

describe('BRF-113B datacompletion sync (integration)', () => {
  let prisma: PrismaService;
  let service: BrfCompletenessService;
  const brfIds: string[] = [];
  const documentIds: string[] = [];
  let seq = 500;
  let primaryYear = 0;
  let fallbackYear = 0;
  let sourceRefId = '';
  let sourceId = '';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule],
      providers: [BrfCompletenessService],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    service = moduleRef.get(BrfCompletenessService);
    const policy = await resolveCompletenessPolicy(prisma);
    primaryYear = policy.primaryYear;
    fallbackYear = policy.fallbackYear;
    expect(fallbackYear).toBe(primaryYear - 1);
    const src = await prisma.source.create({
      data: {
        type: 'MANUAL_ENTRY',
        description: `fixtur ${RUN}`,
        capturedAt: new Date(),
      },
    });
    sourceId = src.id;
    const ref = await prisma.sourceReference.create({
      data: { sourceId: src.id, excerpt: 'fixtur' },
    });
    sourceRefId = ref.id;
  });

  afterAll(async () => {
    const owned = await collectSourceIdsOwnedByBrfs(prisma, brfIds);
    if (documentIds.length) {
      await prisma.extractedFinding.deleteMany({
        where: { documentText: { documentId: { in: documentIds } } },
      });
      await prisma.documentText.deleteMany({
        where: { documentId: { in: documentIds } },
      });
      await prisma.document.deleteMany({ where: { id: { in: documentIds } } });
    }
    if (brfIds.length)
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    await deleteSourcesByIds(prisma, [...owned, sourceId]);
    await prisma.$disconnect();
  });

  async function makeBrf(label: string) {
    seq += 1;
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Completenesstest ${label} ${RUN}`,
        organisationNumber: `7695${String(seq).padStart(6, '0')}`,
        municipality: 'Testkommun',
      },
    });
    brfIds.push(brf.id);
    return brf;
  }

  async function makeDoc(brfId: string, fiscalYear: number, withText = true) {
    seq += 1;
    const doc = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: `Årsredovisning ${fiscalYear}`,
        fiscalYear,
        originalFileName: `ar-${fiscalYear}.pdf`,
        storagePath: `brfs/${brfId}/documents/test-${RUN}-${seq}/original.pdf`,
        fileHash: `hash-${RUN}-${seq}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: withText ? 'TEXT_EXTRACTED' : 'UPLOADED',
        pageCount: 1,
      },
    });
    documentIds.push(doc.id);
    if (withText) {
      await prisma.documentText.create({
        data: {
          documentId: doc.id,
          pageNumber: 1,
          rawText: 'Styrelsen har bestått av: Anna Andersson, ordförande.',
          extractionMethod: 'PDF_TEXT_LAYER',
        },
      });
    }
    return doc;
  }

  const member = (
    brfId: string,
    over: Partial<{
      documentId: string;
      role: 'ORDFORANDE' | 'LEDAMOT' | 'REVISOR' | 'VALBEREDNING';
      reportingYear: number;
      verificationStatus: 'VERIFIED' | 'UNVERIFIED' | 'REJECTED';
      appliedAt: Date;
    }> = {},
  ) =>
    prisma.boardMember.create({
      data: {
        brfId,
        name: `Person ${(seq += 1)}`,
        role: over.role ?? 'LEDAMOT',
        documentId: over.documentId ?? null,
        reportingYear: over.reportingYear ?? null,
        dataQuality: 'INFERRED',
        verificationStatus: over.verificationStatus ?? 'UNVERIFIED',
        appliedAt: over.appliedAt ?? null,
        sourceReferenceId: sourceRefId,
      },
    });

  const status = async (brfId: string, step: string) => {
    const c = await service.computeForBrfId(brfId);
    return c!.steps.find((s) => s.step === step)!;
  };
  const inFilter = async (
    brfId: string,
    key:
      | 'missingBoard'
      | 'boardNeedsReview'
      | 'missingContact'
      | 'contactNeedsReview',
  ) => {
    const filters = buildCompletenessFilters({ primaryYear, fallbackYear });
    const rows = await prisma.brf.findMany({
      where: { AND: [{ id: brfId }, filters[key]] },
      select: { id: true },
    });
    return rows.length === 1;
  };

  it('BRF utan BoardMember => Styrelse SAKNAS; filter missingBoard träffar', async () => {
    const brf = await makeBrf('empty');
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('SAKNAS');
    expect(await inFilter(brf.id, 'missingBoard')).toBe(true);
    expect(await inFilter(brf.id, 'boardNeedsReview')).toBe(false);
  });

  it('godkänd styrelse från primäråret => KLAR med år; 3 av 6 med grunduppgifter/årsredovisning (Kerstins-mönstret utan specialkod)', async () => {
    const brf = await makeBrf('applied');
    const doc = await makeDoc(brf.id, primaryYear);
    await member(brf.id, {
      documentId: doc.id,
      role: 'ORDFORANDE',
      reportingYear: primaryYear,
      verificationStatus: 'VERIFIED',
      appliedAt: new Date(),
    });
    await member(brf.id, {
      documentId: doc.id,
      role: 'LEDAMOT',
      reportingYear: primaryYear,
      verificationStatus: 'VERIFIED',
      appliedAt: new Date(),
    });
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('KLAR');
    expect(s.year).toBe(primaryYear);
    expect(s.detail).toMatch(new RegExp(`årsredovisning ${primaryYear}`));
    expect(await inFilter(brf.id, 'missingBoard')).toBe(false);
    expect(await inFilter(brf.id, 'boardNeedsReview')).toBe(false);
    const all = await service.computeForBrfId(brf.id);
    expect(all!.steps.find((x) => x.step === 'ARSREDOVISNING')?.status).toBe(
      'KLAR_AKTUELL',
    );
    expect(all!.recommendedAction.sourceStep).not.toBe('STYRELSE');
  });

  it('endast väntande BRF-114-observationer => KRAVER_GRANSKNING (inte KLAR, inte SAKNAS); filter boardNeedsReview träffar', async () => {
    const brf = await makeBrf('pending');
    const doc = await makeDoc(brf.id, primaryYear);
    const text = await prisma.documentText.findFirstOrThrow({
      where: { documentId: doc.id },
    });
    await prisma.extractedFinding.create({
      data: {
        documentTextId: text.id,
        brfId: brf.id,
        findingType: 'BOARD_MEMBER_MENTION',
        proposedFields: {
          kind: 'BOARD_MEMBER',
          name: 'Anna Andersson',
          role: 'ORDFORANDE',
          classification: 'BOARD',
        },
        sourceReferenceId: sourceRefId,
      },
    });
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('KRAVER_GRANSKNING');
    expect(s.detail).toMatch(/väntar på granskning/);
    expect(await inFilter(brf.id, 'boardNeedsReview')).toBe(true);
    expect(await inFilter(brf.id, 'missingBoard')).toBe(false);
    const all = await service.computeForBrfId(brf.id);
    expect(all!.recommendedAction.actionType).toBe('REVIEW_BOARD');
  });

  it('endast avvisade styrelsefynd => SAKNAS', async () => {
    const brf = await makeBrf('rejected');
    await member(brf.id, { verificationStatus: 'REJECTED' });
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('SAKNAS');
    expect(await inFilter(brf.id, 'missingBoard')).toBe(true);
  });

  it('giltig fallback (primaryYear-1) => KLAR med reservår', async () => {
    const brf = await makeBrf('fallback');
    const doc = await makeDoc(brf.id, fallbackYear);
    await member(brf.id, {
      documentId: doc.id,
      role: 'ORDFORANDE',
      reportingYear: fallbackYear,
      verificationStatus: 'VERIFIED',
      appliedAt: new Date(),
    });
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('KLAR');
    expect(s.year).toBe(fallbackYear);
    expect(s.detail).toMatch(/reservår/);
    expect(await inFilter(brf.id, 'missingBoard')).toBe(false);
  });

  it('för gammal styrelseinformation (äldre än reservåret) => ENDAST_HISTORISK, inte KLAR; räknas inte som klart steg; filter missingBoard träffar', async () => {
    const brf = await makeBrf('old');
    const doc = await makeDoc(brf.id, fallbackYear - 3);
    await member(brf.id, {
      documentId: doc.id,
      role: 'ORDFORANDE',
      reportingYear: fallbackYear - 3,
      verificationStatus: 'VERIFIED',
      appliedAt: new Date(),
    });
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('ENDAST_HISTORISK');
    expect(s.year).toBe(fallbackYear - 3);
    const all = await service.computeForBrfId(brf.id);
    expect(
      all!.steps.filter(
        (x) =>
          x.step === 'STYRELSE' &&
          (x.status === 'KLAR' || x.status === 'KLAR_AKTUELL'),
      ),
    ).toHaveLength(0);
    expect(await inFilter(brf.id, 'missingBoard')).toBe(true);
    // Styrelsesteget ska inte föreslå granskning av något som inte finns.
    expect(all!.recommendedAction.actionType).not.toBe('REVIEW_BOARD');
  });

  it('revisor eller valberedning utan styrelse => inte KLAR', async () => {
    const brf = await makeBrf('auditor');
    await member(brf.id, { role: 'REVISOR', verificationStatus: 'VERIFIED' });
    await member(brf.id, {
      role: 'VALBEREDNING',
      verificationStatus: 'VERIFIED',
    });
    const s = await status(brf.id, 'STYRELSE');
    expect(s.status).toBe('SAKNAS');
    expect(s.detail).toMatch(/revisor\/valberedning/);
    expect(await inFilter(brf.id, 'missingBoard')).toBe(true);
    expect(await inFilter(brf.id, 'boardNeedsReview')).toBe(false);
  });

  it('förvaltarkontakt => Kontakt inte automatiskt KLAR; föreningskontakt => KLAR', async () => {
    const brf = await makeBrf('manager');
    await prisma.brfContact.create({
      data: {
        brfId: brf.id,
        category: 'MANAGING_AGENT',
        role: 'OVRIG',
        email: 'x@forvaltare.invalid',
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceRefId,
      },
    });
    let s = await status(brf.id, 'KONTAKT');
    expect(s.status).not.toBe('KLAR');
    expect(await inFilter(brf.id, 'missingContact')).toBe(true);
    await prisma.brfContact.create({
      data: {
        brfId: brf.id,
        category: 'BRF_GENERAL',
        role: 'OVRIG',
        email: 'styrelsen@brf.invalid',
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceRefId,
      },
    });
    s = await status(brf.id, 'KONTAKT');
    expect(s.status).toBe('KLAR');
    expect(await inFilter(brf.id, 'missingContact')).toBe(false);
  });

  it('årsredovisning: importerad aktuell => KLAR_AKTUELL; dokumentkandidat utan import => KRAVER_GRANSKNING; telecom-fynd utan godkännande => TV/bredband inte KLAR', async () => {
    const brf = await makeBrf('docs');
    await prisma.documentCandidate.create({
      data: {
        brfId: brf.id,
        url: `https://${RUN}.invalid/ar.pdf`,
        sourceDomain: `${RUN}.invalid`,
        discoveryMethod: 'BRF_WEBSITE',
        suggestedDocumentType: 'ANNUAL_REPORT',
        suggestedFiscalYear: primaryYear,
        status: 'PENDING',
      },
    });
    let s = await status(brf.id, 'ARSREDOVISNING');
    expect(s.status).toBe('KRAVER_GRANSKNING');
    const doc = await makeDoc(brf.id, primaryYear);
    s = await status(brf.id, 'ARSREDOVISNING');
    expect(s.status).toBe('KLAR_AKTUELL');
    expect(s.year).toBe(primaryYear);
    const text = await prisma.documentText.findFirstOrThrow({
      where: { documentId: doc.id },
    });
    await prisma.extractedFinding.create({
      data: {
        documentTextId: text.id,
        brfId: brf.id,
        findingType: 'BROADBAND_MENTION',
        proposedFields: { serviceType: 'BROADBAND' },
        sourceReferenceId: sourceRefId,
      },
    });
    const tv = await status(brf.id, 'TV_BREDBAND');
    expect(tv.status).toBe('KRAVER_GRANSKNING');
  });
});
