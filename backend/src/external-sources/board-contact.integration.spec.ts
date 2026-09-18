import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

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
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      // BRF-113 (§25): Source har ingen BRF-FK och överlever cascaden - samla
      // fixturernas egna Source-id:n FÖRE raderingen och ta bort exakt dem EFTER.
      const ownedSourceIds = await collectSourceIdsOwnedByBrfs(
        prisma,
        createdBrfIds,
      );
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
      await deleteSourcesByIds(prisma, ownedSourceIds);
    }
    await deleteSourcesByIds(prisma, createdSourceIds);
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

  it('BRF-047 DEL 4: en valberedningsledamot sparas ALDRIG som BoardMember (mirrorar annual-report-pipelinens befintliga uteslutning)', async () => {
    const brf = await createTestBrf('Brf Valberedning Webb');
    const url = 'http://board-test.invalid/valberedning';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');

    // Verkligt fynd (Faxefjäll, se BRF-046) - en valberedningsledamot
    // beskriven som "Ordförande valberedningen" tillsammans med en riktig
    // styrelseledamot på samma sida.
    const service = buildService(
      new Map([
        [
          url,
          '<html><body><p>Valberedning</p><p>Catarina Backgård, Ordförande valberedningen</p><p>Ordförande: Anna Andersson</p></body></html>',
        ],
      ]),
    );

    const run = await service.runSearch(brf.id);
    expect(run.status).toBe('COMPLETED');
    // ENDAST Anna Andersson (styrelsens ordförande) ska räknas - inte
    // valberedningsledamoten.
    expect(run.boardMembersFound).toBe(1);

    const { boardMembers } = await service.listForBrf(brf.id);
    expect(boardMembers.map((m) => m.name)).toEqual(['Anna Andersson']);
    expect(boardMembers.some((m) => m.name === 'Catarina Backgård')).toBe(
      false,
    );
  });

  it('BRF-048 DEL 12: en webbcrawl-uppdatering skriver ALDRIG över en HISTORISK (documentId!==null) rad, även vid samma namn+roll', async () => {
    // Verklig, bekräftad bugg: upsertBoardMember/upsertContact saknade
    // `documentId: null` i sin matchning - en webbfynd för "Anna Andersson
    // = ORDFORANDE" kunde då träffa och SKRIVA ÖVER en HISTORISK
    // årsredovisningsrad med samma namn+roll, vilket förstörde dess
    // proveniens (sourceReferenceId pekade plötsligt på webbkällan istället
    // för årsredovisningen). 43 verkliga rader bekräftat drabbade i
    // produktionsdatabasen (se sprintrapporten BRF-048 DEL 12).
    const brf = await createTestBrf('Brf Historik Skydd');
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning historikskydd',
        fiscalYear: 2023,
        originalFileName: 'test.pdf',
        storagePath: `test/brf048-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-brf048-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    const historicalSource = await prisma.source.create({
      data: {
        type: 'DOCUMENT',
        documentId: document.id,
        capturedAt: new Date(),
        reliability: 'MEDIUM',
        description: 'BRF-048 testfixtur - historisk källa',
      },
    });
    createdSourceIds.push(historicalSource.id);
    const historicalSourceReference = await prisma.sourceReference.create({
      data: {
        sourceId: historicalSource.id,
        pageNumber: 12,
        excerpt: 'Styrelsen har bestått av Anna Andersson, ordförande.',
      },
    });
    const historicalMember = await prisma.boardMember.create({
      data: {
        brfId: brf.id,
        documentId: document.id,
        reportingYear: 2023,
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'ordförande',
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: historicalSourceReference.id,
      },
    });

    const url = 'http://board-test.invalid/styrelsen-historikskydd';
    await createVerifiedCandidate(brf.id, url, 'CRAWLED');
    const service = buildService(
      new Map([
        [url, '<html><body><p>Ordförande: Anna Andersson</p></body></html>'],
      ]),
    );
    const run = await service.runSearch(brf.id);
    expect(run.status).toBe('COMPLETED');
    expect(run.boardMembersFound).toBe(1);

    // Den HISTORISKA raden ska vara HELT OFÖRÄNDRAD - samma sourceReferenceId.
    const historicalAfter = await prisma.boardMember.findUniqueOrThrow({
      where: { id: historicalMember.id },
    });
    expect(historicalAfter.sourceReferenceId).toBe(
      historicalSourceReference.id,
    );
    expect(historicalAfter.documentId).toBe(document.id);
    expect(historicalAfter.externalSourceCandidateId).toBeNull();

    // En NY, separat AKTUELL (documentId=null) rad ska ha skapats.
    const currentRows = await prisma.boardMember.findMany({
      where: { brfId: brf.id, documentId: null },
    });
    expect(currentRows).toHaveLength(1);
    expect(currentRows[0].name).toBe('Anna Andersson');
    expect(currentRows[0].role).toBe('ORDFORANDE');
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

  // -------------------------------------------------------------------
  // BRF-051 DEL 17: granskningsflöde för aktuella styrelse-/kontaktfynd -
  // 14 permanenta regressionstester enligt sprintuppdraget.
  // -------------------------------------------------------------------
  describe('BRF-051: granskningsflöde (kö-scope, approve/reject, filter, funnel, gruppåtgärd)', () => {
    async function setRecency(
      service: BoardContactService,
      id: string,
      recencyLevel:
        'CURRENT_STRONG' | 'CURRENT_PLAUSIBLE' | 'UNKNOWN' | 'OUTDATED' | null,
      verificationStatus:
        'UNVERIFIED' | 'VERIFIED' | 'REJECTED' | 'OUTDATED' = 'UNVERIFIED',
    ) {
      return prisma.boardMember.update({
        where: { id },
        data: { recencyLevel, verificationStatus },
      });
    }
    async function setContactRecency(
      id: string,
      recencyLevel:
        'CURRENT_STRONG' | 'CURRENT_PLAUSIBLE' | 'UNKNOWN' | 'OUTDATED' | null,
      verificationStatus:
        'UNVERIFIED' | 'VERIFIED' | 'REJECTED' | 'OUTDATED' = 'UNVERIFIED',
    ) {
      return prisma.brfContact.update({
        where: { id },
        data: { recencyLevel, verificationStatus },
      });
    }

    it('1/2/3/4: standardkön (CURRENT_STRONG/PLAUSIBLE + UNVERIFIED) visar rätt rader, filtrerar bort UNKNOWN/OUTDATED', async () => {
      const brf = await createTestBrf('Brf DEL17 Recency');
      const strong = await service0().addManualBoardMember(brf.id, {
        name: 'Stark Aktuell',
        role: 'LEDAMOT',
      });
      const plausible = await service0().addManualBoardMember(brf.id, {
        name: 'Trolig Aktuell',
        role: 'LEDAMOT',
      });
      const unknown = await service0().addManualBoardMember(brf.id, {
        name: 'Okand Aktualitet',
        role: 'LEDAMOT',
      });
      const outdated = await service0().addManualBoardMember(brf.id, {
        name: 'Foraldrad Person',
        role: 'LEDAMOT',
      });
      await setRecency(service0(), strong.id, 'CURRENT_STRONG', 'UNVERIFIED');
      await setRecency(
        service0(),
        plausible.id,
        'CURRENT_PLAUSIBLE',
        'UNVERIFIED',
      );
      await setRecency(service0(), unknown.id, 'UNKNOWN', 'UNVERIFIED');
      await setRecency(service0(), outdated.id, 'OUTDATED', 'UNVERIFIED');

      const standardQueue = await service0().listAllForReview({
        brfId: brf.id,
        status: 'UNVERIFIED',
        recencyLevel: ['CURRENT_STRONG', 'CURRENT_PLAUSIBLE'],
      });
      const ids = standardQueue.map((i) => i.id);
      expect(ids).toContain(strong.id);
      expect(ids).toContain(plausible.id);
      expect(ids).not.toContain(unknown.id);
      expect(ids).not.toContain(outdated.id);
    });

    it('5: en historisk BoardMember (documentId != null) filtreras bort från standardkön men syns med includeHistorical=true', async () => {
      const brf = await createTestBrf('Brf DEL17 Historik');
      const document = await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          title: 'DEL17 testårsredovisning',
          fiscalYear: 2020,
          originalFileName: 'del17.pdf',
          storagePath: `test/brf051-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
          fileHash: `hash-brf051-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          fileSizeBytes: 1000,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
      const source = await prisma.source.create({
        data: {
          type: 'DOCUMENT',
          documentId: document.id,
          reliability: 'MEDIUM',
        },
      });
      createdSourceIds.push(source.id);
      const sourceReference = await prisma.sourceReference.create({
        data: {
          sourceId: source.id,
          pageNumber: 3,
          excerpt: 'Historisk styrelse 2020.',
        },
      });
      const historical = await prisma.boardMember.create({
        data: {
          brfId: brf.id,
          documentId: document.id,
          reportingYear: 2020,
          name: 'Historisk Person',
          role: 'LEDAMOT',
          dataQuality: 'INFERRED',
          verificationStatus: 'UNVERIFIED',
          sourceReferenceId: sourceReference.id,
        },
      });

      const withoutHistory = await service0().listAllForReview({
        brfId: brf.id,
      });
      expect(withoutHistory.map((i) => i.id)).not.toContain(historical.id);

      const withHistory = await service0().listAllForReview({
        brfId: brf.id,
        includeHistorical: true,
      });
      expect(withHistory.map((i) => i.id)).toContain(historical.id);
      expect(withHistory.find((i) => i.id === historical.id)?.documentId).toBe(
        document.id,
      );
    });

    it('6: godkännande (verify) ändrar verificationStatus men rör aldrig appliedAt', async () => {
      const brf = await createTestBrf('Brf DEL17 Approve');
      const member = await service0().addManualBoardMember(brf.id, {
        name: 'Godkann Testsson',
        role: 'LEDAMOT',
      });
      await setRecency(service0(), member.id, 'CURRENT_STRONG', 'UNVERIFIED');

      const before = await prisma.boardMember.findUniqueOrThrow({
        where: { id: member.id },
      });
      expect(before.appliedAt).toBeNull();

      await service0().setBoardMemberVerificationStatus(member.id, 'VERIFIED');

      const after = await prisma.boardMember.findUniqueOrThrow({
        where: { id: member.id },
      });
      expect(after.verificationStatus).toBe('VERIFIED');
      expect(after.appliedAt).toBeNull();
      expect(after.appliedById).toBeNull();
    });

    it('7: avvisning (reject) bevarar sourceReferenceId/proveniens oförändrad', async () => {
      const brf = await createTestBrf('Brf DEL17 Reject');
      const member = await service0().addManualBoardMember(brf.id, {
        name: 'Avvisa Testsson',
        role: 'LEDAMOT',
      });
      const before = await prisma.boardMember.findUniqueOrThrow({
        where: { id: member.id },
      });

      await service0().setBoardMemberVerificationStatus(
        member.id,
        'REJECTED',
        undefined,
        'Fel person',
      );

      const after = await prisma.boardMember.findUniqueOrThrow({
        where: { id: member.id },
      });
      expect(after.verificationStatus).toBe('REJECTED');
      expect(after.rejectionReason).toBe('Fel person');
      expect(after.sourceReferenceId).toBe(before.sourceReferenceId);
      expect(after.id).toBe(before.id);
    });

    it('8: årsredovisningsjämförelsen är en ren läsoperation - ändrar aldrig verificationStatus/appliedAt på någon rad', async () => {
      const brf = await createTestBrf('Brf DEL17 Jamforelse');
      const document = await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          title: 'DEL17 jamforelsedokument',
          fiscalYear: 2022,
          originalFileName: 'del17-jmf.pdf',
          storagePath: `test/brf051-jmf-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
          fileHash: `hash-brf051-jmf-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          fileSizeBytes: 1000,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
      const source = await prisma.source.create({
        data: {
          type: 'DOCUMENT',
          documentId: document.id,
          reliability: 'MEDIUM',
        },
      });
      createdSourceIds.push(source.id);
      const sourceReference = await prisma.sourceReference.create({
        data: {
          sourceId: source.id,
          pageNumber: 4,
          excerpt: 'Ordförande 2022: Historisk Person.',
        },
      });
      await prisma.boardMember.create({
        data: {
          brfId: brf.id,
          documentId: document.id,
          reportingYear: 2022,
          name: 'Historisk Person',
          role: 'ORDFORANDE',
          dataQuality: 'INFERRED',
          verificationStatus: 'UNVERIFIED',
          sourceReferenceId: sourceReference.id,
        },
      });
      const current = await service0().addManualBoardMember(brf.id, {
        name: 'Historisk Person',
        role: 'ORDFORANDE',
      });
      await setRecency(service0(), current.id, 'CURRENT_STRONG', 'UNVERIFIED');

      const beforeSnapshot = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
      });

      await service0().compareToAnnualReport(brf.id);

      const afterSnapshot = await prisma.boardMember.findMany({
        where: { brfId: brf.id },
      });
      expect(afterSnapshot).toEqual(beforeSnapshot);
      expect(afterSnapshot.every((m) => m.appliedAt === null)).toBe(true);
    });

    it('9/10: BRF_GENERAL räknas inte som en väg till styrelsen, BOARD_ROLE räknas', async () => {
      const brf = await createTestBrf('Brf DEL17 Kontaktklass');
      const general = await service0().addManualContact(brf.id, {
        email: 'info@example.se',
        category: 'BRF_GENERAL',
      });
      const boardRole = await service0().addManualContact(brf.id, {
        email: 'ordforande@example.se',
        category: 'BOARD_ROLE',
        role: 'ORDFORANDE',
      });
      await setContactRecency(general.id, 'CURRENT_STRONG', 'UNVERIFIED');
      await setContactRecency(boardRole.id, 'CURRENT_STRONG', 'UNVERIFIED');

      const items = await service0().listAllForReview({ brfId: brf.id });
      const generalItem = items.find((i) => i.id === general.id);
      const boardRoleItem = items.find((i) => i.id === boardRole.id);
      expect(generalItem?.contactReachCategory).not.toBe('BOARD_ROLE');
      expect(boardRoleItem?.contactReachCategory).toBe('BOARD_ROLE');

      const onlyBoardRole = await service0().listAllForReview({
        brfId: brf.id,
        contactClass: 'BOARD_ROLE',
      });
      expect(onlyBoardRole.map((i) => i.id)).toEqual([boardRole.id]);
      expect(onlyBoardRole.map((i) => i.id)).not.toContain(general.id);
    });

    it('11: recencyLevel- och contactClass-filter fungerar tillsammans', async () => {
      const brf = await createTestBrf('Brf DEL17 Filterkombo');
      const person = await service0().addManualBoardMember(brf.id, {
        name: 'Filter Person',
        role: 'LEDAMOT',
      });
      await setRecency(service0(), person.id, 'CURRENT_STRONG', 'UNVERIFIED');
      const general = await service0().addManualContact(brf.id, {
        email: 'allman@example.se',
        category: 'BRF_GENERAL',
      });
      await setContactRecency(general.id, 'OUTDATED', 'UNVERIFIED');

      const onlyPersons = await service0().listAllForReview({
        brfId: brf.id,
        recencyLevel: ['CURRENT_STRONG'],
        contactClass: 'PERSON',
      });
      expect(onlyPersons.map((i) => i.id)).toEqual([person.id]);
    });

    it('12: funnel-siffrorna matchar en direkt databasräkning för samma BRF', async () => {
      const brf = await createTestBrf('Brf DEL17 Funnel');
      const a = await service0().addManualBoardMember(brf.id, {
        name: 'Funnel A',
        role: 'LEDAMOT',
      });
      const b = await service0().addManualBoardMember(brf.id, {
        name: 'Funnel B',
        role: 'SUPPLEANT',
      });
      await setRecency(service0(), a.id, 'CURRENT_STRONG', 'VERIFIED');
      await setRecency(service0(), b.id, 'CURRENT_PLAUSIBLE', 'UNVERIFIED');

      const funnel = await service0().getReviewFunnel({ brfId: brf.id });

      const directCount = await prisma.boardMember.count({
        where: {
          brfId: brf.id,
          documentId: null,
          recencyLevel: { in: ['CURRENT_STRONG', 'CURRENT_PLAUSIBLE'] },
        },
      });
      const directApproved = await prisma.boardMember.count({
        where: {
          brfId: brf.id,
          documentId: null,
          recencyLevel: { in: ['CURRENT_STRONG', 'CURRENT_PLAUSIBLE'] },
          verificationStatus: 'VERIFIED',
        },
      });
      expect(funnel.boardMembers.current).toBe(directCount);
      expect(funnel.boardMembers.approved).toBe(directApproved);
      expect(funnel.boardMembers.applied).toBe(0);
    });

    it('13: gruppåtgärd (bulkSetVerificationStatus) ger identiskt utfall som individuell godkännande/avvisning', async () => {
      const brf = await createTestBrf('Brf DEL17 Gruppatgard');
      const m1 = await service0().addManualBoardMember(brf.id, {
        name: 'Grupp Ett',
        role: 'LEDAMOT',
      });
      const m2 = await service0().addManualBoardMember(brf.id, {
        name: 'Grupp Tva',
        role: 'SUPPLEANT',
      });
      await setRecency(service0(), m1.id, 'CURRENT_STRONG', 'UNVERIFIED');
      await setRecency(service0(), m2.id, 'CURRENT_STRONG', 'UNVERIFIED');

      const result = await service0().bulkSetVerificationStatus(
        [
          { id: m1.id, type: 'BOARD_MEMBER' },
          { id: m2.id, type: 'BOARD_MEMBER' },
        ],
        'VERIFIED',
      );
      expect(result.succeeded).toBe(2);
      expect(result.failed).toBe(0);

      const after1 = await prisma.boardMember.findUniqueOrThrow({
        where: { id: m1.id },
      });
      const after2 = await prisma.boardMember.findUniqueOrThrow({
        where: { id: m2.id },
      });
      expect(after1.verificationStatus).toBe('VERIFIED');
      expect(after2.verificationStatus).toBe('VERIFIED');
      // Samma fält skrivs som setBoardMemberVerificationStatus() sätter individuellt.
      expect(after1.reviewedAt).not.toBeNull();
      expect(after1.appliedAt).toBeNull();

      // Ett ogiltigt id i samma anrop misslyckas för SIG SJÄLVT, utan att
      // påverka de andra raderna - transparent per-rad-resultat, inget
      // allt-eller-inget.
      const withBadId = await service0().bulkSetVerificationStatus(
        [{ id: 'finns-inte', type: 'BOARD_MEMBER' }],
        'VERIFIED',
      );
      expect(withBadId.succeeded).toBe(0);
      expect(withBadId.failed).toBe(1);
    });

    it('14: en godkänd observation kan bli apply-eligible, men appliceras ALDRIG automatiskt av review', async () => {
      const brf = await createTestBrf('Brf DEL17 EligibleUtanApply');
      const member = await service0().addManualBoardMember(brf.id, {
        name: 'Eligible Person',
        role: 'LEDAMOT',
      });
      await setRecency(service0(), member.id, 'CURRENT_STRONG', 'UNVERIFIED');

      const beforeItems = await service0().listAllForReview({ brfId: brf.id });
      const beforeItem = beforeItems.find((i) => i.id === member.id);
      expect(beforeItem?.applyState.eligible).toBe(false); // fortfarande UNVERIFIED

      await service0().setBoardMemberVerificationStatus(member.id, 'VERIFIED');

      const afterItems = await service0().listAllForReview({ brfId: brf.id });
      const afterItem = afterItems.find((i) => i.id === member.id);
      expect(afterItem?.applyState.eligible).toBe(true);
      expect(afterItem?.applyState.applied).toBe(false);

      const dbRow = await prisma.boardMember.findUniqueOrThrow({
        where: { id: member.id },
      });
      expect(dbRow.appliedAt).toBeNull();
    });

    // Hjälpfunktion - undviker att bygga om `buildService()` (kräver en
    // Map<url,html> som denna testgrupp aldrig använder) i varje enskilt test.
    function service0(): BoardContactService {
      return new BoardContactService(prisma, new SafeHttpClient());
    }
  });
});
