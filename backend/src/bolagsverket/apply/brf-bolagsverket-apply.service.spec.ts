import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApplyTx,
  BrfBolagsverketApplyWriter,
  applyBolagsverketFields,
} from './brf-bolagsverket-apply.service';

const LOCAL_BRF = {
  id: 'brf-1',
  name: 'Brf Antennen',
  organisationNumber: '757201-7684',
  municipality: 'Göteborg',
  correspondenceCareOf: 'SBC',
  correspondenceStreet: 'Box 226',
  correspondencePostalCode: '851 04',
  correspondencePostalCity: 'Sundsvall',
  registeredAt: new Date('1941-02-28'),
  organisationForm: null,
  status: null,
  businessDescription: 'Redan känd lokal beskrivning',
};

interface SnapshotFixture {
  organisationNumber: string;
  name: string | null;
  organisationForm: string | null;
  status: string | null;
  businessDescription: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  registeredAt: Date | null;
  sourceReferenceId: string | null;
}

function snapshotFixture(
  overrides: Partial<SnapshotFixture> = {},
): SnapshotFixture {
  return {
    organisationNumber: '7572017684',
    name: 'Brf Antennen',
    organisationForm: null,
    status: null,
    businessDescription: null,
    correspondenceCareOf: 'SBC',
    correspondenceStreet: 'Box 226',
    correspondencePostalCode: '851 04',
    correspondencePostalCity: 'Sundsvall',
    registeredAt: new Date('1941-02-28'),
    sourceReferenceId: 'sourceref-1',
    ...overrides,
  };
}

/** Byggd exakt som ett riktigt Prisma.$transaction beter sig: kör callbacken mot `tx`, returnerar/kastar precis vad callbacken gör. */
function makeWriter(
  localBrf: Record<string, unknown> | null,
  snapshot: SnapshotFixture | null = snapshotFixture(),
  txOverrides: Partial<ApplyTx> = {},
): { writer: BrfBolagsverketApplyWriter; tx: ApplyTx } {
  const tx: ApplyTx = {
    brf: { update: jest.fn().mockResolvedValue(undefined) },
    brfFieldEvidence: { createMany: jest.fn().mockResolvedValue(undefined) },
    ...txOverrides,
  };
  const writer: BrfBolagsverketApplyWriter = {
    brf: { findUnique: jest.fn().mockResolvedValue(localBrf) },
    bolagsverketOrganisation: {
      findUnique: jest.fn().mockResolvedValue(snapshot),
    },
    $transaction: jest.fn((fn: (tx: ApplyTx) => Promise<unknown>) =>
      fn(tx),
    ) as unknown as BrfBolagsverketApplyWriter['$transaction'],
  };
  return { writer, tx };
}

