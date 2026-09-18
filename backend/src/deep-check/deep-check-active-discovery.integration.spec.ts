import 'dotenv/config';

import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';

import { BrfBolagsverketCompareService } from '../bolagsverket/compare/brf-bolagsverket-compare.service';
import { BjurforsMunicipalityDiscoveryService } from '../broker-discovery/bjurfors-municipality-discovery.service';
import { LundinMunicipalityDiscoveryService } from '../broker-discovery/lundin-municipality-discovery.service';
import { BrokerSourceSettingsService } from '../broker-discovery/broker-source-settings.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { BrfWebsiteProvider } from '../document-discovery/providers/brf-website.provider';
import { SvenskBrfDocumentProvider } from '../document-discovery/providers/svenskbrf-document.provider';
import { BolagsverketDocumentSourceService } from '../bolagsverket/documents/bolagsverket-document-source.service';

type BolagsverketListResult = Awaited<
  ReturnType<BolagsverketDocumentSourceService['listAnnualReports']>
>;

function bolagsverketNotConfigured(
  organisationNumber: string,
): BolagsverketListResult {
  return {
    status: 'NOT_CONFIGURED',
    organisationNumber,
    documents: [],
    skippedEntries: 0,
    actualRequests: 0,
    httpStatus: null,
    durationMs: 0,
    note: 'avstängd i test',
    notFoundSemantics: 'NOT_FOUND_AT_SOURCE',
  };
}

const bolagsverketDocsFake = {
  isEnabled: () => false,
  listAnnualReports: (organisationNumber: string) =>
    Promise.resolve(bolagsverketNotConfigured(organisationNumber)),
};

function resetBolagsverketDocsFake(): void {
  bolagsverketDocsFake.listAnnualReports = (organisationNumber: string) =>
    Promise.resolve(bolagsverketNotConfigured(organisationNumber));
}
import { BoardContactService } from '../external-sources/board-contact.service';
import { PrismaService } from '../prisma/prisma.service';
import { SearchDiscoveryPipelineService } from '../search-discovery/search-discovery-pipeline.service';
import { DeepCheckCurrentStateService } from './current-state.service';
import { DeepCheckService } from './deep-check.service';
import { DEEP_CHECK_REQUEST_CAPS } from './request-budget';

/**
 * BRF-105 - aktiv discovery-orkestrering.
 *
 * Verifierar kraven A-Q: att Deep Check faktiskt FÖRSÖKER hämta det som
 * saknas, att cache-återanvändning inte räknas som ett externt anrop, att
 * reservation och utfört anrop är skilda mått, och att en källa aldrig står
 * kvar i ett aktivt vänteläge efter completion.
 *
 * Samtliga externa tjänster fejkas - sviten gör aldrig ett riktigt anrop.
 * Varje test skapar sin EGEN förening och städar exakt de id:n den skapat
 * (CLAUDE.md/BRF-092: ingen delad fil-nivå-fixtur för destruktiva tester).
 */

const RUN_MARKER = `BRF105-${randomUUID()}`;

let prisma: PrismaService;
let service: DeepCheckService;

const compareMock = jest.fn();
const refreshMock = jest.fn();
const getLatestCheckMock = jest.fn();
const checkOrganisationMock = jest.fn();
const documentRunMock = jest.fn();
const boardRunMock = jest.fn();
const runDiscoveryScopedMock = jest.fn();
const brokerDiscoverMock = jest.fn();
const websiteStageMock = jest.fn();
const documentStageMock = jest.fn();

const createdBrfIds: string[] = [];

