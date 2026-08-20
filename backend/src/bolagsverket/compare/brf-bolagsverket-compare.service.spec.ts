import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BrfBolagsverketReader,
  BrfForComparisonRow,
  compareBrfByIdWithBolagsverket,
} from './brf-bolagsverket-compare.service';

const LOCAL_BRF: BrfForComparisonRow = {
  id: 'brf-1',
  name: 'HSB Brf Kallkällan i Göteborg',
  organisationNumber: '757200-9186',
  municipality: 'Göteborg',
  correspondenceCareOf: null,
  correspondenceStreet: null,
  correspondencePostalCode: null,
  correspondencePostalCity: null,
  registeredAt: null,
  organisationForm: null,
  status: null,
  businessDescription: null,
};

const FETCHED_AT = new Date('2026-08-17T06:15:00.000Z');

interface StoredSnapshotFixture {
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
  fetchedAt: Date;
}

function snapshot(
  overrides: Partial<StoredSnapshotFixture> = {},
): StoredSnapshotFixture {
  return {
    organisationNumber: '7572009186',
    name: 'HSB Brf Kallkällan i Göteborg',
    organisationForm: null,
    status: null,
    businessDescription: null,
    correspondenceCareOf: null,
    correspondenceStreet: null,
    correspondencePostalCode: null,
    correspondencePostalCity: null,
    registeredAt: null,
    fetchedAt: FETCHED_AT,
    ...overrides,
  };
}

function makeReader(
  brf: BrfForComparisonRow | null,
  snap: StoredSnapshotFixture | null,
): BrfBolagsverketReader {
  return {
    brf: { findUnique: jest.fn().mockResolvedValue(brf) },
    bolagsverketOrganisation: { findUnique: jest.fn().mockResolvedValue(snap) },
  };
}

describe('compareBrfByIdWithBolagsverket', () => {
  it('kastar NotFoundException om BRF:en inte finns lokalt - läser ingen snapshot', async () => {
    const reader = makeReader(null, null);
    await expect(
      compareBrfByIdWithBolagsverket(reader, 'saknas'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(reader.bolagsverketOrganisation.findUnique).not.toHaveBeenCalled();
  });

  it('kastar UnprocessableEntityException om BRF:en saknar organisationsnummer', async () => {
    const reader = makeReader({ ...LOCAL_BRF, organisationNumber: null }, null);
    await expect(
      compareBrfByIdWithBolagsverket(reader, 'brf-1'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('returnerar ett tomt, icke-jämfört resultat (INTE ett fel) om ingen snapshot finns ännu', async () => {
    const reader = makeReader(LOCAL_BRF, null);
    const result = await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    expect(result.remoteFetchedAt).toBeNull();
    expect(result.fields).toEqual([]);
    expect(result.identityConflict).toBe(false);
    expect(result.brfId).toBe('brf-1');
  });

  it('gör INGET nätverksanrop - läser bara via readern', async () => {
    const reader = makeReader(LOCAL_BRF, snapshot());
    await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    expect(reader.bolagsverketOrganisation.findUnique).toHaveBeenCalledWith({
      where: { brfId: 'brf-1' },
    });
  });

  it('returnerar en jämförelse utan identitetskonflikt vid en matchande snapshot, med remoteFetchedAt satt', async () => {
    const reader = makeReader(LOCAL_BRF, snapshot());
    const result = await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    expect(result.identityConflict).toBe(false);
    expect(result.remoteFetchedAt).toBe(FETCHED_AT.toISOString());
  });

  it('DIFFERENT identifieras korrekt (namnet skiljer sig mellan Brf och snapshot)', async () => {
    const reader = makeReader(LOCAL_BRF, snapshot({ name: 'Ett annat namn' }));
    const result = await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    const nameField = result.fields.find((f) => f.field === 'name');
    expect(nameField?.status).toBe('DIFFERENT');
  });

  it('REMOTE_ONLY identifieras korrekt (Bolagsverket har ett värde Brf saknar)', async () => {
    const reader = makeReader(
      LOCAL_BRF,
      snapshot({ organisationForm: 'Bostadsrättsförening' }),
    );
    const result = await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    const field = result.fields.find((f) => f.field === 'organisationForm');
    expect(field?.status).toBe('REMOTE_ONLY');
  });

  it('LOCAL_ONLY identifieras korrekt (Brf har ett värde Bolagsverket saknar)', async () => {
    const reader = makeReader(
      { ...LOCAL_BRF, correspondenceCareOf: 'SBC' },
      snapshot({ correspondenceCareOf: null }),
    );
    const result = await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    const field = result.fields.find((f) => f.field === 'correspondenceCareOf');
    expect(field?.status).toBe('LOCAL_ONLY');
  });

  it('defensivt: en (i praktiken omöjlig) snapshot med FEL org.nr flaggas ändå som identitetskonflikt', async () => {
    // I praktiken kan detta aldrig hända - import (se
    // bolagsverket-organisation-import.service.ts) VÄGRAR skriva en
    // snapshot vid identitetskonflikt, så organisationNumber är alltid
    // garanterat identiskt med den lokala BRF:ens. Detta test bevisar bara
    // att jämförelselogiken (compareBrfWithBolagsverket, oförändrad) ändå
    // upptäcker en avvikelse defensivt, om den mot förmodan uppstod.
    const reader = makeReader(
      LOCAL_BRF,
      snapshot({ organisationNumber: '0000000000' }),
    );
    const result = await compareBrfByIdWithBolagsverket(reader, 'brf-1');
    expect(result.identityConflict).toBe(true);
    expect(result.fields).toEqual([]);
  });
});
