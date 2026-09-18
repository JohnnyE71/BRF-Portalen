import 'dotenv/config';
import {
  classifyLegacyBrf,
  computeDiffs,
  LegacyBrfRow,
} from '../legacy-official-data-refresh-logic';
import { PrismaService } from '../../prisma/prisma.service';
import { createBolagsverketSource } from '../../bolagsverket/provenance/bolagsverket-source';
import {
  BrfFieldName,
  DataQuality,
  SourceType,
} from '../../../generated/prisma/client';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';

/**
 * BRF-084A DEL 17: regressionstester. Ren klassificeringslogik (#1-6, #9,
 * #10, #13) testas utan databas/nätverk (samma mönster som BRF-083 SPÅR
 * B:s tester). Provenance/idempotens/Brf-count-invarianten (#7, #8, #11,
 * #12, #14) testas mot dev-databasen med samma skriv-mönster CLI:t
 * använder.
 */

function row(overrides: Partial<LegacyBrfRow> = {}): LegacyBrfRow {
  return {
    id: 'brf-1',
    organisationNumber: '7696000001',
    name: 'Brf Gammalvägen',
    correspondenceStreet: 'Gammalvägen 3',
    correspondencePostalCode: '41103',
    correspondencePostalCity: 'Göteborg',
    correspondenceCareOf: null,
    organisationForm: 'Bostadsrättsförening',
    status: null,
    ...overrides,
  };
}

function org(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7696000001',
    rawOrganisationNumber: '7696000001',
    name: 'Brf Gammalvägen',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '2001-01-01',
    careOf: null,
    street: 'Gammalvägen 3',
    postalCode: '41103',
    postalCity: 'Göteborg',
    municipality: 'Göteborg',
    businessDescription: null,
    raw: { organisationsform: { kod: 'BRF' } },
    ...overrides,
  };
}

