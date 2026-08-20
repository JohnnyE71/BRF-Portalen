import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import {
  BolagsverketOrganisationImportTx,
  BolagsverketOrganisationImportWriter,
  importBolagsverketOrganisationSnapshot,
} from './bolagsverket-organisation-import.service';

const NOW = new Date('2026-08-17T06:15:00.000Z');
const CONFIG = { apiBaseUrl: 'https://gw.example/vardefulla-datamangder/v1' };

function baseRemote(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7572017684',
    rawOrganisationNumber: '7572017684',
    name: 'Bostadsrättsföreningen Antennen',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1941-02-28',
    careOf: 'C/o Sveriges Bostadsrättscentrum',
    street: 'Box 226',
    postalCode: '851 04',
    postalCity: 'Sundsvall',
    municipality: null,
    businessDescription: 'Föreningens ändamål...',
    raw: { organisationsnamn: {} },
    ...overrides,
  };
}

function makeWriter(organisationNumber: string | null = '757201-7684') {
  const upsert = jest
    .fn()
    .mockImplementation((args: { create: Record<string, unknown> }) =>
      Promise.resolve({ id: 'snap-1', ...args.create }),
    );
  const sourceCreate = jest.fn().mockResolvedValue({ id: 'source-1' });
  const sourceReferenceCreate = jest
    .fn()
    .mockResolvedValue({ id: 'source-ref-1' });
  const brfFindUnique = jest
    .fn()
    .mockResolvedValue(
      organisationNumber === null
        ? { organisationNumber: null }
        : { organisationNumber },
    );

  const tx: BolagsverketOrganisationImportTx = {
    source: { create: sourceCreate },
    sourceReference: { create: sourceReferenceCreate },
    bolagsverketOrganisation: { upsert },
  };
  const writer: BolagsverketOrganisationImportWriter = {
    brf: { findUnique: brfFindUnique },
    $transaction: (fn) => fn(tx),
  };
  return { writer, upsert, sourceCreate, sourceReferenceCreate, brfFindUnique };
}

