import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { ScbContactImportService } from './scb-contact-import.service';
import { ScbBusinessRegistryClient } from '../scb-business-registry/scb-business-registry-client';

/**
 * BRF-023D DEL17-20/30: `ScbContactImportService` mockas ALLTID vid SCB-
 * gränsen (fejkad klient), men kör mot en RIKTIG PrismaService för att
 * verifiera faktisk skrivning/idempotens/proveniens - samma etablerade
 * mönster som övriga `*.integration.spec.ts`-filer i denna katalog.
 */

function fakeClient(fetchCompaniesResult: () => unknown): {
  client: ScbBusinessRegistryClient;
  fetchCompanies: jest.Mock<Promise<unknown>, [Record<string, unknown>]>;
} {
  const fetchCompanies = jest.fn(() =>
    Promise.resolve(fetchCompaniesResult()),
  ) as unknown as jest.Mock<Promise<unknown>, [Record<string, unknown>]>;
  const client = { fetchCompanies } as unknown as ScbBusinessRegistryClient;
  return { client, fetchCompanies };
}

function scbRow(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    OrgNr: '7000000000',
    Företagsnamn: 'Testförening',
    'Säteskommun, kod': '9220',
    Säteskommun: 'Testkommun-KontaktImport',
    Telefon: '019213260',
    'E-post': 'info@testforening.se',
    ...overrides,
  };
}

function luhnFix(nineDigitsPlusAny: string): string {
  const digits = nineDigitsPlusAny.slice(0, 9).split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    let d = digits[i];
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  return nineDigitsPlusAny.slice(0, 9) + String(check);
}

function uniqueOrgNumber(): string {
  const base = String(
    6_900_000_000 + Math.floor(Math.random() * 90_000_000),
  ).padStart(10, '0');
  return luhnFix(base);
}

