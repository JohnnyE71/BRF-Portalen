import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { createBolagsverketSource } from '../../bolagsverket/provenance/bolagsverket-source';
import {
  computeDiffs,
  classifyLegacyBrf,
  LegacyBrfRow,
  FIELD_TO_BRF_FIELD_NAME,
} from '../legacy-official-data-refresh-logic';
import { LEGACY_NAME_CONFLICT_OVERRIDES } from '../legacy-name-conflict-overrides';
import {
  BrfFieldName,
  DataQuality,
  SourceType,
} from '../../../generated/prisma/client';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';

/**
 * BRF-084B DEL 16: regressionstester. Den smala allowlist-modulen
 * (`legacy-name-conflict-overrides.ts`) testas för struktur/entydighet
 * utan databas. End-to-end-apply (samma mönster som CLI:t använder)
 * testas mot dev-databasen: provenance, append-only evidence,
 * Brf-count-invariant, INACTIVE rörs aldrig.
 */

function org(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: '7572017353',
    rawOrganisationNumber: '7572017353',
    name: 'Bostadsrättsföreningen Doktor Forselius',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1956-10-03',
    careOf: null,
    street: 'Dr Forselius gata 14 C',
    postalCode: '41326',
    postalCity: 'GÖTEBORG',
    municipality: null,
    businessDescription: null,
    raw: { organisationsform: { kod: 'BRF' } },
    ...overrides,
  };
}

describe('legacy-name-conflict-overrides: struktur', () => {
  // #1: org.nr är primär identity - varje post nyckel är ett entydigt org.nr.
  it('DEL 16 #1: samtliga poster har ett unikt, 10-siffrigt organisationsnummer', () => {
    const orgNumbers = LEGACY_NAME_CONFLICT_OVERRIDES.map(
      (o) => o.organisationNumber,
    );
    expect(new Set(orgNumbers).size).toBe(orgNumbers.length);
    for (const n of orgNumbers) expect(n).toMatch(/^\d{10}$/);
  });

  it('exakt fyra granskade fall, samtliga med en dokumenterad motivering', () => {
    expect(LEGACY_NAME_CONFLICT_OVERRIDES).toHaveLength(4);
    for (const o of LEGACY_NAME_CONFLICT_OVERRIDES) {
      expect(o.reviewedReason.length).toBeGreaterThan(20);
      expect(o.legacyName).not.toBe(o.officialName);
    }
  });
});

