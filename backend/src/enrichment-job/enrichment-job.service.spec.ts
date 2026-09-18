import { EnrichmentJobService } from './enrichment-job.service';

/**
 * BRF-059 DEL 23: rent enhetstest (inga riktiga tjänster/databas) - verifierar
 * jobbmotorns EGEN orkestreringslogik isolerat. Samtliga sju externa
 * beroenden mockas; en enkel in-memory-fejk för `brfEnrichmentRun` gör att
 * testerna kan inspektera den progress/steghistorik som faktiskt skrevs.
 */
function buildFakePrisma(initialBrfIds: string[]) {
  const runState: Record<string, unknown> = {
    id: 'run-1',
    status: 'PENDING',
    brfIds: initialBrfIds,
    cancelRequestedAt: null,
    startedAt: null,
  };
  const stepBrfIdsSeen: Record<string, string[]> = {};

  return {
    state: runState,
    stepBrfIdsSeen,
    brfEnrichmentRun: {
      findUnique: jest.fn(async () => ({ ...runState })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        // BRF-061 DEL 6: tolkar Prisma-stilens `{ increment: N }` precis som
        // den riktiga databasen skulle - annars döljer fejken att flera
        // parallella workers verkligen adderar till samma fält korrekt
        // (samma lärdom som BRF-052, se CLAUDE.md).
        for (const [key, value] of Object.entries(data)) {
          if (
            value &&
            typeof value === 'object' &&
            'increment' in (value as Record<string, unknown>)
          ) {
            const current = (runState[key] as number | undefined) ?? 0;
            runState[key] =
              current + ((value as { increment: number }).increment ?? 0);
          } else {
            runState[key] = value;
          }
        }
        return { ...runState };
      }),
      updateMany: jest.fn(async () => ({ count: 0 })),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'run-1',
        ...data,
      })),
    },
    brf: {
      findUnique: jest.fn(async () => ({ name: 'Fejk-BRF' })),
    },
    documentCandidate: {
      findMany: jest.fn(async () => []),
    },
    document: {
      findMany: jest.fn(async () => []),
    },
    searchProviderUsage: {
      aggregate: jest.fn(async () => ({ _sum: { estimatedCostSek: 0 } })),
    },
  };
}

function buildService(brfIds: string[]) {
  const prisma = buildFakePrisma(brfIds);
  const receivedBrfIdsByStep: Record<string, string[]> = {};

  const documentDiscovery = {
    runDiscovery: jest.fn(async (brfId: string) => {
      receivedBrfIdsByStep.LOCAL_DOCUMENT_DISCOVERY = [
        ...(receivedBrfIdsByStep.LOCAL_DOCUMENT_DISCOVERY ?? []),
        brfId,
      ];
    }),
    approveAndImport: jest.fn(async () => undefined),
  };
  const searchPipeline = {
    // BRF-066: default - ingen filtrering (samma "inget är täckt än"-
    // beteende som den gamla, mockade fake-prisman implicit gav innan
    // denna metod fanns). Enskilda tester kan skriva över detta för att
    // simulera att en delmängd redan har en användbar årsredovisning.
    computeBrfIdsStillNeedingAnnualReport: jest.fn(
      async (ids: string[]) => ids,
    ),
    runWebsiteAndLocalCrawlStage: jest.fn(async (ids: string[]) => {
      receivedBrfIdsByStep.WEBSITE_DISCOVERY = ids;
      return ids.map((brfId) => ({
        brfId,
        brfName: brfId,
        websiteStatus: 'NOT_FOUND',
        websiteRequestsUsed: 1,
        websiteRequestsReused: 0,
      }));
    }),
    runExternalDocumentSearchStage: jest.fn(async (ids: string[]) => {
      receivedBrfIdsByStep.EXTERNAL_DOCUMENT_DISCOVERY = ids;
      return ids.map((brfId) => ({
        brfId,
        status: 'NO_VERIFIED_DOCUMENT',
        requestsUsed: 1,
        requestsReused: 0,
      }));
    }),
    estimateWebsiteSearchCost: jest.fn(async () => ({
      targetBrfCount: 0,
      maxRequests: 0,
      estimatedMaxCostSek: 0,
    })),
    estimateExternalDocumentSearchCost: jest.fn(async () => ({
      targetBrfCount: 0,
      maxRequests: 0,
      estimatedMaxCostSek: 0,
    })),
  };
  const settingsService = {
    getSettings: jest.fn(async () => ({
      queriesPerBrf: 2,
      externalSearchEnabled: true,
    })),
  };
  const ocrService = { runOcr: jest.fn(async () => undefined) };
  const tvBroadbandExtraction = {
    persistFindingsForBrf: jest.fn(async (brfId: string) => {
      receivedBrfIdsByStep.FINDING_EXTRACTION = [
        ...(receivedBrfIdsByStep.FINDING_EXTRACTION ?? []),
        brfId,
      ];
    }),
  };
  const annualReportExtraction = {
    analyzeAndPersist: jest.fn(async () => undefined),
  };

  const service = new EnrichmentJobService(
    prisma as any,
    documentDiscovery as any,
    searchPipeline as any,
    settingsService as any,
    ocrService as any,
    tvBroadbandExtraction as any,
    annualReportExtraction as any,
  );

  return {
    service,
    prisma,
    searchPipeline,
    receivedBrfIdsByStep,
  };
}

