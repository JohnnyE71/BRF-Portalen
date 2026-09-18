import 'dotenv/config';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  ScbContactPreviewService,
  isRunStale,
} from './scb-contact-preview.service';
import { ScbBusinessRegistryClient } from '../scb-business-registry/scb-business-registry-client';
import { ScbBusinessRegistryPopulationProvider } from '../scb-business-registry/population/scb-business-registry-population.provider';
import { BrfPopulationRunStatus } from '../../generated/prisma/client';
import { ScbContactImportService } from './scb-contact-import.service';

/**
 * BRF-023E DEL 6-12/39: `ScbContactPreviewService` mockas ALLTID vid SCB-
 * gränsen (fejkad klient + fejkad provider), men kör mot en RIKTIG
 * PrismaService för att verifiera den faktiska asynkrona livscykeln,
 * dataintegriteten och race-säkerheten - samma etablerade mönster som
 * BRF-023D:s testsvit.
 */

function fakeClient(fetchCompaniesResult: () => unknown): {
  client: ScbBusinessRegistryClient;
  fetchCompanies: jest.Mock<Promise<unknown>, [Record<string, unknown>]>;
} {
  const fetchCompanies = jest.fn(() =>
    Promise.resolve(fetchCompaniesResult()),
  ) as unknown as jest.Mock<Promise<unknown>, [Record<string, unknown>]>;
  const client = { fetchCompanies } as unknown as ScbBusinessRegistryClient;
  return { client, fetchCompanies };
}

function fakeProvider(
  count: number,
  tooLarge = false,
): {
  provider: ScbBusinessRegistryPopulationProvider;
  countMunicipality: jest.Mock;
} {
  const countMunicipality = jest.fn(() => Promise.resolve({ count, tooLarge }));
  const provider = {
    countMunicipality,
  } as unknown as ScbBusinessRegistryPopulationProvider;
  return { provider, countMunicipality };
}

function scbRow(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    OrgNr: '7000000000',
    Företagsnamn: 'Testförening',
    'Säteskommun, kod': '9230',
    Säteskommun: 'Testkommun-KontaktPreviewAsync',
    Telefon: '019213260',
    'E-post': 'info@testforening.se',
    ...overrides,
  };
}

function luhnFix(nineDigitsPlusAny: string): string {
  const digits = nineDigitsPlusAny.slice(0, 9).split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    let d = digits[i];
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  return nineDigitsPlusAny.slice(0, 9) + String(check);
}

function uniqueOrgNumber(): string {
  const base = String(
    6_900_000_000 + Math.floor(Math.random() * 90_000_000),
  ).padStart(10, '0');
  return luhnFix(base);
}

