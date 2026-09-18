import 'dotenv/config';
import * as crypto from 'node:crypto';
import { Test } from '@nestjs/testing';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsModule } from '../documents/documents.module';
import { PrismaModule } from '../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { DocumentInboxService } from './document-inbox.service';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-113 - integrationstester för dokumentinkorgen mot dev-databasen.
 * Bokstäverna följer sprintuppdragets §29.
 *
 * Fixturregler (BRF-062A/068/091/092): egen BRF per test med unikt org.nr,
 * ALLA skapade rader städas via ID-listor, Source-rader via ägarskaps-
 * hjälparen - aldrig ett brett villkor.
 */

const RUN = `brf113-${Date.now()}-${process.pid}`;

/** Luhn-giltigt 10-siffrigt org.nr ur en 9-siffrig bas - identitetskontrollen kräver giltig kontrollsiffra. */
function luhnOrgNumber(base9: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    let d = Number(base9[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  return base9 + String((10 - (sum % 10)) % 10);
}

async function pdfWithText(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let y = 800;
  for (const l of lines) {
    // pdf-lib/Helvetica saknar å/ä/ö - texten hålls ASCII-säker för
    // det som verifieras (org.nr, årtal, nyckelord i ASCII-variant).
    page.drawText(l, { x: 40, y, size: 12, font });
    y -= 20;
  }
  return Buffer.from(await doc.save());
}

describe('BRF-113 dokumentinkorg (integration)', () => {
  let prisma: PrismaService;
  let inbox: DocumentInboxService;
  const brfIds: string[] = [];
  const candidateIds: string[] = [];
  const documentIds: string[] = [];
  const sourceIdsBefore: string[] = [];
  let orgSeq = 100;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, StorageModule, DocumentsModule, SafeFetchModule],
      providers: [DocumentInboxService],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    inbox = moduleRef.get(DocumentInboxService);
  });

  afterAll(async () => {
    // §29 S: samla Source-id:n som fixturerna äger INNAN BRF:erna raderas.
    const owned = await collectSourceIdsOwnedByBrfs(prisma, brfIds);
    const docIds = documentIds.filter((x): x is string => !!x);
    if (docIds.length) {
      await prisma.documentText.deleteMany({
        where: { documentId: { in: docIds } },
      });
      await prisma.document.deleteMany({ where: { id: { in: docIds } } });
    }
    if (brfIds.length)
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    await deleteSourcesByIds(prisma, [...owned, ...sourceIdsBefore]);
    await prisma.$disconnect();
  });

  async function makeBrf(label: string) {
    orgSeq += 1;
    const organisationNumber = luhnOrgNumber(
      `7699${String(orgSeq).padStart(5, '0')}`,
    );
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Inkorgstest ${label} ${RUN}`,
        organisationNumber,
        municipality: 'Testkommun',
      },
    });
    brfIds.push(brf.id);
    return brf;
  }

  async function makeCandidate(
    brfId: string,
    over: Partial<{
      url: string;
      sourcePageUrl: string | null;
      sourceDomain: string;
      discoveryMethod: 'BRF_WEBSITE' | 'BROKER' | 'SVENSKBRF' | 'SEARCH';
      suggestedFiscalYear: number | null;
      identityConfidence: 'VERY_HIGH' | 'HIGH' | 'MEDIUM' | 'LOW' | 'CONFLICT';
      fetchStatus:
        'UNKNOWN' | 'ALLOWED' | 'BLOCKED_BY_ROBOTS' | 'LINK_UNAVAILABLE';
      provider: string | null;
    }> = {},
  ) {
    const url =
      over.url ?? `https://${RUN}.invalid/ar-${crypto.randomUUID()}.pdf`;
    const c = await prisma.documentCandidate.create({
      data: {
        brfId,
        url,
        sourcePageUrl:
          over.sourcePageUrl ?? `https://${RUN}.invalid/arsredovisningar/`,
        sourceDomain: over.sourceDomain ?? `${RUN}.invalid`,
        discoveryMethod: over.discoveryMethod ?? 'BRF_WEBSITE',
        suggestedDocumentType: 'ANNUAL_REPORT',
        suggestedFiscalYear:
          over.suggestedFiscalYear === undefined
            ? 2025
            : over.suggestedFiscalYear,
        title: 'Arsredovisning 2025',
        identityConfidence: over.identityConfidence ?? 'HIGH',
        fetchStatus: over.fetchStatus ?? 'UNKNOWN',
        provider: over.provider ?? null,
        relevanceScore: 60,
      },
    });
    candidateIds.push(c.id);
    return c;
  }

  async function taskFor(candidateId: string) {
    return inbox.getTaskForCandidate(candidateId);
  }

  it('A. WEBSITE-referens med robots-blockerad PDF blir en inkorgsrad - inte NOT_FOUND, ingen hämtning', async () => {
    const brf = await makeBrf('A');
    const c = await makeCandidate(brf.id, { fetchStatus: 'BLOCKED_BY_ROBOTS' });
    const task = await taskFor(c.id);
    expect(task.state).toBe('NEEDS_MANUAL_UPLOAD');
    expect(task.observations[0].fetchStatus).toBe('BLOCKED_BY_ROBOTS');
    expect(task.observations[0].browsableUrl).toBe(c.url);
    expect(task.sourceKinds).toEqual(['WEBSITE']);
  });

  it('B. BROKER-annons ger BROKER-proveniens med både annons-URL och dokument-URL', async () => {
    const brf = await makeBrf('B');
    const c = await makeCandidate(brf.id, {
      discoveryMethod: 'BROKER',
      sourceDomain: 'www.bjurfors.se',
      sourcePageUrl: 'https://www.bjurfors.se/objekt/abc/',
      provider: 'BJURFORS',
      fetchStatus: 'BLOCKED_BY_ROBOTS',
    });
    const task = await taskFor(c.id);
    expect(task.sourceKinds).toEqual(['BROKER']);
    expect(task.providers).toEqual(['BJURFORS']);
    expect(task.observations[0].browsableSourcePageUrl).toBe(
      'https://www.bjurfors.se/objekt/abc/',
    );
    expect(task.observations[0].browsableUrl).toBe(c.url);
  });

  it('C. Samma BRF/2025 från WEBSITE + BROKER = EN uppgift, TVÅ observationer', async () => {
    const brf = await makeBrf('C');
    const a = await makeCandidate(brf.id);
    await makeCandidate(brf.id, {
      discoveryMethod: 'BROKER',
      sourceDomain: 'www.bjurfors.se',
      provider: 'BJURFORS',
    });
    const task = await taskFor(a.id);
    expect(task.observationCount).toBe(2);
    expect(task.sourceKinds.sort()).toEqual(['BROKER', 'WEBSITE']);
    const res = await inbox.list({
      search: brf.organisationNumber!,
      onlyNotImported: true,
    });
    expect(res.items.filter((t) => t.brf.id === brf.id)).toHaveLength(1);
  });

  it('C2 (BRF-115). BRF-sidans vy: brfId + onlyNotImported=false visar både en importerad uppgift (IMPORTED) och en blockerad mäklarreferens (ingen server-hämtning tillåten)', async () => {
    const brf = await makeBrf('C2');
    const blocked = await makeCandidate(brf.id, {
      discoveryMethod: 'BROKER',
      sourceDomain: 'www.lundin.se',
      provider: 'LUNDIN',
      fetchStatus: 'BLOCKED_BY_ROBOTS',
      identityConfidence: 'MEDIUM',
      url: `https://www.lundin.se/fil/pdf/_F_${RUN}_c2`,
      sourcePageUrl: `https://www.lundin.se/beskrivning/OBJ${RUN}/testgatan-1`,
      suggestedFiscalYear: 2025,
    });
    const imported = await makeCandidate(brf.id, {
      discoveryMethod: 'BROKER',
      sourceDomain: 'www.bjurfors.se',
      provider: 'BJURFORS',
      fetchStatus: 'BLOCKED_BY_ROBOTS',
      suggestedFiscalYear: 2024,
    });
    const doc = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'AR 2024',
        fiscalYear: 2024,
        originalFileName: 'ar-2024.pdf',
        storagePath: `test/${RUN}/c2.pdf`,
        fileHash: `hash-${RUN}-c2`,
        fileSizeBytes: 10,
        mimeType: 'application/pdf',
      },
    });
    documentIds.push(doc.id);
    await prisma.documentCandidate.update({
      where: { id: imported.id },
      data: { status: 'IMPORTED', importedDocumentId: doc.id },
    });

    // Standardlistan (kön) döljer importerade; BRF-sidan ber uttryckligen om allt.
    const queue = await inbox.list({ brfId: brf.id });
    expect(queue.items.map((t) => t.fiscalYear)).toEqual([2025]);
    const page = await inbox.list({ brfId: brf.id, onlyNotImported: false });
    const byYear = new Map(page.items.map((t) => [t.fiscalYear, t]));
    expect([...byYear.keys()].sort()).toEqual([2024, 2025]);
    expect(byYear.get(2024)?.state).toBe('IMPORTED');
    expect(byYear.get(2024)?.observations[0].importedDocumentId).toBe(doc.id);
    const t2025 = byYear.get(2025)!;
    expect(['FETCH_BLOCKED', 'NEEDS_MANUAL_UPLOAD']).toContain(t2025.state);
    expect(t2025.providers).toEqual(['LUNDIN']);
    expect(t2025.observations[0].serverFetchAllowed).toBe(false);
    expect(t2025.observations[0].browsableUrl).toBe(blocked.url);
    expect(t2025.observations[0].browsableSourcePageUrl).toBe(
      blocked.sourcePageUrl,
    );
    // §6: en blockerad URL får aldrig server-hämtas - inte ens på begäran.
    await expect(inbox.fetchPreview(blocked.id)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FETCH_NOT_ALLOWED' }),
    });
  });

  it('D. Länk som blir otillgänglig: LINK_UNAVAILABLE, historiken kvar', async () => {
    const brf = await makeBrf('D');
    const c = await makeCandidate(brf.id);
    await inbox.reject(c.id, 'LINK_UNAVAILABLE', 'URL 404 2026-11-01');
    const row = await prisma.documentCandidate.findUnique({
      where: { id: c.id },
    });
    expect(row?.status).toBe('REJECTED');
    expect(row?.reviewOutcome).toBe('LINK_UNAVAILABLE');
    expect(row?.fetchStatus).toBe('LINK_UNAVAILABLE');
    // Original-URL och första observationen är kvar.
    expect(row?.url).toBe(c.url);
    expect(row?.discoveredAt).toEqual(c.discoveredAt);
  });

  it('E. Befintligt Document för BRF/2025 -> ALREADY_EXISTS, ingen duplicerad import', async () => {
    const brf = await makeBrf('E');
    const c = await makeCandidate(brf.id);
    const pdf = await pdfWithText([
      `Arsredovisning 2025 ${brf.organisationNumber}`,
    ]);
    const hash = crypto.createHash('sha256').update(pdf).digest('hex');
    const existing = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'AR 2025',
        fiscalYear: 2025,
        originalFileName: 'ar.pdf',
        storagePath: `test/${RUN}/e.pdf`,
        fileHash: hash,
        fileSizeBytes: pdf.length,
        mimeType: 'application/pdf',
      },
    });
    documentIds.push(existing.id);
    const task = await taskFor(c.id);
    expect(task.state).toBe('ALREADY_EXISTS');
    expect(task.existingDocumentId).toBe(existing.id);
    // Samma fil uppladdad -> dubblett blockerar.
    const p = await inbox.uploadPreview(c.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 'ar.pdf',
    });
    expect(p.verdict).toBe('BLOCKED');
    expect(p.duplicate.sameBrf?.documentId).toBe(existing.id);
    expect(p.previewId).toBeNull();
  });

  it('F+K+M. Korrekt PDF -> preview READY utan Document; commit kräver preview; preview-id går inte att återanvända', async () => {
    const brf = await makeBrf('F');
    const c = await makeCandidate(brf.id, {
      url: `https://${RUN}.invalid/f.pdf`,
    });
    const pdf = await pdfWithText([
      `Arsredovisning for ${brf.name}`,
      `Organisationsnummer ${brf.organisationNumber!.slice(0, 6)}-${brf.organisationNumber!.slice(6)}`,
      'Rakenskapsaret 2025-01-01 - 2025-12-31',
    ]);
    const docsBefore = await prisma.document.count({
      where: { brfId: brf.id },
    });

    const p = await inbox.uploadPreview(c.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 'ar2025.pdf',
    });
    expect(p.verdict).toBe('READY');
    expect(p.previewId).toBeTruthy();
    expect(
      p.detected.identityConfidence === 'HIGH' ||
        p.detected.identityConfidence === 'VERY_HIGH',
    ).toBe(true);
    expect(p.willImportAs).toEqual({
      documentType: 'ANNUAL_REPORT',
      fiscalYear: 2025,
    });
    // Inget Document före commit.
    expect(await prisma.document.count({ where: { brfId: brf.id } })).toBe(
      docsBefore,
    );

    // K. commit utan giltig preview
    await expect(inbox.commit(c.id, 'finns-inte')).rejects.toThrow(
      /förhandsgranskning/i,
    );

    const r = await inbox.commit(c.id, p.previewId!);
    documentIds.push(r.documentId);
    expect(r.fiscalYear).toBe(2025);
    const doc = await prisma.document.findUnique({
      where: { id: r.documentId },
      include: { source: true },
    });
    expect(doc?.fiscalYear).toBe(2025);
    expect(doc?.documentType).toBe('ANNUAL_REPORT');
    // §17: textextraktion uppskjuten - status UPLOADED, ingen DocumentText.
    expect(doc?.status).toBe('UPLOADED');
    expect(
      await prisma.documentText.count({ where: { documentId: r.documentId } }),
    ).toBe(0);
    // Proveniens: kandidatens URL + källsida på Source.
    expect(doc?.source?.url).toBe(c.url);
    expect(doc?.source?.discoveryPageUrl).toBe(c.sourcePageUrl);
    if (doc?.sourceId) sourceIdsBefore.push(doc.sourceId);
    const cand = await prisma.documentCandidate.findUnique({
      where: { id: c.id },
    });
    expect(cand?.status).toBe('IMPORTED');
    expect(cand?.importedDocumentId).toBe(r.documentId);

    // M. samma preview-id igen -> avvisas
    await expect(inbox.commit(c.id, p.previewId!)).rejects.toThrow();
  });

  it('G. Upload med FEL BRF (annat org.nr i PDF) -> CONFLICT, ingen import', async () => {
    const brf = await makeBrf('G');
    const c = await makeCandidate(brf.id);
    const pdf = await pdfWithText([
      'Arsredovisning 2025',
      `Organisationsnummer ${luhnOrgNumber('769600000').slice(0, 6)}-${luhnOrgNumber('769600000').slice(6)}`,
      'Rakenskapsaret 2025-01-01 - 2025-12-31',
    ]);
    const p = await inbox.uploadPreview(c.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 'x.pdf',
    });
    expect(p.verdict).toBe('BLOCKED');
    expect(p.detected.identityConfidence).toBe('CONFLICT');
    expect(p.previewId).toBeNull();
    expect(await prisma.document.count({ where: { brfId: brf.id } })).toBe(0);
  });

  it('H. Upload med FEL ÅR: inkorgen säger 2025, PDF säger 2024 -> IMPORT STOPPAD (WRONG_FISCAL_YEAR), aldrig tyst 2025', async () => {
    const brf = await makeBrf('H');
    const c = await makeCandidate(brf.id, { suggestedFiscalYear: 2025 });
    const pdf = await pdfWithText([
      `Arsredovisning ${brf.name}`,
      `Organisationsnummer ${brf.organisationNumber}`,
      'Rakenskapsaret 2024-01-01 - 2024-12-31',
    ]);
    const p = await inbox.uploadPreview(c.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 'ar.pdf',
    });
    // BRF-113A §6: ett avvikande år STOPPAR importen - aldrig tyst som 2025,
    // och inte heller som 2024 från denna 2025-rad.
    expect(p.expected.fiscalYear).toBe(2025);
    expect(p.detected.fiscalYear).toBe(2024);
    expect(p.verdict).toBe('BLOCKED');
    expect(p.blockCode).toBe('WRONG_FISCAL_YEAR');
    expect(p.verdicts.year).toBe('MISMATCH');
    expect(p.previewId).toBeNull();
    expect(p.willImportAs).toBeNull();
    expect(p.blockers.join(' ')).toMatch(
      /identifierades som årsredovisning 2024, medan dokumentfyndet avser 2025/,
    );
  });

  it('I. Upload av stadgar -> REJECTED_WRONG_DOCUMENT', async () => {
    const brf = await makeBrf('I');
    const c = await makeCandidate(brf.id);
    const pdf = await pdfWithText([
      `Stadgar for ${brf.name}`,
      `Organisationsnummer ${brf.organisationNumber}`,
      'Antagna 2025',
    ]);
    const p = await inbox.uploadPreview(c.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 'stadgar.pdf',
    });
    expect(p.verdict).toBe('BLOCKED');
    expect(p.detected.documentType).toBe('BYLAWS');
    expect(p.blockers.join(' ')).toMatch(/inte en årsredovisning/);
  });

  it('L. Commit kan inte byta BRF/år/typ: previewen är låst till sin kandidat', async () => {
    const brfA = await makeBrf('L1');
    const brfB = await makeBrf('L2');
    const cA = await makeCandidate(brfA.id);
    const cB = await makeCandidate(brfB.id);
    const pdf = await pdfWithText([
      `Arsredovisning ${brfA.name}`,
      `Organisationsnummer ${brfA.organisationNumber}`,
      'Rakenskapsaret 2025-01-01 - 2025-12-31',
    ]);
    const p = await inbox.uploadPreview(cA.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 'a.pdf',
    });
    expect(p.verdict).toBe('READY');
    // Försök committa A:s preview på B:s kandidat.
    await expect(inbox.commit(cB.id, p.previewId!)).rejects.toThrow(
      /annan inkorgsrad/,
    );
    expect(
      await prisma.document.count({
        where: { brfId: { in: [brfA.id, brfB.id] } },
      }),
    ).toBe(0);
  });

  it('N. Icke-PDF avvisas', async () => {
    const brf = await makeBrf('N');
    const c = await makeCandidate(brf.id);
    await expect(
      inbox.uploadPreview(c.id, {
        buffer: Buffer.from('<html>inte pdf</html>'),
        mimetype: 'application/pdf',
        originalname: 'x.pdf',
      }),
    ).rejects.toThrow(/giltig PDF|PDF/);
  });

  it('O. Pseudo-/privat URL är inte klickbar', async () => {
    const brf = await makeBrf('O');
    const c1 = await makeCandidate(brf.id, {
      url: 'scb://je/hamtaforetag?OrgNr=1',
      sourceDomain: 'scb',
    });
    const c2 = await makeCandidate(brf.id, {
      url: 'javascript:alert(1)',
      sourceDomain: 'x',
    });
    const t1 = await taskFor(c1.id);
    const o1 = t1.observations.find((o) => o.candidateId === c1.id)!;
    const o2 = t1.observations.find((o) => o.candidateId === c2.id)!;
    expect(o1.browsableUrl).toBeNull();
    expect(o2.browsableUrl).toBeNull();
  });

  it('R. 2022-fynd visas efter aktiva år i sorteringen', async () => {
    const brf = await makeBrf('R');
    const old = await makeCandidate(brf.id, {
      suggestedFiscalYear: 2022,
      url: `https://${RUN}.invalid/r2022.pdf`,
    });
    await makeCandidate(brf.id, {
      suggestedFiscalYear: 2023,
      url: `https://${RUN}.invalid/r2023.pdf`,
    });
    const res = await inbox.list({
      search: brf.organisationNumber!,
      onlyNotImported: true,
      pageSize: 50,
    });
    const mine = res.items.filter((t) => t.brf.id === brf.id);
    expect(mine.map((t) => t.fiscalYear)).toEqual([2023, 2022]);
    expect(mine[1].isActiveYear).toBe(false);
    expect(old.suggestedFiscalYear).toBe(2022);
  });
});

