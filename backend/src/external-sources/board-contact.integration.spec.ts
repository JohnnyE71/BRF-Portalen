import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';

function generateValidOrgNumber(seed: number): string {
  const base = String(Math.abs(seed) % 1000000000).padStart(9, '0');
  let total = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  const checkDigit = (10 - (total % 10)) % 10;
  const digits = `${base}${checkDigit}`;
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

class FakeSafeHttpClient {
  constructor(private readonly responsesByUrl: Map<string, string>) {}

  fetch(url: string) {
    const html = this.responsesByUrl.get(url);
    if (html === undefined) {
      throw new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`);
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(html, 'utf-8'),
    });
  }
}

describe('BoardContactService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(name: string) {
    const brf = await prisma.brf.create({
      data: {
        name,
        organisationNumber: generateValidOrgNumber(
          Date.now() + Math.random() * 1000,
        ),
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createVerifiedCandidate(
    brfId: string,
    url: string,
    status: 'APPROVED' | 'CRAWLED' = 'CRAWLED',
  ) {
    return prisma.externalSourceCandidate.create({
      data: {
        brfId,
        url,
        domain: new URL(url).hostname,
        kind: 'BRF_WEBSITE',
        discoveryMethod: 'MANUAL',
        status,
        identityConfidence: 'HIGH',
      },
    });
  }

  function buildService(responsesByUrl: Map<string, string> = new Map()) {
    const safeHttp = new FakeSafeHttpClient(
      responsesByUrl,
    ) as unknown as SafeHttpClient;
    return new BoardContactService(prisma, safeHttp);
  }

  it('manuellt tillagd styrelseperson märks VERIFIED med källa "Manuellt registrerad"', async () => {
    const brf = await createTestBrf('Brf Manuell Styrelse');
    const service = buildService();

    const member = await service.addManualBoardMember(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
    });

    expect(member.dataQuality).toBe('VERIFIED');
    expect(member.verificationStatus).toBe('VERIFIED');
    const sourceRef = await prisma.sourceReference.findUniqueOrThrow({
      where: { id: member.sourceReferenceId },
      include: { source: true },
    });
    expect(sourceRef.source.type).toBe('MANUAL_ENTRY');
    expect(sourceRef.source.description).toContain('Manuellt registrerad');
  });

  it('manuellt tillagd kontaktuppgift märks VERIFIED', async () => {
    const brf = await createTestBrf('Brf Manuell Kontakt');
    const service = buildService();

    const contact = await service.addManualContact(brf.id, {
      email: 'info@brf-manuell.se',
    });
    expect(contact.dataQuality).toBe('VERIFIED');
    expect(contact.verificationStatus).toBe('VERIFIED');
  });

  it('automatisk sökning hittar styrelseperson i en REDAN verifierad källa (inte en PENDING)', async () => {
    const brf = await createTestBrf('Brf Autosokning');
    const url = 'http://board-test.invalid/styrelsen';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');
    // En PENDING kandidat ska INTE sökas i.
    await prisma.externalSourceCandidate.create({
      data: {
        brfId: brf.id,
        url: 'http://board-test.invalid/ej-godkand',
        domain: 'board-test.invalid',
        kind: 'BROKER_SITE',
        discoveryMethod: 'MANUAL',
        status: 'PENDING',
        identityConfidence: 'LOW',
      },
    });

    const service = buildService(
      new Map([
        [url, '<html><body><p>Ordförande: Anna Andersson</p></body></html>'],
      ]),
    );

    const run = await service.runSearch(brf.id);
    expect(run.status).toBe('COMPLETED');
    expect(run.boardMembersFound).toBe(1);

    const { boardMembers } = await service.listForBrf(brf.id);
    expect(boardMembers).toHaveLength(1);
    expect(boardMembers[0]).toMatchObject({
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      dataQuality: 'INFERRED',
    });
  });

  it('KONFLIKTEXEMPEL: en ny styrelseperson på samma roll skapar en NY rad - den äldre raderas/skrivs INTE över', async () => {
    const brf = await createTestBrf('Brf Konflikt Styrelse');
    const reportUrl = 'http://board-test.invalid/arsredovisning-sida';
    const websiteUrl = 'http://board-test.invalid/styrelsen-2026';
    await createVerifiedCandidate(brf.id, reportUrl, 'CRAWLED');
    await createVerifiedCandidate(brf.id, websiteUrl, 'CRAWLED');

    const service = buildService(
      new Map([
        [
          reportUrl,
          '<html><body><p>Ordförande: Anna Andersson</p></body></html>',
        ],
        [
          websiteUrl,
          '<html><body><p>Ordförande: Erik Eriksson</p></body></html>',
        ],
      ]),
    );

    await service.runSearch(brf.id);

    const { boardMembers } = await service.listForBrf(brf.id);
    const ordforandeRows = boardMembers.filter((m) => m.role === 'ORDFORANDE');
    expect(ordforandeRows).toHaveLength(2);
    expect(ordforandeRows.map((m) => m.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
    ]);
  });

  it('en återkommande observation av SAMMA namn+roll uppdaterar lastObservedAt istället för att duplicera', async () => {
    const brf = await createTestBrf('Brf Aterobservation');
    const url = 'http://board-test.invalid/styrelsen';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');
    const responses = new Map([
      [url, '<html><body><p>Ordförande: Anna Andersson</p></body></html>'],
    ]);
    const service = buildService(responses);

    await service.runSearch(brf.id);
    const firstRun = await service.listForBrf(brf.id);
    expect(firstRun.boardMembers).toHaveLength(1);
    const firstObservedAt = firstRun.boardMembers[0].firstObservedAt;

    await new Promise((r) => setTimeout(r, 5));
    await service.runSearch(brf.id);
    const secondRun = await service.listForBrf(brf.id);

    expect(secondRun.boardMembers).toHaveLength(1); // ingen dubblett
    expect(secondRun.boardMembers[0].firstObservedAt).toEqual(firstObservedAt); // bevarad
    expect(secondRun.boardMembers[0].lastObservedAt.getTime()).toBeGreaterThan(
      firstRun.boardMembers[0].lastObservedAt.getTime(),
    );
  });

  it('verifiera/avvisa/markera-inaktuell ändrar status men raderar aldrig raden', async () => {
    const brf = await createTestBrf('Brf Granskningsstatus');
    const service = buildService();
    const member = await service.addManualBoardMember(brf.id, {
      name: 'Test Testsson',
      role: 'LEDAMOT',
    });

    const rejected = await service.setBoardMemberVerificationStatus(
      member.id,
      'REJECTED',
    );
    expect(rejected.verificationStatus).toBe('REJECTED');

    const outdated = await service.setBoardMemberVerificationStatus(
      member.id,
      'OUTDATED',
    );
    expect(outdated.verificationStatus).toBe('OUTDATED');

    const stillExists = await prisma.boardMember.findUnique({
      where: { id: member.id },
    });
    expect(stillExists).not.toBeNull();
  });

  it('en årsredovisnings-PDF hittad under sökningen registreras som DocumentCandidate (befintligt dokumentflöde)', async () => {
    const brf = await createTestBrf('Brf Arsredovisning');
    const url = 'http://board-test.invalid/om-foreningen';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');

    const html = `<html><body>
      <p>Kontakt: styrelsen@brf-arsredovisning.se</p>
      <a href="http://board-test.invalid/dokument/arsredovisning-2025.pdf">Årsredovisning 2025</a>
    </body></html>`;
    const service = buildService(new Map([[url, html]]));

    await service.runSearch(brf.id);

    const documentCandidates = await prisma.documentCandidate.findMany({
      where: { brfId: brf.id },
    });
    expect(documentCandidates).toHaveLength(1);
    expect(documentCandidates[0].url).toBe(
      'http://board-test.invalid/dokument/arsredovisning-2025.pdf',
    );
    expect(documentCandidates[0].suggestedDocumentType).toBe('ANNUAL_REPORT');
    // Ren dokumentupptäckt - ingen automatisk import (status kvar PENDING).
    expect(documentCandidates[0].status).toBe('PENDING');
  });

  it('ett fel för en källa stoppar inte sökningen i BRF:ens övriga källor', async () => {
    const brf = await createTestBrf('Brf Sokfel');
    const goodUrl = 'http://board-test.invalid/fungerar';
    const badUrl = 'http://board-test.invalid/finns-inte';
    await createVerifiedCandidate(brf.id, goodUrl, 'CRAWLED');
    await createVerifiedCandidate(brf.id, badUrl, 'CRAWLED');

    const service = buildService(
      new Map([[goodUrl, '<html><body><p>Kassör: Bo Boson</p></body></html>']]),
    );

    const run = await service.runSearch(brf.id);
    expect(run.status).toBe('COMPLETED'); // hela körningen misslyckas inte
    expect(run.boardMembersFound).toBe(1);
  });

  // -------------------------------------------------------------------
  // BRF-016 §29: avvisningsmotivering/verifieringsstatus ska ALDRIG
  // skrivas över av en senare crawl.
  // -------------------------------------------------------------------

  it('en mänsklig avvisningsmotivering bevaras när samma person/roll crawlas igen', async () => {
    const brf = await createTestBrf('Brf Avvisad Motivering');
    const url = 'http://board-test.invalid/styrelsen';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');
    const service = buildService(
      new Map([
        [url, '<html><body><p>Ordförande: Anna Andersson</p></body></html>'],
      ]),
    );

    await service.runSearch(brf.id);
    const [found] = (await service.listForBrf(brf.id)).boardMembers;
    await service.setBoardMemberVerificationStatus(
      found.id,
      'REJECTED',
      undefined,
      'fel person - avser inte denna BRF',
    );

    // Samma källa crawlas igen (t.ex. via en ny "Sök styrelse & kontakt").
    await service.runSearch(brf.id);

    const after = await prisma.boardMember.findUniqueOrThrow({
      where: { id: found.id },
    });
    expect(after.verificationStatus).toBe('REJECTED');
    expect(after.rejectionReason).toBe('fel person - avser inte denna BRF');
  });

  it('en verifierad observation bevarar sin status när samma person/roll crawlas igen', async () => {
    const brf = await createTestBrf('Brf Verifierad Bevaras');
    const url = 'http://board-test.invalid/styrelsen';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');
    const service = buildService(
      new Map([[url, '<html><body><p>Kassör: Bo Boson</p></body></html>']]),
    );

    await service.runSearch(brf.id);
    const [found] = (await service.listForBrf(brf.id)).boardMembers;
    await service.setBoardMemberVerificationStatus(found.id, 'VERIFIED');

    await service.runSearch(brf.id);

    const after = await prisma.boardMember.findUniqueOrThrow({
      where: { id: found.id },
    });
    expect(after.verificationStatus).toBe('VERIFIED');
  });

  // -------------------------------------------------------------------
  // BRF-016 §7-9/§13: central granskningskö + konfliktflagga.
  // -------------------------------------------------------------------

  it('granskningskön listar fynd över flera BRF:er och flaggar en aktiv konflikt', async () => {
    const brfA = await createTestBrf('Brf Granskning A');
    const brfB = await createTestBrf('Brf Granskning B');
    const urlA = 'http://board-test.invalid/granskning-a';
    const urlB = 'http://board-test.invalid/granskning-b';
    await createVerifiedCandidate(brfA.id, urlA, 'CRAWLED');
    await createVerifiedCandidate(brfB.id, urlB, 'CRAWLED');

    const service = buildService(
      new Map([
        [urlA, '<html><body><p>Ordförande: Anna Andersson</p></body></html>'],
        [urlB, '<html><body><p>Kassör: Bo Boson</p></body></html>'],
      ]),
    );
    await service.runSearch(brfA.id);
    await service.runSearch(brfB.id);
    // En andra, konkurrerande ordförande för samma BRF - aktiv konflikt.
    await service.addManualBoardMember(brfA.id, {
      name: 'Cecilia Cesarsson',
      role: 'ORDFORANDE',
    });

    const all = await service.listAllForReview({});
    const brfIds = new Set(all.map((i) => i.brfId));
    expect(brfIds.has(brfA.id)).toBe(true);
    expect(brfIds.has(brfB.id)).toBe(true);

    const ordforandeForA = all.filter(
      (i) => i.brfId === brfA.id && i.role === 'ORDFORANDE',
    );
    expect(ordforandeForA).toHaveLength(2);
    expect(ordforandeForA.every((i) => i.hasConflict)).toBe(true);

    const conflictsOnly = await service.listAllForReview({
      conflictOnly: true,
    });
    expect(conflictsOnly.every((i) => i.hasConflict)).toBe(true);
    expect(conflictsOnly.some((i) => i.brfId === brfA.id)).toBe(true);
    expect(conflictsOnly.some((i) => i.brfId === brfB.id)).toBe(false);
  });

  it('granskningskön kan filtreras per BRF och per status', async () => {
    const brf = await createTestBrf('Brf Filtrering');
    const service = buildService();
    await service.addManualBoardMember(brf.id, {
      name: 'Filter Filtersson',
      role: 'LEDAMOT',
    });

    const forBrf = await service.listAllForReview({ brfId: brf.id });
    expect(forBrf).toHaveLength(1);

    const verifiedOnly = await service.listAllForReview({
      brfId: brf.id,
      status: 'VERIFIED',
    });
    expect(verifiedOnly).toHaveLength(1);
    const rejectedOnly = await service.listAllForReview({
      brfId: brf.id,
      status: 'REJECTED',
    });
    expect(rejectedOnly).toHaveLength(0);
  });
});
