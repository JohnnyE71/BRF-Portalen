import 'dotenv/config';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { ScbCoverageService } from './scb-coverage.service';
import { ScbBusinessRegistryClient } from '../scb-business-registry/scb-business-registry-client';
import {
  BrfPopulationRunMode,
  BrfPopulationRunStatus,
  BrfPopulationSource,
} from '../../generated/prisma/client';

/**
 * BRF-023C2 DEL 11/12: `ScbDiscrepancyService` mockas ALLTID vid SCB-
 * gränsen (en fejkad `ScbBusinessRegistryClient` med en jest-mock för
 * `fetchCompanies` - aldrig ett riktigt certifikat/nätverksanrop), men
 * kör mot en RIKTIG PrismaService (dev-databasen) för själva
 * persistensen/dataintegriteten - samma etablerade mönster som övriga
 * `*.integration.spec.ts`-filer i denna katalog.
 */

/**
 * Returnerar mock-funktionen SEPARAT (inte via `client.fetchCompanies`) -
 * undviker `@typescript-eslint/unbound-method` som annars triggas av att
 * referera en metod på ett `ScbBusinessRegistryClient`-typat objekt.
 */
function fakeClient(fetchCompaniesResult: () => unknown): {
  client: ScbBusinessRegistryClient;
  fetchCompanies: jest.Mock;
} {
  const fetchCompanies = jest.fn(() => Promise.resolve(fetchCompaniesResult()));
  const client = { fetchCompanies } as unknown as ScbBusinessRegistryClient;
  return { client, fetchCompanies };
}

function fakeFailingClient(message: string): {
  client: ScbBusinessRegistryClient;
  fetchCompanies: jest.Mock;
} {
  const fetchCompanies = jest.fn(() => Promise.reject(new Error(message)));
  const client = { fetchCompanies } as unknown as ScbBusinessRegistryClient;
  return { client, fetchCompanies };
}

function scbRow(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    OrgNr: '7000000000',
    Företagsnamn: 'Testförening',
    'Företagsstatus, kod': '1',
    Företagsstatus: 'Är verksam',
    'Registrerad hos SKV, kod': '1',
    'Registrerad hos SKV': 'Registrerad',
    'Juridisk form, kod': '53',
    'Juridisk form': 'Bostadsrättsföreningar',
    'Säteskommun, kod': '9200',
    Säteskommun: 'Testkommun-Discrepancy',
    'Säteslän, kod': '18',
    Säteslän: 'Örebro',
    PostOrt: 'TESTORT',
    Registreringsdatum: '2010-01-01',
    ...overrides,
  };
}

function uniqueOrgNumber(): string {
  return String(
    6_900_000_000 + Math.floor(Math.random() * 90_000_000),
  ).padStart(10, '0');
}