describe('importBolagsverketOrganisationSnapshot', () => {
  it('skapar en BolagsverketOrganisation-snapshot vid en lyckad import', async () => {
    const { writer, upsert } = makeWriter();
    const client = {
      getOrganisation: jest.fn().mockResolvedValue(baseRemote()),
    };

    const result = await importBolagsverketOrganisationSnapshot(
      writer,
      client,
      CONFIG,
      'brf-1',
      NOW,
    );

    expect(result).toMatchObject({
      organisationNumber: '7572017684',
      name: 'Bostadsrättsföreningen Antennen',
    });
    expect(upsert).toHaveBeenCalledWith({
      where: { brfId: 'brf-1' },
      create: {
        brfId: 'brf-1',
        organisationNumber: '7572017684',
        name: 'Bostadsrättsföreningen Antennen',
        organisationForm: 'Bostadsrättsförening',
        status: null,
        businessDescription: 'Föreningens ändamål...',
        correspondenceCareOf: 'C/o Sveriges Bostadsrättscentrum',
        correspondenceStreet: 'Box 226',
        correspondencePostalCode: '851 04',
        correspondencePostalCity: 'Sundsvall',
        registeredAt: new Date('1941-02-28'),
        fetchedAt: NOW,
        sourceReferenceId: 'source-ref-1',
      },
      update: {
        organisationNumber: '7572017684',
        name: 'Bostadsrättsföreningen Antennen',
        organisationForm: 'Bostadsrättsförening',
        status: null,
        businessDescription: 'Föreningens ändamål...',
        correspondenceCareOf: 'C/o Sveriges Bostadsrättscentrum',
        correspondenceStreet: 'Box 226',
        correspondencePostalCode: '851 04',
        correspondencePostalCity: 'Sundsvall',
        registeredAt: new Date('1941-02-28'),
        fetchedAt: NOW,
        sourceReferenceId: 'source-ref-1',
      },
    });
  });

  it('en andra import med SAMMA brfId anropar upsert (samma where.brfId) - ingen dubblett skapas', async () => {
    const { writer, upsert } = makeWriter();
    const client = {
      getOrganisation: jest.fn().mockResolvedValue(baseRemote()),
    };

    await importBolagsverketOrganisationSnapshot(
      writer,
      client,
      CONFIG,
      'brf-1',
      NOW,
    );
    await importBolagsverketOrganisationSnapshot(
      writer,
      client,
      CONFIG,
      'brf-1',
      new Date('2026-08-18T06:00:00.000Z'),
    );

    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: { brfId: 'brf-1' } }),
    );
    expect(upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { brfId: 'brf-1' },
        update: expect.objectContaining({
          fetchedAt: new Date('2026-08-18T06:00:00.000Z'),
        }) as unknown,
      }),
    );
  });

  it('rör ALDRIG Brf-raden - writern har ingen brf.update-metod ens tillgänglig', async () => {
    const { writer } = makeWriter();
    const client = {
      getOrganisation: jest.fn().mockResolvedValue(baseRemote()),
    };
    await importBolagsverketOrganisationSnapshot(
      writer,
      client,
      CONFIG,
      'brf-1',
      NOW,
    );
    expect(
      (writer.brf as unknown as Record<string, unknown>).update,
    ).toBeUndefined();
  });

  it('identitetskonflikt: ingen snapshot skrivs (upsert anropas aldrig)', async () => {
    const { writer, upsert } = makeWriter('757201-7684');
    const client = {
      getOrganisation: jest
        .fn()
        .mockResolvedValue(baseRemote({ rawOrganisationNumber: '5560000000' })),
    };

    await expect(
      importBolagsverketOrganisationSnapshot(
        writer,
        client,
        CONFIG,
        'brf-1',
        NOW,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('API-fel: ingen snapshot skrivs (tidigare giltig snapshot lämnas orörd)', async () => {
    const { writer, upsert } = makeWriter();
    const client = {
      getOrganisation: jest
        .fn()
        .mockRejectedValue(
          new BolagsverketApiError('SERVER_ERROR', 'Bolagsverket nere', 500),
        ),
    };

    await expect(
      importBolagsverketOrganisationSnapshot(
        writer,
        client,
        CONFIG,
        'brf-1',
        NOW,
      ),
    ).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('fetchedAt sätts till angivet "now" i både create och update', async () => {
    const { writer, upsert } = makeWriter();
    const client = {
      getOrganisation: jest.fn().mockResolvedValue(baseRemote()),
    };
    await importBolagsverketOrganisationSnapshot(
      writer,
      client,
      CONFIG,
      'brf-1',
      NOW,
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ fetchedAt: NOW }) as unknown,
        update: expect.objectContaining({ fetchedAt: NOW }) as unknown,
      }),
    );
  });

  it('BRF hittas inte -> NotFoundException, ingen skrivning', async () => {
    const { writer, upsert, brfFindUnique } = makeWriter();
    brfFindUnique.mockResolvedValue(null);
    const client = { getOrganisation: jest.fn() };
    await expect(
      importBolagsverketOrganisationSnapshot(
        writer,
        client,
        CONFIG,
        'brf-1',
        NOW,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(client.getOrganisation).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('BRF saknar organisationsnummer -> UnprocessableEntityException, inget nätverksanrop', async () => {
    const { writer } = makeWriter(null);
    const client = { getOrganisation: jest.fn() };
    await expect(
      importBolagsverketOrganisationSnapshot(
        writer,
        client,
        CONFIG,
        'brf-1',
        NOW,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(client.getOrganisation).not.toHaveBeenCalled();
  });

  it('ingen klient/config konfigurerad -> ServiceUnavailableException', async () => {
    const { writer } = makeWriter();
    await expect(
      importBolagsverketOrganisationSnapshot(writer, null, null, 'brf-1', NOW),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
