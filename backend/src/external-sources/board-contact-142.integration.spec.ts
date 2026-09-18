import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { computePersonKey } from './board-member-identity';

/**
 * BRF-142 — Board Member Contact Enrichment & Manual Person Search.
 * Egen fil (samma mönster som board-contact-021c.integration.spec.ts) för
 * att hålla diffen ren. Riktig dev-databas, ingen SafeHttpClient-användning
 * krävs (samtliga testade metoder är rena DB-skrivningar) - en fejkad klient
 * som alltid kastar används ändå för att bevisa att INGET nätverksanrop görs.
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

class NeverFetchSafeHttpClient {
  fetch(url: string): never {
    throw new Error(
      `NeverFetchSafeHttpClient: oväntat nätverksanrop mot ${url} - denna sprints manuella kontaktflöden ska ALDRIG göra externa anrop.`,
    );
  }
}

describe('BoardContactService - BRF-142 (kontaktprovenance, personKey, manuell registrering)', () => {
  let prisma: PrismaService;
  let service: BoardContactService;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BoardContactService(prisma, new NeverFetchSafeHttpClient());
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

  it('addManualBoardMember: sätter personKey och contactMethod=MANUAL_ENTRY ENDAST när ett kontaktvärde angavs', async () => {
    const brf = await createTestBrf('BRF-142 Test Manuell A');
    const withContact = await service.addManualBoardMember(brf.id, {
      name: 'Anna Andersson',
      role: 'ORDFORANDE',
      phone: '070-123 45 67',
    });
    expect(withContact.personKey).toBe(computePersonKey('Anna Andersson'));
    expect(withContact.contactMethod).toBe('MANUAL_ENTRY');
    expect(withContact.contactRegisteredAt).not.toBeNull();

    const withoutContact = await service.addManualBoardMember(brf.id, {
      name: 'Bertil Berg',
      role: 'LEDAMOT',
    });
    expect(withoutContact.contactMethod).toBeNull();
    expect(withoutContact.contactRegisteredAt).toBeNull();
  });

  it('updateBoardMember: redigering av telefon/e-post sätter contactMethod=MANUAL_ENTRY och rensar en eventuell tidigare STEG 12-käll-URL', async () => {
    const brf = await createTestBrf('BRF-142 Test Redigera');
    const created = await service.addManualBoardMember(brf.id, {
      name: 'Cecilia Ek',
      role: 'SEKRETERARE',
    });
    await service.setBoardMemberManualContact(created.id, {
      type: 'PHONE',
      value: '070-000 00 01',
      sourceLabel: 'Manuell sökning (Hitta.se)',
      sourceUrl: 'https://www.hitta.se/s%C3%B6k?vad=Cecilia%20Ek',
    });

    const edited = await service.updateBoardMember(created.id, {
      phone: '070-000 00 02',
    });
    expect(edited.phone).toBe('070-000 00 02');
    expect(edited.contactMethod).toBe('MANUAL_ENTRY');
    expect(edited.contactSourceLabel).toBeNull();
    expect(edited.contactSourceUrl).toBeNull();
  });

  it('updateBoardMember: en ren rolländring rör INTE contactMethod/kontaktfälten', async () => {
    const brf = await createTestBrf('BRF-142 Test Rolländring');
    const created = await service.addManualBoardMember(brf.id, {
      name: 'David Dahl',
      role: 'LEDAMOT',
      email: 'david@example.test',
    });
    const updated = await service.updateBoardMember(created.id, {
      role: 'SEKRETERARE',
    });
    expect(updated.role).toBe('SEKRETERARE');
    expect(updated.email).toBe('david@example.test');
    expect(updated.contactMethod).toBe('MANUAL_ENTRY');
  });

  it('setBoardMemberManualContact: STEG 12 - sparar källa/käll-URL/kommentar, sätter VERIFIED, gör inget nätverksanrop', async () => {
    const brf = await createTestBrf('BRF-142 Test STEG12');
    const created = await service.addManualBoardMember(brf.id, {
      name: 'Erik Eriksson',
      role: 'KASSOR',
    });

    const result = await service.setBoardMemberManualContact(created.id, {
      type: 'PHONE',
      value: '08-123 45 67',
      sourceLabel: 'Manuell sökning (Hitta.se)',
      sourceUrl: 'https://www.hitta.se/s%C3%B6k?vad=Erik%20Eriksson',
      comment: 'Bekräftad per telefon efter sökning.',
    });

    expect(result.phone).toBe('08-123 45 67');
    expect(result.contactMethod).toBe('MANUAL_EXTERNAL_LOOKUP');
    expect(result.contactSourceLabel).toBe('Manuell sökning (Hitta.se)');
    expect(result.contactSourceUrl).toBe(
      'https://www.hitta.se/s%C3%B6k?vad=Erik%20Eriksson',
    );
    expect(result.contactComment).toBe('Bekräftad per telefon efter sökning.');
    expect(result.verificationStatus).toBe('VERIFIED');
  });

  it('setBoardMemberManualContact: STEG 14 - samma normaliserade värde igen är en no-op (dedupe), ändrar ingen kolumn', async () => {
    const brf = await createTestBrf('BRF-142 Test Dedupe');
    const created = await service.addManualBoardMember(brf.id, {
      name: 'Frida Falk',
      role: 'LEDAMOT',
      phone: '0701234567',
    });

    const result = await service.setBoardMemberManualContact(created.id, {
      type: 'PHONE',
      value: '070-123 45 67', // samma nummer, annan formattering
      sourceLabel: 'Skulle INTE skrivas - redan samma värde',
    });

    expect(result.phone).toBe('0701234567'); // ordagrant oförändrat
    // Ingen ny källa registrerad - kontaktmetoden är fortfarande den
    // ursprungliga (satt av addManualBoardMember), inte omskriven.
    expect(result.contactSourceLabel).toBeNull();
  });

  it('setBoardMemberManualContact: ett genuint ÄNDRAT värde skriver normalt (skiljer sig från dedupe-fallet)', async () => {
    const brf = await createTestBrf('BRF-142 Test Genuin Ändring');
    const created = await service.addManualBoardMember(brf.id, {
      name: 'Gustav Gren',
      role: 'LEDAMOT',
      phone: '0701234567',
    });

    const result = await service.setBoardMemberManualContact(created.id, {
      type: 'PHONE',
      value: '0709999999',
      sourceLabel: 'Ny, korrigerad uppgift',
    });

    expect(result.phone).toBe('0709999999');
    expect(result.contactMethod).toBe('MANUAL_EXTERNAL_LOOKUP');
    expect(result.contactSourceLabel).toBe('Ny, korrigerad uppgift');
  });

  it('setBoardMemberManualContact: tomt värde avvisas', async () => {
    const brf = await createTestBrf('BRF-142 Test Tomt Värde');
    const created = await service.addManualBoardMember(brf.id, {
      name: 'Hanna Holm',
      role: 'LEDAMOT',
    });
    await expect(
      service.setBoardMemberManualContact(created.id, {
        type: 'EMAIL',
        value: '   ',
      }),
    ).rejects.toThrow();
  });

  it('automatisk webbcrawl (upsertBoardMember) skriver personKey alltid, och contactMethod ENDAST när ett kontaktvärde faktiskt hittades', async () => {
    const brf = await createTestBrf('BRF-142 Test Automatisk');
    // Samma minimala, redan bevisat fungerande fixturform som
    // board-contact-021c.integration.spec.ts använder ("Roll: Namn", ingen
    // samlokaliserad kontaktuppgift här) - denna sprint testar INTE
    // extraktionsmotorns egna samlokaliseringsregler (redan täckta av
    // BRF-021C:s tester), bara att BRF-142s NYA fält (personKey/
    // contactMethod) trådas igenom korrekt oavsett vad extraktorn hittar.
    const html = '<html><body><p>Ordförande: Ingrid Ivarsson</p></body></html>';
    const candidate = await prisma.externalSourceCandidate.create({
      data: {
        brfId: brf.id,
        url: 'https://example-142.invalid/styrelse',
        domain: 'example-142.invalid',
        kind: 'BRF_WEBSITE',
        discoveryMethod: 'MANUAL',
        status: 'CRAWLED',
        identityConfidence: 'HIGH',
      },
    });
    const fetchingService = new BoardContactService(prisma, {
      fetch: (url: string) => {
        if (url !== candidate.url) {
          return Promise.reject(new Error(`Oväntad URL i testet: ${url}`));
        }
        return Promise.resolve({
          finalUrl: url,
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from(html, 'utf-8'),
        });
      },
    } as unknown as SafeHttpClient);
    await fetchingService.runSearch(brf.id);

    const members = await prisma.boardMember.findMany({
      where: { brfId: brf.id },
    });
    const found = members.find((m) => m.name.includes('Ingrid'));
    expect(found).toBeDefined();
    if (found) {
      expect(found.personKey).toBe(computePersonKey(found.name));
      // Fixturen innehåller ingen samlokaliserad kontaktuppgift -
      // contactMethod ska då vara null, ALDRIG gissad/satt ändå.
      expect(found.phone).toBeNull();
      expect(found.email).toBeNull();
      expect(found.contactMethod).toBeNull();
    }
  });
});
