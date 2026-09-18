import 'dotenv/config';
import * as crypto from 'node:crypto';
import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsModule } from '../documents/documents.module';
import { DocumentsService } from '../documents/documents.service';
import { PrismaModule } from '../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';
import {
  SafeFetchError,
  SafeHttpClient,
  type SafeFetchFailureReason,
} from '../document-discovery/safe-fetch/safe-http-client';
import { DocumentInboxService } from './document-inbox.service';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-113A - persistent preview-audit, kandidatlås, kontrollerad server-
 * hämtning (ALLOWED) och robots-gränsen. Alla tester använder EGNA
 * fixtur-BRF:er (unika Luhn-giltiga org.nr) och städar via ID-listor;
 * `DocumentImportAttempt` cascade-raderas med fixtur-BRF:en.
 */

const RUN = `brf113a-${Date.now()}-${process.pid}`;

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
    page.drawText(l, { x: 40, y, size: 12, font });
    y -= 20;
  }
  return Buffer.from(await doc.save());
}

interface FakeResponse {
  body: Buffer;
  contentType?: string;
  error?: SafeFetchFailureReason;
}

/**
 * Testdubblett för SafeHttpClient. Honorerar `allowedContentTypePrefixes`
 * och `maxBytes` som den riktiga klienten (så att content-type/storlek kan
 * testas utan nätverk) och registrerar varje anrop - så att "hämtades
 * aldrig" kan bevisas, inte bara antas.
 */
class FakeSafeHttpClient {
  readonly calls: string[] = [];
  constructor(private readonly responses: Map<string, FakeResponse>) {}
  fetch(
    url: string,
    options: { allowedContentTypePrefixes?: string[]; maxBytes?: number } = {},
  ) {
    this.calls.push(url);
    const r = this.responses.get(url);
    if (!r) {
      return Promise.reject(
        new SafeFetchError('HTTP_ERROR', `HTTP 404 för ${url}`),
      );
    }
    if (r.error) {
      return Promise.reject(
        new SafeFetchError(r.error, `simulerat ${r.error}`),
      );
    }
    const ct = r.contentType ?? 'application/pdf';
    if (
      options.allowedContentTypePrefixes &&
      !options.allowedContentTypePrefixes.some((p) => ct.startsWith(p))
    ) {
      return Promise.reject(
        new SafeFetchError('WRONG_CONTENT_TYPE', `content-type ${ct}`),
      );
    }
    if (options.maxBytes && r.body.length > options.maxBytes) {
      return Promise.reject(new SafeFetchError('TOO_LARGE', 'för stor'));
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': ct },
      body: r.body,
      redirectCount: 0,
    });
  }
}