describe('ScbDiscrepancyService - BRF-023C2', () => {
  let prisma: PrismaService;
  const createdMunicipalityIds: string[] = [];
  const municipalityCode = '9200';
  const municipalityName = 'Testkommun-Discrepancy';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const municipality = await prisma.municipality.create({
      data: {
        code: municipalityCode,
        name: municipalityName,
        normalizedName: municipalityName,
        active: true,
        fetchedAt: new Date(),
      },
    });
    createdMunicipalityIds.push(municipality.id);
  }, 30000);

  afterAll(async () => {
    await prisma.scbPopulationDiscrepancyCheck.deleteMany({
      where: { municipalityCode },
    });
    if (createdMunicipalityIds.length > 0) {
      await prisma.municipality.deleteMany({
        where: { id: { in: createdMunicipalityIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  it('client=null (ej konfigurerat certifikat) ger ett tydligt fel, skapar INGEN rad', async () => {
    const service = new ScbDiscrepancyService(prisma, null);
    const orgNumber = uniqueOrgNumber();
    await expect(
      service.checkOrganisation({
        organisationNumber: orgNumber,
        municipalityCode,
      }),
    ).rejects.toThrow(/inte konfigurerat/);
    const rows = await prisma.scbPopulationDiscrepancyCheck.count({
      where: { organisationNumber: orgNumber },
    });
    expect(rows).toBe(0);
  });

  it('ogiltigt organisationsnummer avvisas innan något SCB-anrop görs', async () => {
    const { client, fetchCompanies } = fakeClient(() => []);
    const service = new ScbDiscrepancyService(prisma, client);
    await expect(
      service.checkOrganisation({
        organisationNumber: '123',
        municipalityCode,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchCompanies).not.toHaveBeenCalled();
  });

  it('okänd kommunkod avvisas innan något SCB-anrop görs', async () => {
    const { client, fetchCompanies } = fakeClient(() => []);
    const service = new ScbDiscrepancyService(prisma, client);
    await expect(
      service.checkOrganisation({
        organisationNumber: uniqueOrgNumber(),
        municipalityCode: '9999999',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchCompanies).not.toHaveBeenCalled();
  });

  it('DEL 4/5: NOT_FOUND_IN_SCB persisteras korrekt med provenance (Source/SourceReference)', async () => {
    const orgNumber = uniqueOrgNumber();
    const { client, fetchCompanies } = fakeClient(() => []);
    const service = new ScbDiscrepancyService(prisma, client);

    const result = await service.checkOrganisation({
      organisationNumber: orgNumber,
      municipalityCode,
    });
    expect(result.reasonCode).toBe('NOT_FOUND_IN_SCB');
    expect(fetchCompanies).toHaveBeenCalledTimes(1);

    const row = await prisma.scbPopulationDiscrepancyCheck.findFirst({
      where: { organisationNumber: orgNumber, municipalityCode },
    });
    expect(row).not.toBeNull();
    expect(row?.reasonCode).toBe('NOT_FOUND_IN_SCB');
    expect(row?.sourceReferenceId).not.toBeNull();

    const sourceRef = await prisma.sourceReference.findUnique({
      where: { id: row?.sourceReferenceId ?? '' },
      include: { source: true },
    });
    expect(sourceRef?.source.type).toBe('EXTERNAL_API');
  });

  it('DEL 4/9: DIFFERENT_MUNICIPALITY (Timmerbyn 1-mönstret, generellt) beräknas och persisteras', async () => {
    const orgNumber = uniqueOrgNumber();
    const { client } = fakeClient(() => [
      scbRow({
        OrgNr: orgNumber,
        'Säteskommun, kod': '2023',
        Säteskommun: 'Malung',
      }),
    ]);
    const service = new ScbDiscrepancyService(prisma, client);
    const result = await service.checkOrganisation({
      organisationNumber: orgNumber,
      municipalityCode,
    });
    expect(result.reasonCode).toBe('DIFFERENT_MUNICIPALITY');
    expect(result.detail).toContain('Malung');
  });

  it('DEL 8 punkt 3: kontrollen är READ-ONLY för Brf/BrfCandidate - noll rader skapade/ändrade', async () => {
    const brfCountBefore = await prisma.brf.count();
    const candidateCountBefore = await prisma.brfCandidate.count();

    const orgNumber = uniqueOrgNumber();
    const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
    const service = new ScbDiscrepancyService(prisma, client);
    await service.checkOrganisation({
      organisationNumber: orgNumber,
      municipalityCode,
    });

    const brfCountAfter = await prisma.brf.count();
    const candidateCountAfter = await prisma.brfCandidate.count();
    expect(brfCountAfter).toBe(brfCountBefore);
    expect(candidateCountAfter).toBe(candidateCountBefore);
  });

  it('DEL 8 punkt 5: samma rate-limiterade `fetchCompanies()`-metod återanvänds - inte en egen, obegränsad HTTP-väg', async () => {
    const orgNumber = uniqueOrgNumber();
    const { client, fetchCompanies } = fakeClient(() => [
      scbRow({ OrgNr: orgNumber }),
    ]);
    const service = new ScbDiscrepancyService(prisma, client);
    await service.checkOrganisation({
      organisationNumber: orgNumber,
      municipalityCode,
    });
    // EXAKT ETT anrop till samma metod klienten redan rate-limiterar internt
    // (se scb-business-registry-client.ts: request() -> rateLimiter.waitForSlot()
    // FÖRE varje HTTP-anrop, testat separat i BRF-023A:s klienttester).
    expect(fetchCompanies).toHaveBeenCalledTimes(1);
  });

  it('DEL 6: getLatestCheck()/getLatestChecksBatch() gör ALDRIG ett SCB-anrop', async () => {
    const { client, fetchCompanies } = fakeFailingClient(
      'getLatestCheck ska ALDRIG anropa SCB',
    );
    const service = new ScbDiscrepancyService(prisma, client);
    const single = await service.getLatestCheck(
      uniqueOrgNumber(),
      municipalityCode,
    );
    const batch = await service.getLatestChecksBatch(
      [uniqueOrgNumber()],
      municipalityCode,
    );
    expect(single).toBeNull();
    expect(batch.size).toBe(0);
    expect(fetchCompanies).not.toHaveBeenCalled();
  });

  it('DEL 6/24: ScbCoverageService.getDetail() gör ALDRIG ett implicit SCB-anrop, även när portalOnly/candidateOnly saknar en kontroll ("Orsak ej fastställd")', async () => {
    const { client, fetchCompanies } = fakeFailingClient(
      'getDetail() ska ALDRIG trigga ett SCB-anrop',
    );
    const discrepancy = new ScbDiscrepancyService(prisma, client);
    const coverage = new ScbCoverageService(prisma, discrepancy);

    const scope = `Testkommun-Discrepancy-Detail-${Date.now()}`;
    const registeredOrgNr = uniqueOrgNumber();
    const portalOnlyOrgNr = uniqueOrgNumber();

    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType: 'MUNICIPALITY',
        scopeValue: scope,
        municipalityCode,
        municipalityName: scope,
        status: BrfPopulationRunStatus.COMPLETED,
        totalSourceRecords: 1,
        totalBrfRecords: 1,
        exactMatches: 1,
      },
    });
    await prisma.brfPopulationRunSample.create({
      data: {
        runId: run.id,
        kind: 'MATCH',
        matchResult: 'EXISTING_BRF',
        organisationNumber: registeredOrgNr,
        name: 'Registrerad testförening',
      },
    });
    const brf = await prisma.brf.create({
      data: {
        name: 'Portal-only testförening',
        organisationNumber: portalOnlyOrgNr,
        municipality: scope,
      },
    });

    try {
      const detail = await coverage.getDetail(municipalityCode);
      expect(fetchCompanies).not.toHaveBeenCalled();
      expect(detail.portalOnly).toHaveLength(1);
      expect(detail.portalOnly[0].discrepancy.reasonCode).toBeNull();
      expect(detail.portalOnly[0].discrepancy.reason).toBe(
        'Orsak ej fastställd',
      );
      // DEL 10: coverage-matematiken påverkas inte av avsaknaden av en kontroll.
      expect(detail.populationTotal).toBe(1);
      expect(detail.registeredBrfCount).toBe(1);
      expect(detail.knownCoveragePercent).toBe(100);
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
      await prisma.brfPopulationDiscoveryRun.delete({ where: { id: run.id } });
    }
  });

  it('DEL 10: en persisterad avvikelsekontroll ändrar ALDRIG coverage-matematiken (samma tal före/efter)', async () => {
    const scope = `Testkommun-Discrepancy-Coverage-${Date.now()}`;
    const registeredOrgNr = uniqueOrgNumber();
    const portalOnlyOrgNr = uniqueOrgNumber();

    const run = await prisma.brfPopulationDiscoveryRun.create({
      data: {
        source: BrfPopulationSource.SCB_BUSINESS_REGISTRY,
        mode: BrfPopulationRunMode.PREVIEW,
        scopeType: 'MUNICIPALITY',
        scopeValue: scope,
        municipalityCode,
        municipalityName: scope,
        status: BrfPopulationRunStatus.COMPLETED,
        totalSourceRecords: 1,
        totalBrfRecords: 1,
        exactMatches: 1,
      },
    });
    await prisma.brfPopulationRunSample.create({
      data: {
        runId: run.id,
        kind: 'MATCH',
        matchResult: 'EXISTING_BRF',
        organisationNumber: registeredOrgNr,
        name: 'Registrerad testförening',
      },
    });
    const brf = await prisma.brf.create({
      data: {
        name: 'Portal-only testförening 2',
        organisationNumber: portalOnlyOrgNr,
        municipality: scope,
      },
    });

    try {
      const { client: noCheckClient } = fakeFailingClient('ska inte anropas');
      const coverageBefore = new ScbCoverageService(
        prisma,
        new ScbDiscrepancyService(prisma, noCheckClient),
      );
      const before = await coverageBefore.getDetail(municipalityCode);

      const { client: checkClient } = fakeClient(() => [
        scbRow({
          OrgNr: portalOnlyOrgNr,
          'Företagsstatus, kod': '9',
          Företagsstatus: 'Är ej längre verksam',
        }),
      ]);
      const discrepancyService = new ScbDiscrepancyService(prisma, checkClient);
      await discrepancyService.checkOrganisation({
        organisationNumber: portalOnlyOrgNr,
        municipalityCode,
      });

      const coverageAfter = new ScbCoverageService(
        prisma,
        new ScbDiscrepancyService(prisma, noCheckClient),
      );
      const after = await coverageAfter.getDetail(municipalityCode);

      expect(after.populationTotal).toBe(before.populationTotal);
      expect(after.registeredBrfCount).toBe(before.registeredBrfCount);
      expect(after.knownTotal).toBe(before.knownTotal);
      expect(after.missingCount).toBe(before.missingCount);
      expect(after.registeredCoveragePercent).toBe(
        before.registeredCoveragePercent,
      );
      expect(after.knownCoveragePercent).toBe(before.knownCoveragePercent);
      // Enda skillnaden: orsaken är nu fastställd istället för "Orsak ej fastställd".
      expect(before.portalOnly[0].discrepancy.reasonCode).toBeNull();
      expect(after.portalOnly[0].discrepancy.reasonCode).toBe('INACTIVE');
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
      await prisma.brfPopulationDiscoveryRun.delete({ where: { id: run.id } });
    }
  });
});
