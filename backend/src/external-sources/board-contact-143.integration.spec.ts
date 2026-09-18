import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardContactService } from './board-contact.service';

/**
 * BRF-143 — bevisar att `listForBrf()`s nya `personContacts` faktiskt
 * återspeglar en riktig, fullständig databasrundtur (skapande av flera
 * historiska rader + en manuell kontaktregistrering via det redan befintliga
 * STEG 12-endpointet från BRF-142) - inte bara den rena enhetstestade
 * logiken i board-member-person-contact.spec.ts.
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
    throw new Error(`NeverFetchSafeHttpClient: oväntat anrop mot ${url}`);
  }
}

describe('BoardContactService.listForBrf() - BRF-143 personContacts', () => {
  let prisma: PrismaService;
  let service: BoardContactService;
  const createdBrfIds: string[] = [];
  const createdDocumentIds: string[] = [];
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BoardContactService(prisma, new NeverFetchSafeHttpClient());
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdDocumentIds.length > 0) {
      await prisma.document.deleteMany({
        where: { id: { in: createdDocumentIds } },
      });
    }
    if (createdSourceIds.length > 0) {
      await prisma.source.deleteMany({
        where: { id: { in: createdSourceIds } },
      });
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

  async function createDocumentSourceReference(
    brfId: string,
    fiscalYear: number,
  ) {
    const source = await prisma.source.create({
      data: { type: 'DOCUMENT', description: 'BRF-143 testkälla' },
    });
    createdSourceIds.push(source.id);
    const document = await prisma.document.create({
      data: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        title: `Årsredovisning ${fiscalYear} (BRF-143-test)`,
        originalFileName: 'test.pdf',
        storagePath: `brf-143-test/${brfId}-${fiscalYear}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 1,
        fileHash: `brf143-${brfId}-${fiscalYear}`,
        fiscalYear,
      },
    });
    createdDocumentIds.push(document.id);
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id, pageNumber: 2 },
    });
    return { document, sourceReference };
  }

  it('grupperar en persons historiska dokumentrader + en aktuell manuell rad, och en STEG 12-registrering syns direkt i den härledda vyn', async () => {
    const brf = await createTestBrf('BRF-143 Test Person A');

    // Historisk rad, årsredovisning 2024.
    const { document: doc2024, sourceReference: sr2024 } =
      await createDocumentSourceReference(brf.id, 2024);
    const historical = await prisma.boardMember.create({
      data: {
        brfId: brf.id,
        name: 'Frida Falk',
        role: 'LEDAMOT',
        personKey: 'frida falk',
        reportingYear: 2024,
        documentId: doc2024.id,
        sourceReferenceId: sr2024.id,
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        startDate: new Date('2023-05-01'),
        endDate: new Date('2024-05-01'),
      },
    });

    // Aktuell, manuellt tillagd rad - samma person, ingen kontakt ännu.
    const current = await service.addManualBoardMember(brf.id, {
      name: 'Frida Falk',
      role: 'ORDFORANDE',
    });
    // Manuellt satt startDate (aktiv mandatperiod) för att entydigt bli "aktuell".
    await prisma.boardMember.update({
      where: { id: current.id },
      data: { startDate: new Date('2025-05-01'), endDate: null },
    });

    const before = await service.listForBrf(brf.id);
    const personBefore = before.personContacts.find(
      (p) => p.name === 'Frida Falk',
    );
    expect(personBefore).toBeDefined();
    expect(personBefore!.currentBoardMemberId).toBe(current.id);
    expect(personBefore!.boardMemberIds.sort()).toEqual(
      [historical.id, current.id].sort(),
    );
    expect(personBefore!.phoneStatus).toBe('NO_CONTACT');

    // STEG 12: manuell kontaktregistrering på den AKTUELLA raden.
    await service.setBoardMemberManualContact(current.id, {
      type: 'PHONE',
      value: '070-123 45 67',
      sourceLabel: 'Manuell sökning (Hitta.se)',
    });

    const after = await service.listForBrf(brf.id);
    const personAfter = after.personContacts.find(
      (p) => p.name === 'Frida Falk',
    );
    expect(personAfter!.phoneStatus).toBe('VERIFIED');
    expect(personAfter!.primaryPhone).toEqual({
      value: '070-123 45 67',
      boardMemberId: current.id,
    });
    // Den historiska raden är HELT oförändrad - kontakten flyttades inte dit.
    const historicalAfter = after.boardMembers.find(
      (m) => m.id === historical.id,
    );
    expect(historicalAfter?.phone).toBeNull();
    expect(personAfter!.boardMemberIds).toContain(historical.id);
  });

  it('två olika personer i samma BRF med motstridiga verifierade telefonnummer ger CONFLICT, ingen primär, ingen tyst overwrite', async () => {
    const brf = await createTestBrf('BRF-143 Test Konflikt');
    const rowA = await service.addManualBoardMember(brf.id, {
      name: 'Gustav Gren',
      role: 'LEDAMOT',
      phone: '070-000 00 01',
    });
    await prisma.boardMember.update({
      where: { id: rowA.id },
      data: { personKey: 'gustav gren' },
    });
    const rowB = await service.addManualBoardMember(brf.id, {
      name: 'Gustav Gren',
      role: 'LEDAMOT',
      phone: '070-000 00 02',
    });
    await prisma.boardMember.update({
      where: { id: rowB.id },
      data: { personKey: 'gustav gren' },
    });

    const result = await service.listForBrf(brf.id);
    const person = result.personContacts.find((p) => p.name === 'Gustav Gren');
    expect(person!.phoneStatus).toBe('CONFLICT');
    expect(person!.primaryPhone).toBeNull();
    expect(person!.phoneCandidates).toHaveLength(2);
  });
});