describe('BRF-113A dokumentinkorg - audit, lås och kontrollerad hämtning', () => {
  let prisma: PrismaService;
  let documents: DocumentsService;
  let inbox: DocumentInboxService;
  let http: FakeSafeHttpClient;
  const responses = new Map<string, FakeResponse>();
  const brfIds: string[] = [];
  const documentIds: string[] = [];
  let orgSeq = 300;

  beforeAll(async () => {
    http = new FakeSafeHttpClient(responses);
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, StorageModule, DocumentsModule],
      providers: [
        DocumentInboxService,
        { provide: SafeHttpClient, useValue: http },
      ],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    documents = moduleRef.get(DocumentsService);
    inbox = moduleRef.get(DocumentInboxService);
  });

  afterAll(async () => {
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
    await deleteSourcesByIds(prisma, owned);
    inbox.onModuleDestroy();
    await prisma.$disconnect();
  });

  async function makeBrf(label: string) {
    orgSeq += 1;
    const organisationNumber = luhnOrgNumber(
      `7698${String(orgSeq).padStart(5, '0')}`,
    );
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Audittest ${label} ${RUN}`,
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
      suggestedFiscalYear: number | null;
      fetchStatus: 'UNKNOWN' | 'ALLOWED' | 'BLOCKED_BY_ROBOTS' | 'FETCH_FAILED';
      provider: string | null;
      discoveryMethod: 'BRF_WEBSITE' | 'BROKER';
    }> = {},
  ) {
    const host = `${RUN}.invalid`;
    const url =
      over.url ?? `https://${host}/docs/ar-${crypto.randomUUID()}.pdf`;
    return prisma.documentCandidate.create({
      data: {
        brfId,
        url,
        sourcePageUrl:
          over.sourcePageUrl === undefined
            ? `https://${host}/listing/helgas-vag-17/`
            : over.sourcePageUrl,
        sourceDomain: host,
        discoveryMethod: over.discoveryMethod ?? 'BROKER',
        provider: over.provider === undefined ? 'BJURFORS' : over.provider,
        suggestedDocumentType: 'ANNUAL_REPORT',
        suggestedFiscalYear:
          over.suggestedFiscalYear === undefined
            ? 2025
            : over.suggestedFiscalYear,
        identityConfidence: 'HIGH',
        fetchStatus: over.fetchStatus ?? 'BLOCKED_BY_ROBOTS',
      },
    });
  }

  function goodPdf(
    brf: { name: string; organisationNumber: string | null },
    year = 2025,
  ) {
    return pdfWithText([
      `Arsredovisning ${brf.name}`,
      `Organisationsnummer ${brf.organisationNumber}`,
      `Rakenskapsaret ${year}-01-01 - ${year}-12-31`,
      'Forvaltningsberattelse',
    ]);
  }

  const upload = (candidateId: string, buffer: Buffer, name = 'ar.pdf') =>
    inbox.uploadPreview(candidateId, {
      buffer,
      mimetype: 'application/pdf',
      originalname: name,
    });

  const attempt = (id: string) =>
    prisma.documentImportAttempt.findUniqueOrThrow({ where: { id } });

  const docCount = (brfId: string) =>
    prisma.document.count({ where: { brfId } });

  // -------------------------------------------------------------------

  it('audit READY: hela kontexten persisteras, aldrig binärdata, previewId endast som hash', async () => {
    const brf = await makeBrf('ready');
    const c = await makeCandidate(brf.id);
    const p = await upload(c.id, await goodPdf(brf), 'Årsredovisning 2025.pdf');
    expect(p.verdict).toBe('READY');
    expect(p.status).toBe('READY');
    expect(p.previewId).toBeTruthy();
    expect(p.context.provider).toBe('BJURFORS');
    expect(p.expected.organisationNumber).toBe(brf.organisationNumber);
    expect(p.detected.brfMatch).toBe(true);
    expect(p.verdicts.year).toBe('MATCH');
    expect(p.verdicts.documentType).toBe('CONFIRMED');

    const a = await attempt(p.attemptId);
    expect(a.status).toBe('READY');
    expect(a.inputMode).toBe('MANUAL_UPLOAD');
    expect(a.candidateId).toBe(c.id);
    expect(a.brfId).toBe(brf.id);
    expect(a.organisationNumber).toBe(brf.organisationNumber);
    expect(a.documentTypeExpected).toBe('ANNUAL_REPORT');
    expect(a.fiscalYearExpected).toBe(2025);
    expect(a.originalFileName).toBe('Årsredovisning 2025.pdf');
    expect(a.fileHash).toBe(p.fileHash);
    expect(a.fileSizeBytes).toBe(p.fileSizeBytes);
    expect(a.provider).toBe('BJURFORS');
    expect(a.sourcePageUrl).toBe(c.sourcePageUrl);
    expect(a.documentUrl).toBe(c.url);
    expect(a.identifiedFiscalYear).toBe(2025);
    expect(a.identifiedOrganisationNumber).toBeTruthy();
    expect(a.identityVerdict).toMatch(/HIGH/);
    expect(a.yearVerdict).toBe('MATCH');
    expect(a.documentTypeVerdict).toBe('CONFIRMED');
    expect(a.duplicateStatus).toBe('NONE');
    expect(a.previewIdHash).toBeTruthy();
    expect(a.previewIdHash).not.toBe(p.previewId);
    expect(a.previewExpiresAt).toBeTruthy();
    expect(a.completedAt).toBeTruthy();
    expect(Object.keys(a)).not.toContain('buffer');
    expect(await docCount(brf.id)).toBe(0);
    inbox.previews.release(p.previewId!);
  });

  it('audit BLOCKED: fel dokumenttyp (stadgar) -> WRONG_DOCUMENT_TYPE, ingen preview-biljett', async () => {
    const brf = await makeBrf('wrongtype');
    const c = await makeCandidate(brf.id);
    const pdf = await pdfWithText([
      `Stadgar for ${brf.name}`,
      `Organisationsnummer ${brf.organisationNumber}`,
      'Stadgar antagna 2025',
    ]);
    const p = await upload(c.id, pdf, 'stadgar.pdf');
    expect(p.verdict).toBe('BLOCKED');
    expect(p.status).toBe('BLOCKED');
    expect(p.blockCode).toBe('WRONG_DOCUMENT_TYPE');
    expect(p.previewId).toBeNull();
    const a = await attempt(p.attemptId);
    expect(a.status).toBe('BLOCKED');
    expect(a.blockCode).toBe('WRONG_DOCUMENT_TYPE');
    expect(a.documentTypeVerdict).toBe('WRONG_TYPE');
    expect(a.previewIdHash).toBeNull();
    expect(await docCount(brf.id)).toBe(0);
  });

  it('audit CONFLICT: PDF från ANNAN BRF -> IMPORT STOPPAD, WRONG_BRF, identifierat org.nr loggas', async () => {
    const brf = await makeBrf('conflict');
    const other = await makeBrf('conflict-other');
    const c = await makeCandidate(brf.id);
    const p = await upload(c.id, await goodPdf(other));
    expect(p.status).toBe('CONFLICT');
    expect(p.verdict).toBe('BLOCKED');
    expect(p.blockCode).toBe('WRONG_BRF');
    expect(p.blockers.join(' ')).toMatch(/annan bostadsrättsförening/);
    expect(p.detected.brfMatch).toBe(false);
    expect(p.detected.conflictingOrganisationNumbers.length).toBeGreaterThan(0);
    expect(p.previewId).toBeNull();
    const a = await attempt(p.attemptId);
    expect(a.status).toBe('CONFLICT');
    expect(a.identityVerdict).toBe('CONFLICT');
    expect(a.identifiedBrfMatch).toBe(false);
    expect(a.identifiedOrganisationNumber).toBeTruthy();
    expect(await docCount(brf.id)).toBe(0);
    expect(await docCount(other.id)).toBe(0);
  });

  it('fel räkenskapsår: 2024-PDF mot 2025-fynd -> BLOCKED WRONG_FISCAL_YEAR, hänvisar till 2024-fyndet om det finns', async () => {
    const brf = await makeBrf('year');
    const c2025 = await makeCandidate(brf.id, { suggestedFiscalYear: 2025 });
    await makeCandidate(brf.id, { suggestedFiscalYear: 2024 });
    const p = await upload(c2025.id, await goodPdf(brf, 2024));
    expect(p.verdict).toBe('BLOCKED');
    expect(p.blockCode).toBe('WRONG_FISCAL_YEAR');
    expect(p.verdicts.year).toBe('MISMATCH');
    expect(p.blockers.join(' ')).toMatch(
      /identifierades som årsredovisning 2024, medan dokumentfyndet avser 2025/,
    );
    expect(p.blockers.join(' ')).toMatch(/dokumentfyndet för 2024/);
    expect(p.willImportAs).toBeNull();
    const a = await attempt(p.attemptId);
    expect(a.status).toBe('BLOCKED');
    expect(a.yearVerdict).toBe('MISMATCH');
    expect(a.identifiedFiscalYear).toBe(2024);
    expect(a.fiscalYearExpected).toBe(2025);
    expect(await docCount(brf.id)).toBe(0);
  });

  it('CANCELLED: READY -> Avbryt -> audit CANCELLED, buffert borta, kandidat orörd, 0 Document', async () => {
    const brf = await makeBrf('cancel');
    const c = await makeCandidate(brf.id);
    const p = await upload(c.id, await goodPdf(brf));
    expect(p.previewId).toBeTruthy();
    const cancelled = await inbox.cancel(c.id, { previewId: p.previewId! });
    expect(cancelled.status).toBe('CANCELLED');
    expect(inbox.previews.getValid(p.previewId!)).toBeNull();
    await expect(inbox.commit(c.id, p.previewId!)).rejects.toMatchObject({
      response: { code: 'PREVIEW_CANCELLED' },
    });
    const cand = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(cand.status).toBe('PENDING');
    expect(cand.importedDocumentId).toBeNull();
    expect(await docCount(brf.id)).toBe(0);
  });

  it('avbryt av en BLOCKERAD preview (utan biljett) via attemptId -> CANCELLED', async () => {
    const brf = await makeBrf('cancel-blocked');
    const other = await makeBrf('cancel-blocked-other');
    const c = await makeCandidate(brf.id);
    const p = await upload(c.id, await goodPdf(other));
    expect(p.previewId).toBeNull();
    const r = await inbox.cancel(c.id, { attemptId: p.attemptId });
    expect(r.status).toBe('CANCELLED');
  });

  it('backend-omstart / saknad preview: commit ger PREVIEW_EXPIRED, audit EXPIRED, 0 Document', async () => {
    const brf = await makeBrf('restart');
    const c = await makeCandidate(brf.id);
    const p = await upload(c.id, await goodPdf(brf));
    // "Omstart": en ny tjänstinstans har tom PreviewStore men samma databas.
    const fresh = new DocumentInboxService(prisma, documents, http);
    await expect(fresh.commit(c.id, p.previewId!)).rejects.toMatchObject({
      response: {
        code: 'PREVIEW_EXPIRED',
        message: expect.stringMatching(/gått ut. Ladda upp PDF-filen igen/),
      },
    });
    const a = await attempt(p.attemptId);
    expect(a.status).toBe('EXPIRED');
    expect(a.commitResult).toBe('EXPIRED');
    expect(a.commitAttemptedAt).toBeTruthy();
    expect(await docCount(brf.id)).toBe(0);
    inbox.previews.release(p.previewId!);
  });

  it('TTL-svep: READY-audit vars previewExpiresAt passerat markeras EXPIRED (över processgränser)', async () => {
    const brf = await makeBrf('sweep');
    const c = await makeCandidate(brf.id);
    const p = await upload(c.id, await goodPdf(brf));
    await prisma.documentImportAttempt.update({
      where: { id: p.attemptId },
      data: { previewExpiresAt: new Date(Date.now() - 60_000) },
    });
    const n = await inbox.sweepExpiredAttempts();
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await attempt(p.attemptId)).status).toBe('EXPIRED');
    inbox.previews.release(p.previewId!);
  });

  it('kandidat-/BRF-lås: commit mot en ANNAN inkorgsrad avvisas, audit ERROR, 0 Document', async () => {
    const brf = await makeBrf('lock');
    const c1 = await makeCandidate(brf.id);
    const c2 = await makeCandidate(brf.id, { suggestedFiscalYear: 2024 });
    const p = await upload(c1.id, await goodPdf(brf));
    await expect(inbox.commit(c2.id, p.previewId!)).rejects.toMatchObject({
      response: { code: 'PREVIEW_CANDIDATE_MISMATCH' },
    });
    expect((await attempt(p.attemptId)).status).toBe('ERROR');
    expect(await docCount(brf.id)).toBe(0);
  });

  it('år-/typlås + provenance från EXAKT kandidaten: commit skriver previewens år/typ och rätt Source', async () => {
    const brf = await makeBrf('commit');
    const cA = await makeCandidate(brf.id, {
      url: `https://${RUN}.invalid/docs/a-${crypto.randomUUID()}.pdf`,
    });
    const cB = await makeCandidate(brf.id, {
      url: `https://${RUN}.invalid/docs/b-${crypto.randomUUID()}.pdf`,
      sourcePageUrl: `https://${RUN}.invalid/listing/helgas-vag-13/`,
    });
    const p = await upload(
      cB.id,
      await goodPdf(brf),
      'Årsredovisning 2025.pdf',
    );
    expect(p.previewId).toBeTruthy();
    const r = await inbox.commit(cB.id, p.previewId!);
    documentIds.push(r.documentId);
    expect(r.fiscalYear).toBe(2025);
    expect(r.alreadyExisted).toBe(false);

    const doc = await prisma.document.findUniqueOrThrow({
      where: { id: r.documentId },
      include: { source: true },
    });
    expect(doc.brfId).toBe(brf.id);
    expect(doc.documentType).toBe('ANNUAL_REPORT');
    expect(doc.fiscalYear).toBe(2025);
    expect(doc.status).toBe('UPLOADED');
    expect(doc.originalFileName).toBe('Årsredovisning 2025.pdf');
    // §12: proveniens från cB - aldrig cA fast den har samma BRF/år.
    expect(doc.source?.url).toBe(cB.url);
    expect(doc.source?.url).not.toBe(cA.url);
    expect(doc.source?.discoveryPageUrl).toBe(cB.sourcePageUrl);
    expect(doc.source?.description).toContain(cB.id);
    expect(doc.source?.description).toContain('Bjurfors');
    expect(doc.source?.description).toContain('BROKER');

    const a = await attempt(p.attemptId);
    expect(a.status).toBe('COMMITTED');
    expect(a.documentId).toBe(r.documentId);
    expect(a.commitResult).toBe('COMMITTED');
    const candB = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: cB.id },
    });
    expect(candB.status).toBe('IMPORTED');
    expect(candB.importedDocumentId).toBe(r.documentId);
    const candA = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: cA.id },
    });
    expect(candA.status).toBe('PENDING');
    expect(
      await prisma.documentText.count({ where: { documentId: r.documentId } }),
    ).toBe(0);
  });

  it('dubblett-hash: identisk fil finns redan -> BLOCKED ALREADY_EXISTS, audit pekar på befintligt Document', async () => {
    const brf = await makeBrf('dup');
    const c = await makeCandidate(brf.id);
    const pdf = await goodPdf(brf);
    const created = await documents.createDocumentFromBuffer({
      brfId: brf.id,
      buffer: pdf,
      originalFileName: 'ar.pdf',
      mimeType: 'application/pdf',
      documentType: 'ANNUAL_REPORT',
      title: 'Årsredovisning 2025',
      fiscalYear: 2025,
      source: { type: 'MANUAL_ENTRY', description: `fixtur ${RUN}` },
      deferTextExtraction: true,
    });
    documentIds.push(created.document.id);
    const p = await upload(c.id, pdf);
    expect(p.verdict).toBe('BLOCKED');
    expect(p.blockCode).toBe('ALREADY_EXISTS');
    expect(p.duplicate.sameBrf?.documentId).toBe(created.document.id);
    const a = await attempt(p.attemptId);
    expect(a.duplicateStatus).toBe('SAME_BRF');
    expect(a.duplicateDocumentId).toBe(created.document.id);
    expect(await docCount(brf.id)).toBe(1);
  });

  // ------------------------------------------------------------------
  // §9/§10: kontrollerad server-hämtning
  // ------------------------------------------------------------------

  it('ALLOWED: servern hämtar EXAKT kandidatens URL, preview READY, ingen import utan commit; Avbryt -> 0 Document', async () => {
    const brf = await makeBrf('fetch-ok');
    const c = await makeCandidate(brf.id, { fetchStatus: 'ALLOWED' });
    responses.set(c.url, { body: await goodPdf(brf) });
    const before = http.calls.length;
    const p = await inbox.fetchPreview(c.id);
    expect(p.verdict).toBe('READY');
    expect(p.inputMode).toBe('SERVER_FETCH');
    expect(p.previewId).toBeTruthy();
    expect(http.calls.slice(before)).toContain(c.url);
    expect(await docCount(brf.id)).toBe(0);
    const a = await attempt(p.attemptId);
    expect(a.inputMode).toBe('SERVER_FETCH');
    expect(a.status).toBe('READY');
    expect(a.fileHash).toBe(p.fileHash);
    expect(a.originalFileName).toMatch(/\.pdf$/);
    await inbox.cancel(c.id, { previewId: p.previewId! });
    expect((await attempt(p.attemptId)).status).toBe('CANCELLED');
    expect(await docCount(brf.id)).toBe(0);
  });

  it('BLOCKED_BY_ROBOTS (och UNKNOWN) hämtas ALDRIG av servern - inget anrop, FETCH_NOT_ALLOWED', async () => {
    const brf = await makeBrf('fetch-blocked');
    const blocked = await makeCandidate(brf.id, {
      fetchStatus: 'BLOCKED_BY_ROBOTS',
    });
    const unknown = await makeCandidate(brf.id, { fetchStatus: 'UNKNOWN' });
    for (const c of [blocked, unknown]) {
      const before = http.calls.length;
      await expect(inbox.fetchPreview(c.id)).rejects.toMatchObject({
        response: { code: 'FETCH_NOT_ALLOWED' },
      });
      expect(http.calls.length).toBe(before);
    }
    const attempts = await prisma.documentImportAttempt.findMany({
      where: { candidateId: { in: [blocked.id, unknown.id] } },
    });
    expect(attempts).toHaveLength(2);
    for (const a of attempts) {
      expect(a.status).toBe('BLOCKED');
      expect(a.blockCode).toBe('FETCH_NOT_ALLOWED');
    }
  });

  it('robots ändrad sedan discovery: omkontroll stoppar hämtningen och omklassar kandidaten', async () => {
    const host = `robots-${RUN}.invalid`;
    const brf = await makeBrf('fetch-robots');
    const c = await makeCandidate(brf.id, {
      url: `https://${host}/docs/ar.pdf`,
      fetchStatus: 'ALLOWED',
    });
    responses.set(`https://${host}/robots.txt`, {
      body: Buffer.from('User-agent: *\nDisallow: /docs/\n'),
      contentType: 'text/plain',
    });
    responses.set(c.url, { body: await goodPdf(brf) });
    const before = http.calls.length;
    const p = await inbox.fetchPreview(c.id);
    expect(p.verdict).toBe('BLOCKED');
    expect(p.blockCode).toBe('ROBOTS_DISALLOWED');
    expect(http.calls.slice(before)).not.toContain(c.url);
    const cand = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: c.id },
    });
    expect(cand.fetchStatus).toBe('BLOCKED_BY_ROBOTS');
    expect((await attempt(p.attemptId)).blockCode).toBe('ROBOTS_DISALLOWED');
  });

  it('SSRF: loopback-/privat adress stoppas av den RIKTIGA SafeHttpClient utan nätverk', async () => {
    const brf = await makeBrf('ssrf');
    const c = await makeCandidate(brf.id, {
      url: 'http://127.0.0.1:9/ar.pdf',
      fetchStatus: 'ALLOWED',
    });
    const real = new DocumentInboxService(
      prisma,
      documents,
      new SafeHttpClient(),
    );
    const p = await real.fetchPreview(c.id);
    expect(p.verdict).toBe('BLOCKED');
    expect(p.blockCode).toBe('FETCH_FAILED');
    expect(p.blockers.join(' ')).toMatch(/FORBIDDEN_URL/);
    expect((await attempt(p.attemptId)).status).toBe('ERROR');
    expect(await docCount(brf.id)).toBe(0);
    real.onModuleDestroy();
  });

  it('content-type, PDF-magic, storlek och timeout: alla ger BLOCKED/ERROR utan Document', async () => {
    const brf = await makeBrf('fetch-guards');
    const cases: {
      name: string;
      resp: FakeResponse;
      code: string;
      status: string;
    }[] = [
      {
        name: 'html',
        resp: { body: Buffer.from('<html>'), contentType: 'text/html' },
        code: 'FETCH_FAILED',
        status: 'ERROR',
      },
      {
        name: 'magic',
        resp: {
          body: Buffer.from('inte en pdf'),
          contentType: 'application/pdf',
        },
        code: 'INVALID_FILE',
        status: 'ERROR',
      },
      {
        name: 'size',
        resp: {
          body: Buffer.alloc(51 * 1024 * 1024, 0x25),
          contentType: 'application/pdf',
        },
        code: 'FETCH_FAILED',
        status: 'ERROR',
      },
      {
        name: 'timeout',
        resp: { body: Buffer.alloc(0), error: 'TIMEOUT' },
        code: 'FETCH_FAILED',
        status: 'ERROR',
      },
    ];
    for (const k of cases) {
      const c = await makeCandidate(brf.id, {
        url: `https://${RUN}.invalid/guards/${k.name}.pdf`,
        fetchStatus: 'ALLOWED',
      });
      responses.set(c.url, k.resp);
      const p = await inbox.fetchPreview(c.id);
      expect(p.verdict).toBe('BLOCKED');
      expect(p.blockCode).toBe(k.code);
      expect(p.previewId).toBeNull();
      expect((await attempt(p.attemptId)).status).toBe(k.status);
    }
    expect(await docCount(brf.id)).toBe(0);
  });

  it('Kerstins-mönstret utan specialkod: BROKER/BJURFORS/2025/BLOCKED_BY_ROBOTS -> NEEDS_MANUAL_UPLOAD, ingen server-hämtning, manuell READY-preview + Avbryt', async () => {
    const brf = await makeBrf('kerstins-monster');
    const c = await makeCandidate(brf.id, {
      fetchStatus: 'BLOCKED_BY_ROBOTS',
      provider: 'BJURFORS',
      discoveryMethod: 'BROKER',
      suggestedFiscalYear: 2025,
    });
    const task = await inbox.getTaskForCandidate(c.id);
    expect(task.state).toBe('NEEDS_MANUAL_UPLOAD');
    const obs = task.observations.find((o) => o.candidateId === c.id)!;
    expect(obs.serverFetchAllowed).toBe(false);
    expect(obs.provider).toBe('BJURFORS');
    expect(obs.suggestedFiscalYear).toBe(2025);

    const before = http.calls.length;
    await expect(inbox.fetchPreview(c.id)).rejects.toMatchObject({
      response: { code: 'FETCH_NOT_ALLOWED' },
    });
    expect(http.calls.length).toBe(before);

    const p = await upload(c.id, await goodPdf(brf), 'arsredovisning_2025.pdf');
    expect(p.verdict).toBe('READY');
    expect(p.context.provider).toBe('BJURFORS');
    expect(p.context.fetchStatus).toBe('BLOCKED_BY_ROBOTS');
    await inbox.cancel(c.id, { previewId: p.previewId! });
    expect((await attempt(p.attemptId)).status).toBe('CANCELLED');
    expect(await docCount(brf.id)).toBe(0);
    expect(
      (
        await prisma.documentCandidate.findUniqueOrThrow({
          where: { id: c.id },
        })
      ).status,
    ).toBe('PENDING');
  });

  // ------------------------------------------------------------------
  // BRF-113B: kanonisk vy - deep-links, PDF-förhandsvisning, robots-status
  // ------------------------------------------------------------------

  it('BRF-113B deep-link: brfId filtrerar till BRF:ens uppgifter; candidateId visar uppgiften även när den är IMPORTED', async () => {
    const brf = await makeBrf('deeplink');
    const other = await makeBrf('deeplink-other');
    const c = await makeCandidate(brf.id, { suggestedFiscalYear: 2025 });
    await makeCandidate(other.id, { suggestedFiscalYear: 2025 });
    const imported = await makeCandidate(brf.id, { suggestedFiscalYear: 2024 });
    await prisma.documentCandidate.update({
      where: { id: imported.id },
      data: { status: 'IMPORTED' },
    });

    const byBrf = await inbox.list({ brfId: brf.id, pageSize: 200 });
    expect(byBrf.items.every((t) => t.brf.id === brf.id)).toBe(true);
    expect(
      byBrf.items.some((t) =>
        t.observations.some((o) => o.candidateId === c.id),
      ),
    ).toBe(true);
    // Standardvyn döljer importerade...
    expect(byBrf.items.some((t) => t.fiscalYear === 2024)).toBe(false);
    // ...men en deep-link till den importerade kandidaten visar den ändå.
    const byCandidate = await inbox.list({ candidateId: imported.id });
    expect(byCandidate.items).toHaveLength(1);
    expect(byCandidate.items[0].state).toBe('IMPORTED');
    expect(byCandidate.items[0].brf.id).toBe(brf.id);
    await expect(inbox.list({ candidateId: 'finns-inte' })).rejects.toThrow(
      /hittades inte/,
    );
  });

  it('BRF-113B §13: preview-filen kan läsas ur bufferten medan previewen är giltig - inte efter Avbryt, aldrig för annan kandidat', async () => {
    const brf = await makeBrf('previewfile');
    const c = await makeCandidate(brf.id);
    const c2 = await makeCandidate(brf.id, { suggestedFiscalYear: 2024 });
    const pdf = await goodPdf(brf);
    const p = await upload(c.id, pdf, 'Årsredovisning 2025.pdf');
    const f = inbox.getPreviewFile(c.id, p.previewId!);
    expect(f.buffer.equals(pdf)).toBe(true);
    expect(f.mimeType).toBe('application/pdf');
    expect(f.fileName).toBe('Årsredovisning 2025.pdf');
    expect(() => inbox.getPreviewFile(c2.id, p.previewId!)).toThrow(
      /finns inte längre/,
    );
    await inbox.cancel(c.id, { previewId: p.previewId! });
    expect(() => inbox.getPreviewFile(c.id, p.previewId!)).toThrow(
      /finns inte längre/,
    );
    expect(await docCount(brf.id)).toBe(0);
  });

  it('BRF-113B §15: checkFetchStatus läser ENBART robots.txt och persisterar ALLOWED/BLOCKED_BY_ROBOTS - PDF:en hämtas aldrig', async () => {
    const host = `status-${RUN}.invalid`;
    const brf = await makeBrf('checkfetch');
    const cOpen = await makeCandidate(brf.id, {
      url: `https://${host}/open/ar.pdf`,
      fetchStatus: 'UNKNOWN',
    });
    const cClosed = await makeCandidate(brf.id, {
      url: `https://${host}/docs/ar.pdf`,
      fetchStatus: 'UNKNOWN',
      suggestedFiscalYear: 2024,
    });
    responses.set(`https://${host}/robots.txt`, {
      body: Buffer.from('User-agent: *\nDisallow: /docs/\n'),
      contentType: 'text/plain',
    });
    const before = http.calls.length;
    const r1 = await inbox.checkFetchStatus(cOpen.id);
    const r2 = await inbox.checkFetchStatus(cClosed.id);
    expect(r1.fetchStatus).toBe('ALLOWED');
    expect(r1.serverFetchAllowed).toBe(true);
    expect(r2.fetchStatus).toBe('BLOCKED_BY_ROBOTS');
    expect(r2.serverFetchAllowed).toBe(false);
    const calls = http.calls.slice(before);
    expect(calls.every((u) => u.endsWith('/robots.txt'))).toBe(true);
    const rows = await prisma.documentCandidate.findMany({
      where: { id: { in: [cOpen.id, cClosed.id] } },
    });
    expect(rows.find((r) => r.id === cOpen.id)?.fetchStatus).toBe('ALLOWED');
    expect(rows.find((r) => r.id === cClosed.id)?.fetchStatus).toBe(
      'BLOCKED_BY_ROBOTS',
    );
    expect(rows.every((r) => r.fetchStatusCheckedAt)).toBe(true);
    expect(
      await prisma.documentImportAttempt.count({
        where: { candidateId: { in: [cOpen.id, cClosed.id] } },
      }),
    ).toBe(0);
  });

  it('bekräftelse: ConflictException/BadRequestException bär strukturerade koder', () => {
    expect(new ConflictException({ code: 'X' }).getResponse()).toMatchObject({
      code: 'X',
    });
    expect(new BadRequestException({ code: 'Y' }).getResponse()).toMatchObject({
      code: 'Y',
    });
  });
});