/**
 * §29 S - städningsregression: den här sviten lämnar inte en enda extra
 * Source-rad efter sig. Mäts på riktigt mot dev-databasen.
 */
describe('BRF-113 §29 S: fixturstädning lämnar inga Source-rader', () => {
  it('Source-antalet är oförändrat före/efter en import+städning', async () => {
    const prisma = new PrismaService();
    await prisma.$connect();
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, StorageModule, DocumentsModule, SafeFetchModule],
      providers: [DocumentInboxService],
    }).compile();
    const inbox = moduleRef.get(DocumentInboxService);
    const before = await prisma.source.count();

    const brf = await prisma.brf.create({
      data: {
        name: `Brf Stadtest ${RUN}`,
        organisationNumber: luhnOrgNumber(
          `76999${String(Date.now()).slice(-4)}`,
        ),
      },
    });
    const c = await prisma.documentCandidate.create({
      data: {
        brfId: brf.id,
        url: `https://${RUN}.invalid/s.pdf`,
        sourceDomain: `${RUN}.invalid`,
        discoveryMethod: 'BRF_WEBSITE',
        suggestedDocumentType: 'ANNUAL_REPORT',
        suggestedFiscalYear: 2025,
        identityConfidence: 'HIGH',
      },
    });
    const pdf = await pdfWithText([
      `Arsredovisning ${brf.name}`,
      `Organisationsnummer ${brf.organisationNumber}`,
      'Rakenskapsaret 2025-01-01 - 2025-12-31',
    ]);
    const p = await inbox.uploadPreview(c.id, {
      buffer: pdf,
      mimetype: 'application/pdf',
      originalname: 's.pdf',
    });
    const r = await inbox.commit(c.id, p.previewId!);
    expect(await prisma.source.count()).toBe(before + 1); // importen skapade exakt en Source

    const owned = await collectSourceIdsOwnedByBrfs(prisma, [brf.id]);
    await prisma.document.deleteMany({ where: { id: r.documentId } });
    await prisma.brf.deleteMany({ where: { id: brf.id } });
    await deleteSourcesByIds(prisma, owned);

    expect(await prisma.source.count()).toBe(before);
    await prisma.$disconnect();
  });
});
