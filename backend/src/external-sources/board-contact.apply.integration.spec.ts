import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { hasBoardContactReach } from './board-contactability';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-049 DEL 5/9/11: integrationstester mot dev-databasen för den faktiska
 * apply-grinden - körs via RIKTIGA BoardContactService-anrop (inte mockad
 * eligibilitetslogik, se board-apply-eligibility.spec.ts för de rena
 * enhetstesterna). Täcker sprintens uttryckligen listade konfliktscenarier
 * (DEL 5) och idempotens-/spårbarhetskraven (DEL 3/4/8).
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

const CURRENT_YEAR = new Date().getFullYear();

describe('BRF-049: apply-grinden (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];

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

  async function createVerifiedCandidate(brfId: string, url: string) {
    return prisma.externalSourceCandidate.create({
      data: {
        brfId,
        url,
        domain: new URL(url).hostname,
        kind: 'BRF_WEBSITE',
        discoveryMethod: 'MANUAL',
        status: 'CRAWLED',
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

  async function createWebCrawlSourceRef() {
    const source = await prisma.source.create({
      data: {
        type: 'WEBSITE',
        capturedAt: new Date(),
        reliability: 'HIGH',
        description: 'BRF-049 testfixtur',
      },
    });
    return prisma.sourceReference.create({ data: { sourceId: source.id } });
  }

  async function createBoardMemberRow(
    brfId: string,
    overrides: Partial<{
      name: string;
      role: 'ORDFORANDE' | 'SEKRETERARE' | 'LEDAMOT' | 'KASSOR';
      verificationStatus: 'UNVERIFIED' | 'VERIFIED';
      recencyLevel:
        'CURRENT_STRONG' | 'CURRENT_PLAUSIBLE' | 'UNKNOWN' | 'OUTDATED' | null;
      documentId: string | null;
      appliedAt: Date | null;
    }> = {},
  ) {
    const sourceRef = await createWebCrawlSourceRef();
    return prisma.boardMember.create({
      data: {
        brfId,
        name: overrides.name ?? 'Anna Andersson',
        role: overrides.role ?? 'ORDFORANDE',
        dataQuality: 'INFERRED',
        verificationStatus: overrides.verificationStatus ?? 'VERIFIED',
        recencyLevel: overrides.recencyLevel ?? 'CURRENT_STRONG',
        documentId: overrides.documentId ?? null,
        appliedAt: overrides.appliedAt ?? null,
        sourceReferenceId: sourceRef.id,
      },
    });
  }

  async function createContactRow(
    brfId: string,
    overrides: Partial<{
      email: string;
      role: 'ORDFORANDE' | null;
      category: 'BOARD_ROLE' | 'BRF_GENERAL';
      verificationStatus: 'UNVERIFIED' | 'VERIFIED';
      recencyLevel:
        'CURRENT_STRONG' | 'CURRENT_PLAUSIBLE' | 'UNKNOWN' | 'OUTDATED' | null;
      appliedAt: Date | null;
    }> = {},
  ) {
    const sourceRef = await createWebCrawlSourceRef();
    return prisma.brfContact.create({
      data: {
        brfId,
        email: overrides.email ?? 'ordforande@brf.se',
        category: overrides.category ?? 'BOARD_ROLE',
        role: overrides.role === undefined ? 'ORDFORANDE' : overrides.role,
        verificationStatus: overrides.verificationStatus ?? 'VERIFIED',
        recencyLevel: overrides.recencyLevel ?? 'CURRENT_STRONG',
        dataQuality: 'INFERRED',
        appliedAt: overrides.appliedAt ?? null,
        sourceReferenceId: sourceRef.id,
      },
    });
  }

  // -----------------------------------------------------------------
  // Grundflöde: apply, idempotens, spårbarhet (DEL 3/8)
  // -----------------------------------------------------------------

  it('SAFE_NEW: en VERIFIED, aktuell rad utan konflikt går att applicera', async () => {
    const brf = await createTestBrf('Brf Apply Grundfall');
    const member = await createBoardMemberRow(brf.id);

    const state = await buildService().evaluateBoardMemberApply(member.id);
    expect(state.eligible).toBe(true);
    expect(state.category).toBe('SAFE_NEW');

    const result = await buildService().applyBoardMember(member.id);
    expect(result.alreadyApplied).toBe(false);
    expect(result.boardMember.appliedAt).not.toBeNull();
  });

  it('apply är idempotent: ett andra anrop mot en redan applicerad rad är ett no-op, kastar aldrig', async () => {
    const brf = await createTestBrf('Brf Apply Idempotens');
    const member = await createBoardMemberRow(brf.id);
    const service = buildService();

    const first = await service.applyBoardMember(member.id);
    expect(first.alreadyApplied).toBe(false);
    const firstAppliedAt = first.boardMember.appliedAt;

    const second = await service.applyBoardMember(member.id);
    expect(second.alreadyApplied).toBe(true);
    expect(second.boardMember.appliedAt).toEqual(firstAppliedAt);
  });

  it('UNVERIFIED kan inte appliceras - servern omvärderar ALLTID, oavsett vad frontend "tror"', async () => {
    const brf = await createTestBrf('Brf Apply Ej Verifierad');
    const member = await createBoardMemberRow(brf.id, {
      verificationStatus: 'UNVERIFIED',
    });
    await expect(buildService().applyBoardMember(member.id)).rejects.toThrow(
      /INSUFFICIENT_VERIFICATION/,
    );
  });

  it('UNKNOWN aktualitet får ALDRIG appliceras automatiskt - var konservativ', async () => {
    const brf = await createTestBrf('Brf Apply Okand Aktualitet');
    const member = await createBoardMemberRow(brf.id, {
      recencyLevel: 'UNKNOWN',
    });
    await expect(buildService().applyBoardMember(member.id)).rejects.toThrow(
      /INSUFFICIENT_RECENCY/,
    );
  });

  it('OUTDATED aktualitet blockeras', async () => {
    const brf = await createTestBrf('Brf Apply Foraldrad Aktualitet');
    const member = await createBoardMemberRow(brf.id, {
      recencyLevel: 'OUTDATED',
    });
    await expect(buildService().applyBoardMember(member.id)).rejects.toThrow(
      /INSUFFICIENT_RECENCY/,
    );
  });

  // -----------------------------------------------------------------
  // DEL 5: de uttryckligen listade konfliktscenarierna
  // -----------------------------------------------------------------

  it('DEL 5 - samma person + samma roll: den andra raden är IDENTICAL, blockeras (no-op, ingen dubblettapply)', async () => {
    const brf = await createTestBrf('Brf Konflikt Samma Person Samma Roll');
    const service = buildService();
    const first = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
    });
    await service.applyBoardMember(first.id);

    // Skapas EFTER att `first` redan applicerats - annars vore BÅDA rader
    // varandras VERIFIED-sibling redan vid skapandet, vilket skulle blockera
    // även den FÖRSTA applyn (se kommentaren i evaluateBoardMemberApplyState:
    // varje ANNAN VERIFIED rad räknas som sibling, inte bara redan applicerade).
    const duplicate = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
    });
    await expect(service.applyBoardMember(duplicate.id)).rejects.toThrow(
      /IDENTICAL/,
    );
  });

  it('DEL 5 - samma person + ändrad roll: blockeras (CONFLICTING_ROLE), ingen automatisk vinnare', async () => {
    const brf = await createTestBrf('Brf Konflikt Andrad Roll');
    const service = buildService();
    const asOrdforande = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
    });
    await service.applyBoardMember(asOrdforande.id);

    const asSekreterare = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'SEKRETERARE',
    });
    await expect(service.applyBoardMember(asSekreterare.id)).rejects.toThrow(
      /CONFLICTING_ROLE/,
    );
  });

  it('DEL 5 - ny ordförande mot gammal ordförande: blockeras (CONFLICTING_PERSON), en människa måste avgöra', async () => {
    const brf = await createTestBrf('Brf Konflikt Ny Ordforande');
    const service = buildService();
    const oldChair = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
    });
    await service.applyBoardMember(oldChair.id);

    const newChair = await createBoardMemberRow(brf.id, {
      name: 'Erik Eriksson',
      role: 'ORDFORANDE',
    });
    await expect(service.applyBoardMember(newChair.id)).rejects.toThrow(
      /CONFLICTING_PERSON/,
    );
  });

  it('DEL 5 - delvis överlappande styrelse (flerpersonsroll): BÅDA ledamöterna går att applicera oberoende av varandra', async () => {
    const brf = await createTestBrf('Brf Delvis Overlappande');
    const memberA = await createBoardMemberRow(brf.id, {
      name: 'Bertil Bengtsson',
      role: 'LEDAMOT',
    });
    const memberB = await createBoardMemberRow(brf.id, {
      name: 'Cecilia Carlsson',
      role: 'LEDAMOT',
    });
    const service = buildService();

    const resultA = await service.applyBoardMember(memberA.id);
    const resultB = await service.applyBoardMember(memberB.id);
    expect(resultA.alreadyApplied).toBe(false);
    expect(resultB.alreadyApplied).toBe(false);
  });

  it('DEL 5 - webbkälla mot årsredovisning: en HISTORISK rad (documentId satt) kan ALDRIG appliceras, och blockerar ALDRIG en webbkandidats apply', async () => {
    const brf = await createTestBrf('Brf Webb Mot Arsredovisning');
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning apply',
        fiscalYear: 2023,
        originalFileName: 'test.pdf',
        storagePath: `test/brf049-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-brf049-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    const historicalRow = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      documentId: document.id,
    });
    const webRow = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      documentId: null,
    });
    const service = buildService();

    await expect(service.applyBoardMember(historicalRow.id)).rejects.toThrow(
      /HISTORICAL_ONLY/,
    );
    // Den historiska raden (även om VERIFIED) ska INTE räknas som en
    // konflikterande sibling - en årsredovisning beskriver ett förflutet år,
    // aldrig "just nu" (se board-apply-eligibility.ts).
    const webResult = await service.applyBoardMember(webRow.id);
    expect(webResult.alreadyApplied).toBe(false);
  });

  it('DEL 5 - två verifierade webbkällor med olika uppgifter (kontakt): CONFLICTING_VALUE, ingen automatisk vinnare', async () => {
    const brf = await createTestBrf('Brf Konflikt Kontaktvarde');
    const service = buildService();
    const oldContact = await createContactRow(brf.id, {
      email: 'gammal-ordforande@brf.se',
    });
    await service.applyContact(oldContact.id);

    const newContact = await createContactRow(brf.id, {
      email: 'ny-ordforande@brf.se',
    });
    await expect(service.applyContact(newContact.id)).rejects.toThrow(
      /CONFLICTING_VALUE/,
    );
  });

  it('DEL 5 - kontaktuppgift som ändrats: en verklig omcrawl (annan sida, annan e-post) skapar en SEPARAT rad som konfliktar mot den redan applicerade', async () => {
    const brf = await createTestBrf('Brf Kontakt Andrad Verklig Crawl');
    const urlA = 'http://apply-test.invalid/kontakt-a';
    const urlB = 'http://apply-test.invalid/kontakt-b';
    await createVerifiedCandidate(brf.id, urlA);
    await createVerifiedCandidate(brf.id, urlB);

    const serviceA = buildService(
      new Map([
        [
          urlA,
          `<html><body><p>Styrelse ${CURRENT_YEAR}</p><p>Kontakta ordföranden: ordforande-a@brf.se</p></body></html>`,
        ],
      ]),
    );
    await serviceA.runSearch(brf.id);

    const serviceB = buildService(
      new Map([
        [
          urlB,
          `<html><body><p>Styrelse ${CURRENT_YEAR}</p><p>Kontakta ordföranden: ordforande-b@brf.se</p></body></html>`,
        ],
      ]),
    );
    await serviceB.runSearch(brf.id);

    const contacts = await prisma.brfContact.findMany({
      where: { brfId: brf.id, category: 'BOARD_ROLE', role: 'ORDFORANDE' },
    });
    expect(contacts).toHaveLength(2);

    const service = buildService();
    // Verifiera och applicera DEN FÖRSTA innan den andra ens görs VERIFIED -
    // annars vore båda varandras VERIFIED-sibling redan innan den första
    // applyn hinner ske (se motsvarande kommentar ovan).
    await service.setContactVerificationStatus(contacts[0].id, 'VERIFIED');
    await service.applyContact(contacts[0].id);

    await service.setContactVerificationStatus(contacts[1].id, 'VERIFIED');
    await expect(service.applyContact(contacts[1].id)).rejects.toThrow(
      /CONFLICTING_VALUE/,
    );
  });

  // -----------------------------------------------------------------
  // DEL 8: apply-audit/spårbarhet
  // -----------------------------------------------------------------

  it('DEL 8 - apply lämnar spår: appliedAt/appliedById satt, reviewedAt/sourceReferenceId orörda, ingen fejkad identitet utan riktig auth', async () => {
    const brf = await createTestBrf('Brf Apply Sparbarhet');
    const member = await createBoardMemberRow(brf.id);
    const beforeSourceRefId = member.sourceReferenceId;

    const result = await buildService().applyBoardMember(member.id);
    expect(result.boardMember.appliedAt).not.toBeNull();
    // Ingen autentisering finns ännu (se CLAUDE.md) - appliedById förblir
    // null, ALDRIG en gissad/fejkad användaridentitet.
    expect(result.boardMember.appliedById).toBeNull();
    expect(result.boardMember.sourceReferenceId).toBe(beforeSourceRefId);
  });

  // -----------------------------------------------------------------
  // DEL 11: resterande uttryckligen krävda regressionstester
  // -----------------------------------------------------------------

  it('DEL 11 - historisk provenance påverkas ALDRIG av apply-flödet: en HISTORISK rad är strukturellt omöjlig att applicera, och en lyckad apply på en AKTUELL rad rör aldrig den historiska radens fält', async () => {
    const brf = await createTestBrf('Brf Historisk Provenance Apply');
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning DEL 11',
        fiscalYear: 2022,
        originalFileName: 'test.pdf',
        storagePath: `test/brf049-del11-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-brf049-del11-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    const historicalRow = await createBoardMemberRow(brf.id, {
      name: 'Historisk Person',
      role: 'SEKRETERARE',
      documentId: document.id,
    });
    const beforeSourceRefId = historicalRow.sourceReferenceId;
    const beforeUpdatedAt = historicalRow.updatedAt;

    const currentRow = await createBoardMemberRow(brf.id, {
      name: 'Aktuell Person',
      role: 'KASSOR',
      documentId: null,
    });
    await buildService().applyBoardMember(currentRow.id);

    const historicalAfter = await prisma.boardMember.findUniqueOrThrow({
      where: { id: historicalRow.id },
    });
    expect(historicalAfter.sourceReferenceId).toBe(beforeSourceRefId);
    expect(historicalAfter.appliedAt).toBeNull();
    expect(historicalAfter.updatedAt).toEqual(beforeUpdatedAt);
  });

  it('DEL 11 - ett annat räkenskapsårs historiska styrelse påverkas inte av en apply (dokumentscopad reportingYear-isolering)', async () => {
    const brf = await createTestBrf('Brf Annat Rakenskapsar');
    const document2022 = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Årsredovisning 2022',
        fiscalYear: 2022,
        originalFileName: 'test-2022.pdf',
        storagePath: `test/brf049-2022-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-2022-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    const document2023 = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Årsredovisning 2023',
        fiscalYear: 2023,
        originalFileName: 'test-2023.pdf',
        storagePath: `test/brf049-2023-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
        fileHash: `hash-2023-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    const row2022Created = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      documentId: document2022.id,
    });
    const row2023Created = await createBoardMemberRow(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      documentId: document2023.id,
    });
    const row2022 = await prisma.boardMember.update({
      where: { id: row2022Created.id },
      data: { reportingYear: 2022 },
    });
    const row2023 = await prisma.boardMember.update({
      where: { id: row2023Created.id },
      data: { reportingYear: 2023 },
    });

    const currentRow = await createBoardMemberRow(brf.id, {
      name: 'Ny Ordforande', // avsiktligt annat namn - undviker CONFLICTING_PERSON mot historiken (historiska rader räknas ändå aldrig som siblings, se DEL 5-testet ovan)
      role: 'ORDFORANDE',
      documentId: null,
    });
    await buildService().applyBoardMember(currentRow.id);

    const row2022After = await prisma.boardMember.findUniqueOrThrow({
      where: { id: row2022.id },
    });
    const row2023After = await prisma.boardMember.findUniqueOrThrow({
      where: { id: row2023.id },
    });
    expect(row2022After.appliedAt).toBeNull();
    expect(row2023After.appliedAt).toBeNull();
    expect(row2022After.name).toBe('Anna Andersson');
    expect(row2023After.name).toBe('Anna Andersson');
  });

  it('DEL 11 - BRF_GENERAL får aldrig bli styrelsekontakt, även efter en lyckad apply', async () => {
    const brf = await createTestBrf('Brf General Apply Aldrig Styrelsekontakt');
    const generalContact = await createContactRow(brf.id, {
      category: 'BRF_GENERAL',
      role: null,
      email: 'info@brf.se',
    });
    const service = buildService();

    const stateBefore = await service.evaluateContactApply(generalContact.id);
    expect(stateBefore.eligible).toBe(true);
    await service.applyContact(generalContact.id);

    const applied = await prisma.brfContact.findUniqueOrThrow({
      where: { id: generalContact.id },
    });
    expect(applied.appliedAt).not.toBeNull();

    // hasBoardContactReach (samma funktion /data-coverage använder) ska
    // ALDRIG räkna en BRF_GENERAL-kontakt som en väg till styrelsen - detta
    // gäller OFÖRÄNDRAT före och efter apply (funktionen tar inte ens
    // appliedAt som indata, se board-contactability.ts).
    const reach = hasBoardContactReach({
      boardMembers: [],
      brfContacts: [applied],
    });
    expect(reach).toBe(false);
  });

  it('DEL 11 - redigerad data (via "Redigera") används vid apply, inte ett stale värde', async () => {
    const brf = await createTestBrf('Brf Redigerad Data Apply');
    const member = await createBoardMemberRow(brf.id, {
      name: 'Fel Stavat Namn',
    });
    const service = buildService();

    await service.updateBoardMember(member.id, { name: 'Korrekt Stavat Namn' });
    const result = await service.applyBoardMember(member.id);
    expect(result.boardMember.name).toBe('Korrekt Stavat Namn');

    const persisted = await prisma.boardMember.findUniqueOrThrow({
      where: { id: member.id },
    });
    expect(persisted.name).toBe('Korrekt Stavat Namn');
  });
});
