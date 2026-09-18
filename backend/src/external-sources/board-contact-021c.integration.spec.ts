import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { extractAnnualReportBoardMembers } from '../board-extraction/annual-report-board-extractor';

/**
 * BRF-021C DEL 25: de 16 scenarier sprintuppdraget uttryckligen kräver.
 * Separat fil från board-contact.integration.spec.ts (BRF-015/016) för att
 * hålla den ursprungliga filens diff ren - samma testinfrastruktur/mönster
 * återanvänds oförändrat (riktig dev-databas, FakeSafeHttpClient).
 */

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
  constructor(private responsesByUrl: Map<string, string | (() => string)>) {}

  fetch(url: string) {
    const entry = this.responsesByUrl.get(url);
    if (entry === undefined) {
      throw new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`);
    }
    const html = typeof entry === 'function' ? entry() : entry;
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(html, 'utf-8'),
    });
  }
}

describe('BoardContactService - BRF-021C (offentliga kontaktvägar & aktuell styrelse)', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];
  const createdManagingAgentIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdManagingAgentIds.length > 0) {
      await prisma.managingAgent.deleteMany({
        where: { id: { in: createdManagingAgentIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(name: string, managingAgentId?: string) {
    const brf = await prisma.brf.create({
      data: {
        name,
        organisationNumber: generateValidOrgNumber(
          Date.now() + Math.random() * 1000,
        ),
        managingAgentId: managingAgentId ?? null,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createCandidate(
    brfId: string,
    url: string,
    kind:
      'BRF_WEBSITE' | 'MANAGER_PAGE' | 'BROKER_SITE' | 'OTHER' = 'BRF_WEBSITE',
    status: 'PENDING' | 'APPROVED' | 'CRAWLED' = 'CRAWLED',
    identityConfidence:
      'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH' | 'CONFLICT' = 'HIGH',
  ) {
    return prisma.externalSourceCandidate.create({
      data: {
        brfId,
        url,
        domain: new URL(url).hostname,
        kind,
        discoveryMethod: 'MANUAL',
        status,
        identityConfidence,
      },
    });
  }

  function buildService(
    responsesByUrl: Map<string, string | (() => string)> = new Map(),
  ) {
    const safeHttp = new FakeSafeHttpClient(
      responsesByUrl,
    ) as unknown as SafeHttpClient;
    return new BoardContactService(prisma, safeHttp);
  }

  // 1) Generell BRF-e-post -----------------------------------------------
  it('1) en generell BRF-e-post klassificeras BRF_GENERAL', async () => {
    const brf = await createTestBrf('Brf 021C Generell Epost');
    const url = 'http://board-test.invalid/021c-generell';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [url, '<html><body><p>Kontakt: info@brf021c.se</p></body></html>'],
      ]),
    );

    await service.runSearch(brf.id);
    const { contacts } = await service.listForBrf(brf.id);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      email: 'info@brf021c.se',
      category: 'BRF_GENERAL',
      role: null,
    });
  });

  // 2) Rollbaserad e-post --------------------------------------------------
  it('2) en rollbaserad e-post klassificeras BOARD_ROLE med rätt roll', async () => {
    const brf = await createTestBrf('Brf 021C Rollbaserad Epost');
    const url = 'http://board-test.invalid/021c-roll';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [url, '<html><body><p>Mejla: ordforande@brf021c.se</p></body></html>'],
      ]),
    );

    await service.runSearch(brf.id);
    const { contacts } = await service.listForBrf(brf.id);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      email: 'ordforande@brf021c.se',
      category: 'BOARD_ROLE',
      role: 'ORDFORANDE',
    });
  });

  // 3) Personbunden e-post MED explicit koppling ---------------------------
  it('3) en personbunden e-post med explicit koppling hamnar på BoardMember.email', async () => {
    const brf = await createTestBrf('Brf 021C Personkoppling');
    const url = 'http://board-test.invalid/021c-person';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [
          url,
          '<html><body><p>Anna Andersson, ordförande, anna@brf021c.se</p></body></html>',
        ],
      ]),
    );

    await service.runSearch(brf.id);
    const { boardMembers, contacts } = await service.listForBrf(brf.id);
    expect(boardMembers).toHaveLength(1);
    expect(boardMembers[0].email).toBe('anna@brf021c.se');
    // Adressen ska INTE ockå dyka upp som en separat, oklassificerad kontakt.
    expect(contacts.filter((c) => c.email === 'anna@brf021c.se')).toHaveLength(
      0,
    );
  });

  // 4) Personbunden e-post UTAN explicit koppling ---------------------------
  it('4) en e-post utan explicit koppling till ett namn blir INTE personkopplad', async () => {
    const brf = await createTestBrf('Brf 021C Ingen Koppling');
    const url = 'http://board-test.invalid/021c-ingen-koppling';
    await createCandidate(brf.id, url);
    // Namnet och adressen står i OLIKA block - ingen samlokalisering.
    const html =
      '<html><body><p>Ordförande: Anna Andersson</p><p>Kontakt: info@brf021c.se</p></body></html>';
    const service = buildService(new Map([[url, html]]));

    await service.runSearch(brf.id);
    const { boardMembers, contacts } = await service.listForBrf(brf.id);
    expect(boardMembers).toHaveLength(1);
    expect(boardMembers[0].email).toBeNull();
    expect(contacts).toHaveLength(1);
    expect(contacts[0].email).toBe('info@brf021c.se');
  });

  // 5) BRF-telefon -----------------------------------------------------------
  it('5) ett BRF-telefonnummer klassificeras BRF_GENERAL', async () => {
    const brf = await createTestBrf('Brf 021C Telefon');
    const url = 'http://board-test.invalid/021c-telefon';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [
          url,
          '<html><body><p>Ring föreningen på telefon 08-123 45 67</p></body></html>',
        ],
      ]),
    );

    await service.runSearch(brf.id);
    const { contacts } = await service.listForBrf(brf.id);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      phone: '08-123 45 67',
      category: 'BRF_GENERAL',
    });
  });

  // 6) Förvaltartelefon --------------------------------------------------------
  it('6) kontaktuppgifter på en MANAGER_PAGE-källa klassificeras ALLTID MANAGING_AGENT', async () => {
    const agent = await prisma.managingAgent.create({
      data: { name: `Testförvaltaren 021C ${Date.now()}` },
    });
    createdManagingAgentIds.push(agent.id);
    const brf = await createTestBrf('Brf 021C Forvaltare', agent.id);
    const url = 'http://forvaltare-test.invalid/021c-brf';
    await createCandidate(brf.id, url, 'MANAGER_PAGE');
    const service = buildService(
      new Map([
        [
          url,
          '<html><body><p>Ekonomisk förvaltare för föreningen. Telefon: 08-999 88 77.</p><dl><dt>Kontaktperson</dt><dd>Erik Eriksson</dd></dl></body></html>',
        ],
      ]),
    );

    await service.runSearch(brf.id);
    const { contacts, boardMembers } = await service.listForBrf(brf.id);
    // Ingen styrelseextraktion alls på en förvaltarsida.
    expect(boardMembers).toHaveLength(0);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      phone: '08-999 88 77',
      category: 'MANAGING_AGENT',
      managingAgentId: agent.id,
      agentType: 'ECONOMIC',
      contactPersonName: 'Erik Eriksson',
    });
  });

  // 7) Kontaktformulär ---------------------------------------------------------
  it('7) en kontaktformulärsida registreras som en egen kontaktväg med label', async () => {
    const brf = await createTestBrf('Brf 021C Kontaktformular');
    const url = 'http://board-test.invalid/kontakt';
    await createCandidate(brf.id, url);
    const html =
      '<html><head><title>Kontakta oss</title></head><body><form action="/skicka"><input name="email"/></form></body></html>';
    const service = buildService(new Map([[url, html]]));

    await service.runSearch(brf.id);
    const { contacts } = await service.listForBrf(brf.id);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      category: 'BRF_GENERAL',
      label: 'Kontaktformulär',
      contactUrl: url,
    });
  });

  // 8) Aktuell styrelse ---------------------------------------------------------
  it('8) en person som hittas på webben blir en AKTUELL styrelsemedlem (documentId=null)', async () => {
    const brf = await createTestBrf('Brf 021C Aktuell Styrelse');
    const url = 'http://board-test.invalid/021c-aktuell';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [url, '<html><body><p>Ordförande: Anna Andersson</p></body></html>'],
      ]),
    );

    await service.runSearch(brf.id);
    const { boardMembers } = await service.listForBrf(brf.id);
    expect(boardMembers).toHaveLength(1);
    expect(boardMembers[0].documentId).toBeNull();
    expect(boardMembers[0].reportingYear).toBeNull();
  });

  // 9) Historisk årsredovisningsstyrelse påverkas inte --------------------------
  it('9) en historisk (dokumentbaserad) styrelsemedlem påverkas INTE av en webbsökning', async () => {
    const brf = await createTestBrf('Brf 021C Historik Opaverkad');
    const source = await prisma.source.create({
      data: { type: 'DOCUMENT', capturedAt: new Date(), reliability: 'HIGH' },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id, pageNumber: 2 },
    });
    const historical = await prisma.boardMember.create({
      data: {
        brfId: brf.id,
        name: 'Gammal Ordforande',
        role: 'ORDFORANDE',
        reportingYear: 2020,
        documentId: null, // inget riktigt Document behövs för detta test
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });

    const url = 'http://board-test.invalid/021c-historik-web';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [url, '<html><body><p>Ordförande: Ny Person</p></body></html>'],
      ]),
    );
    await service.runSearch(brf.id);

    const unchanged = await prisma.boardMember.findUniqueOrThrow({
      where: { id: historical.id },
    });
    expect(unchanged.name).toBe('Gammal Ordforande');
    expect(unchanged.reportingYear).toBe(2020);
    expect(unchanged.verificationStatus).toBe('UNVERIFIED');
  });

  // 10) Revisor blir inte styrelse (regression av BRF-021B3 i delad kod) --------
  it('10) revisor blir fortfarande INTE en BoardMember från en årsredovisning efter BRF-021C:s ändringar i delad extraktionskod', () => {
    const pages = [
      {
        pageNumber: 1,
        text: 'Styrelsen har bestått av Anna Andersson, ordförande. Revisorer har varit Bo Boson.',
      },
    ];
    const { members } = extractAnnualReportBoardMembers(pages);
    expect(members.some((m) => m.role === 'REVISOR')).toBe(false);
    expect(members.some((m) => m.name === 'Anna Andersson')).toBe(true);
  });

  // 11) Fel BRF-identitet blockerar fynd -----------------------------------------
  it('11) en kandidat med identitetskonflikt (fortfarande PENDING) söks aldrig igenom', async () => {
    const brf = await createTestBrf('Brf 021C Identitetskonflikt');
    const conflictUrl = 'http://board-test.invalid/021c-fel-brf';
    await createCandidate(
      brf.id,
      conflictUrl,
      'BRF_WEBSITE',
      'PENDING',
      'CONFLICT',
    );
    // Servern skulle ge ett fynd OM den söktes - testet bevisar att den inte görs.
    const service = buildService(
      new Map([
        [
          conflictUrl,
          '<html><body><p>Ordförande: Fel Person</p></body></html>',
        ],
      ]),
    );

    const run = await service.runSearch(brf.id);
    expect(run.boardMembersFound).toBe(0);
    const { boardMembers } = await service.listForBrf(brf.id);
    expect(boardMembers).toHaveLength(0);
  });

  // 12) Dubblettkontakt (samma sida/källa) -----------------------------------------
  it('12) samma e-post hittad på TVÅ sidor för samma källa dubbleras inte', async () => {
    const brf = await createTestBrf('Brf 021C Dubblett Samma Kalla');
    const seedUrl = 'http://board-test.invalid/021c-dubblett-start';
    const contactUrl = 'http://board-test.invalid/021c-dubblett-kontakt';
    await createCandidate(brf.id, seedUrl);
    const service = buildService(
      new Map([
        [
          seedUrl,
          `<html><body><p>Kontakt: styrelsen@brf021c.se</p><a href="${contactUrl}">Kontakt</a></body></html>`,
        ],
        [
          contactUrl,
          '<html><body><p>E-post: styrelsen@brf021c.se</p></body></html>',
        ],
      ]),
    );

    await service.runSearch(brf.id);
    const { contacts } = await service.listForBrf(brf.id);
    expect(
      contacts.filter((c) => c.email === 'styrelsen@brf021c.se'),
    ).toHaveLength(1);
  });

  // 13) Två källor för samma kontakt ------------------------------------------------
  it('13) samma e-post hittad via TVÅ OLIKA kandidater slås ihop till en rad, inte två', async () => {
    const brf = await createTestBrf('Brf 021C Tva Kallor');
    const urlA = 'http://board-test.invalid/021c-kalla-a';
    const urlB = 'http://board-test.invalid/021c-kalla-b';
    await createCandidate(brf.id, urlA);
    await createCandidate(brf.id, urlB);
    const service = buildService(
      new Map([
        [
          urlA,
          '<html><body><p>Kontakt: styrelsen@brf021c-tva.se</p></body></html>',
        ],
        [
          urlB,
          '<html><body><p>E-post: styrelsen@brf021c-tva.se</p></body></html>',
        ],
      ]),
    );

    await service.runSearch(brf.id);
    const { contacts } = await service.listForBrf(brf.id);
    expect(
      contacts.filter((c) => c.email === 'styrelsen@brf021c-tva.se'),
    ).toHaveLength(1);
  });

  // 14) Stale/omkörning ----------------------------------------------------------------
  it('14) ett fynd som inte längre återfinns i en omkörning av SAMMA källa markeras OUTDATED', async () => {
    const brf = await createTestBrf('Brf 021C Stale');
    const url = 'http://board-test.invalid/021c-stale';
    await createCandidate(brf.id, url);
    let currentHtml =
      '<html><body><p>Ordförande: Försvinner Snart</p></body></html>';
    const service = buildService(new Map([[url, () => currentHtml]]));

    await service.runSearch(brf.id);
    const [firstFound] = (await service.listForBrf(brf.id)).boardMembers;
    expect(firstFound.verificationStatus).toBe('UNVERIFIED');

    // Sidan uppdateras - personen nämns inte längre.
    currentHtml =
      '<html><body><p>Innehållet är helt förändrat nu.</p></body></html>';
    await service.runSearch(brf.id);

    const afterRecrawl = await prisma.boardMember.findUniqueOrThrow({
      where: { id: firstFound.id },
    });
    expect(afterRecrawl.verificationStatus).toBe('OUTDATED');
  });

  // 15) robots/fetch-fel ska INTE trigga stale-markering ---------------------------
  it('15) ett tillfälligt hämtningsfel markerar INTE tidigare fynd som OUTDATED', async () => {
    const brf = await createTestBrf('Brf 021C Fetchfel');
    const url = 'http://board-test.invalid/021c-fetchfel';
    await createCandidate(brf.id, url);
    const responses = new Map<string, string | (() => string)>([
      [url, '<html><body><p>Ordförande: Kvarstaende Person</p></body></html>'],
    ]);
    const service = buildService(responses);

    await service.runSearch(brf.id);
    const [found] = (await service.listForBrf(brf.id)).boardMembers;
    expect(found.verificationStatus).toBe('UNVERIFIED');

    // Andra körningen: URL:en ger nu ett fel (ta bort svaret helt).
    responses.delete(url);
    await service.runSearch(brf.id);

    const afterFailedRecrawl = await prisma.boardMember.findUniqueOrThrow({
      where: { id: found.id },
    });
    expect(afterFailedRecrawl.verificationStatus).toBe('UNVERIFIED');
  });

  // 16) Idempotent omkörning -----------------------------------------------------------
  it('16) en identisk omkörning ger 0 nya fynd och ingen dubblettrad', async () => {
    const brf = await createTestBrf('Brf 021C Idempotens');
    const url = 'http://board-test.invalid/021c-idempotens';
    await createCandidate(brf.id, url);
    const service = buildService(
      new Map([
        [
          url,
          '<html><body><p>Stabil Person, ordförande, stabil@brf021c.se</p><p>Kontakt: info@brf021c.se</p></body></html>',
        ],
      ]),
    );

    const firstRun = await service.runSearch(brf.id);
    expect(firstRun.boardMembersFound).toBe(1);
    expect(firstRun.contactsFound).toBe(1);

    const secondRun = await service.runSearch(brf.id);
    expect(secondRun.boardMembersFound).toBe(0);
    expect(secondRun.contactsFound).toBe(0);

    const { boardMembers, contacts } = await service.listForBrf(brf.id);
    expect(boardMembers).toHaveLength(1);
    expect(contacts).toHaveLength(1);
  });
});