async function waitForTerminalStatus(
  service: ScbContactPreviewService,
  runId: string,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await service.getRun(runId);
    if (run.status !== 'PENDING' && run.status !== 'RUNNING') return run;
    if (Date.now() > deadline) {
      throw new Error(
        `ScbContactPreviewRun ${runId} nådde inget slutstatus inom ${timeoutMs}ms (senast: ${run.status}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('ScbContactPreviewService (asynkron) - BRF-023E', () => {
  let prisma: PrismaService;
  const municipalityCode = '9230';
  const municipalityName = 'Testkommun-KontaktPreviewAsync';
  const createdMunicipalityIds: string[] = [];
  const createdRunIds: string[] = [];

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
    await prisma.scbContactPreviewRun.deleteMany({
      where: { id: { in: createdRunIds } },
    });
    if (createdMunicipalityIds.length > 0) {
      await prisma.municipality.deleteMany({
        where: { id: { in: createdMunicipalityIds } },
      });
    }
    await prisma.$disconnect();
  }, 30000);

  it('client/provider=null (ej konfigurerat certifikat) ger ett tydligt fel, skapar INGEN körning', async () => {
    const service = new ScbContactPreviewService(prisma, null, null);
    await expect(service.startPreview(municipalityCode)).rejects.toThrow(
      /inte konfigurerat/,
    );
  });

  it('okänd kommunkod avvisas innan något SCB-anrop görs', async () => {
    const { client, fetchCompanies } = fakeClient(() => []);
    const { provider, countMunicipality } = fakeProvider(0);
    const service = new ScbContactPreviewService(prisma, client, provider);
    await expect(service.startPreview('9999999')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(countMunicipality).not.toHaveBeenCalled();
    expect(fetchCompanies).not.toHaveBeenCalled();
  });

  it('DEL6: POST svarar omedelbart med run-id, status PENDING - körningen slutförs asynkront i bakgrunden', async () => {
    const { client } = fakeClient(() => [scbRow()]);
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);

    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    expect(started.status).toBe('PENDING');

    const finished = await waitForTerminalStatus(service, started.id);
    expect(finished.status).toBe('COMPLETED');
    expect(finished.populationTotal).toBe(1);
    expect(finished.processed).toBe(1);
  });

  it('DEL5: tooLarge=true ger FAILED, ingen fetchCompanies()-anrop', async () => {
    const { client, fetchCompanies } = fakeClient(() => []);
    const { provider } = fakeProvider(5000, true);
    const service = new ScbContactPreviewService(prisma, client, provider);

    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    const finished = await waitForTerminalStatus(service, started.id);
    expect(finished.status).toBe('FAILED');
    expect(finished.errorMessage).toContain('överskrider gränsen');
    expect(fetchCompanies).not.toHaveBeenCalled();
  });

  it('DEL10: samma kommun kan inte ha två samtidiga PENDING/RUNNING-körningar (applikationsnivå-kontroll)', async () => {
    const { client } = fakeClient(
      () =>
        new Promise((resolve) => setTimeout(() => resolve([scbRow()]), 200)),
    );
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);

    const first = await service.startPreview(municipalityCode);
    createdRunIds.push(first.id);
    await expect(service.startPreview(municipalityCode)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await waitForTerminalStatus(service, first.id);
  });

  it('DEL10: race-säkerhet på DATABASNIVÅ - två samtidiga create()-anrop för samma kommun ger endast EN lyckad körning', async () => {
    // Kringgår applikationsnivå-kontrollen (findFirst) genom att anropa
    // prisma.scbContactPreviewRun.create() direkt två gånger "samtidigt" -
    // det partiella unika indexet (migrationen) måste fånga detta, inte
    // bara service-lagrets egen findFirst-kontroll.
    const attempts = await Promise.allSettled([
      prisma.scbContactPreviewRun.create({
        data: { municipalityCode, municipalityName },
      }),
      prisma.scbContactPreviewRun.create({
        data: { municipalityCode, municipalityName },
      }),
    ]);
    const fulfilled = attempts.filter((a) => a.status === 'fulfilled');
    const rejected = attempts.filter((a) => a.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // Städas direkt (inte bara i afterAll) - annars blockerar denna
    // kvarlämnade PENDING-rad varje efterföljande test i filen från att
    // starta en ny preview för samma kommun (samma partiella unika index
    // som testet självt verifierar).
    for (const result of fulfilled) {
      if (result.status === 'fulfilled') {
        await prisma.scbContactPreviewRun.delete({
          where: { id: result.value.id },
        });
      }
    }
  });

  it('DEL11: cancel() på en pågående körning ger CANCELLED, inte COMPLETED', async () => {
    const { client } = fakeClient(
      () =>
        new Promise((resolve) => setTimeout(() => resolve([scbRow()]), 300)),
    );
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);

    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    await service.cancelPreview(started.id);
    const finished = await waitForTerminalStatus(service, started.id);
    expect(finished.status).toBe('CANCELLED');
  });

  it('DEL11: cancel() på en redan avslutad körning avvisas', async () => {
    const { client } = fakeClient(() => [scbRow()]);
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);
    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    await waitForTerminalStatus(service, started.id);
    await expect(service.cancelPreview(started.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('DEL12: tekniskt fel (fetchCompanies() kastar) ger FAILED med felmeddelande, inga hemligheter', async () => {
    const fetchCompanies = jest.fn(() =>
      Promise.reject(new Error('Simulerat SCB-fel utan hemligheter')),
    );
    const client = { fetchCompanies } as unknown as ScbBusinessRegistryClient;
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);

    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    const finished = await waitForTerminalStatus(service, started.id);
    expect(finished.status).toBe('FAILED');
    expect(finished.errorMessage).toContain('Simulerat SCB-fel');
    expect(finished.errorMessage).not.toMatch(/cert|password|lösenord/i);
  });

  it('DEL8: matchning/klassificering + summering är korrekt (samma logik som BRF-023D, nu persisterad)', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Async preview testförening',
        organisationNumber: orgNumber,
        municipality: municipalityName,
      },
    });
    try {
      const { client } = fakeClient(() => [
        scbRow({ OrgNr: orgNumber }),
        scbRow({ OrgNr: uniqueOrgNumber(), 'E-post': 'inte-en-adress' }),
      ]);
      const { provider } = fakeProvider(2);
      const service = new ScbContactPreviewService(prisma, client, provider);
      const started = await service.startPreview(municipalityCode);
      createdRunIds.push(started.id);
      const finished = await waitForTerminalStatus(service, started.id);

      expect(finished.status).toBe('COMPLETED');
      expect(finished.populationTotal).toBe(2);
      expect(finished.matchedBrfCount).toBe(1);
      expect(finished.noBrfCount).toBe(1);
      expect(finished.newPhoneCount).toBe(2);
      expect(finished.newEmailCount).toBe(1);
      expect(finished.invalidEmailCount).toBe(1);

      const items = await service.getItems(started.id);
      expect(items).toHaveLength(2);
      const matched = items.find((i) => i.brfId === brf.id);
      expect(matched?.phoneStatus).toBe('NEW');
      expect(matched?.matchStatus).toBe('MATCHED');
      const noBrfItem = items.find((i) => i.brfId !== brf.id);
      expect(noBrfItem?.matchStatus).toBe('NO_BRF');
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('SCB-BRF-146 STEG 29: en namnvariation blockerar ALDRIG en exakt org.nr-match (matchning är rent org.nr-baserad)', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Brf Granhäcken',
        organisationNumber: orgNumber,
        municipality: municipalityName,
      },
    });
    try {
      const { client } = fakeClient(() => [
        scbRow({
          OrgNr: orgNumber,
          Företagsnamn: 'BOSTADSRÄTTSFÖRENINGEN GRANHÄCKEN',
        }),
      ]);
      const { provider } = fakeProvider(1);
      const service = new ScbContactPreviewService(prisma, client, provider);
      const started = await service.startPreview(municipalityCode);
      createdRunIds.push(started.id);
      await waitForTerminalStatus(service, started.id);

      const items = await service.getItems(started.id);
      expect(items).toHaveLength(1);
      expect(items[0].matchStatus).toBe('MATCHED');
      expect(items[0].brfId).toBe(brf.id);
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('SCB-BRF-146 STEG 17/18/30: org.nr matchar en Brf i en ANNAN kommun ⇒ MUNICIPALITY_CONFLICT, brfId synligt men INTE räknat som matchedBrfCount', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Brf i annan kommun',
        organisationNumber: orgNumber,
        municipality: 'Testkommun-EnAnnanKommun',
      },
    });
    try {
      const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
      const { provider } = fakeProvider(1);
      const service = new ScbContactPreviewService(prisma, client, provider);
      const started = await service.startPreview(municipalityCode);
      createdRunIds.push(started.id);
      const finished = await waitForTerminalStatus(service, started.id);

      expect(finished.matchedBrfCount).toBe(0);
      expect(finished.noBrfCount).toBe(1);

      const items = await service.getItems(started.id);
      expect(items).toHaveLength(1);
      expect(items[0].matchStatus).toBe('MUNICIPALITY_CONFLICT');
      // Synlig för mänsklig granskning - vilken Brf org.nr:et faktiskt pekar på.
      expect(items[0].brfId).toBe(brf.id);
      expect(items[0].brfName).toBe('Brf i annan kommun');
    } finally {
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });

  it('SCB-BRF-146 STEG 11/32: två Brf delar samma normaliserade org.nr ⇒ DUPLICATE_ORG_NUMBER, brfId sätts ALDRIG', async () => {
    const orgNumber = uniqueOrgNumber();
    const brfA = await prisma.brf.create({
      data: {
        name: 'Dubblett A',
        organisationNumber: orgNumber,
        municipality: municipalityName,
      },
    });
    const brfB = await prisma.brf.create({
      data: {
        name: 'Dubblett B',
        // Samma org.nr, annat format (bindestreck) - måste ändå upptäckas som samma normaliserade nummer.
        organisationNumber: `${orgNumber.slice(0, 6)}-${orgNumber.slice(6)}`,
        municipality: municipalityName,
      },
    });
    try {
      const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
      const { provider } = fakeProvider(1);
      const service = new ScbContactPreviewService(prisma, client, provider);
      const started = await service.startPreview(municipalityCode);
      createdRunIds.push(started.id);
      const finished = await waitForTerminalStatus(service, started.id);

      expect(finished.matchedBrfCount).toBe(0);
      expect(finished.noBrfCount).toBe(1);

      const items = await service.getItems(started.id);
      expect(items).toHaveLength(1);
      expect(items[0].matchStatus).toBe('DUPLICATE_ORG_NUMBER');
      expect(items[0].brfId).toBeNull();
    } finally {
      await prisma.brf.delete({ where: { id: brfA.id } });
      await prisma.brf.delete({ where: { id: brfB.id } });
    }
  });

  it('SCB-BRF-146 STEG 14/15: en SCB-post vars EGEN kommunkod avviker från den efterfrågade exkluderas helt, räknas i foreignMunicipalityCount', async () => {
    const foreignOrgNumber = uniqueOrgNumber();
    const inScopeOrgNumber = uniqueOrgNumber();
    const { client } = fakeClient(() => [
      scbRow({ OrgNr: inScopeOrgNumber }),
      scbRow({
        OrgNr: foreignOrgNumber,
        'Säteskommun, kod': '2281',
        Säteskommun: 'Sundsvall',
      }),
    ]);
    // countResult speglar SCB:s RÅA svar (2 rader) - COUNT_FETCH_MISMATCH-
    // kontrollen jämför mot det obehandlade svaret, INTE mot resultatet
    // efter det lokala kommunfiltret.
    const { provider } = fakeProvider(2);
    const service = new ScbContactPreviewService(prisma, client, provider);
    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    const finished = await waitForTerminalStatus(service, started.id);

    expect(finished.status).toBe('COMPLETED');
    expect(finished.populationTotal).toBe(2);
    expect(finished.foreignMunicipalityCount).toBe(1);

    const items = await service.getItems(started.id);
    // Endast den kommun-korrekta posten persisteras - den avvikande finns INTE i resultatet.
    expect(items).toHaveLength(1);
    expect(items[0].organisationNumber).toBe(inScopeOrgNumber);
  });

  it('DEL23: isRunStale() - FRESH direkt efter COMPLETED, STALE efter tröskeln', () => {
    const now = new Date();
    expect(
      isRunStale({
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: now,
      }),
    ).toBe(false);
    const oldDate = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    expect(
      isRunStale({
        status: BrfPopulationRunStatus.COMPLETED,
        completedAt: oldDate,
      }),
    ).toBe(true);
    expect(
      isRunStale({ status: BrfPopulationRunStatus.RUNNING, completedAt: null }),
    ).toBe(false);
  });

  it('DEL16/19: resolveItemsForImport() kräver COMPLETED, avvisar en pågående/ej-klar körning', async () => {
    const { client } = fakeClient(
      () =>
        new Promise((resolve) => setTimeout(() => resolve([scbRow()]), 300)),
    );
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);
    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    await expect(
      service.resolveItemsForImport(started.id, [
        { itemId: 'x', field: 'PHONE' },
      ]),
    ).rejects.toBeInstanceOf(ConflictException);
    await waitForTerminalStatus(service, started.id);
  });

  it('DEL16/23: resolveItemsForImport() returnerar stale:true för en gammal COMPLETED-körning, gör inget SCB-anrop', async () => {
    const { client } = fakeClient(() => [scbRow()]);
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);
    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    await waitForTerminalStatus(service, started.id);

    await prisma.scbContactPreviewRun.update({
      where: { id: started.id },
      data: { completedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) },
    });

    const resolution = await service.resolveItemsForImport(started.id, [
      { itemId: 'irrelevant', field: 'PHONE' },
    ]);
    expect(resolution.stale).toBe(true);
  });

  it('DEL16: resolveItemsForImport() löser itemId till rätt organisationsnummer för en färsk COMPLETED-körning', async () => {
    const orgNumber = uniqueOrgNumber();
    const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);
    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    await waitForTerminalStatus(service, started.id);

    const items = await service.getItems(started.id);
    const resolution = await service.resolveItemsForImport(started.id, [
      { itemId: items[0].id, field: 'PHONE' },
    ]);
    expect(resolution.stale).toBe(false);
    if (!resolution.stale) {
      expect(resolution.resolved).toEqual([
        { organisationNumber: orgNumber, field: 'PHONE' },
      ]);
    }
  });

  it('DEL24: listRuns() returnerar historik, senaste först, filtrerbart per kommun', async () => {
    const { client } = fakeClient(() => [scbRow()]);
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);
    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    await waitForTerminalStatus(service, started.id);

    const runs = await service.listRuns(municipalityCode);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs[0].municipalityCode).toBe(municipalityCode);
  });

  it('DEL9: en preview som redan startats fortsätter oberoende av anroparen - att INTE invänta returvärdet stoppar inte körningen', async () => {
    const orgNumber = uniqueOrgNumber();
    const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
    const { provider } = fakeProvider(1);
    const service = new ScbContactPreviewService(prisma, client, provider);

    const started = await service.startPreview(municipalityCode);
    createdRunIds.push(started.id);
    // Simulerar en klient som lämnar sidan direkt efter POST - inget mer
    // anrop görs mot `service` här förrän en helt NY poll, som en ny HTTP-
    // request (GET) skulle göra efter en sidomladdning.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const run = await service.getRun(started.id);
    expect(run.status).toBe('COMPLETED');
  });

  it('DEL13/19/20/21: full run-skopad importkedja - resolveItemsForImport() + ScbContactImportService.importSelected() (oförändrad) skapar BrfContact, idempotent vid upprepning', async () => {
    const orgNumber = uniqueOrgNumber();
    const brf = await prisma.brf.create({
      data: {
        name: 'Run-scoped import testförening',
        organisationNumber: orgNumber,
        municipality: municipalityName,
      },
    });
    try {
      const { client } = fakeClient(() => [scbRow({ OrgNr: orgNumber })]);
      const { provider } = fakeProvider(1);
      const previewService = new ScbContactPreviewService(
        prisma,
        client,
        provider,
      );
      const started = await previewService.startPreview(municipalityCode);
      createdRunIds.push(started.id);
      await waitForTerminalStatus(previewService, started.id);

      const items = await previewService.getItems(started.id);
      expect(items).toHaveLength(1);
      expect(items[0].brfId).toBe(brf.id);

      const resolution = await previewService.resolveItemsForImport(
        started.id,
        [{ itemId: items[0].id, field: 'PHONE' }],
      );
      expect(resolution.stale).toBe(false);
      if (resolution.stale) return;

      const importer = new ScbContactImportService(prisma, client);
      const firstImport = await importer.importSelected(
        resolution.resolved,
        resolution.municipalityName,
      );
      expect(firstImport.items[0].outcome).toBe('CREATED');

      const contactCount = await prisma.brfContact.count({
        where: { brfId: brf.id },
      });
      expect(contactCount).toBe(1);

      // DEL21: samma urval importerat en andra gång ⇒ 0 nya dubbletter.
      const secondImport = await importer.importSelected(
        resolution.resolved,
        resolution.municipalityName,
      );
      expect(secondImport.items[0].outcome).toBe('ALREADY_EXISTS');
      const contactCountAfter = await prisma.brfContact.count({
        where: { brfId: brf.id },
      });
      expect(contactCountAfter).toBe(1);
    } finally {
      await prisma.brfContact.deleteMany({ where: { brfId: brf.id } });
      await prisma.brf.delete({ where: { id: brf.id } });
    }
  });
});
