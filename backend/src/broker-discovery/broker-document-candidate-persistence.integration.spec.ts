import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { PrismaModule } from '../prisma/prisma.module';
import { persistBrokerDocumentReferences } from './broker-document-candidate-persistence';
import type { BrokerDocumentFinding } from './broker-document-classification';
import type { ListingBrfMatch } from './bjurfors-brf-matching';

/**
 * BRF-115 §3/§15: en explicit dokumentreferens på en mäklarannons blir EN
 * persistent DocumentCandidate - även när PDF:en är robots-blockerad;
 * omkörning ger samma kandidat med uppdaterat lastSeenAt (aldrig dubblett,
 * aldrig överskrivet discoveredAt); svag/fel identitet ger 0 rader.
 */
const RUN = `brf115-${Date.now()}-${process.pid}`;

describe('BRF-115 persistBrokerDocumentReferences (integration)', () => {
  let prisma: PrismaService;
  const brfIds: string[] = [];
  let seq = 0;
  const RUN_DIGITS = String(Date.now()).slice(-6);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
  });

  afterAll(async () => {
    if (brfIds.length) {
      await prisma.documentCandidate.deleteMany({
        where: { brfId: { in: brfIds } },
      });
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    await prisma.$disconnect();
  });

  async function makeBrf(suffix: string) {
    const brf = await prisma.brf.create({
      data: {
        name: `Brf Mäklartest ${suffix} ${RUN}`,
        organisationNumber: `769${RUN_DIGITS}${(seq += 1)}`,
        municipality: 'Testkommun',
      },
    });
    brfIds.push(brf.id);
    return brf;
  }

  const doc = (
    url: string,
    label: string,
    fiscalYear: number | null,
    blocked: boolean,
  ): BrokerDocumentFinding => ({
    url,
    label,
    documentType: 'ANNUAL_REPORT',
    fiscalYear,
    ageOutcome: fiscalYear ? 'ELIGIBLE' : 'UNKNOWN_YEAR',
    access: blocked
      ? 'DOCUMENT_FOUND_BUT_BLOCKED'
      : 'DOCUMENT_FOUND_ACCESSIBLE',
    reason: blocked ? 'robots' : 'ok',
  });
  const match = (
    brf: { id: string; name: string },
    level: ListingBrfMatch['level'],
  ): ListingBrfMatch => ({
    brf: {
      id: brf.id,
      name: brf.name,
      organisationNumber: null,
      correspondenceStreet: null,
      correspondencePostalCode: null,
      correspondencePostalCity: null,
    },
    level,
    method: 'STATED_NAME_ONLY',
    reasons: ['test'],
  });

  it('BLOCKED_BY_ROBOTS-referens persisteras med provider/discoveryMethod BROKER; omkörning uppdaterar lastSeenAt utan dubblett och utan att röra discoveredAt', async () => {
    const brf = await makeBrf('a');
    const url = `https://www.lundin.se/fil/pdf/_F_${RUN}_1`;
    const listing = {
      url: `https://www.lundin.se/beskrivning/OBJ${RUN}/testgatan-1`,
      status: 'ACTIVE',
      primaryMatch: match(brf, 'HIGH'),
      documents: [doc(url, `Årsredovisning 2025 - ${brf.name}`, 2025, true)],
    };
    const warnings: string[] = [];
    const t1 = new Date('2026-09-07T10:00:00Z');
    const first = await persistBrokerDocumentReferences(
      prisma,
      'LUNDIN',
      listing,
      brf.id,
      warnings,
      t1,
    );
    expect(first).toMatchObject({ written: 1, created: 1, updated: 0 });
    const row1 = await prisma.documentCandidate.findUniqueOrThrow({
      where: { brfId_url: { brfId: brf.id, url } },
    });
    expect(row1).toMatchObject({
      provider: 'LUNDIN',
      discoveryMethod: 'BROKER',
      fetchStatus: 'BLOCKED_BY_ROBOTS',
      suggestedDocumentType: 'ANNUAL_REPORT',
      suggestedFiscalYear: 2025,
      identityConfidence: 'HIGH',
      sourcePageUrl: listing.url,
      status: 'PENDING',
    });
    expect(row1.lastSeenAt?.toISOString()).toBe(t1.toISOString());

    const t2 = new Date('2026-09-08T10:00:00Z');
    const second = await persistBrokerDocumentReferences(
      prisma,
      'LUNDIN',
      listing,
      brf.id,
      warnings,
      t2,
    );
    expect(second).toMatchObject({ written: 1, created: 0, updated: 1 });
    expect(
      await prisma.documentCandidate.count({ where: { brfId: brf.id } }),
    ).toBe(1);
    const row2 = await prisma.documentCandidate.findUniqueOrThrow({
      where: { brfId_url: { brfId: brf.id, url } },
    });
    expect(row2.id).toBe(row1.id);
    expect(row2.lastSeenAt?.toISOString()).toBe(t2.toISOString());
    expect(row2.discoveredAt.toISOString()).toBe(
      row1.discoveredAt.toISOString(),
    );
    expect(warnings).toEqual([]);
  });

  it('negativ: svag identitet (LOW), MEDIUM utan målskopning, eller annan BRF än målet -> 0 kandidater', async () => {
    const brf = await makeBrf('b');
    const other = await makeBrf('c');
    const base = {
      url: `https://www.lundin.se/beskrivning/OBJ${RUN}/annan-2`,
      status: 'ACTIVE',
      documents: [
        doc(
          `https://www.lundin.se/fil/pdf/_F_${RUN}_2`,
          'Årsredovisning 2025',
          2025,
          true,
        ),
      ],
    };
    const w: string[] = [];
    expect(
      (
        await persistBrokerDocumentReferences(
          prisma,
          'LUNDIN',
          { ...base, primaryMatch: match(brf, 'LOW') },
          brf.id,
          w,
        )
      ).written,
    ).toBe(0);
    expect(
      (
        await persistBrokerDocumentReferences(
          prisma,
          'LUNDIN',
          { ...base, primaryMatch: match(brf, 'MEDIUM') },
          undefined,
          w,
        )
      ).written,
    ).toBe(0);
    expect(
      (
        await persistBrokerDocumentReferences(
          prisma,
          'LUNDIN',
          { ...base, primaryMatch: match(other, 'HIGH') },
          brf.id,
          w,
        )
      ).written,
    ).toBe(0);
    expect(
      (
        await persistBrokerDocumentReferences(
          prisma,
          'LUNDIN',
          { ...base, primaryMatch: null },
          brf.id,
          w,
        )
      ).written,
    ).toBe(0);
    expect(
      await prisma.documentCandidate.count({
        where: { brfId: { in: [brf.id, other.id] } },
      }),
    ).toBe(0);
    // MEDIUM MED målskopning på rätt BRF räcker (Deep Check riktade körningen mot föreningen).
    expect(
      (
        await persistBrokerDocumentReferences(
          prisma,
          'LUNDIN',
          { ...base, primaryMatch: match(brf, 'MEDIUM') },
          brf.id,
          w,
        )
      ).written,
    ).toBe(1);
  });
});