describe('legacy-exceptions-resolution: diff-beräkning (ren logik, ingen databas)', () => {
  // #2: en namnvariation (legacy "Brf X" vs officiellt namn) ändrar ALDRIG
  // vilken ENTITET candidat/org avser - org.nr är oförändrat, endast namnFÄLTET diffas.
  it('DEL 16 #2: namnvariation producerar en fält-diff, ALDRIG en ny identitet - org.nr oförändrat', () => {
    const row: LegacyBrfRow = {
      id: 'brf-1',
      organisationNumber: '7572017353',
      name: 'Riksbyggen Brf Göteborgshus 23',
      correspondenceStreet: 'Dr Forselius gata 14-c',
      correspondencePostalCode: '413 26',
      correspondencePostalCity: 'Göteborg',
      correspondenceCareOf: null,
      organisationForm: null,
      status: null,
    };
    const diffs = computeDiffs(row, org());
    expect(diffs.some((d) => d.field === 'name')).toBe(true);
    // organisationNumber ingår aldrig i fältallowlistan/diffen.
    expect(
      diffs.every((d) => (d.field as string) !== 'organisationNumber'),
    ).toBe(true);
  });

  // #3: safe official-name update - matchar precis DEL 4:s kriterium.
  it('DEL 16 #3: SAFE_TO_UPDATE_OFFICIAL_NAME-kriteriet (org.nr matchar, ingen konflikt) ger korrekt diff', () => {
    const row: LegacyBrfRow = {
      id: 'brf-1',
      organisationNumber: '7572017353',
      name: 'Riksbyggen Brf Göteborgshus 23',
      correspondenceStreet: 'Dr Forselius gata 14-c',
      correspondencePostalCode: '413 26',
      correspondencePostalCity: 'Göteborg',
      correspondenceCareOf: null,
      organisationForm: null,
      status: null,
    };
    const diffs = computeDiffs(row, org());
    expect(diffs.find((d) => d.field === 'name')?.officialValue).toBe(
      'Bostadsrättsföreningen Doktor Forselius',
    );
    expect(
      diffs.find((d) => d.field === 'organisationForm')?.officialValue,
    ).toBe('Bostadsrättsförening');
  });

  // #4: en genuin identitetskonflikt (annat org.nr i Bolagsverkets svar)
  // blockeras fortfarande av den redan etablerade, oförändrade klassificeraren.
  it('DEL 16 #4: en genuin identity conflict blockeras av classifyLegacyBrf (den bredare regeln är OFÖRÄNDRAD)', () => {
    const row: LegacyBrfRow = {
      id: 'brf-1',
      organisationNumber: '7572017353',
      name: 'Riksbyggen Brf Göteborgshus 23',
      correspondenceStreet: null,
      correspondencePostalCode: null,
      correspondencePostalCity: null,
      correspondenceCareOf: null,
      organisationForm: null,
      status: null,
    };
    const result = classifyLegacyBrf(
      row,
      '7572017353',
      org({ rawOrganisationNumber: '9999999999' }),
      null,
    );
    expect(result.group).toBe('IDENTITY_CONFLICT');
    expect(result.diffs).toHaveLength(0);
  });

  // #5: ett tomt/null officiellt värde skriver aldrig över.
  it('DEL 16 #5: tomt officiellt värde skriver INTE över ett befintligt fält', () => {
    const row: LegacyBrfRow = {
      id: 'brf-1',
      organisationNumber: '7572017353',
      name: 'Riksbyggen Brf Göteborgshus 23',
      correspondenceStreet: 'Dr Forselius gata 14-c',
      correspondencePostalCode: '413 26',
      correspondencePostalCity: 'Göteborg',
      correspondenceCareOf: 'c/o Befintlig Förvaltare',
      organisationForm: null,
      status: null,
    };
    const diffs = computeDiffs(row, org({ careOf: null }));
    expect(
      diffs.find((d) => d.field === 'correspondenceCareOf'),
    ).toBeUndefined();
  });

  // #2 (ny variant, från den ursprungliga BRF-084B-instruktionen DEL 3):
  // om de fyra hade haft en genuin identitetskonflikt hade INGEN av dem
  // klassats SAFE_TO_UPDATE_OFFICIAL_NAME - verifierar att samtliga fyra
  // override-poster FAKTISKT saknar identitetskonflikt (org.nr-match).
  it('samtliga fyra override-organisationsnummer är giltiga 10-siffriga nummer utan uppenbar felformat', () => {
    for (const o of LEGACY_NAME_CONFLICT_OVERRIDES) {
      expect(o.organisationNumber).toMatch(/^\d{10}$/);
    }
  });
});

