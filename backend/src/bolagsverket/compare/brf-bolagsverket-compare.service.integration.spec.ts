import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import { DataQuality, SourceType } from '../../../generated/prisma/client';
import { BrfBolagsverketImportService } from '../snapshot/bolagsverket-organisation-import.service';
import { BolagsverketAddressSharingService } from '../snapshot/shared-address';
import { BrfBolagsverketCompareService } from './brf-bolagsverket-compare.service';

/**
 * Integrationstest mot dev-databasen: `remoteFetchedAt` (BolagsverketOrganisation),
 * `lastCheckedAt` (BolagsverketCheckResult) och `lastAppliedAt` (BrfFieldEvidence)
 * ska vara TRE ÄKTA separata begrepp (BRF-005C). En ren jämförelse (utan
 * apply) uppdaterar `lastCheckedAt` men rör ALDRIG `lastAppliedAt` eller
 * något BRF-fält. `refresh()` är det ENDA stället som faktiskt uppdaterar
 * `remoteFetchedAt` (ett nätverksanrop via en fejkad klient).
 */
describe('BrfBolagsverketCompareService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfBolagsverketCompareService;
  let testBrfId: string;
  const orgNumberDigits = `9100000${Date.now()}`.slice(0, 10);
  const orgNumberFormatted = `${orgNumberDigits.slice(0, 6)}-${orgNumberDigits.slice(6)}`;

  const fakeConfig: BolagsverketConfig = {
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

  function baseRemote(
    overrides: Partial<BolagsverketOrganisation> = {},
  ): BolagsverketOrganisation {
    return {
      organisationNumber: orgNumberDigits,
      rawOrganisationNumber: orgNumberDigits,
      name: 'Annat namn hos Bolagsverket',
      organisationForm: null,
      status: null,
      registrationDate: null,
      careOf: null,
      street: null,
      postalCode: null,
      postalCity: null,
      municipality: null,
      businessDescription: null,
      raw: {},
      ...overrides,
    };
  }

  function serviceWithClient(client: {
    getOrganisation: jest.Mock;
  }): BrfBolagsverketCompareService {
    const importService = new BrfBolagsverketImportService(
      prisma,
      client,
      fakeConfig,
    );
    const addressSharingService = new BolagsverketAddressSharingService(prisma);
    return new BrfBolagsverketCompareService(
      prisma,
      importService,
      addressSharingService,
    );
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();

    const brf = await prisma.brf.create({
      data: {
        name: `Compare-audit Testfixtur ${Date.now()}`,
        organisationNumber: orgNumberFormatted,
      },
    });
    testBrfId = brf.id;
    service = serviceWithClient({ getOrganisation: jest.fn() });
  }, 30000);

  afterAll(async () => {
    await prisma.bolagsverketOrganisation.deleteMany({
      where: { brfId: testBrfId },
    });
    await prisma.brf
      .delete({ where: { id: testBrfId } })
      .catch(() => undefined);
    // BRF-023D: detta är en best-effort städning av EXTERNAL_API-brus från
    // just detta test, inte en del av testets faktiska assertions (som alla
    // ligger i it()-blocken ovan). Filtret känner bara till två av
    // SourceReference/Source flera relationer (se schema.prisma) - andra,
    // helt orelaterade sprintars rader (t.ex. BrfContact/
    // ScbPopulationDiscrepancyCheck) kan matcha samma "orphan"-form och
    // orsaka en FK-krasch här. Samma .catch()-tolerans som brf.delete()
    // ovan - en misslyckad best-effort-städning ska aldrig fälla ett test
    // vars egna assertions redan kört klart.
    await prisma.sourceReference
      .deleteMany({
        where: {
          brfFieldEvidences: { none: {} },
          bolagsverketOrganisations: { none: {} },
          source: { type: 'EXTERNAL_API' },
        },
      })
      .catch(() => undefined);
    // BRF-091 DEL "sourceId-reversion"-incidenten: denna rad saknade
    // TIDIGARE all avgränsning utöver `references: { none: {} } }` - den
    // matchade därmed VARJE föräldralös Source-rad i HELA den delade
    // dev-databasen, oavsett typ eller ålder, och tystade dessutom
    // eventuella fel via `.catch()`. En parallell BRF-091-backfill (637 nya
    // `type: 'WEBSITE'`-rader, avsiktligt utan egen SourceReference) blev
    // därför tyst raderad av just DENNA rad under en efterföljande full
    // testkörning. `type: 'EXTERNAL_API'` speglar nu vad detta test FAKTISKT
    // skapar (se rad ~178 ovan) - samma avgränsningsprincip som
    // SourceReference-städningen precis ovan redan använde korrekt.
    await prisma.source
      .deleteMany({
        where: { type: 'EXTERNAL_API', references: { none: {} } },
      })
      .catch(() => undefined);
    await prisma.$disconnect();
  }, 30000);

  it('compare() utan snapshot: remoteFetchedAt=null, tom fields-lista, INGEN BolagsverketCheckResult skapas', async () => {
    const result = await service.compare(testBrfId);
    expect(result.remoteFetchedAt).toBeNull();
    expect(result.fields).toEqual([]);
    expect(result.lastCheckedAt).toBeNull();

    const checkRow = await prisma.bolagsverketCheckResult.findUnique({
      where: { brfId: testBrfId },
    });
    expect(checkRow).toBeNull();
  });

  it('refresh() hämtar en ny snapshot och lastCheckedAt uppdateras, utan att röra Brf-fält eller lastAppliedAt', async () => {
    const before = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });

    const refreshService = serviceWithClient({
      getOrganisation: jest.fn().mockResolvedValue(baseRemote()),
    });
    const result = await refreshService.refresh(testBrfId);

    expect(result.remoteFetchedAt).not.toBeNull();
    expect(result.lastCheckedAt).not.toBeNull();
    expect(result.lastAppliedAt).toBeNull(); // ingen apply har någonsin skett

    const after = await prisma.brf.findUniqueOrThrow({
      where: { id: testBrfId },
    });
    expect(after).toEqual(before); // INGA Brf-fält fick ändras av refresh/kontroll

    const snapshotRow = await prisma.bolagsverketOrganisation.findUniqueOrThrow(
      { where: { brfId: testBrfId } },
    );
    expect(snapshotRow.name).toBe('Annat namn hos Bolagsverket');

    const checkRow = await prisma.bolagsverketCheckResult.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    expect(checkRow.outcome).toBe('HAS_DIFFERENT');
    expect(checkRow.lastSucceededAt).not.toBeNull();
  });

  it('en efterföljande apply sätter lastAppliedAt separat, utan att ändra lastCheckedAt bakåt i tiden', async () => {
    const beforeCheck = await prisma.bolagsverketCheckResult.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });

    // Simulerar vad apply-flödet gör (BrfFieldEvidence kopplad till
    // snapshotens egen källa) utan att gå via hela apply-servicen - vi
    // testar bara att compare() korrekt läser lastAppliedAt separat.
    const snapshotRow = await prisma.bolagsverketOrganisation.findUniqueOrThrow(
      { where: { brfId: testBrfId } },
    );
    let sourceReferenceId = snapshotRow.sourceReferenceId;
    if (!sourceReferenceId) {
      const source = await prisma.source.create({
        data: {
          type: SourceType.EXTERNAL_API,
          capturedAt: new Date(),
          reliability: 'HIGH',
        },
      });
      const sourceRef = await prisma.sourceReference.create({
        data: { sourceId: source.id, excerpt: 'test' },
      });
      sourceReferenceId = sourceRef.id;
    }
    await prisma.brfFieldEvidence.create({
      data: {
        brfId: testBrfId,
        fieldName: 'NAME',
        valueText: 'Annat namn hos Bolagsverket',
        dataQuality: DataQuality.VERIFIED,
        sourceReferenceId,
      },
    });

    const result = await service.compare(testBrfId);

    expect(result.lastAppliedAt).not.toBeNull();
    // lastCheckedAt uppdaterades av DENNA kontroll (senare än den föregående).
    expect(new Date(result.lastCheckedAt!).getTime()).toBeGreaterThanOrEqual(
      beforeCheck.lastSucceededAt!.getTime(),
    );
  });

  it('refresh() vid ett Bolagsverket-fel: ingen ny snapshot skrivs, tidigare giltig snapshot/lastCheckedAt orört', async () => {
    const beforeSnapshot =
      await prisma.bolagsverketOrganisation.findUniqueOrThrow({
        where: { brfId: testBrfId },
      });
    const beforeCheck = await prisma.bolagsverketCheckResult.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });

    const failingService = serviceWithClient({
      getOrganisation: jest
        .fn()
        .mockRejectedValue(
          new BolagsverketApiError('SERVER_ERROR', 'Bolagsverket nere', 500),
        ),
    });
    await expect(failingService.refresh(testBrfId)).rejects.toThrow();

    const afterSnapshot =
      await prisma.bolagsverketOrganisation.findUniqueOrThrow({
        where: { brfId: testBrfId },
      });
    expect(afterSnapshot.fetchedAt.getTime()).toBe(
      beforeSnapshot.fetchedAt.getTime(),
    );
    expect(afterSnapshot.name).toBe(beforeSnapshot.name);

    const afterCheck = await prisma.bolagsverketCheckResult.findUniqueOrThrow({
      where: { brfId: testBrfId },
    });
    expect(afterCheck.lastSucceededAt?.getTime()).toBe(
      beforeCheck.lastSucceededAt?.getTime(),
    );
  });

  describe('addressDifferenceExplanation (BRF-005E)', () => {
    const suffix2 = Date.now();
    const orgDigitsA = `9300000${suffix2}`.slice(0, 10);
    const orgDigitsB = `9300001${suffix2}`.slice(0, 10);
    const managerAddress = {
      careOf: 'c/o Testförvaltaren',
      street: 'Delad Testväg 1',
      postalCode: '412 99',
      postalCity: 'Göteborg',
    };
    let brfAId: string;
    let brfBId: string;

    beforeAll(async () => {
      const brfA = await prisma.brf.create({
        data: {
          name: `Förvaltaradress-fixtur A ${suffix2}`,
          organisationNumber: `${orgDigitsA.slice(0, 6)}-${orgDigitsA.slice(6)}`,
          correspondenceStreet: 'Egen Gata 5',
        },
      });
      brfAId = brfA.id;
      const brfB = await prisma.brf.create({
        data: {
          name: `Förvaltaradress-fixtur B ${suffix2}`,
          organisationNumber: `${orgDigitsB.slice(0, 6)}-${orgDigitsB.slice(6)}`,
          correspondenceStreet: 'Annan Egen Gata 9',
        },
      });
      brfBId = brfB.id;

      for (const [id, orgDigits] of [
        [brfAId, orgDigitsA],
        [brfBId, orgDigitsB],
      ] as const) {
        const client = {
          getOrganisation: jest.fn().mockResolvedValue(
            baseRemote({
              organisationNumber: orgDigits,
              rawOrganisationNumber: orgDigits,
              ...managerAddress,
            }),
          ),
        };
        const importService = new BrfBolagsverketImportService(
          prisma,
          client,
          fakeConfig,
        );
        await importService.import(id);
      }
    }, 30000);

    afterAll(async () => {
      for (const id of [brfAId, brfBId]) {
        await prisma.bolagsverketOrganisation.deleteMany({
          where: { brfId: id },
        });
        await prisma.brf.delete({ where: { id } }).catch(() => undefined);
      }
    }, 30000);

    it('två BRF:er som delar exakt samma Bolagsverket-adress (med ifyllt c/o) får LIKELY_MANAGER_ADDRESS', async () => {
      const result = await service.compare(brfAId);
      expect(result.addressDifferenceExplanation).toBe(
        'LIKELY_MANAGER_ADDRESS',
      );

      const resultB = await service.compare(brfBId);
      expect(resultB.addressDifferenceExplanation).toBe(
        'LIKELY_MANAGER_ADDRESS',
      );
    });

    it('förklaringslogiken ändrar INTE fältens SAME/DIFFERENT-status', async () => {
      const result = await service.compare(brfAId);
      const street = result.fields.find(
        (f) => f.field === 'correspondenceStreet',
      );
      expect(street?.status).toBe('DIFFERENT');
      expect(street?.localValue).toBe('Egen Gata 5');
      expect(street?.remoteValue).toBe('Delad Testväg 1');
    });

    it('originalvärdena i BolagsverketOrganisation förändras aldrig av förklaringslogiken', async () => {
      await service.compare(brfAId);
      await service.compare(brfAId);
      const snapshot = await prisma.bolagsverketOrganisation.findUniqueOrThrow({
        where: { brfId: brfAId },
      });
      expect(snapshot.correspondenceStreet).toBe(managerAddress.street);
      expect(snapshot.correspondenceCareOf).toBe(managerAddress.careOf);
    });
  });
});
