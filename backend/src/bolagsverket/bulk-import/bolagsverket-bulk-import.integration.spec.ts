import 'dotenv/config';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';
import { BrfBolagsverketImportService } from '../snapshot/bolagsverket-organisation-import.service';
import { BolagsverketBulkImportService } from './bolagsverket-bulk-import.service';

/**
 * Integrationstest mot den lokala dev-databasen. TESTISOLERING (BRF-005C,
 * krav #10, hög prioritet): `start()` anropas ALLTID med en explicit
 * `brfIds`-scope begränsad till DENNA sviten egna testfixturer - ALDRIG
 * utan argument. Det gör att testkörningen (till skillnad från den äldre
 * bulk-check-sviten som en gång skrev över alla 199 riktiga BRF:ers
 * kontrollhistorik) ALDRIG kan röra de 199 riktiga BRF:erna, deras
 * BolagsverketOrganisation-snapshots eller BolagsverketCheckResult-rader -
 * oavsett om testet kraschar. Genuin isolering, inte cleanup-efter-test.
 */
describe('BolagsverketBulkImportService (integrationstest mot dev-databasen, isolerad scope)', () => {
  let prisma: PrismaService;
  let importService: BrfBolagsverketImportService;
  let bulkImportService: BolagsverketBulkImportService;

  const suffix = Date.now();
  const orgNumbers = {
    ok1: `9100000${suffix}`.slice(0, 10),
    ok2: `9100001${suffix}`.slice(0, 10),
    fails: `9100002${suffix}`.slice(0, 10),
  };
  const brfIds: Record<keyof typeof orgNumbers, string> = {} as never;
  const testRunIds: string[] = [];

  function baseRemote(
    overrides: Partial<BolagsverketOrganisation> = {},
  ): BolagsverketOrganisation {
    return {
      organisationNumber: '0000000000',
      rawOrganisationNumber: '0000000000',
      name: 'Testbolaget',
      organisationForm: 'Bostadsrättsförening',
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

  const fakeClient = {
    getOrganisation: jest.fn(
      (orgNumber: string): Promise<BolagsverketOrganisation> => {
        const normalized = orgNumber.replace(/\D/g, '');
        if (normalized === orgNumbers.fails) {
          throw new BolagsverketApiError(
            'SERVER_ERROR',
            'Simulerat Bolagsverket-fel.',
            500,
          );
        }
        return Promise.resolve(
          baseRemote({
            organisationNumber: normalized,
            rawOrganisationNumber: normalized,
            name: `Testbolaget ${normalized}`,
          }),
        );
      },
    ),
  };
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

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    importService = new BrfBolagsverketImportService(
      prisma,
      fakeClient,
      fakeConfig,
    );
    bulkImportService = new BolagsverketBulkImportService(
      prisma,
      importService,
    );

    for (const key of Object.keys(orgNumbers) as (keyof typeof orgNumbers)[]) {
      const brf = await prisma.brf.create({
        data: {
          name: `Bulk-import Testfixtur ${key} ${suffix}`,
          organisationNumber: `${orgNumbers[key].slice(0, 6)}-${orgNumbers[key].slice(6)}`,
        },
      });
      brfIds[key] = brf.id;
    }
  }, 30000);

  afterAll(async () => {
    for (const id of Object.values(brfIds)) {
      await prisma.brf.delete({ where: { id } }).catch(() => undefined);
    }
    for (const id of testRunIds) {
      await prisma.bolagsverketBulkImportRun
        .delete({ where: { id } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  }, 30000);

  it('förhindrar överlappande massimporter (en importkörning pågår redan)', async () => {
    const runningRun = await prisma.bolagsverketBulkImportRun.create({
      data: { status: 'RUNNING', totalCount: 1 },
    });
    testRunIds.push(runningRun.id);
    await expect(
      bulkImportService.start(Object.values(brfIds)),
    ).rejects.toBeInstanceOf(ConflictException);
    await prisma.bolagsverketBulkImportRun.update({
      where: { id: runningRun.id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
  });

  it('importerar sekventiellt (scopat till EGNA testfixturer), ett fel stoppar inte resten, och aggregeringen stämmer', async () => {
    const run = await bulkImportService.start(Object.values(brfIds));
    testRunIds.push(run.id);
    expect(run.totalCount).toBe(3);

    let latest = run;
    for (let i = 0; i < 100 && latest.status === 'RUNNING'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      latest = (await bulkImportService.getLatest())!;
    }
    expect(latest.id).toBe(run.id);
    expect(latest.status).toBe('COMPLETED');
    expect(latest.checkedCount).toBe(3);
    expect(latest.importedCount).toBe(2);
    expect(latest.failedCount).toBe(1);

    const snapshots = await prisma.bolagsverketOrganisation.findMany({
      where: { brfId: { in: Object.values(brfIds) } },
    });
    const byBrf = new Map(snapshots.map((s) => [s.brfId, s]));
    expect(byBrf.get(brfIds.ok1)).toBeDefined();
    expect(byBrf.get(brfIds.ok2)).toBeDefined();
    expect(byBrf.get(brfIds.fails)).toBeUndefined();
  }, 30000);

  it('massimport kan INTE ändra Brf-fält - samtliga testfixturer oförändrade', async () => {
    const brfs = await prisma.brf.findMany({
      where: { id: { in: Object.values(brfIds) } },
    });
    for (const brf of brfs) {
      expect(brf.name).toContain('Bulk-import Testfixtur');
      expect(brf.organisationForm).toBeNull();
      expect(brf.status).toBeNull();
      expect(brf.businessDescription).toBeNull();
    }
  });
});