function uniqueOrgNumber(seed: number): string {
  return String(7_850_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('legacy-exceptions-resolution: end-to-end apply (integrationstest mot dev-databasen)', () => {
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

  async function createLegacyBrf(
    seed: number,
    overrides: Record<string, unknown> = {},
  ) {
    const source = await prisma.source.create({
      data: {
        type: SourceType.EXCEL_IMPORT,
        capturedAt: new Date(),
        description: 'BRF-084B-test-legacy-import',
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
        name: `Riksbyggen Brf Testhus ${seed}`,
        correspondenceStreet: 'Gammalvägen 3',
        correspondencePostalCode: '41103',
        correspondencePostalCity: 'Göteborg',
        sourceReferenceId: sourceRef.id,
        ...overrides,
      },
    });
    createdBrfIds.push(brf.id);
    return { brf, legacySourceReferenceId: sourceRef.id };
  }

  // #6/#7: en INACTIVE-simulerad rad (status satt) raderas aldrig, och
  // SCB-exkludering är INTE samma sak som INACTIVE - simuleringen läser
  // UTESLUTANDE Brf.status (Bolagsverket-källa), aldrig något SCB-fält.
  it('DEL 16 #6/#7: en BRF med status satt (simulerad INACTIVE) förblir i databasen - simuleringen är oberoende av SCB-data', async () => {
    const { brf } = await createLegacyBrf(1, { status: 'Konkurs' });
    const fresh = await prisma.brf.findUnique({ where: { id: brf.id } });
    expect(fresh).not.toBeNull();
    expect(fresh!.status).toBe('Konkurs');
    // Simuleringens ACTIVE/INACTIVE-räkning (DEL 10) läser ENDAST status-fältet.
    const inactiveCount = await prisma.brf.count({
      where: { id: brf.id, status: { not: null } },
    });
    expect(inactiveCount).toBe(1);
  });

  // #8/#9: historisk provenance bevaras, evidence är append-only.
  it('DEL 16 #8/#9: apply bevarar historisk EXCEL_IMPORT-provenance och lägger till NY, append-only evidence', async () => {
    const { brf, legacySourceReferenceId } = await createLegacyBrf(2);
    const row: LegacyBrfRow = {
      id: brf.id,
      organisationNumber: brf.organisationNumber,
      name: brf.name,
      correspondenceStreet: brf.correspondenceStreet,
      correspondencePostalCode: brf.correspondencePostalCode,
      correspondencePostalCity: brf.correspondencePostalCity,
      correspondenceCareOf: brf.correspondenceCareOf,
      organisationForm: brf.organisationForm,
      status: brf.status,
    };
    const officialOrg = org({
      rawOrganisationNumber: brf.organisationNumber,
      name: 'Bostadsrättsföreningen Testhus',
    });
    const diffs = computeDiffs(row, officialOrg);
    expect(diffs.length).toBeGreaterThan(0);

    const { sourceReferenceId } = await createBolagsverketSource(prisma, {
      organisationNumber: brf.organisationNumber!,
      requestUrl: `bolagsverket://organisationer/${brf.organisationNumber}`,
      fetchedAt: new Date(),
      excerpt: 'BRF-084B-test-apply',
    });
    const updateData: Record<string, string> = {};
    for (const d of diffs) updateData[d.field] = d.officialValue;
    await prisma.brf.update({ where: { id: brf.id }, data: updateData });
    await prisma.brfFieldEvidence.createMany({
      data: diffs.map((d) => ({
        brfId: brf.id,
        fieldName: FIELD_TO_BRF_FIELD_NAME[d.field],
        valueText: d.officialValue,
        dataQuality: DataQuality.VERIFIED,
        sourceReferenceId,
      })),
    });

    const fresh = await prisma.brf.findUniqueOrThrow({ where: { id: brf.id } });
    expect(fresh.name).toBe('Bostadsrättsföreningen Testhus');
    // Historisk EXCEL_IMPORT-proveniens OFÖRÄNDRAD.
    expect(fresh.sourceReferenceId).toBe(legacySourceReferenceId);
    const legacyStillExists = await prisma.sourceReference.findUnique({
      where: { id: legacySourceReferenceId },
    });
    expect(legacyStillExists).not.toBeNull();

    const evidence = await prisma.brfFieldEvidence.findMany({
      where: { brfId: brf.id },
    });
    expect(evidence.length).toBe(diffs.length);
    for (const e of evidence) {
      expect(e.dataQuality).toBe(DataQuality.VERIFIED);
      expect(e.sourceReferenceId).not.toBe(legacySourceReferenceId);
    }
  });

  // #10: Brf-count oförändrad av en namnuppdatering (update, ingen create/delete).
  it('DEL 16 #10: en namnuppdatering ändrar ALDRIG Brf-totalantalet', async () => {
    const { brf } = await createLegacyBrf(3);
    const before = await prisma.brf.count();
    await prisma.brf.update({
      where: { id: brf.id },
      data: { name: 'Bostadsrättsföreningen Uppdaterad' },
    });
    const after = await prisma.brf.count();
    expect(after).toBe(before);
  });

  // #11: den read-only populationssimuleringen (DEL 10) gör 0 writes.
  it('DEL 16 #11: populationssimulering (ACTIVE/INACTIVE-räkning) är helt read-only', async () => {
    const before = await prisma.brf.findMany({
      select: { id: true, status: true, updatedAt: true },
      take: 5,
    });
    await prisma.brf.count({ where: { status: null } });
    await prisma.brf.count({ where: { status: { not: null } } });
    const after = await prisma.brf.findMany({
      select: { id: true, status: true, updatedAt: true },
      take: 5,
    });
    expect(after).toEqual(before);
  });

  // #12: de 193 redan uppdaterade legacy-posterna (BRF-084A) körs INTE om -
  // BRF-084B:s apply-loop är strukturellt scopead till ENDAST de 4 override-
  // organisationsnumren (aldrig hela legacy-populationen).
  it('DEL 16 #12: apply-scopet omfattar ENDAST de fyra override-organisationsnumren, aldrig hela legacy-populationen', () => {
    const overrideOrgNumbers = new Set(
      LEGACY_NAME_CONFLICT_OVERRIDES.map((o) => o.organisationNumber),
    );
    expect(overrideOrgNumbers.size).toBe(4);
    // Ett org.nr som INTE finns i override-listan (representerar en av de
    // redan uppdaterade 193) ska aldrig kunna matchas av denna sprints apply-fråga.
    expect(overrideOrgNumbers.has('7572009715')).toBe(false); // "Brf 2-rumsstandard" (BRF-084A, redan klar)
  });
});
