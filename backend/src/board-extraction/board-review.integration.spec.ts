import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BoardObservationService } from './board-observation.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { isActionStillApplicable } from '../brf/brf-recommended-action';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-114 §33 - review/apply mot dev-databasen med EGNA fixturer (BRF,
 * Document utan fil, DocumentText). Årspolicyn läses från
 * DocumentDiscoverySettings.primaryYear precis som i produktion - testet
 * härleder förväntade år ur tjänstens egen policy i stället för att
 * hårdkoda 2025/2024.
 */

const RUN = `brf114-${Date.now()}-${process.pid}`;

const BOARD_TEXT = (suffix = '') =>
  `Brf Test Org.nr 769600-0009 Styrelse Styrelsen har efter ordinarie föreningsstämma haft följande sammansättning: ` +
  `Ledamöter Anna Andersson Ordförande Bertil Bengtsson Cecilia Carlsson${suffix} Suppleanter Nils Nilsson Föreningens firma tecknas av styrelsen. ` +
  `Valberedning Vid föreningsstämman valdes följande personer in i valberedningen: Sammankallande Viktor Valberg Revisorer Ordinarie revisor Rolf Revisorsson verksamma på Bolaget AB. Arvoden Stämman beslöt.`;

describe('BRF-114 styrelsegranskning (integration)', () => {
  let prisma: PrismaService;
  let service: BoardObservationService;
  let completeness: BrfCompletenessService;
  const brfIds: string[] = [];
  const documentIds: string[] = [];
  let seq = 400;
  let primaryYear = 0;
  let fallbackYear = 0;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule],
      providers: [BoardObservationService, BrfCompletenessService],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    service = moduleRef.get(BoardObservationService);
    completeness = moduleRef.get(BrfCompletenessService);
    // Policyn ur en tom BRF: hämtar primaryYear/fallbackYear utan att anta årtal.
    const brf = await makeBrf('policy');
    const r = await service.getReviewForBrf(brf.id);
    primaryYear = r.policy.primaryYear;
    fallbackYear = r.policy.fallbackYear;
    expect(fallbackYear).toBe(primaryYear - 1);
  });

  afterAll(async () => {
    const owned = await collectSourceIdsOwnedByBrfs(prisma, brfIds);
    if (documentIds.length) {
      await prisma.extractedFindingReview.deleteMany({
        where: {
          finding: { documentText: { documentId: { in: documentIds } } },
        },
      });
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
    await deleteSourcesByIds(prisma, owned);
    await prisma.$disconnect();
  });

  async function makeBrf(label: string) {
    seq += 1;
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Styrelsetest ${label} ${RUN}`,
        organisationNumber: `7697${String(seq).padStart(6, '0')}`,
        municipality: 'Testkommun',
      },
    });
    brfIds.push(brf.id);
    return brf;
  }

  async function makeDoc(
    brfId: string,
    fiscalYear: number,
    text: string | null,
    over: { hash?: string } = {},
  ) {
    seq += 1;
    const doc = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: `Årsredovisning ${fiscalYear}`,
        fiscalYear,
        originalFileName: `ar-${fiscalYear}.pdf`,
        storagePath: `brfs/${brfId}/documents/test-${RUN}-${seq}/original.pdf`,
        fileHash: over.hash ?? `hash-${RUN}-${seq}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: text ? 'TEXT_EXTRACTED' : 'UPLOADED',
        pageCount: 1,
      },
    });
    documentIds.push(doc.id);
    if (text) {
      await prisma.documentText.create({
        data: {
          documentId: doc.id,
          pageNumber: 5,
          rawText: text,
          extractionMethod: 'PDF_TEXT_LAYER',
        },
      });
    }
    return doc;
  }

  const boardCount = (brfId: string) =>
    prisma.boardMember.count({ where: { brfId } });

  it('extraktion skriver ExtractedFinding (aldrig BoardMember); preview skriver inget; omkörning dedupliceras', async () => {
    const brf = await makeBrf('extract');
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    const r1 = await service.runForDocument(doc.id);
    expect(r1.textAvailable).toBe(true);
    expect(r1.aiCalls).toBe(0);
    expect(r1.externalCalls).toBe(0);
    expect(r1.membersFound).toBe(4);
    expect(r1.excludedFound).toBeGreaterThanOrEqual(2);
    expect(r1.findingsCreated).toBe(r1.membersFound + r1.excludedFound);
    expect(r1.evidenceRejected).toBe(0);
    expect(await boardCount(brf.id)).toBe(0);
    const r2 = await service.runForDocument(doc.id);
    expect(r2.findingsCreated).toBe(0);
    expect(r2.findingsSkippedDuplicate).toBe(r1.findingsCreated);

    const review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('PENDING_REVIEW');
    expect(review.document?.id).toBe(doc.id);
    expect(review.selection.selectedYear).toBe(primaryYear);
    expect(review.selection.isFallback).toBe(false);
    expect(review.observations).toHaveLength(4);
    expect(
      review.observations.every((o) => o.comparison.status === 'NEW_PERSON'),
    ).toBe(true);
    expect(review.excluded.map((e) => e.name)).toEqual(
      expect.arrayContaining(['Viktor Valberg', 'Rolf Revisorsson']),
    );
    expect(review.summary.newPersons).toBe(4);
    expect(review.applied).toEqual([]);
    expect(await boardCount(brf.id)).toBe(0);
    const findingsForBrf = await prisma.extractedFinding.count({
      where: { brfId: brf.id },
    });
    expect(findingsForBrf).toBe(r1.findingsCreated);
  });

  it('explicit apply: endast valda rader, server-låst dokument/BRF/år, proveniens från exakt finding; andra apply är idempotent', async () => {
    const brf = await makeBrf('apply');
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    await service.runForDocument(doc.id);
    const review = await service.getReviewForBrf(brf.id);
    const chair = review.observations.find((o) => o.role === 'ORDFORANDE')!;
    const member = review.observations.find(
      (o) => o.name === 'Bertil Bengtsson',
    )!;
    const notSelected = review.observations.find(
      (o) => o.name === 'Cecilia Carlsson',
    )!;

    const applied = await service.apply(brf.id, {
      documentId: doc.id,
      reviewVersion: review.reviewVersion!,
      findingIds: [chair.findingId, member.findingId],
      overrides: [
        { findingId: member.findingId, approvedName: 'Bertil Bengtsson' },
      ],
      comment: 'testgodkännande',
    });
    expect(applied.status).toBe('APPLIED');
    expect(applied.created).toBe(2);
    expect(applied.fiscalYear).toBe(primaryYear);

    const rows = await prisma.boardMember.findMany({
      where: { brfId: brf.id },
      include: { sourceReference: true },
    });
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.documentId).toBe(doc.id);
      expect(r.reportingYear).toBe(primaryYear);
      expect(r.appliedAt).not.toBeNull();
      expect(r.verificationStatus).toBe('VERIFIED');
      expect(r.sourceReference.pageNumber).toBe(5);
      expect(r.sourceReference.excerpt).toBeTruthy();
    }
    expect(rows.find((r) => r.role === 'ORDFORANDE')?.name).toBe(
      'Anna Andersson',
    );
    expect(rows.find((r) => r.role === 'ORDFORANDE')?.roleSourceText).toBe(
      'Ordförande',
    );
    // BRF-144: personKey sätts nu vid skapande i apply() (tidigare lucka).
    expect(rows.find((r) => r.role === 'ORDFORANDE')?.personKey).toBe(
      'anna andersson',
    );
    expect(rows.find((r) => r.name === 'Bertil Bengtsson')?.personKey).toBe(
      'bertil bengtsson',
    );
    expect(rows.map((r) => r.name)).not.toContain(notSelected.name);
    const f = await prisma.extractedFinding.findUniqueOrThrow({
      where: { id: chair.findingId },
    });
    expect(f.verificationStatus).toBe('VERIFIED');
    expect(
      await prisma.extractedFindingReview.count({
        where: { findingId: chair.findingId },
      }),
    ).toBe(1);
    const original = f.proposedFields as { name: string };
    expect(original.name).toBe('Anna Andersson'); // originalevidens orörd

    // Andra apply: idempotent, inga dubbletter.
    const again = await service.apply(brf.id, {
      documentId: doc.id,
      reviewVersion: review.reviewVersion!,
      findingIds: [chair.findingId, member.findingId],
    });
    expect(again.status).toBe('ALREADY_APPLIED');
    expect(again.created + again.updated).toBe(0);
    expect(await boardCount(brf.id)).toBe(2);
    expect(
      await prisma.extractedFindingReview.count({
        where: { findingId: chair.findingId },
      }),
    ).toBe(1);

    // Review visar applicerade + ej valda som fortfarande väntande.
    const after = await service.getReviewForBrf(brf.id);
    expect(after.state).toBe('PENDING_REVIEW');
    expect(after.applied).toHaveLength(2);
    expect(
      after.observations.find((o) => o.findingId === chair.findingId)
        ?.appliedBoardMemberId,
    ).toBeTruthy();
    expect(
      after.observations.find((o) => o.findingId === notSelected.findingId)
        ?.appliedBoardMemberId,
    ).toBeNull();
    expect(
      after.observations.find((o) => o.findingId === chair.findingId)
        ?.comparison.status,
    ).toBe('SAME_PERSON_SAME_ROLE');
  });

  it('fel kontext avvisas: annat documentId, observation från annat dokument, revisor som roll', async () => {
    const brf = await makeBrf('lock');
    const other = await makeBrf('lock-other');
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    const otherDoc = await makeDoc(other.id, primaryYear, BOARD_TEXT());
    await service.runForDocument(doc.id);
    await service.runForDocument(otherDoc.id);
    const review = await service.getReviewForBrf(brf.id);
    const otherReview = await service.getReviewForBrf(other.id);
    const mine = review.observations[0].findingId;
    const foreign = otherReview.observations[0].findingId;

    await expect(
      service.apply(brf.id, {
        documentId: otherDoc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: [mine],
      }),
    ).rejects.toMatchObject({
      response: { code: 'BOARD_REVIEW_CONTEXT_MISMATCH' },
    });
    await expect(
      service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: [foreign],
      }),
    ).rejects.toMatchObject({
      response: { code: 'BOARD_REVIEW_FINDING_OUT_OF_CONTEXT' },
    });
    await expect(
      service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: [mine],
        overrides: [{ findingId: mine, role: 'REVISOR' }],
      }),
    ).rejects.toThrow(/Revisor/);
    expect(await boardCount(brf.id)).toBe(0);
    expect(await boardCount(other.id)).toBe(0);
  });

  it('NO_LONGER_OBSERVED raderar aldrig; befintlig aktuell rad jämförs (SAME/CHANGED/ROLE_CONFLICT)', async () => {
    const brf = await makeBrf('compare');
    const src = await prisma.source.create({
      data: {
        type: 'MANUAL_ENTRY',
        description: `fixtur ${RUN}`,
        capturedAt: new Date(),
      },
    });
    const ref = await prisma.sourceReference.create({
      data: { sourceId: src.id, excerpt: 'fixtur' },
    });
    await prisma.boardMember.createMany({
      data: [
        {
          brfId: brf.id,
          name: 'Anna Andersson',
          role: 'ORDFORANDE',
          dataQuality: 'VERIFIED',
          verificationStatus: 'VERIFIED',
          sourceReferenceId: ref.id,
        },
        {
          brfId: brf.id,
          name: 'Nils Nilsson',
          role: 'LEDAMOT',
          dataQuality: 'VERIFIED',
          verificationStatus: 'VERIFIED',
          sourceReferenceId: ref.id,
        },
        {
          brfId: brf.id,
          name: 'Gamle Gubbe',
          role: 'LEDAMOT',
          dataQuality: 'VERIFIED',
          verificationStatus: 'VERIFIED',
          sourceReferenceId: ref.id,
        },
      ],
    });
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    await service.runForDocument(doc.id);
    const review = await service.getReviewForBrf(brf.id);
    const st = Object.fromEntries(
      review.observations.map((o) => [o.name, o.comparison.status]),
    );
    expect(st['Anna Andersson']).toBe('SAME_PERSON_SAME_ROLE');
    expect(st['Nils Nilsson']).toBe('SAME_PERSON_CHANGED_ROLE');
    expect(st['Bertil Bengtsson']).toBe('NEW_PERSON');
    expect(review.noLongerObserved.map((n) => n.name)).toEqual(['Gamle Gubbe']);

    await service.apply(brf.id, {
      documentId: doc.id,
      reviewVersion: review.reviewVersion!,
      findingIds: review.observations.map((o) => o.findingId),
    });
    // Aktuella rader finns kvar - inklusive den som inte längre observeras.
    const current = await prisma.boardMember.findMany({
      where: { brfId: brf.id, documentId: null },
    });
    expect(current.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Gamle Gubbe',
      'Nils Nilsson',
    ]);
    expect(
      await prisma.boardMember.count({
        where: { brfId: brf.id, documentId: doc.id },
      }),
    ).toBe(4);
    const finalReview = await service.getReviewForBrf(brf.id);
    expect(finalReview.state).toBe('APPLIED');
    expect(finalReview.applied).toHaveLength(4);
  });

  it('årspolicy live: fallback till primaryYear-1 väljs bara utan primärår, och får inte skriva över en verifierad primärårsstyrelse; äldre år är historik; dubblett-hash ignoreras; olika styrelser -> CONFLICT', async () => {
    const brf = await makeBrf('years');
    const old = await makeDoc(brf.id, fallbackYear - 1, BOARD_TEXT());
    await service.runForDocument(old.id);
    let review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('NO_DOCUMENT');
    expect(review.historicalDocuments.map((d) => d.id)).toEqual([old.id]);

    const fb = await makeDoc(brf.id, fallbackYear, BOARD_TEXT());
    await service.runForDocument(fb.id);
    review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('PENDING_REVIEW');
    expect(review.selection.isFallback).toBe(true);
    expect(review.selection.selectedYear).toBe(fallbackYear);

    const primary = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    // (Samma hash inom samma BRF ar omojligt per Document.@@unique([brfId, fileHash]) -
    // policyns hash-dedup ar defensiv och testas som ren funktion.)
    await service.runForDocument(primary.id);
    review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('PENDING_REVIEW');
    expect(review.document?.id).toBe(primary.id);
    expect(review.selection.isFallback).toBe(false);
    expect(review.selection.conflictingDocumentIds).toEqual([]);

    // Primäråret godkänns.
    await service.apply(brf.id, {
      documentId: primary.id,
      reviewVersion: review.reviewVersion!,
      findingIds: review.observations.map((o) => o.findingId),
    });
    // Fallbackdokumentet kan inte godkännas mot policyn (fel kontext) ...
    const fbReview = await service.getReviewForDocument(fb.id);
    expect(fbReview.isPolicySelected).toBe(false);
    await expect(
      service.apply(brf.id, {
        documentId: fb.id,
        reviewVersion: fbReview.reviewVersion!,
        findingIds: fbReview.observations.map((o) => o.findingId),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      await prisma.boardMember.count({
        where: { brfId: brf.id, documentId: fb.id },
      }),
    ).toBe(0);

    // Ett ANNAT primärårsdokument med annan styrelse -> CONFLICT, inget tyst val.
    const conflicting = await makeDoc(
      brf.id,
      primaryYear,
      BOARD_TEXT(' Zorro Zäta'),
      { hash: `other-${RUN}` },
    );
    await service.runForDocument(conflicting.id);
    review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('CONFLICT');
    expect(review.selection.conflictingDocumentIds.sort()).toEqual(
      [conflicting.id, primary.id].sort(),
    );
    await expect(
      service.apply(brf.id, {
        documentId: primary.id,
        reviewVersion: review.reviewVersion!,
        findingIds: ['x'],
      }),
    ).rejects.toMatchObject({
      response: { code: 'BOARD_REVIEW_CONTEXT_UNAVAILABLE' },
    });
  });

  it('transaktion: ett ogiltigt namn i justeringen rullar tillbaka HELA godkännandet', async () => {
    const brf = await makeBrf('tx');
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    await service.runForDocument(doc.id);
    const review = await service.getReviewForBrf(brf.id);
    const ids = review.observations.map((o) => o.findingId);
    await expect(
      service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: ids,
        overrides: [{ findingId: ids[ids.length - 1], approvedName: '   ' }],
      }),
    ).rejects.toThrow(/Namn får inte vara tomt/);
    expect(await boardCount(brf.id)).toBe(0);
    expect(
      await prisma.extractedFinding.count({
        where: { brfId: brf.id, verificationStatus: 'VERIFIED' },
      }),
    ).toBe(0);
  });

  it('dokument utan text: körning ger ärligt noll och NEEDS_TEXT_EXTRACTION i granskningen', async () => {
    const brf = await makeBrf('notext');
    const doc = await makeDoc(brf.id, primaryYear, null);
    const r = await service.runForDocument(doc.id);
    expect(r.textAvailable).toBe(false);
    expect(r.membersFound).toBe(0);
    const review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('NEEDS_TEXT_EXTRACTION');
    expect(review.document?.id).toBe(doc.id);
  });

  // -------------------------------------------------------------------
  // BRF-114 (hardening) §12/§16/§18/§22/§24
  // -------------------------------------------------------------------

  it('§12/§16 stale: fel/gammal granskningsversion avvisas med BOARD_REVIEW_STALE utan skrivning; en ny extraktion som ändrar observationsmängden gör den gamla versionen inaktuell', async () => {
    const brf = await makeBrf('stale');
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    await service.runForDocument(doc.id);
    const review = await service.getReviewForBrf(brf.id);
    expect(review.reviewVersion).toMatch(/^[0-9a-f]{24}$/);
    expect(review.extractorVersion).toBe('BRF-114.1');
    const ids = review.observations.map((o) => o.findingId);

    await expect(
      service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: 'deadbeefdeadbeefdeadbeef',
        findingIds: ids,
      }),
    ).rejects.toMatchObject({
      response: { code: 'BOARD_REVIEW_STALE' },
    });
    expect(await boardCount(brf.id)).toBe(0);

    // Dokumenttexten får en ny styrelseperson (t.ex. omextraktion/OCR-korrigering) -> ny observation -> ny version.
    await prisma.documentText.updateMany({
      where: { documentId: doc.id },
      data: { rawText: BOARD_TEXT(' Dora Dahl') },
    });
    const rerun = await service.runForDocument(doc.id);
    expect(rerun.findingsCreated).toBeGreaterThan(0);
    const fresh = await service.getReviewForBrf(brf.id);
    expect(fresh.reviewVersion).not.toBe(review.reviewVersion);
    await expect(
      service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: ids,
      }),
    ).rejects.toMatchObject({
      response: { code: 'BOARD_REVIEW_STALE' },
    });
    expect(await boardCount(brf.id)).toBe(0);

    // Samma version är deterministisk och kan appliceras; en andra apply med samma version är idempotent.
    const again = await service.getReviewForBrf(brf.id);
    expect(again.reviewVersion).toBe(fresh.reviewVersion);
    const applied = await service.apply(brf.id, {
      documentId: doc.id,
      reviewVersion: fresh.reviewVersion!,
      findingIds: fresh.observations.map((o) => o.findingId),
    });
    expect(applied.status).toBe('APPLIED');
    const second = await service.apply(brf.id, {
      documentId: doc.id,
      reviewVersion: fresh.reviewVersion!,
      findingIds: fresh.observations.map((o) => o.findingId),
    });
    expect(second.status).toBe('ALREADY_APPLIED');
    expect(await boardCount(brf.id)).toBe(applied.created);
  });

  it('H/§5: skannat dokument utan text (OCR_REQUIRED) ger tillståndet OCR_REQUIRED - ingen OCR startas, inga observationer skapas', async () => {
    const brf = await makeBrf('ocr');
    const doc = await makeDoc(brf.id, primaryYear, null);
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: 'OCR_REQUIRED' },
    });
    const review = await service.getReviewForBrf(brf.id);
    expect(review.state).toBe('OCR_REQUIRED');
    expect(review.document?.id).toBe(doc.id);
    expect(review.observations).toEqual([]);
    const run = await service.runForDocument(doc.id);
    expect(run.findingsCreated).toBe(0);
    expect(
      (await prisma.document.findUniqueOrThrow({ where: { id: doc.id } }))
        .status,
    ).toBe('OCR_REQUIRED');
    expect(
      await prisma.extractedFinding.count({ where: { brfId: brf.id } }),
    ).toBe(0);
  });

  it('C/§4: primärårets rapport finns men saknar användbar styrelse -> fallbackåret (komplett) väljs efter extraktion', async () => {
    const brf = await makeBrf('fallbackC');
    const weak = await makeDoc(
      brf.id,
      primaryYear,
      'Förvaltningsberättelse Föreningen har under året renoverat taket. Revisorer Ordinarie revisor Rolf Revisorsson.',
    );
    const full = await makeDoc(brf.id, fallbackYear, BOARD_TEXT());
    await service.runForDocument(weak.id);
    await service.runForDocument(full.id);
    const review = await service.getReviewForBrf(brf.id);
    expect(review.selection.isFallback).toBe(true);
    expect(review.document?.id).toBe(full.id);
    expect(review.selection.selectedYear).toBe(fallbackYear);
    expect(review.observations.length).toBeGreaterThan(0);
  });

  it('D/E/§18: föregående års GODKÄNDA styrelse jämförs - annan ordförande (NY + EJ OBSERVERAD), suppleant->ledamot (ROLL ÄNDRAD), oförändrad person; historiken bevaras', async () => {
    const brf = await makeBrf('years');
    const prevText =
      'Styrelse Styrelsen har haft följande sammansättning: Gustav Gammal, Ordförande; Bertil Bengtsson, Ledamot; Nils Nilsson, Suppleant.';
    const prev = await makeDoc(brf.id, fallbackYear, prevText);
    await service.runForDocument(prev.id);
    let review = await service.getReviewForBrf(brf.id);
    expect(review.selection.isFallback).toBe(true);
    await service.apply(brf.id, {
      documentId: prev.id,
      reviewVersion: review.reviewVersion!,
      findingIds: review.observations.map((o) => o.findingId),
    });
    const prevRows = await prisma.boardMember.findMany({
      where: { brfId: brf.id, documentId: prev.id },
      orderBy: { name: 'asc' },
    });
    expect(
      prevRows.map((r) => `${r.name}|${r.role}|${r.reportingYear}`),
    ).toEqual([
      `Bertil Bengtsson|LEDAMOT|${fallbackYear}`,
      `Gustav Gammal|ORDFORANDE|${fallbackYear}`,
      `Nils Nilsson|SUPPLEANT|${fallbackYear}`,
    ]);

    const curText =
      'Styrelse Styrelsen har haft följande sammansättning: Nya Nyberg, Ordförande; Bertil Bengtsson, Ledamot; Nils Nilsson, Ledamot.';
    const cur = await makeDoc(brf.id, primaryYear, curText);
    await service.runForDocument(cur.id);
    review = await service.getReviewForBrf(brf.id);
    expect(review.document?.id).toBe(cur.id);
    expect(review.selection.isFallback).toBe(false);
    expect(review.previousYear?.documentId).toBe(prev.id);
    expect(review.previousYear?.fiscalYear).toBe(fallbackYear);
    const byName = new Map(review.previousYear!.rows.map((r) => [r.name, r]));
    expect(byName.get('Nya Nyberg')?.status).toBe('NEW_PERSON');
    expect(byName.get('Bertil Bengtsson')?.status).toBe(
      'SAME_PERSON_SAME_ROLE',
    );
    expect(byName.get('Nils Nilsson')?.status).toBe('SAME_PERSON_CHANGED_ROLE');
    expect(byName.get('Gustav Gammal')?.status).toBe('NO_LONGER_OBSERVED');
    expect(byName.get('Gustav Gammal')?.detail).toBe(
      `Ej observerad i årsredovisning ${primaryYear}.`,
    );
    expect(review.previousYear!.summary).toEqual({
      newPersons: 1,
      unchanged: 1,
      changedRole: 1,
      noLongerObserved: 1,
    });

    await service.apply(brf.id, {
      documentId: cur.id,
      reviewVersion: review.reviewVersion!,
      findingIds: review.observations.map((o) => o.findingId),
    });
    // §17: föregående års rader finns kvar oförändrade; det nya året har egna rader.
    const prevAfter = await prisma.boardMember.findMany({
      where: { brfId: brf.id, documentId: prev.id },
    });
    expect(prevAfter.map((r) => r.id).sort()).toEqual(
      prevRows.map((r) => r.id).sort(),
    );
    expect(
      prevAfter.every(
        (r) => r.role === prevRows.find((p) => p.id === r.id)!.role,
      ),
    ).toBe(true);
    const curRows = await prisma.boardMember.findMany({
      where: { brfId: brf.id, documentId: cur.id },
    });
    expect(curRows.map((r) => `${r.name}|${r.role}`).sort()).toEqual([
      'Bertil Bengtsson|LEDAMOT',
      'Nils Nilsson|LEDAMOT',
      'Nya Nyberg|ORDFORANDE',
    ]);
    expect(await boardCount(brf.id)).toBe(6);
  });

  it('§24 arbetskö: REVIEW_BOARD är tillämplig medan observationer väntar och blir inaktuell (ej tillämplig) efter "Godkänn styrelse"', async () => {
    const brf = await makeBrf('queue');
    const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT());
    await service.runForDocument(doc.id);
    let c = (await completeness.computeForBrfId(brf.id))!;
    let input = (await completeness.computeInputsForBrfIds([brf.id])).get(
      brf.id,
    )!;
    expect(c.steps.find((s) => s.step === 'STYRELSE')?.status).toBe(
      'KRAVER_GRANSKNING',
    );
    expect(c.recommendedAction.actionType).toBe('REVIEW_BOARD');
    expect(isActionStillApplicable(input, c.steps, 'REVIEW_BOARD')).toBe(true);

    const review = await service.getReviewForBrf(brf.id);
    await service.apply(brf.id, {
      documentId: doc.id,
      reviewVersion: review.reviewVersion!,
      findingIds: review.observations.map((o) => o.findingId),
    });
    c = (await completeness.computeForBrfId(brf.id))!;
    input = (await completeness.computeInputsForBrfIds([brf.id])).get(brf.id)!;
    const styrelse = c.steps.find((s) => s.step === 'STYRELSE')!;
    expect(styrelse.status).toBe('KLAR');
    expect(styrelse.year).toBe(primaryYear);
    expect(isActionStillApplicable(input, c.steps, 'REVIEW_BOARD')).toBe(false);
  });

  // BRF-139A - styrelseperiod (Från/Till/Notering, BRF-120D) trädd igenom
  // review/apply-lagret. Extraktionslogiken själv (positionell/löptext,
  // kalenderevalidering, ingen inferens) är redan uttömmande testad i
  // board-temporal-extractor.spec.ts - dessa tester verifierar ENDAST
  // TRÅDNINGEN (finding -> observation -> apply -> BoardMember), som var
  // den faktiska rotorsaken (uppgiften extraherades men nådde aldrig
  // granskningsvyn eller BoardMember).
  describe('BRF-139A: styrelseperiod (Från/Till/Notering)', () => {
    const BOARD_TEXT_WITH_DATES = () =>
      `Brf Test Org.nr 769600-0009 Styrelse Styrelsen har efter ordinarie föreningsstämma haft följande sammansättning: ` +
      `Anna Andersson Ordförande 2022-05-15 2025-01-10 avgått p.g.a. flytt. Bertil Bengtsson Ledamot 2020-01-01. ` +
      `Föreningens firma tecknas av styrelsen. ` +
      `Valberedning Vid föreningsstämman valdes följande personer in i valberedningen: Sammankallande Viktor Valberg Revisorer Ordinarie revisor Rolf Revisorsson verksamma på Bolaget AB. Arvoden Stämman beslöt.`;

    it('extraherat Från/Till/Notering syns i review och persisteras korrekt vid apply', async () => {
      const brf = await makeBrf('termdates');
      const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT_WITH_DATES());
      await service.runForDocument(doc.id);
      const review = await service.getReviewForBrf(brf.id);
      const anna = review.observations.find((o) => o.name === 'Anna Andersson')!;
      expect(anna).toBeTruthy();
      expect(anna.startDate).toBe('2022-05-15');
      expect(anna.endDate).toBe('2025-01-10');
      expect(anna.periodNote).toContain('avgått p.g.a. flytt');

      const applied = await service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: [anna.findingId],
      });
      expect(applied.status).toBe('APPLIED');
      const row = await prisma.boardMember.findFirstOrThrow({
        where: { brfId: brf.id, name: 'Anna Andersson' },
      });
      expect(row.startDate?.toISOString().slice(0, 10)).toBe('2022-05-15');
      expect(row.endDate?.toISOString().slice(0, 10)).toBe('2025-01-10');
      expect(row.note).toContain('avgått p.g.a. flytt');

      const after = await service.getReviewForBrf(brf.id);
      const appliedRow = after.applied.find((a) => a.name === 'Anna Andersson')!;
      expect(appliedRow.startDate).toBe('2022-05-15');
      expect(appliedRow.endDate).toBe('2025-01-10');
      expect(appliedRow.note).toContain('avgått p.g.a. flytt');
    });

    it('operatören kan korrigera och explicit rensa Från/Till/Notering via override innan apply', async () => {
      const brf = await makeBrf('termdates-override');
      const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT_WITH_DATES());
      await service.runForDocument(doc.id);
      const review = await service.getReviewForBrf(brf.id);
      const bertil = review.observations.find((o) => o.name === 'Bertil Bengtsson')!;
      expect(bertil.startDate).toBe('2020-01-01');

      // Rensa ett felaktigt extraherat slutdatum explicit (null, inte utelämnat)
      // och korrigera startdatumet - båda ska slå igenom vid apply.
      await service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: [bertil.findingId],
        overrides: [
          { findingId: bertil.findingId, startDate: '2019-06-01', endDate: null },
        ],
      });
      const row = await prisma.boardMember.findFirstOrThrow({
        where: { brfId: brf.id, name: 'Bertil Bengtsson' },
      });
      expect(row.startDate?.toISOString().slice(0, 10)).toBe('2019-06-01');
      expect(row.endDate).toBeNull();
    });

    it('inga datum i källan -> startDate/endDate/note förblir null, ingen inferens (bakåtkompatibilitet)', async () => {
      // BRF-139A: en egen, väl avgränsad fixtur (Dalen-mönstret - VARJE
      // person har ett eget explicit rollord direkt efter namnet) används
      // medvetet här i stället för den delade BOARD_TEXT() ovan. Den senare
      // har ENDAST en person (Anna Andersson) med ett eget rollord - hennes
      // "svans" saknar då en NÄSTA namn-roll-träff att avgränsa mot och
      // sträcker sig (redan existerande, avsiktligt testad
      // board-temporal-extractor.ts-logik - "hela svansen blir note när
      // inga datum hittas", se dess spec) hela vägen till sektionsslutet -
      // ett känt, pre-existerande BRF-120D-randfall (se BRF-139As
      // "Kända begränsningar"), inte representativt för Dalens faktiska
      // dokumentstruktur (samtliga 12 personer har ett eget rollord).
      const brf = await makeBrf('termdates-none');
      const doc = await makeDoc(
        brf.id,
        primaryYear,
        `Brf Test Org.nr 769600-0009 Styrelse Styrelsen har efter ordinarie föreningsstämma haft följande sammansättning: ` +
          `Anna Andersson Ordförande Bertil Bengtsson Ledamot Föreningens firma tecknas av styrelsen. ` +
          `Valberedning Vid föreningsstämman valdes följande personer in i valberedningen: Sammankallande Viktor Valberg Revisorer Ordinarie revisor Rolf Revisorsson verksamma på Bolaget AB. Arvoden Stämman beslöt.`,
      );
      await service.runForDocument(doc.id);
      const review = await service.getReviewForBrf(brf.id);
      const chair = review.observations.find((o) => o.role === 'ORDFORANDE')!;
      expect(chair.startDate).toBeNull();
      expect(chair.endDate).toBeNull();
      expect(chair.periodNote).toBeNull();

      await service.apply(brf.id, {
        documentId: doc.id,
        reviewVersion: review.reviewVersion!,
        findingIds: [chair.findingId],
      });
      const row = await prisma.boardMember.findFirstOrThrow({
        where: { brfId: brf.id, role: 'ORDFORANDE' },
      });
      expect(row.startDate).toBeNull();
      expect(row.endDate).toBeNull();
      expect(row.note).toBeNull();
    });

    it('revisor identifieras men klassas fortsatt bort från styrelsen, oavsett period-extraktion (Daniel Krans-mönstret)', async () => {
      const brf = await makeBrf('termdates-auditor');
      const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT_WITH_DATES());
      await service.runForDocument(doc.id);
      const review = await service.getReviewForBrf(brf.id);
      expect(
        review.observations.some((o) => o.name === 'Rolf Revisorsson'),
      ).toBe(false);
      expect(
        review.excluded.some((e) => e.name === 'Rolf Revisorsson'),
      ).toBe(true);
    });

    it('re-extraktion av samma dokument är deterministisk - befintliga Från/Till/Notering-varden andras inte, inga dubbletter skapas', async () => {
      const brf = await makeBrf('termdates-rerun');
      const doc = await makeDoc(brf.id, primaryYear, BOARD_TEXT_WITH_DATES());
      const first = await service.runForDocument(doc.id);
      expect(first.findingsCreated).toBeGreaterThan(0);

      const reviewBefore = await service.getReviewForBrf(brf.id);
      const annaBefore = reviewBefore.observations.find(
        (o) => o.name === 'Anna Andersson',
      )!;

      const second = await service.runForDocument(doc.id);
      expect(second.findingsCreated).toBe(0);
      expect(second.findingsSkippedDuplicate).toBe(first.findingsCreated);

      const reviewAfter = await service.getReviewForBrf(brf.id);
      const annaAfter = reviewAfter.observations.find(
        (o) => o.name === 'Anna Andersson',
      )!;
      expect(annaAfter.startDate).toBe(annaBefore.startDate);
      expect(annaAfter.endDate).toBe(annaBefore.endDate);
      expect(annaAfter.periodNote).toBe(annaBefore.periodNote);
      expect(reviewAfter.observations.length).toBe(
        reviewBefore.observations.length,
      );
    });
  });
});
