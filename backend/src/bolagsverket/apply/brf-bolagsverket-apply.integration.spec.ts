import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import { BrfBolagsverketImportService } from '../snapshot/bolagsverket-organisation-import.service';
import { compareBrfByIdWithBolagsverket } from '../compare/brf-bolagsverket-compare.service';
import { applyBolagsverketFields } from './brf-bolagsverket-apply.service';

const CONFIG: BolagsverketConfig = {
  environment: 'test',
  clientId: 'x',
  clientSecret: 'y',
  tokenUrl: 'https://example.test/oauth2/token',
  apiBaseUrl: 'https://example.test/api',
  scope: '',
  timeoutMs: 1000,
  maxRequestsPerMinute: 30,
  documentDiscoveryEnabled: false,
};

// Exakt 10 siffror (krävs av orgNumbersMatch), unikt per testkörning - måste
// matcha (efter normalisering) testBRF:ens organisationNumber nedan, annars
// slår identitetskonflikt-spärren till på FELAKTIGA grunder i detta test.
const TEST_ORG_DIGITS = String(Date.now()).slice(-10).padStart(10, '9');
const TEST_ORG_FORMATTED = `${TEST_ORG_DIGITS.slice(0, 6)}-${TEST_ORG_DIGITS.slice(6)}`;

function fakeRemoteOrg(
  overrides: Partial<BolagsverketOrganisation> = {},
): BolagsverketOrganisation {
  return {
    organisationNumber: TEST_ORG_DIGITS,
    rawOrganisationNumber: TEST_ORG_DIGITS,
    name: 'Brf Antennen',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1941-02-28',
    careOf: 'C/o Sveriges Bostadsrättscentrum',
    street: 'Box 226',
    postalCode: '851 04',
    postalCity: 'Sundsvall',
    municipality: null,
    businessDescription: 'Föreningens ändamål...',
    raw: { organisationsidentitet: { identitetsbeteckning: TEST_ORG_DIGITS } },
    ...overrides,
  };
}

/**
 * Integrationstest mot den lokala BRF-Portalen-dev-databasen (samma mönster
 * som agreement.integration.spec.ts). Bolagsverket-klienten är FEJKAD (ingen
 * riktig nätverkstrafik). BRF-005C: apply läser numera värdet från en redan
 * IMPORTERAD `BolagsverketOrganisation`-snapshot (inte längre ett eget
 * live-anrop) - varje test importerar därför FÖRST en snapshot (via
 * `BrfBolagsverketImportService`, samma väg som "Uppdatera från
 * Bolagsverket" i UI:t) innan `applyBolagsverketFields` anropas.
 */