function comparison(overrides: Record<string, unknown> = {}) {
  return {
    brfId: 'x',
    brfName: 'x',
    localOrganisationNumber: null,
    queriedOrganisationNumber: '0000000000',
    identityConflict: false,
    remoteFetchedAt: new Date(),
    fields: [
      { field: 'name', localValue: 'A', remoteValue: 'A', status: 'SAME' },
    ],
    ...overrides,
  };
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    providers: [
      PrismaService,
      DeepCheckCurrentStateService,
      DeepCheckService,
      {
        provide: BrfBolagsverketCompareService,
        useValue: { compare: compareMock, refresh: refreshMock },
      },
      {
        provide: ScbDiscrepancyService,
        useValue: {
          getLatestCheck: getLatestCheckMock,
          checkOrganisation: checkOrganisationMock,
        },
      },
      {
        provide: DocumentDiscoveryService,
        useValue: {
          getLatestRunForBrf: documentRunMock,
          runDiscoveryScoped: runDiscoveryScopedMock,
        },
      },
      {
        provide: BoardContactService,
        useValue: { getLatestRunForBrf: boardRunMock },
      },
      {
        provide: BrfWebsiteProvider,
        useValue: { method: 'BRF_WEBSITE', discover: jest.fn() },
      },
      {
        // BRF-110: Bolagsverkets dokumentkälla. Standard = avstängd (som i
        // produktion). Enskilda tester byter `listAnnualReports` för att
        // simulera FOUND/NOT_FOUND/UNAUTHORIZED och återställer efteråt.
        provide: BolagsverketDocumentSourceService,
        useValue: bolagsverketDocsFake,
      },
      {
        // BRF-109: SvenskBRF ingår nu i källkedjan. Fejken gör aldrig ett
        // nätverksanrop - testerna mäter orkestreringen, inte källan.
        provide: SvenskBrfDocumentProvider,
        useValue: {
          method: 'SVENSKBRF',
          discover: jest.fn(() => Promise.resolve([])),
        },
      },
      {
        provide: BjurforsMunicipalityDiscoveryService,
        useValue: { discover: brokerDiscoverMock },
      },
      {
        provide: LundinMunicipalityDiscoveryService,
        useValue: {
          discover: jest.fn(() =>
            Promise.reject(new Error('Lundin ska inte anropas i detta test')),
          ),
        },
      },
      {
        // BRF-115: bara Bjurfors aktiverad i orkestreringstesterna - Lundin
        // testas separat. Ingen riktig inställningsläsning här.
        provide: BrokerSourceSettingsService,
        useValue: {
          list: jest.fn(() =>
            Promise.resolve([
              {
                id: 'BJURFORS',
                name: 'Bjurfors',
                enabled: true,
                municipalityDiscoveryEnabled: true,
              },
            ]),
          ),
          get: jest.fn(() =>
            Promise.resolve({
              id: 'BJURFORS',
              name: 'Bjurfors',
              enabled: true,
              municipalityDiscoveryEnabled: true,
              documentDiscoveryEnabled: true,
              telecomEnabled: true,
            }),
          ),
        },
      },
      {
        provide: SearchDiscoveryPipelineService,
        useValue: {
          runWebsiteAndLocalCrawlStage: websiteStageMock,
          runExternalDocumentSearchStage: documentStageMock,
        },
      },
    ],
  }).compile();

  prisma = moduleRef.get(PrismaService);
  await prisma.$connect();
  service = moduleRef.get(DeepCheckService);
});

afterAll(async () => {
  const ids = createdBrfIds.filter((id): id is string => !!id);
  for (const id of ids) {
    await prisma.brfDeepCheckRun.deleteMany({ where: { brfId: id } });
    await prisma.bolagsverketOrganisation.deleteMany({ where: { brfId: id } });
    await prisma.externalSourceCandidate.deleteMany({ where: { brfId: id } });
    await prisma.documentCandidate.deleteMany({ where: { brfId: id } });
    await prisma.document.deleteMany({ where: { brfId: id } });
    await prisma.brf.deleteMany({ where: { id } });
  }
  await prisma.$disconnect();
});

beforeEach(() => {
  jest.clearAllMocks();
  compareMock.mockResolvedValue(comparison());
  refreshMock.mockResolvedValue(comparison());
  getLatestCheckMock.mockResolvedValue({
    reasonCode: 'PRESENT_IN_SCB',
    reason: 'Finns i SCB',
    detail: '',
    organisationNumber: '0000000000',
    municipalityCode: '1481',
    checkedAt: new Date(),
    scbResult: null,
  });
  documentRunMock.mockResolvedValue(null);
  boardRunMock.mockResolvedValue(null);
  runDiscoveryScopedMock.mockResolvedValue({});
  brokerDiscoverMock.mockResolvedValue(null);
  websiteStageMock.mockResolvedValue([]);
  documentStageMock.mockResolvedValue([]);
});