describe('legacy-official-data-refresh: ren klassificeringslogik', () => {
  // #1
  it('org.nr identity match (rawOrganisationNumber matchar) -> ingen IDENTITY_CONFLICT', () => {
    const result = classifyLegacyBrf(row(), '7696000001', org(), null);
    expect(result.group).not.toBe('IDENTITY_CONFLICT');
  });

  // #2
  it('identity conflict blockerar - IDENTITY_CONFLICT, 0 diffs, DO_NOT_UPDATE', () => {
    const result = classifyLegacyBrf(
      row(),
      '7696000001',
      org({ rawOrganisationNumber: '9999999999' }),
      null,
    );
    expect(result.group).toBe('IDENTITY_CONFLICT');
    expect(result.diffs).toHaveLength(0);
  });

  // #3
  it('officiellt värde som skiljer sig ersätter legacy-värdet i diffen', () => {
    const result = classifyLegacyBrf(
      row({ correspondenceStreet: 'Gammalvägen 3' }),
      '7696000001',
      org({ street: 'Nyvägen 17' }),
      null,
    );
    expect(result.group).toBe('SAFE_TO_UPDATE');
    expect(result.diffs).toContainEqual({
      field: 'correspondenceStreet',
      currentValue: 'Gammalvägen 3',
      officialValue: 'Nyvägen 17',
    });
  });

  // #4
  it('tomt/null officiellt värde skriver ALDRIG över ett befintligt värde', () => {
    const diffs = computeDiffs(
      row({ correspondenceCareOf: 'c/o Andersson' }),
      org({ careOf: null }),
    );
    expect(
      diffs.find((d) => d.field === 'correspondenceCareOf'),
    ).toBeUndefined();
  });

  it('tomt officiellt värde skriver INTE över även när nuvarande värde är null (inget att ersätta med)', () => {
    const diffs = computeDiffs(
      row({ correspondenceCareOf: null }),
      org({ careOf: '' }),
    );
    expect(
      diffs.find((d) => d.field === 'correspondenceCareOf'),
    ).toBeUndefined();
  });

  // #5
  it('allowlistan förhindrar orelaterade fält - organisationNumber ingår ALDRIG i en diff', () => {
    const diffs = computeDiffs(row(), org({ name: 'Ett helt annat namn' }));
    expect(
      diffs.every((d) => (d.field as string) !== 'organisationNumber'),
    ).toBe(true);
  });

  // #6
  it('organisationNumber är immutable - classifyLegacyBrf producerar aldrig en diff för det', () => {
    const result = classifyLegacyBrf(
      row(),
      '7696000001',
      org({ name: 'Nytt namn', street: 'Ny gata 1' }),
      null,
    );
    expect(result.diffs.map((d) => d.field)).not.toContain(
      'organisationNumber',
    );
  });

  it('NOT_BRF (Bolagsverket anger annan juridisk form) -> NEEDS_REVIEW, ALDRIG auto-uppdaterad', () => {
    const result = classifyLegacyBrf(
      row(),
      '7696000001',
      org({ raw: { organisationsform: { kod: 'EK' } } }),
      null,
    );
    expect(result.group).toBe('NEEDS_REVIEW');
    expect(result.diffs).toHaveLength(0);
  });

  it('namnkonflikt (helt olika namn) -> NEEDS_REVIEW, ingen automatisk uppdatering av NÅGOT fält', () => {
    const result = classifyLegacyBrf(
      row({ name: 'Brf Solstrålen' }),
      '7696000001',
      org({ name: 'Helt Orelaterat Namn AB' }),
      null,
    );
    expect(result.group).toBe('NEEDS_REVIEW');
    expect(result.diffs).toHaveLength(0);
  });

  // #9
  it('INACTIVE (org.status satt) rapporteras separat - 0 fält uppdateras, raderas inte (radering testas inte här, ren funktion rör aldrig DB)', () => {
    const result = classifyLegacyBrf(
      row(),
      '7696000001',
      org({ status: 'Avregistrerad - konkurs' }),
      null,
    );
    expect(result.group).toBe('INACTIVE');
    expect(result.diffs).toHaveLength(0);
  });

  // #10: SCB används ALDRIG i denna modul - strukturellt garanterat genom
  // att `classifyLegacyBrf`/`computeDiffs` endast tar en `BolagsverketOrganisation`
  // som indata, ingen SCB-typ existerar i denna fils typsystem alls.
  it('DEL 10: status härleds UTESLUTANDE från Bolagsverkets org.status, aldrig något SCB-fält (inget SCB-typ finns i indata)', () => {
    const diffs = computeDiffs(
      row({ status: null }),
      org({ status: 'Avregistrerad - likvidation' }),
    );
    // Detta scenario når normalt aldrig computeDiffs (INACTIVE fångas
    // tidigare i classifyLegacyBrf) - testar ändå den rena fältmappningen
    // isolerat för att bekräfta att `status` mappas 1:1 mot `org.status`.
    expect(diffs.find((d) => d.field === 'status')?.officialValue).toBe(
      'Avregistrerad - likvidation',
    );
  });

  it('flera fält kan skilja sig samtidigt - samtliga inkluderas i diffen', () => {
    const result = classifyLegacyBrf(
      row(),
      '7696000001',
      org({
        street: 'Nyvägen 17',
        postalCode: '41288',
        postalCity: 'Göteborg',
        careOf: 'c/o Ny Förvaltare',
      }),
      null,
    );
    expect(result.group).toBe('SAFE_TO_UPDATE');
    const fields = result.diffs.map((d) => d.field).sort();
    expect(fields).toEqual([
      'correspondenceCareOf',
      'correspondencePostalCode',
      'correspondenceStreet',
    ]);
  });

  it('lookupError (org=null) -> OFFICIAL_LOOKUP_FAILED, 0 diffs', () => {
    const result = classifyLegacyBrf(
      row(),
      '7696000001',
      null,
      'Bolagsverket-uppslag misslyckades: nätverksfel',
    );
    expect(result.group).toBe('OFFICIAL_LOOKUP_FAILED');
    expect(result.diffs).toHaveLength(0);
  });

  // #13 (idempotens, rent uttryckt)
  it('DEL 17 #13: en andra klassificering mot SAMMA officiella data (efter en simulerad apply) ger NO_CHANGE', () => {
    const afterApply = row({
      correspondenceStreet: 'Nyvägen 17',
      correspondencePostalCode: '41288',
    });
    const result = classifyLegacyBrf(
      afterApply,
      '7696000001',
      org({ street: 'Nyvägen 17', postalCode: '41288' }),
      null,
    );
    expect(result.group).toBe('NO_CHANGE');
    expect(result.diffs).toHaveLength(0);
  });
});