describe('applyBolagsverketFields', () => {
  it('applicerar ett DIFFERENT-fält (skiljer sig lokalt/fjärran) - läst från snapshoten, inget nätverksanrop', async () => {
    const { writer, tx } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({
        correspondenceCareOf: 'C/o Sveriges Bostadsrättscentrum',
      }),
    );

    const result = await applyBolagsverketFields(writer, 'brf-1', [
      'correspondenceCareOf',
    ]);

    expect(result.appliedFields).toEqual([
      {
        field: 'correspondenceCareOf',
        previousValue: 'SBC',
        newValue: 'C/o Sveriges Bostadsrättscentrum',
      },
    ]);
    expect(result.skippedFields).toEqual([]);
    expect(tx.brf.update).toHaveBeenCalledWith({
      where: { id: 'brf-1' },
      data: { correspondenceCareOf: 'C/o Sveriges Bostadsrättscentrum' },
    });
  });

  it('applicerar ett REMOTE_ONLY-fält (saknas lokalt, finns i snapshoten)', async () => {
    const { writer, tx } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({ organisationForm: 'Bostadsrättsförening' }),
    );

    const result = await applyBolagsverketFields(writer, 'brf-1', [
      'organisationForm',
    ]);

    expect(result.appliedFields).toEqual([
      {
        field: 'organisationForm',
        previousValue: null,
        newValue: 'Bostadsrättsförening',
      },
    ]);
    expect(tx.brfFieldEvidence.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          fieldName: 'ORGANISATION_FORM',
          valueText: 'Bostadsrättsförening',
          valueDate: null,
          dataQuality: 'VERIFIED',
          sourceReferenceId: 'sourceref-1',
        }),
      ],
    });
  });

  it('SAME-fält (identiskt lokalt/fjärran) förändras inte funktionellt - previousValue === newValue', async () => {
    // Väljs normalt aldrig av UI:t (SAME visar ingen checkbox), men backend
    // ska hantera det säkert om det ändå skickas: värdet är redan korrekt,
    // så ingen MENINGSFULL ändring sker.
    const { writer } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({ correspondenceStreet: 'Box 226' }),
    );

    const result = await applyBolagsverketFields(writer, 'brf-1', [
      'correspondenceStreet',
    ]);

    expect(result.appliedFields).toEqual([
      {
        field: 'correspondenceStreet',
        previousValue: 'Box 226',
        newValue: 'Box 226',
      },
    ]);
  });

  it('BOTH_EMPTY-fält (tomt på båda håll) hoppas över - ingen skrivning', async () => {
    const { writer, tx } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({ status: null }),
    ); // LOCAL_BRF.status är också null

    const result = await applyBolagsverketFields(writer, 'brf-1', ['status']);

    expect(result.appliedFields).toEqual([]);
    expect(result.skippedFields).toEqual(['status']);
    expect(writer.$transaction).not.toHaveBeenCalled();
    expect(tx.brf.update).not.toHaveBeenCalled();
  });

  it('LOCAL_ONLY-fält (lokalt värde finns, snapshoten saknar) raderas ALDRIG - lokalt värde behålls', async () => {
    // businessDescription finns lokalt men snapshoten har null här.
    const { writer, tx } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({ businessDescription: null }),
    );

    const result = await applyBolagsverketFields(writer, 'brf-1', [
      'businessDescription',
    ]);

    expect(result.appliedFields).toEqual([]);
    expect(result.skippedFields).toEqual(['businessDescription']);
    expect(tx.brf.update).not.toHaveBeenCalled();
  });

  it('endast markerade fält uppdateras - andra avvikande fält lämnas orörda', async () => {
    const { writer, tx } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({
        correspondenceCareOf: 'Annat c/o',
        correspondencePostalCity: 'ANNAN STAD', // skiljer sig också, men INTE begärt
      }),
    );

    const result = await applyBolagsverketFields(writer, 'brf-1', [
      'correspondenceCareOf',
    ]);

    expect(result.appliedFields.map((f) => f.field)).toEqual([
      'correspondenceCareOf',
    ]);
    // Exakt EN nyckel skrivs - correspondencePostalCity (som också skiljer
    // sig i snapshoten) fick inte plats i data trots att den avviker, eftersom
    // den aldrig begärdes.
    expect(tx.brf.update).toHaveBeenCalledWith({
      where: { id: 'brf-1' },
      data: { correspondenceCareOf: 'Annat c/o' },
    });
  });

  it('nekar okända/otillåtna fältnamn - INGEN läsning av snapshot eller skrivning görs', async () => {
    const { writer } = makeWriter(LOCAL_BRF);

    await expect(
      applyBolagsverketFields(writer, 'brf-1', [
        'apartmentCount',
        'correspondenceCareOf',
      ]),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(writer.bolagsverketOrganisation.findUnique).not.toHaveBeenCalled();
    expect(writer.$transaction).not.toHaveBeenCalled();
  });

  it('frontend kan INTE injicera egna fjärrvärden - endast värdet i den lagrade snapshoten skrivs', async () => {
    // "Värdet" som skulle kunna smygas med om fields vore ett värde-objekt
    // finns inte i vårt gränssnitt (fields: string[]) - detta bevisar att
    // den skrivna datan alltid kommer från snapshoten (den verifierade
    // källan), aldrig från anropets input utöver fältnamnen.
    const { writer, tx } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({
        correspondenceCareOf: 'Bekräftat äkta Bolagsverket-värde',
      }),
    );

    await applyBolagsverketFields(writer, 'brf-1', ['correspondenceCareOf']);

    expect(tx.brf.update).toHaveBeenCalledWith({
      where: { id: 'brf-1' },
      data: { correspondenceCareOf: 'Bekräftat äkta Bolagsverket-värde' },
    });
  });

  it('transaction-fel (t.ex. evidensskrivning misslyckas) propagerar - hela anropet avvisas', async () => {
    const { writer } = makeWriter(
      LOCAL_BRF,
      snapshotFixture({ correspondenceCareOf: 'Nytt värde' }),
      {
        brfFieldEvidence: {
          createMany: jest
            .fn()
            .mockRejectedValue(new Error('DB-fel mitt i transaktionen')),
        },
      },
    );

    await expect(
      applyBolagsverketFields(writer, 'brf-1', ['correspondenceCareOf']),
    ).rejects.toThrow('DB-fel mitt i transaktionen');
  });

  it('ingen snapshot har hämtats ännu -> UnprocessableEntityException, ingen transaktion', async () => {
    const { writer } = makeWriter(LOCAL_BRF, null);

    await expect(
      applyBolagsverketFields(writer, 'brf-1', ['correspondenceCareOf']),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(writer.$transaction).not.toHaveBeenCalled();
  });

  it('kastar NotFoundException om BRF:en inte finns', async () => {
    const { writer } = makeWriter(null);
    await expect(
      applyBolagsverketFields(writer, 'saknas', ['correspondenceCareOf']),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