describe('EnrichmentJobService (BRF-059, rent enhetstest)', () => {
  it('DEL 3/15: FINDING_EXTRACTION/DOCUMENT_IMPORT arbetar mot HELA det ursprungliga urvalet, inte bara de BRF:er som gick vidare till Steg 3 (regressionstest för BRF-059:s egen testbatch-bugg)', async () => {
    const allBrfIds = ['brf-a', 'brf-b', 'brf-c'];
    const { service, prisma, searchPipeline, receivedBrfIdsByStep } =
      buildService(allBrfIds);
    // Simulera att website-/external-discovery inte hittar något för NÅGON
    // BRF (alla 3 går alltså vidare genom Steg 2/3 - filterBrfsNeedingAnnualReport
    // testas separat via de riktiga integrationstesterna mot databasen).

    await (service as any).execute('run-1');

    // Steg 2/3 (kostnadsbelagda discovery-steg) fick de tre BRF:erna. Andra
    // argumentet är BRF-064:s run-scopade BraveCircuitBreaker-instans -
    // `expect.anything()` eftersom exakt VILKEN instans inte är intressant
    // här, bara att stegen faktiskt fick BRF-listan.
    expect(searchPipeline.runWebsiteAndLocalCrawlStage).toHaveBeenCalledWith(
      allBrfIds,
      expect.anything(),
    );
    // Steg 6 (FINDING_EXTRACTION) MÅSTE ändå täcka samtliga tre BRF:er -
    // detta är EXAKT den bugg BRF-059:s egen 10-BRF-testbatch hittade (DEL 20):
    // en tidigare version smalnade av listan permanent efter Steg 2/3 och
    // tappade därmed BRF:er som redan hade en färdig kandidat FÖRE
    // discovery-stegen.
    expect(receivedBrfIdsByStep.FINDING_EXTRACTION?.sort()).toEqual(
      [...allBrfIds].sort(),
    );
    expect(prisma.state.status).toBe('COMPLETED');
  });

  it('DEL 6/19: cancelRequestedAt stoppar körningen MELLAN steg, aldrig mitt i ett pågående steg', async () => {
    const allBrfIds = ['brf-a', 'brf-b'];
    const { service, prisma, searchPipeline } = buildService(allBrfIds);

    // Simulera att en avbrytning begärs precis EFTER att Steg 1 slutfört -
    // genom att låta runDiscovery() (Steg 1:s underliggande anrop) sätta
    // cancelRequestedAt så fort den anropas för den FÖRSTA BRF:en.
    let calls = 0;
    (service as any).documentDiscovery.runDiscovery = jest.fn(async () => {
      calls += 1;
      if (calls === 1) {
        prisma.state.cancelRequestedAt = new Date();
      }
    });

    await (service as any).execute('run-1');

    expect(prisma.state.status).toBe('CANCELLED');
    // Steg 2 (kostnadsbelagd Brave-sökning) fick ALDRIG köras efter avbrytningen.
    expect(searchPipeline.runWebsiteAndLocalCrawlStage).not.toHaveBeenCalled();
  });

  it('BRF-066 DEL N: worker-loopen avbryter ÄVEN när run-status ändras bort från RUNNING av NÅGON ANNAN (t.ex. onModuleInit()s stale-recovery) - inte bara vid ett uttryckligt cancel()-anrop', async () => {
    const allBrfIds = ['brf-a', 'brf-b'];
    const { service, prisma, searchPipeline } = buildService(allBrfIds);

    // Simulerar exakt BRF-065A-mönstret: en HELT ANNAN mekanism (i
    // verkligheten onModuleInit()s heartbeat/lease-recovery) ändrar
    // status till FAILED - UTAN att sätta cancelRequestedAt - medan
    // denna körnings EGNA loop fortfarande är mitt i Steg 1.
    let calls = 0;
    (service as any).documentDiscovery.runDiscovery = jest.fn(async () => {
      calls += 1;
      if (calls === 1) {
        prisma.state.status = 'FAILED';
        prisma.state.errorMessage = 'Extern stale-recovery (simulerad).';
      }
    });

    await (service as any).execute('run-1');

    // Steg 2 fick ALDRIG köras - loopen upptäckte den externa
    // statusändringen och stannade, precis som vid ett uttryckligt avbrott.
    expect(searchPipeline.runWebsiteAndLocalCrawlStage).not.toHaveBeenCalled();
    // Den externt satta statusen/felmeddelandet skrevs ALDRIG över av
    // körningens egen slutlogik (varken till COMPLETED eller CANCELLED).
    expect(prisma.state.status).toBe('FAILED');
    expect(prisma.state.errorMessage).toBe(
      'Extern stale-recovery (simulerad).',
    );
  });

  it('BRF-061 DEL 6: runPerBrf med concurrency>1 kör flera BRF:er samtidigt, men räknarna blir ändå exakt korrekta (Prisma-increment, inga tappade uppdateringar)', async () => {
    const allBrfIds = ['brf-a', 'brf-b', 'brf-c', 'brf-d', 'brf-e'];
    const { service, prisma } = buildService(allBrfIds);
    // Nollställ räknarna manuellt (i den fulla execute()-loopen görs detta av
    // steg-initieringen, se rad 258-269; här testas runPerBrf isolerat).
    // BRF-066 DEL N: status måste vara 'RUNNING' (satt av execute() innan
    // steg-loopen i verkligheten) - annars avbryter den nya
    // shouldStopProcessing()-kontrollen loopen omedelbart.
    Object.assign(prisma.state, {
      status: 'RUNNING',
      processedItems: 0,
      successCount: 0,
      failedCount: 0,
      skippedCount: 0,
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const action = jest.fn(async (brfId: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Simulerar en riktig, icke-omedelbar nätverksoperation så att flera
      // workers verkligen hinner vara i flykt samtidigt (annars döljer
      // mockens synkrona upplösning eventuell trasig concurrency-logik).
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (brfId === 'brf-c') throw new Error('simulerat fel för brf-c');
    });

    const outcome = await (service as any).runPerBrf(
      'run-1',
      'LOCAL_DOCUMENT_DISCOVERY',
      allBrfIds,
      action,
      3,
    );

    // Beviset på att concurrency faktiskt användes (inte bara deklarerades):
    // minst två BRF:er bearbetades samtidigt vid något tillfälle.
    expect(maxInFlight).toBeGreaterThan(1);
    // Samtliga fem BRF:er nåddes trots concurrency, ingen tappades.
    expect(action).toHaveBeenCalledTimes(5);
    // brf-c kastar - exakt en av fem ska räknas som misslyckad, resten lyckade.
    expect(outcome.successCount).toBe(4);
    expect(outcome.failedCount).toBe(1);
    expect(outcome.skippedCount).toBe(0);
    // Räknarna på run-raden (skrivna som Prisma-increment från flera
    // parallella workers) landade på exakt samma summa - inga förlorade
    // uppdateringar trots att flera workers skrev samtidigt.
    expect(prisma.state.processedItems).toBe(5);
    expect(prisma.state.successCount).toBe(4);
    expect(prisma.state.failedCount).toBe(1);
  });

  it('BRF-061 DEL 25: ett hängande item (löftet löser sig ALDRIG) kan inte frysa hela runPerBrf-batchen (per-item-tidsgräns)', async () => {
    const allBrfIds = ['brf-a', 'brf-b', 'brf-c'];
    const { service, prisma } = buildService(allBrfIds);
    // BRF-066 DEL N: se motiveringen vid föregående test ovan.
    Object.assign(prisma.state, {
      status: 'RUNNING',
      processedItems: 0,
      successCount: 0,
      failedCount: 0,
      skippedCount: 0,
    });

    (EnrichmentJobService as any).__setItemTimeoutMsForTests(100);
    try {
      const action = jest.fn(async (brfId: string) => {
        if (brfId === 'brf-b') return new Promise(() => {}); // löser sig ALDRIG
        return undefined;
      });

      const outcome = await (service as any).runPerBrf(
        'run-1',
        'LOCAL_DOCUMENT_DISCOVERY',
        allBrfIds,
        action,
        1,
      );

      expect(action).toHaveBeenCalledTimes(3);
      expect(outcome.successCount).toBe(2);
      expect(outcome.failedCount).toBe(1);
      expect(prisma.state.processedItems).toBe(3);
    } finally {
      // Återställ produktionsvärdet oavsett testresultat.
      (EnrichmentJobService as any).__setItemTimeoutMsForTests(120_000);
    }
  });

  it('DEL 6/BRF-065A: onModuleInit markerar kvarvarande PENDING/RUNNING-rader med en STALE (eller legacy-utan-heartbeat, gammal) heartbeat som FAILED - aldrig ett oscopat "alla PENDING/RUNNING"-villkor', async () => {
    const { service, prisma } = buildService(['brf-a']);
    prisma.brfEnrichmentRun.updateMany = jest.fn(async () => ({ count: 2 }));

    await service.onModuleInit();

    expect(prisma.brfEnrichmentRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ['PENDING', 'RUNNING'] },
          OR: [
            { heartbeatAt: { lt: expect.any(Date) } },
            { heartbeatAt: null, createdAt: { lt: expect.any(Date) } },
          ],
        },
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });

  it('BRF-065A: onModuleInit-frågan är ALDRIG en bred, oscopad "status-only"-fråga (den tidigare, bekräftade buggen) - reap-beslutet grundar sig alltid på heartbeat-staleness, inte på vem som skapade raden', async () => {
    // Bakgrund: en ny processboot har per definition ett NYTT
    // ownerInstanceId (och ofta ny PID) - den kan därför ALDRIG jämföra sig
    // mot sig själv för att avgöra vad den fick överge. Rätt signal är
    // "svarar någon fortfarande på den" (heartbeat-staleness), inte
    // "vem äger den" (ownerInstanceId/PID/port, som BARA är diagnostik nu).
    const { service, prisma } = buildService(['brf-a']);
    prisma.brfEnrichmentRun.updateMany = jest.fn(async () => ({ count: 1 }));

    await service.onModuleInit();

    const [[arg]] = (prisma.brfEnrichmentRun.updateMany as jest.Mock).mock
      .calls;
    expect(arg.where.status).toEqual({ in: ['PENDING', 'RUNNING'] });
    expect(arg.where).not.toEqual({ status: { in: ['PENDING', 'RUNNING'] } });
    expect(arg.where).not.toHaveProperty('ownerInstanceId');
    expect(arg.where).not.toHaveProperty('ownerPort');
    expect(arg.where).not.toHaveProperty('ownerPid');
    expect(Array.isArray(arg.where.OR)).toBe(true);
  });

  it('BRF-065A: createAndStart() sparar ownerInstanceId/ownerPid/ownerPort (rena diagnostikfält) OCH en färsk heartbeatAt på den nya run-raden', async () => {
    const { service, prisma } = buildService(['brf-a']);

    await service.createAndStart(['brf-a']);

    expect(prisma.brfEnrichmentRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ownerInstanceId: expect.any(String),
          ownerPid: expect.any(Number),
          ownerPort: 4100,
          heartbeatAt: expect.any(Date),
        }),
      }),
    );
  });

  describe('BRF-064 DEL 9-11: selektiv Brave-eligibility', () => {
    it('en BRF UTANFÖR braveEligibleBrfIds får ALDRIG ett Brave-anrop (varken webbplats- eller dokumentsökning) - de eligible BRF:erna körs oförändrat', async () => {
      const allBrfIds = ['brf-a', 'brf-b', 'brf-c'];
      const { service, prisma, searchPipeline } = buildService(allBrfIds);
      prisma.state.braveEligibleBrfIds = ['brf-a', 'brf-b']; // brf-c INTE eligible

      await (service as any).execute('run-1');

      const websiteCallArg =
        searchPipeline.runWebsiteAndLocalCrawlStage.mock.calls[0][0];
      expect(websiteCallArg.sort()).toEqual(['brf-a', 'brf-b']);
      expect(websiteCallArg).not.toContain('brf-c');

      const externalCallArg =
        searchPipeline.runExternalDocumentSearchStage.mock.calls[0][0];
      expect(externalCallArg.sort()).toEqual(['brf-a', 'brf-b']);
      expect(externalCallArg).not.toContain('brf-c');

      expect(prisma.state.status).toBe('COMPLETED');
    });

    it('braveEligibleBrfIds=null (eller fältet saknas helt) ger EXAKT samma, obegränsade beteende som innan denna sprint', async () => {
      const allBrfIds = ['brf-a', 'brf-b', 'brf-c'];
      const { service, prisma, searchPipeline } = buildService(allBrfIds);
      prisma.state.braveEligibleBrfIds = null;

      await (service as any).execute('run-1');

      expect(
        searchPipeline.runWebsiteAndLocalCrawlStage.mock.calls[0][0].sort(),
      ).toEqual([...allBrfIds].sort());
      expect(
        searchPipeline.runExternalDocumentSearchStage.mock.calls[0][0].sort(),
      ).toEqual([...allBrfIds].sort());
    });

    it('preflight() med braveEligibleBrfIds beräknar kostnadsestimatet ENDAST för den eligible delmängden', async () => {
      const { service, searchPipeline } = buildService([]);
      searchPipeline.estimateWebsiteSearchCost = jest.fn(async () => ({
        targetBrfCount: 1,
        maxRequests: 1,
        estimatedMaxCostSek: 0.05,
      }));
      searchPipeline.estimateExternalDocumentSearchCost = jest.fn(async () => ({
        targetBrfCount: 1,
        maxRequests: 2,
        estimatedMaxCostSek: 0.1,
      }));

      const result = await service.preflight(
        ['brf-a', 'brf-b', 'brf-c'],
        ['brf-a'],
      );

      expect(searchPipeline.estimateWebsiteSearchCost).toHaveBeenCalledWith([
        'brf-a',
      ]);
      expect(
        searchPipeline.estimateExternalDocumentSearchCost,
      ).toHaveBeenCalledWith(['brf-a'], expect.any(Number));
      expect(result.brfCount).toBe(3);
      expect(result.braveEligibleCount).toBe(1);
      expect(result.braveDisabledCount).toBe(2);
    });
  });
});