function uniqueOrgNumber(seed: number): string {
  return String(7_840_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('legacy-official-data-refresh: provenance/idempotens (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  const createdBrfIds: string[] = [];
  const createdSourceIds: string[] = [];
  const createdSourceReferenceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  }, 30000);

  afterAll(async () => {
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);
    if (brfIds.length > 0) {
      await prisma.brfFieldEvidence.deleteMany({
        where: { brfId: { in: brfIds } },
      });
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    const sourceReferenceIds = createdSourceReferenceIds.filter(
      (id): id is string => id !== undefined,
    );
    if (sourceReferenceIds.length > 0) {
      await prisma.sourceReference.deleteMany({
        where: { id: { in: sourceReferenceIds } },
      });
    }
    const sourceIds = createdSourceIds.filter(
      (id): id is string => id !== undefined,
    );
    if (sourceIds.length > 0) {
      await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createLegacyBrf(seed: number) {
    const source = await prisma.source.create({
      data: {
        type: SourceType.EXCEL_IMPORT,
        capturedAt: new Date(),
        description: 'BRF-084A-test-legacy-import',
      },
    });
    createdSourceIds.push(source.id);
    const sourceRef = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'legacy-import-test' },
    });
    createdSourceReferenceIds.push(sourceRef.id);
    const brf = await prisma.brf.create({
      data: {
        organisationNumber: uniqueOrgNumber(seed),
        name: `Brf BRF-084A Testförening ${seed}`,
        correspondenceStreet: 'Gammalvägen 3',
        correspondencePostalCode: '41103',
        correspondencePostalCity: 'Göteborg',
        organisationForm: 'Bostadsrättsförening',
        sourceReferenceId: sourceRef.id,
      },
    });
    createdBrfIds.push(brf.id);
    return { brf, legacySourceReferenceId: sourceRef.id };
  }

  const TEST_FIELD_TO_BRF_FIELD_NAME: Record<string, BrfFieldName> = {
    name: BrfFieldName.NAME,
    correspondenceStreet: BrfFieldName.CORRESPONDENCE_STREET,
    correspondencePostalCode: BrfFieldName.CORRESPONDENCE_POSTAL_CODE,
    correspondencePostalCity: BrfFieldName.CORRESPONDENCE_POSTAL_CITY,
    correspondenceCareOf: BrfFieldName.CORRESPONDENCE_CARE_OF,
    organisationForm: BrfFieldName.ORGANISATION_FORM,
    status: BrfFieldName.STATUS,
  };

  async function applyDiffs(
    brfId: string,
    orgNumber: string,
    diffs: { field: string; officialValue: string }[],
  ) {
    const { sourceReferenceId } = await createBolagsverketSource(prisma, {
      organisationNumber: orgNumber,
      requestUrl: `bolagsverket://organisationer/${orgNumber}`,
      fetchedAt: new Date(),
      excerpt: 'BRF-084A-test-apply',
    });
    const updateData: Record<string, string> = {};
    for (const d of diffs) updateData[d.field] = d.officialValue;
    await prisma.brf.update({ where: { id: brfId }, data: updateData });
    await prisma.brfFieldEvidence.createMany({
      data: diffs.map((d) => ({
        brfId,
        fieldName: TEST_FIELD_TO_BRF_FIELD_NAME[d.field],
        valueText: d.officialValue,
        dataQuality: DataQuality.VERIFIED,
        sourceReferenceId,
      })),
    });
    return sourceReferenceId;
  }

  // #7/#8/#14
  it('DEL 17 #7/#8/#14: apply skriver över AKTUELLT fält men bevarar den historiska EXCEL_IMPORT-proveniensen, skapar ny evidence, Brf-antal oförändrat', async () => {
    const { brf, legacySourceReferenceId } = await createLegacyBrf(1);
    const brfCountBefore = await prisma.brf.count();

    await applyDiffs(brf.id, brf.organisationNumber!, [
      { field: 'correspondenceStreet', officialValue: 'Nyvägen 17' },
    ]);

    const brfCountAfter = await prisma.brf.count();
    expect(brfCountAfter).toBe(brfCountBefore);

    const fresh = await prisma.brf.findUniqueOrThrow({ where: { id: brf.id } });
    expect(fresh.correspondenceStreet).toBe('Nyvägen 17');
    expect(fresh.organisationNumber).toBe(brf.organisationNumber);
    // Historisk provenance (den ursprungliga EXCEL_IMPORT-källan) förblir OFÖRÄNDRAD.
    expect(fresh.sourceReferenceId).toBe(legacySourceReferenceId);
    const legacySourceStillExists = await prisma.sourceReference.findUnique({
      where: { id: legacySourceReferenceId },
    });
    expect(legacySourceStillExists).not.toBeNull();

    const evidence = await prisma.brfFieldEvidence.findMany({
      where: { brfId: brf.id },
    });
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence[0].dataQuality).toBe(DataQuality.VERIFIED);
    expect(evidence[0].sourceReferenceId).not.toBe(legacySourceReferenceId);
  });

  // #11
  it('DEL 17 #11: dry-run (classifyLegacyBrf/computeDiffs allena) skriver ingenting - rena funktioner, ingen Prisma-åtkomst', async () => {
    const { brf } = await createLegacyBrf(2);
    const before = await prisma.brf.findUniqueOrThrow({
      where: { id: brf.id },
    });
    const result = classifyLegacyBrf(
      {
        id: brf.id,
        organisationNumber: brf.organisationNumber,
        name: brf.name,
        correspondenceStreet: brf.correspondenceStreet,
        correspondencePostalCode: brf.correspondencePostalCode,
        correspondencePostalCity: brf.correspondencePostalCity,
        correspondenceCareOf: brf.correspondenceCareOf,
        organisationForm: brf.organisationForm,
        status: brf.status,
      },
      brf.organisationNumber!,
      org({
        rawOrganisationNumber: brf.organisationNumber,
        name: brf.name,
        street: 'Ännu en ny gata 5',
      }),
      null,
    );
    expect(result.group).toBe('SAFE_TO_UPDATE');
    const after = await prisma.brf.findUniqueOrThrow({ where: { id: brf.id } });
    expect(after.correspondenceStreet).toBe(before.correspondenceStreet);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  // #12
  it('DEL 17 #12: apply är idempotent - en andra apply-omgång med SAMMA officiella data ger NO_CHANGE, 0 ytterligare skrivningar', async () => {
    const { brf } = await createLegacyBrf(3);
    await applyDiffs(brf.id, brf.organisationNumber!, [
      { field: 'correspondenceStreet', officialValue: 'Nyvägen 17' },
    ]);
    const fresh = await prisma.brf.findUniqueOrThrow({ where: { id: brf.id } });

    const secondPass = classifyLegacyBrf(
      {
        id: fresh.id,
        organisationNumber: fresh.organisationNumber,
        name: fresh.name,
        correspondenceStreet: fresh.correspondenceStreet,
        correspondencePostalCode: fresh.correspondencePostalCode,
        correspondencePostalCity: fresh.correspondencePostalCity,
        correspondenceCareOf: fresh.correspondenceCareOf,
        organisationForm: fresh.organisationForm,
        status: fresh.status,
      },
      fresh.organisationNumber!,
      org({
        rawOrganisationNumber: fresh.organisationNumber,
        name: fresh.name,
        street: 'Nyvägen 17',
      }),
      null,
    );
    expect(secondPass.group).toBe('NO_CHANGE');
    expect(secondPass.diffs).toHaveLength(0);
  });
});