describe('ScbContactImportService - BRF-023D', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
  }, 30000);

  it('client=null (ej konfigurerat certifikat) ger FAILED, skapar INGET', async () => {
    const service = new ScbContactImportService(prisma, null);
    const result = await service.importSelected(
      [{ organisationNumber: uniqueOrgNumber(), field: 'PHONE' }],
      'Testkommun-KontaktImport',
    );
    expect(result.items[0].outcome).toBe('FAILED');
    expect(result.summary.FAILED).toBe(1);
  });

  it('DEL17: ogiltigt organisationsnummer avvisas innan något SCB-anrop görs', async () => {
    const { client, fetchCompanies } = fakeClient(() => []);
    const service = new ScbContactImportService(prisma, client);
    const result = await service.importSelected(
      [{ organisationNumber: '123', field: 'PHONE' }],
      'Testkommun-KontaktImport',
    );
    expect(result.items[0].outcome).toBe('FAILED');
    expect(fetchCompanies).not.toHaveBeenCalled();
  });

  it('DEL8: SKIPPED_NO_BRF när organisationsnumret inte matchar någon riktig Brf', async () => {
    const orgNumber = uniqueOrgNumber();
    const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
    const service = new ScbContactImportService(prisma, client);
    const result = await service.importSelected(
      [{ organisationNumber: orgNumber, field: 'PHONE' }],
      'Testkommun-KontaktImport',
    );
    expect(result.items[0].outcome).toBe('SKIPPED_NO_BRF');
    expect(result.items[0].brfId).toBeNull();
  });

  it('DEL3/13/14/15/17: CREATED skapar en BRF_GENERAL/UNVERIFIED/INFERRED-rad med SCB-proveniens, aldrig BOARD_ROLE/MANAGING_AGENT', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Import testförening',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-KontaktImport',
      },
    });
    try {
      const { client, fetchCompanies } = fakeClient(() => [
        scbRow({ OrgNr: orgNumber }),
      ]);
      const service = new ScbContactImportService(prisma, client);
      const result = await service.importSelected(
        [
          { organisationNumber: orgNumber, field: 'PHONE' },
          { organisationNumber: orgNumber, field: 'EMAIL' },
        ],
        'Testkommun-KontaktImport',
      );

      expect(result.items[0].outcome).toBe('CREATED');
      expect(result.items[1].outcome).toBe('CREATED');
      // DEL7 (återanvänt via samma "en fetch per org"-princip som preview): EN fetch för båda fälten på samma org.
      expect(fetchCompanies).toHaveBeenCalledTimes(1);

      const contacts = await prisma.brfContact.findMany({
        where: { brfId: brf.id },
        include: { sourceReference: { include: { source: true } } },
      });
      expect(contacts).toHaveLength(2);
      for (const contact of contacts) {
        expect(contact.category).toBe('BRF_GENERAL');
        expect(contact.dataQuality).toBe('INFERRED');
        expect(contact.verificationStatus).toBe('UNVERIFIED');
        expect(contact.managingAgentId).toBeNull();
        expect(contact.role).toBeNull();
        expect(contact.sourceReference.source.type).toBe('EXTERNAL_API');
        expect(contact.sourceReference.source.description).toContain(
          'SCB Företagsregister',
        );
      }
      const phoneRow = contacts.find((c) => c.phone !== null);
      const emailRow = contacts.find((c) => c.email !== null);
      expect(phoneRow?.phone).toBe('019213260');
      expect(emailRow?.email).toBe('info@testforening.se');

      const boardMemberCount = await prisma.boardMember.count({
        where: { brfId: brf.id },
      });
      expect(boardMemberCount).toBe(0);
    } finally {
      await prisma.brfContact.deleteMany({ where: { brfId: brf.id } });
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('DEL19: idempotent - samma värde importerat två gånger skapar INGEN dubblett', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Import idempotent-testförening',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-KontaktImport',
      },
    });
    try {
      const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
      const service = new ScbContactImportService(prisma, client);

      const first = await service.importSelected(
        [{ organisationNumber: orgNumber, field: 'PHONE' }],
        'Testkommun-KontaktImport',
      );
      expect(first.items[0].outcome).toBe('CREATED');

      const second = await service.importSelected(
        [{ organisationNumber: orgNumber, field: 'PHONE' }],
        'Testkommun-KontaktImport',
      );
      expect(second.items[0].outcome).toBe('ALREADY_EXISTS');

      const count = await prisma.brfContact.count({ where: { brfId: brf.id } });
      expect(count).toBe(1);
    } finally {
      await prisma.brfContact.deleteMany({ where: { brfId: brf.id } });
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('DEL13/20: ett avvikande SCB-värde skriver ALDRIG över en befintlig kontakt - skapar en NY, ytterligare rad', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Import different-value-testförening',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-KontaktImport',
      },
    });
    const source = await prisma.source.create({
      data: {
        type: 'MANUAL_ENTRY',
        description: 'Testkälla',
        capturedAt: new Date(),
      },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id },
    });
    const existingContact = await prisma.brfContact.create({
      data: {
        brfId: brf.id,
        category: 'BRF_GENERAL',
        email: 'gammal-adress@testforening.se',
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });
    try {
      const { client } = fakeClient(() => [
        scbRow({ OrgNr: orgNumber, 'E-post': 'ny-adress@testforening.se' }),
      ]);
      const service = new ScbContactImportService(prisma, client);
      const result = await service.importSelected(
        [{ organisationNumber: orgNumber, field: 'EMAIL' }],
        'Testkommun-KontaktImport',
      );
      expect(result.items[0].outcome).toBe('CREATED');

      const contacts = await prisma.brfContact.findMany({
        where: { brfId: brf.id },
      });
      expect(contacts).toHaveLength(2);
      const untouchedOld = contacts.find((c) => c.id === existingContact.id);
      expect(untouchedOld?.email).toBe('gammal-adress@testforening.se');
      expect(untouchedOld?.verificationStatus).toBe('VERIFIED');
    } finally {
      await prisma.brfContact.deleteMany({ where: { brfId: brf.id } });
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('DEL5/17/26: AMBIGUOUS/INVALID-värden importeras ALDRIG - SKIPPED_INVALID', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Import invalid-testförening',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-KontaktImport',
      },
    });
    try {
      const { client } = fakeClient(() => [
        scbRow({
          OrgNr: orgNumber,
          Telefon: '0583-123 45, 070-123 45 67',
          'E-post': 'inte-en-adress',
        }),
      ]);
      const service = new ScbContactImportService(prisma, client);
      const result = await service.importSelected(
        [
          { organisationNumber: orgNumber, field: 'PHONE' },
          { organisationNumber: orgNumber, field: 'EMAIL' },
        ],
        'Testkommun-KontaktImport',
      );
      expect(result.items[0].outcome).toBe('SKIPPED_INVALID');
      expect(result.items[1].outcome).toBe('SKIPPED_INVALID');
      const count = await prisma.brfContact.count({ where: { brfId: brf.id } });
      expect(count).toBe(0);
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('SCB-BRF-146 STEG 17/20: org.nr matchar en Brf i en ANNAN kommun ⇒ SKIPPED_MUNICIPALITY_CONFLICT, INGEN BrfContact skapas', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Import municipality-conflict-testförening',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-EnAnnanKommun',
      },
    });
    try {
      const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
      const service = new ScbContactImportService(prisma, client);
      const result = await service.importSelected(
        [{ organisationNumber: orgNumber, field: 'PHONE' }],
        'Testkommun-KontaktImport',
      );
      expect(result.items[0].outcome).toBe('SKIPPED_MUNICIPALITY_CONFLICT');
      expect(result.items[0].brfId).toBe(brf.id);
      const count = await prisma.brfContact.count({ where: { brfId: brf.id } });
      expect(count).toBe(0);
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('SCB-BRF-146 STEG 11/32: två Brf delar samma normaliserade org.nr ⇒ SKIPPED_DUPLICATE_ORG_NUMBER, INGEN BrfContact skapas för någon av dem', async () => {
    const orgNumber = uniqueOrgNumber();
    const brfA = await prisma.brf.create({
      data: {
        name: 'Import-dubblett A',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-KontaktImport',
      },
    });
    const brfB = await prisma.brf.create({
      data: {
        name: 'Import-dubblett B',
        organisationNumber: `${orgNumber.slice(0, 6)}-${orgNumber.slice(6)}`,
        municipality: 'Testkommun-KontaktImport',
      },
    });
    try {
      const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
      const service = new ScbContactImportService(prisma, client);
      const result = await service.importSelected(
        [{ organisationNumber: orgNumber, field: 'PHONE' }],
        'Testkommun-KontaktImport',
      );
      expect(result.items[0].outcome).toBe('SKIPPED_DUPLICATE_ORG_NUMBER');
      expect(result.items[0].brfId).toBeNull();
      const countA = await prisma.brfContact.count({
        where: { brfId: brfA.id },
      });
      const countB = await prisma.brfContact.count({
        where: { brfId: brfB.id },
      });
      expect(countA).toBe(0);
      expect(countB).toBe(0);
    } finally {
      await prisma.brf.delete({ where: { id: brfA.id } });
      await prisma.brf.delete({ where: { id: brfB.id } });
    }
  });
});