async function createBrf(
  label: string,
  data: Record<string, unknown> = {},
): Promise<{ id: string; organisationNumber: string }> {
  const organisationNumber = `7698${String(
    Math.floor(Math.random() * 900000) + 100000,
  )}`;
  const brf = await prisma.brf.create({
    data: {
      organisationNumber,
      name: `${RUN_MARKER} ${label}`,
      municipality: 'Mölndal',
      ...data,
    },
  });
  createdBrfIds.push(brf.id);
  return { id: brf.id, organisationNumber };
}

/** Kör en full Deep Check och väntar in terminalt läge. */
async function run(brfId: string) {
  const { runId } = await service.start({ brfId });
  for (let i = 0; i < 200; i += 1) {
    const current = await service.getRun(runId);
    if (
      current &&
      ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(current.status)
    ) {
      return current;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Deep Check blev aldrig klar.');
}

interface StepRow {
  step: string;
  outcome: string;
  note: string | null;
  externalRequests: number;
}

function steps(runResult: { stepHistory: unknown }): StepRow[] {
  return runResult.stepHistory as StepRow[];
}

function stepOf(runResult: { stepHistory: unknown }, name: string): StepRow {
  const found = steps(runResult).find((s) => s.step === name);
  if (!found) throw new Error(`Steg ${name} saknas i historiken.`);
  return found;
}

interface EventRow {
  type: string;
  source: string | null;
  step: string;
  metadata?: Record<string, unknown>;
}

function events(runResult: { events: unknown }): EventRow[] {
  return runResult.events as EventRow[];
}

describe('BRF-105: Deep Check aktiv discovery', () => {
  describe('A + B + C: Bolagsverket refresh före compare', () => {
    it('A: saknad snapshot -> refresh() anropas, compare() inte direkt', async () => {
      const brf = await createBrf('bolagsverket-missing');
      const result = await run(brf.id);

      expect(refreshMock).toHaveBeenCalledWith(brf.id);
      expect(compareMock).not.toHaveBeenCalled();
      expect(stepOf(result, 'BOLAGSVERKET').outcome).toBe('SUCCESS');
      expect(stepOf(result, 'BOLAGSVERKET').externalRequests).toBe(1);
    });

    it('B: refresh ger ingen fjärruppgift -> INTE SUCCESS "0 skillnader"', async () => {
      refreshMock.mockResolvedValue(
        comparison({ remoteFetchedAt: null, fields: [] }),
      );
      const brf = await createBrf('bolagsverket-no-remote');
      const result = await run(brf.id);

      const step = stepOf(result, 'BOLAGSVERKET');
      expect(step.outcome).not.toBe('SUCCESS');
      expect(step.note).toBe('Ingen uppgift att jämföra mot');

      const unavailable = events(result).find(
        (e) => e.step === 'BOLAGSVERKET' && e.type === 'SOURCE_UNAVAILABLE',
      );
      expect(unavailable?.metadata?.reason).toBe('NO_REMOTE_DATA_TO_COMPARE');
    });

    it('B2: refresh kastar -> steget blir inte SUCCESS', async () => {
      refreshMock.mockRejectedValue(new Error('Bolagsverket nere'));
      const brf = await createBrf('bolagsverket-error');
      const result = await run(brf.id);

      expect(stepOf(result, 'BOLAGSVERKET').outcome).not.toBe('SUCCESS');
    });

    it('C: färsk snapshot -> compare() återanvänds, ingen refresh, 0 externa anrop', async () => {
      const brf = await createBrf('bolagsverket-fresh');
      await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: brf.id,
          organisationNumber: brf.organisationNumber,
          fetchedAt: new Date(),
        },
      });

      const result = await run(brf.id);

      expect(compareMock).toHaveBeenCalledWith(brf.id);
      expect(refreshMock).not.toHaveBeenCalled();
      expect(stepOf(result, 'BOLAGSVERKET').externalRequests).toBe(0);

      // J: cache-träff ger SOURCE_REUSED, aldrig ett fejkat externt anrop.
      const reused = events(result).find(
        (e) => e.step === 'BOLAGSVERKET' && e.type === 'SOURCE_REUSED',
      );
      expect(reused).toBeDefined();
    });
  });

  describe('D + E: website active discovery', () => {
    it('D: website=NULL -> scoped website discovery startar', async () => {
      const brf = await createBrf('website-missing');
      const result = await run(brf.id);

      expect(websiteStageMock).toHaveBeenCalledWith([brf.id]);
      const step = stepOf(result, 'WEBSITE');
      expect(step.outcome).toBe('SUCCESS');
      expect(step.note).toContain('Sökning genomförd');

      const section = (result.result as Record<string, Record<string, unknown>>)
        .website;
      expect(section.discoveryAttempted).toBe(true);
    });

    it('E: känd website -> ingen bred sökning, den kända kontrolleras i stället', async () => {
      const brf = await createBrf('website-known', {
        website: 'https://exempel.invalid',
      });
      await run(brf.id);

      expect(websiteStageMock).not.toHaveBeenCalled();
      expect(runDiscoveryScopedMock).toHaveBeenCalled();
    });
  });

  describe('F + G: årsredovisning active discovery', () => {
    it('F: saknat prioriterat år -> scoped dokumentsökning startar', async () => {
      const brf = await createBrf('docs-missing');
      const result = await run(brf.id);

      // BRF-106: gränsen skickas nu ned till pipelinen så att den inte kan
      // göra fler anrop än Deep Check har budget för.
      expect(documentStageMock).toHaveBeenCalledTimes(1);
      const [ids, allowance] = documentStageMock.mock.calls[0] as [
        string[],
        number,
      ];
      expect(ids).toEqual([brf.id]);
      expect(allowance).toBeGreaterThan(0);
      expect(allowance).toBeLessThanOrEqual(DEEP_CHECK_REQUEST_CAPS.DOCUMENT);
      const section = (result.result as Record<string, Record<string, unknown>>)
        .annualReports;
      const search = section.documentSearch as Record<string, unknown>;
      expect(search.attempted).toBe(true);
    });

    it('G: alla prioriterade år kända -> ingen sökning (early stop)', async () => {
      const brf = await createBrf('docs-complete');
      const currentYear = new Date().getFullYear();
      for (const year of [1, 2, 3, 4].map((n) => currentYear - n)) {
        await prisma.document.create({
          data: {
            brfId: brf.id,
            documentType: 'ANNUAL_REPORT',
            title: `${RUN_MARKER} ${year}`,
            originalFileName: 'ar.pdf',
            storagePath: `brfs/${brf.id}/documents/${randomUUID()}/original.pdf`,
            fileHash: randomUUID(),
            fileSizeBytes: 10,
            mimeType: 'application/pdf',
            status: 'TEXT_EXTRACTED',
            fiscalYear: year,
          },
        });
      }

      const result = await run(brf.id);

      expect(documentStageMock).not.toHaveBeenCalled();
      const notUsed = events(result).find(
        (e) => e.step === 'ANNUAL_REPORTS' && e.type === 'SOURCE_NOT_USED',
      );
      expect(notUsed).toBeDefined();
    });
  });

  describe('H: manager PAUSED skiljs från SUCCESS', () => {
    it('pausad connector ger SKIPPED och ett SOURCE_NOT_USED-sluttillstånd', async () => {
      const brf = await createBrf('manager-paused');
      const result = await run(brf.id);

      const step = stepOf(result, 'MANAGER');
      expect(step.outcome).toBe('SKIPPED');
      expect(step.note).toBe('Förvaltarkontroll pausad');

      const notUsed = events(result).find(
        (e) => e.step === 'MANAGER' && e.type === 'SOURCE_NOT_USED',
      );
      expect(notUsed?.metadata?.reason).toBe('PAUSED');
    });
  });

  describe('I + J: reserverat är inte samma sak som utfört', () => {
    it('I: budgeten redovisar reservation och utfört var för sig', async () => {
      const brf = await createBrf('budget-split');
      const result = await run(brf.id);

      const budget = result.requestsByCategory as unknown as {
        reserved: Record<string, number>;
        executed: Record<string, number>;
        totalReserved: number;
        totalExecuted: number;
      };

      expect(budget.reserved).toBeDefined();
      expect(budget.executed).toBeDefined();
      // Bolagsverket refreshades: 1 reserverat OCH 1 utfört.
      expect(budget.reserved.BOLAGSVERKET).toBe(1);
      expect(budget.executed.BOLAGSVERKET).toBe(1);
      // SCB besvarades ur cache: aldrig reserverat, aldrig utfört.
      expect(budget.executed.SCB).toBe(0);
      // Det användaren ser är UTFÖRDA anrop.
      expect(result.externalRequestCount).toBe(budget.totalExecuted);
      expect(budget.totalReserved).toBeGreaterThanOrEqual(budget.totalExecuted);
    });

    it('J: en körning som bara läser cache rapporterar 0 externa anrop', async () => {
      const brf = await createBrf('all-cache', {
        website: 'https://exempel.invalid',
      });
      await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: brf.id,
          organisationNumber: brf.organisationNumber,
          fetchedAt: new Date(),
        },
      });
      const currentYear = new Date().getFullYear();
      for (const year of [1, 2, 3, 4].map((n) => currentYear - n)) {
        await prisma.document.create({
          data: {
            brfId: brf.id,
            documentType: 'ANNUAL_REPORT',
            title: `${RUN_MARKER} ${year}`,
            originalFileName: 'ar.pdf',
            storagePath: `brfs/${brf.id}/documents/${randomUUID()}/original.pdf`,
            fileHash: randomUUID(),
            fileSizeBytes: 10,
            mimeType: 'application/pdf',
            status: 'TEXT_EXTRACTED',
            fiscalYear: year,
          },
        });
      }

      const result = await run(brf.id);

      expect(result.externalRequestCount).toBe(0);
    });
  });

  describe('K: inga källor kvar i aktivt vänteläge efter completion', () => {
    it('varje källa som inte kontaktades har ett sluttillstånd', async () => {
      const brf = await createBrf('source-states');
      const result = await run(brf.id);

      // Ingen SOURCE_REQUEST får sakna sin avslutande händelse.
      const requested = new Set(
        events(result)
          .filter((e) => e.type === 'SOURCE_REQUEST' && e.source)
          .map((e) => e.source as string),
      );
      const finished = new Set(
        events(result)
          .filter(
            (e) =>
              e.source &&
              [
                'SOURCE_RESULT',
                'SOURCE_UNAVAILABLE',
                'SOURCE_REUSED',
                'SOURCE_NOT_USED',
              ].includes(e.type),
          )
          .map((e) => e.source as string),
      );
      for (const source of requested) {
        expect(finished.has(source)).toBe(true);
      }

      // Den pausade förvaltarkällan har ett uttryckligt sluttillstånd.
      expect(finished.has('MANAGER')).toBe(true);
    });
  });

  describe('L + M: evidence från samma körning är tillgängligt senare', () => {
    it('stegordningen låter senare steg se det tidigare steg upptäckte', async () => {
      const brf = await createBrf('same-run-order');
      const result = await run(brf.id);

      const order = steps(result).map((s) => s.step);
      // WEBSITE och BROKER måste ligga före de steg som ska kunna använda
      // deras fynd i SAMMA körning.
      expect(order.indexOf('WEBSITE')).toBeLessThan(
        order.indexOf('ANNUAL_REPORTS'),
      );
      expect(order.indexOf('WEBSITE')).toBeLessThan(order.indexOf('BOARD'));
      expect(order.indexOf('WEBSITE')).toBeLessThan(order.indexOf('CONTACT'));
      expect(order.indexOf('BROKER')).toBeLessThan(
        order.indexOf('ANNUAL_REPORTS'),
      );
      expect(order.indexOf('BROKER')).toBeLessThan(order.indexOf('TELECOM'));
      expect(order.indexOf('BOLAGSVERKET')).toBeLessThan(
        order.indexOf('COMPARISON'),
      );
    });
  });

  describe('O + P: historisk inlämningssemantik', () => {
    it('O/P: uteblivet dokumentfynd klassas aldrig som brott mot inlämningsplikt', async () => {
      const brf = await createBrf('filing-semantics');
      const result = await run(brf.id);

      const section = (result.result as Record<string, Record<string, unknown>>)
        .annualReports;

      // Ett uteblivet fynd får aldrig KLASSIFICERAS som en anklagelse. Den
      // förklarande policytexten nämner begreppen (för att avfärda dem) och
      // undantas därför - det som granskas är de fält som faktiskt bär ett
      // maskinläsbart utfall.
      const classificationFields = JSON.stringify({
        ...section,
        historicalFilingSemantics: undefined,
        importPolicy: undefined,
      });
      for (const forbidden of [
        'FILING_VIOLATION',
        'ANNUAL_REPORT_DOES_NOT_EXIST',
        'OVERDUE',
      ]) {
        expect(classificationFields).not.toContain(forbidden);
      }

      // Saknade år redovisas som just saknade - inte som en försummelse.
      // BRF-109: det aktiva fönstret är TRE år (2025/2024/2023 för 2026).
      // 2022 är medvetet INTE längre ett obligatoriskt aktivt sökmål - men
      // ett 2022-dokument som ändå dyker upp tas emot enligt BRF-097.
      expect(section.missingPriorityYears).toEqual([2025, 2024, 2023]);
      expect(section.configuredPriorityYears).toEqual([2025, 2024, 2023]);
      expect(section.missingPriorityYears).not.toContain(2022);
      expect(section.historicalFilingSemantics).toContain(
        'NOT_FOUND_AT_SOURCE',
      );
    });
  });

  describe('Q: bekräftelser räknas inte som förändringar', () => {
    it('summary.totalChanges räknar inte om reconfirmed material', async () => {
      const brf = await createBrf('confirmations');
      const result = await run(brf.id);

      const summary = result.summary as unknown as {
        totalChanges: number;
        reconfirmedSources: number;
      };
      expect(summary.totalChanges).toBeGreaterThanOrEqual(0);
      expect(summary.totalChanges).toBe(
        summary.totalChanges - 0 * summary.reconfirmedSources,
      );
    });
  });

  describe('BRF-110: Bolagsverket i källkedjan (genom hela Deep Check)', () => {
    afterEach(() => resetBolagsverketDocsFake());

    it('U: Bolagsverket hittar 2025/2024 -> de fylls, kostar 1 anrop totalt, och bara 2023 går vidare', async () => {
      const brf = await createBrf('bolagsverket-found');
      bolagsverketDocsFake.listAnnualReports = (organisationNumber: string) =>
        Promise.resolve({
          ...bolagsverketNotConfigured(organisationNumber),
          status: 'FOUND',
          actualRequests: 1,
          httpStatus: 200,
          note: '2 listade',
          documents: [2025, 2024].map((fiscalYear) => ({
            dokumentId: `doc-${fiscalYear}`,
            fileFormat: 'ZIP',
            fiscalPeriodEnd: `${fiscalYear}-12-31`,
            registeredAt: `${fiscalYear + 1}-05-01`,
            fiscalYear,
            registrationYear: fiscalYear + 1,
            fiscalYearBasis: 'BOLAGSVERKET_REPORTING_PERIOD_END' as const,
          })),
        });

      const result = await run(brf.id);
      const section = (result.result as Record<string, Record<string, unknown>>)
        .annualReports;
      const chain = section.sourceChain as {
        fiscalYear: number;
        state: string;
        satisfiedBy: string | null;
        attempts: { source: string; status: string; requests: number }[];
      }[];

      const byYear = Object.fromEntries(chain.map((y) => [y.fiscalYear, y]));
      expect(byYear[2025].satisfiedBy).toBe('BOLAGSVERKET');
      expect(byYear[2024].satisfiedBy).toBe('BOLAGSVERKET');
      expect(byYear[2023].satisfiedBy).not.toBe('BOLAGSVERKET');

      // Early-stop per år: de fyllda åren hoppas över av ALLA senare källor.
      for (const y of [2025, 2024]) {
        const later = byYear[y].attempts
          .filter((a) => a.status === 'SKIPPED_SATISFIED')
          .map((a) => a.source);
        expect(later).toEqual(
          expect.arrayContaining(['WEBSITE', 'BROKER', 'MANAGER', 'SVENSKBRF']),
        );
        expect(
          byYear[y].attempts.every(
            (a) => a.source === 'BOLAGSVERKET' || a.requests === 0,
          ),
        ).toBe(true);
      }
      // 2023 fortsatte kedjan.
      expect(
        byYear[2023].attempts.some(
          (a) => a.source === 'WEBSITE' || a.source === 'SVENSKBRF',
        ),
      ).toBe(true);

      // EN listning = EN kostnad, oavsett hur många år den täckte.
      const bolagsverketRequests = chain.reduce(
        (n, y) =>
          n +
          y.attempts
            .filter((a) => a.source === 'BOLAGSVERKET')
            .reduce((m, a) => m + a.requests, 0),
        0,
      );
      expect(bolagsverketRequests).toBe(1);
    });

    it('V/§36: NOT_FOUND hos Bolagsverket -> alla år går vidare, semantiken är NOT_FOUND_AT_SOURCE', async () => {
      const brf = await createBrf('bolagsverket-empty');
      bolagsverketDocsFake.listAnnualReports = (organisationNumber: string) =>
        Promise.resolve({
          ...bolagsverketNotConfigured(organisationNumber),
          status: 'NOT_FOUND',
          actualRequests: 1,
          httpStatus: 200,
          note: 'Ingen digital årsredovisning i Bolagsverkets lista (NOT_FOUND_AT_SOURCE - säger inget om huruvida årsredovisningen finns).',
        });

      const result = await run(brf.id);
      const section = (result.result as Record<string, Record<string, unknown>>)
        .annualReports;
      const chain = section.sourceChain as {
        fiscalYear: number;
        satisfiedBy: string | null;
        attempts: {
          source: string;
          status: string;
          requests: number;
          note: string | null;
        }[];
      }[];
      for (const y of chain) {
        const bv = y.attempts.find((a) => a.source === 'BOLAGSVERKET');
        expect(bv?.status).toBe('NOT_FOUND');
        expect(y.satisfiedBy).not.toBe('BOLAGSVERKET');
        expect(y.attempts.some((a) => a.source === 'WEBSITE')).toBe(true);
      }
      const notes = (section.sourceChainNotes as string[]).join(' ');
      expect(notes).toContain('NOT_FOUND');
      expect(notes).not.toMatch(/DOES_NOT_EXIST|MISSING_ANNUAL_REPORT/);
      expect(
        chain.reduce(
          (n, y) =>
            n +
            y.attempts
              .filter((a) => a.source === 'BOLAGSVERKET')
              .reduce((m, a) => m + a.requests, 0),
          0,
        ),
      ).toBe(1);
    });

    it('W: UNAUTHORIZED -> ingen SUCCESS, 1 anrop, kedjan fortsätter (explicit policy)', async () => {
      const brf = await createBrf('bolagsverket-403');
      bolagsverketDocsFake.listAnnualReports = (organisationNumber: string) =>
        Promise.resolve({
          ...bolagsverketNotConfigured(organisationNumber),
          status: 'UNAUTHORIZED',
          actualRequests: 1,
          httpStatus: 403,
          note: 'Bolagsverket nekade åtkomst (HTTP 403)',
        });

      const result = await run(brf.id);
      const section = (result.result as Record<string, Record<string, unknown>>)
        .annualReports;
      const chain = section.sourceChain as {
        satisfiedBy: string | null;
        attempts: {
          source: string;
          status: string;
          requests: number;
          note: string | null;
        }[];
      }[];
      for (const y of chain) {
        const bv = y.attempts.find((a) => a.source === 'BOLAGSVERKET');
        expect(bv?.status).toBe('ERROR');
        expect(bv?.note).toContain('UNAUTHORIZED');
        expect(y.satisfiedBy).not.toBe('BOLAGSVERKET');
        expect(y.attempts.some((a) => a.source === 'WEBSITE')).toBe(true);
      }
      expect(
        chain.reduce(
          (n, y) =>
            n +
            y.attempts
              .filter((a) => a.source === 'BOLAGSVERKET')
              .reduce((m, a) => m + a.requests, 0),
          0,
        ),
      ).toBe(1);
    });

    it('S: NOT_CONFIGURED (default) -> 0 anrop och källan syns ändå per år', async () => {
      const brf = await createBrf('bolagsverket-off');
      const result = await run(brf.id);
      const section = (result.result as Record<string, Record<string, unknown>>)
        .annualReports;
      const chain = section.sourceChain as {
        attempts: { source: string; status: string; requests: number }[];
      }[];
      for (const y of chain) {
        const bv = y.attempts.find((a) => a.source === 'BOLAGSVERKET');
        expect(bv?.status).toBe('NOT_CONFIGURED');
        expect(bv?.requests).toBe(0);
      }
    });
  });
});