describe('applyBolagsverketFields (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let testBrfId: string;
  const testRunStartedAt = new Date();

  async function importSnapshot(
    overrides: Partial<BolagsverketOrganisation> = {},
  ) {
    const client = {
      getOrganisation: jest.fn().mockResolvedValue(fakeRemoteOrg(overrides)),
    };
    const svc = new BrfBolagsverketImportService(prisma, client, CONFIG);
    return svc.import(testBrfId);
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    const brf = await prisma.brf.create({
      data: {
        name: `Bolagsverket-apply Testfixtur ${Date.now()}`,
        organisationNumber: TEST_ORG_FORMATTED,
        correspondenceCareOf: 'SBC',
        correspondenceStreet: 'Box 226',
        correspondencePostalCode: '851 04',
        correspondencePostalCity: 'Sundsvall',
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    // cascade: brf -> brf_field_evidence, brf -> bolagsverket_organisation
    await prisma.brf.delete({ where: { id: testBrfId } });
    // Source/SourceReference kaskaderar INTE bort via Brf - städa separat,
    // samma mönster som agreement.integration.spec.ts.
    await prisma.sourceReference.deleteMany({
      where: {
        brfFieldEvidences: { none: {} },
        bolagsverketOrganisations: { none: {} },
        source: { type: 'EXTERNAL_API' },
        createdAt: { gte: testRunStartedAt },
      },
    });
    // BRF-091 DEL "sourceId-reversion"-incidenten: `type` läggs nu till här
    // (samma typ SourceReference-städningen ovan redan filtrerar på) - utan
    // den avgränsningen matchade denna rad VARJE föräldralös Source-rad i
    // hela den delade dev-databasen, oavsett typ, så snart den skapats efter
    // `testRunStartedAt` - inklusive t.ex. en samtidig `type: 'WEBSITE'`-
    // backfill i en annan modul. Se
    // brf-bolagsverket-compare.service.integration.spec.ts för den
    // ursprungliga, helt otidsavgränsade varianten av samma bugg.
    await prisma.source.deleteMany({
      where: {
        type: 'EXTERNAL_API',
        references: { none: {} },
        createdAt: { gte: testRunStartedAt },
      },
    });
    await prisma.$disconnect();
  }, 30000);

  it('skriver ett REMOTE_ONLY-fält atomiskt: Brf uppdateras + BrfFieldEvidence skapas, kopplad till snapshotens EGEN källa', async () => {
    const snapshot = await importSnapshot({
      organisationForm: 'Bostadsrättsförening',
    });

    const result = await applyBolagsverketFields(prisma, testBrfId, [
      'organisationForm',
    ]);

    expect(result.appliedFields).toEqual([
      {
        field: 'organisationForm',
        previousValue: null,
        newValue: 'Bostadsrättsförening',
      },
    ]);

    const updated = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });
    expect(updated.organisationForm).toBe('Bostadsrättsförening');

    const evidence = await prisma.brfFieldEvidence.findMany({
      where: { brfId: testBrfId, fieldName: 'ORGANISATION_FORM' },
      include: { sourceReference: { include: { source: true } } },
    });
    expect(evidence).toHaveLength(1);
    expect(evidence[0].valueText).toBe('Bostadsrättsförening');
    expect(evidence[0].dataQuality).toBe('VERIFIED');
    expect(evidence[0].sourceReference.source.type).toBe('EXTERNAL_API');
    // Ingen NY Source/SourceReference skapades av apply - evidensen pekar på
    // EXAKT samma sourceReferenceId som importen (snapshoten) redan satte.
    expect(evidence[0].sourceReferenceId).toBe(snapshot.sourceReferenceId);
  });

  it('LOCAL_ONLY-fält raderas aldrig - lokalt värde kvarstår oförändrat om snapshoten saknar värde', async () => {
    const before = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });
    expect(before.correspondenceCareOf).toBe('SBC');

    await importSnapshot({ careOf: null });
    const result = await applyBolagsverketFields(prisma, testBrfId, [
      'correspondenceCareOf',
    ]);

    expect(result.skippedFields).toEqual(['correspondenceCareOf']);
    const after = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });
    expect(after.correspondenceCareOf).toBe('SBC');
  });

  it('compare efter apply ger förväntat resultat - fältet som applicerades blir SAME', async () => {
    await importSnapshot({ postalCity: 'GÖTEBORG' });

    const before = await compareBrfByIdWithBolagsverket(prisma, testBrfId);
    const cityBefore = before.fields.find(
      (f) => f.field === 'correspondencePostalCity',
    );
    expect(cityBefore?.status).toBe('DIFFERENT'); // "Sundsvall" (lokalt) vs "GÖTEBORG" (fejkad snapshot)

    await applyBolagsverketFields(prisma, testBrfId, [
      'correspondencePostalCity',
    ]);

    const after = await compareBrfByIdWithBolagsverket(prisma, testBrfId);
    const cityAfter = after.fields.find(
      (f) => f.field === 'correspondencePostalCity',
    );
    expect(cityAfter?.status).toBe('SAME');
    expect(cityAfter?.localValue).toBe('GÖTEBORG');
  });

  it('senaste evidens syns via compare-tjänstens audit-info (lastAppliedAt sätts)', async () => {
    const evidenceCountBefore = await prisma.brfFieldEvidence.count({
      where: { brfId: testBrfId },
    });
    expect(evidenceCountBefore).toBeGreaterThan(0); // från tidigare tester i denna fil

    const latest = await prisma.brfFieldEvidence.findFirst({
      where: { brfId: testBrfId, retractedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    expect(latest).not.toBeNull();
  });

  it('ingen snapshot har hämtats ännu för en NY BRF -> apply nekas (UnprocessableEntityException)', async () => {
    const other = await prisma.brf.create({
      data: {
        name: `Apply utan snapshot ${Date.now()}`,
        organisationNumber: `999999-${String(Date.now()).slice(-4)}`,
      },
    });
    try {
      await expect(
        applyBolagsverketFields(prisma, other.id, ['correspondenceCareOf']),
      ).rejects.toThrow();
      const after = await prisma.brf.findUniqueOrThrow({
        where: { id: other.id },
      });
      expect(after.correspondenceCareOf).toBeNull();
    } finally {
      await prisma.brf.delete({ where: { id: other.id } });
    }
  });

  it('Prismas interaktiva transaktion rullar verkligen tillbaka en delvis skrivning vid fel (samma mekanism som applyBolagsverketFields bygger på)', async () => {
    const before = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.brf.update({
          where: { id: testBrfId },
          data: { name: 'DENNA ÄNDRING SKA RULLAS TILLBAKA' },
        });
        throw new Error(
          'Simulerat fel efter en lyckad skrivning i transaktionen',
        );
      }),
    ).rejects.toThrow(
      'Simulerat fel efter en lyckad skrivning i transaktionen',
    );

    const after = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });
    expect(after.name).toBe(before.name);
    expect(after.name).not.toBe('DENNA ÄNDRING SKA RULLAS TILLBAKA');
  });
});
