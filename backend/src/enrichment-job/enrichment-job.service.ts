import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { SearchDiscoveryPipelineService } from '../search-discovery/search-discovery-pipeline.service';
import { DocumentDiscoverySettingsService } from '../search-discovery/document-discovery-settings.service';
import { BraveCircuitBreaker } from '../search-discovery/brave-circuit-breaker';
import { OcrService } from '../ocr/ocr.service';
import { TvBroadbandExtractionService } from '../tv-broadband-extraction/tv-broadband-extraction.service';
import { AnnualReportExtractionService } from '../annual-report-extraction/annual-report-extraction.service';
import { detectDocumentType } from '../document-discovery/providers/candidate-scoring';
import { runWithConcurrency } from '../bulk-discovery/concurrency-pool';
import {
  BrfEnrichmentRun,
  BrfEnrichmentStep,
  IdentityConfidence,
  Prisma,
} from '../../generated/prisma/client';

// BRF-061 DEL 6/7: konservativ, MÄTT concurrency för LOCAL_DOCUMENT_DISCOVERY
// (den enda steg som gör riktiga, sekventiellt-tröga nätverksanrop mot en
// extern host). Ett riktigt benchmark mot svenskbrf.se (12 kända BRF:er,
// tmp-verify/svenskbrf-concurrency-benchmark.ts, se ARCHITECTURE.md
// "BRF-061 — concurrency-benchmark" för fullständiga siffror) gav:
//   concurrency 1: 14 965 ms, 25 anrop, 0 fel, 12/12 träff
//   concurrency 2: 11 007 ms, 26 anrop, 0 fel, 12/12 träff (-26,5%)
//   concurrency 3:  9 260 ms, 27 anrop, 0 fel, 12/12 träff (ytterligare -15,9%)
// Samtliga tre nivåer gav uteslutande HTTP 200, noll fel/timeouts och samma
// träffgrad - ingen ökad felrisk vid högre concurrency. Men tidsvinsten avtar
// tydligt (1->2 sparar nästan 4s, 2->3 bara ytterligare ~1,7s), och regeln är
// att välja LÄGSTA concurrency som ger en TYDLIG tidsvinst - därför valdes 2,
// inte det tekniskt något snabbare men marginellt bättre värdet 3.
// `SvenskBrfDocumentProvider`s EGNA, delade instans-nivå politeness
// (MIN_REQUEST_SPACING_MS, robots-cache) gäller OFÖRÄNDRAT och FORTSATT för
// HELA svenskbrf.se-hosten oavsett denna concurrency - flera BRF:er kan nu
// vänta PARALLELLT på sin tur snarare än att köa helt sekventiellt, men det
// delade (och sedan BRF-061 atomiskt bokade, se fetchHtml()) `lastRequestAt`
// förhindrar fortfarande att fler än ett riktigt anrop mot samma host går ut
// samtidigt. Övriga steg (import/textextraktion/fynd/förvaltare) förblir
// sekventiella (concurrency 1) - de har inget liknande externt-host-
// flaskhalsproblem.
const LOCAL_DISCOVERY_CONCURRENCY = 2;

/** DEL 3: de sju stegen som faktiskt exekveras. SvenskBRF (BRF-059 DEL 14)
 * kör INTE som ett eget, separat steg - den är en av flera providers som
 * redan körs SAMTIDIGT inom LOCAL_DOCUMENT_DISCOVERY (documentDiscoveryService.
 * runDiscovery() itererar över ALLA registrerade providers i providers.module.ts
 * i EN körning) - att hämta ut den som ett eget steg hade krävt en parallell
 * kopia av runDiscovery()s identitets-/dedupe-pipeline, vilket DEL 13
 * uttryckligen förbjuder ("bygg inte separat crawler om befintlig provider
 * kan utökas"). `BrfEnrichmentStep.SVENSKBRF_DOCUMENT_DISCOVERY` finns kvar
 * i schemat för framtida bruk men används inte som en egen körningsfas här.
 */
const EXECUTED_STEPS: BrfEnrichmentStep[] = [
  'LOCAL_DOCUMENT_DISCOVERY',
  'WEBSITE_DISCOVERY',
  'EXTERNAL_DOCUMENT_DISCOVERY',
  'DOCUMENT_IMPORT',
  'TEXT_EXTRACTION',
  'FINDING_EXTRACTION',
  'MANAGING_AGENT_EXTRACTION',
] as BrfEnrichmentStep[];

// DEL 12: enda konfidensnivåerna som får godkännas/importeras automatiskt av
// jobbet - samma policy som redan används manuellt (BRF-058: Murbräckan 15
// var VERY_HIGH). LOW/MEDIUM/CONFLICT lämnas alltid PENDING för mänsklig
// granskning - jobbet skriver ALDRIG över det.
const AUTO_IMPORT_CONFIDENCES: IdentityConfidence[] = ['VERY_HIGH', 'HIGH'];

interface StepOutcome {
  step: BrfEnrichmentStep;
  totalItems: number;
  successCount: number;
  failedCount: number;
  skippedCount: number;
  // BRF-060 DEL 5: endast satt för de externa (Brave) discovery-stegen -
  // hur många frågor som FAKTISKT gjorde ett nytt anrop kontra återanvände
  // ett redan cachat, färskt resultat (se search-execution-cache.service.ts).
  requestsExecuted?: number;
  requestsReused?: number;
}

export interface EnrichmentPreflightResult {
  brfCount: number;
  alreadyHasAnnualReport: number;
  needsWebsiteDiscovery: number;
  needsExternalDocumentSearch: number;
  websiteQueriesEstimate: number;
  externalDocumentQueriesEstimate: number;
  estimatedMaxCostSek: number;
  // BRF-064 DEL 9-11: hur många av `brfIds` som faktiskt fick använda Brave
  // i kostnadsestimatet - lika med `brfCount` om `braveEligibleBrfIds` inte
  // angavs (oförändrat, obegränsat beteende).
  braveEligibleCount: number;
  braveDisabledCount: number;
}

// BRF-065A: rena diagnostikvärden (loggas, används ALDRIG för att avgöra
// vad orphan recovery reapar - se den fulla motiveringen i schema.prisma
// på BrfEnrichmentRun.ownerInstanceId). `INSTANCE_ID` genereras EN gång per
// processuppstart (modulen laddas en gång per process i Node) - en ny boot
// är alltid ett NYTT UUID, ÄVEN för samma logiska instans (samma port).
const INSTANCE_ID = randomUUID();
const CURRENT_PORT = Number(process.env.PORT ?? 4100);
const CURRENT_PID = process.pid;

// BRF-065A: den FAKTISKA reap-tröskeln för orphan recovery (se
// onModuleInit()). Motivering: `ITEM_TIMEOUT_MS` (120_000ms, se nedan) är
// den hårda övre gränsen för HUR LÄNGE en enskild BRF/dokument kan hänga
// innan orkestreringen själv ger upp och går vidare - detta är alltså också
// den längsta tid som kan förflyta mellan två på varandra följande
// heartbeat-uppdateringar (dessa piggybackar på de redan befintliga
// per-item-progressuppdateringarna) under GENUINT AKTIV bearbetning. En
// tröskel på 10 minuter ger en >5x säkerhetsmarginal över detta (tål
// tillfälligt långsamma externa anrop, GC-pauser, schemaläggningsjitter)
// utan att riskera att reapa en fortfarande levande, bara ovanligt
// långsam körning - samtidigt som en verkligt kraschad instans upptäcks
// inom en rimligt kort, förutsägbar tid (aldrig mer än ~10 minuters
// "okänt tillstånd") snarare än att kräva manuell felsökning.
const STALE_HEARTBEAT_MS = 10 * 60 * 1000;

@Injectable()
export class EnrichmentJobService implements OnModuleInit {
  private readonly logger = new Logger(EnrichmentJobService.name);
  /** DEL 12 (work-queue-executor.service.ts-mönstret): en enda in-memory
   * promise-kedja - garanterar max EN körning åt gången i denna process,
   * kastar aldrig (så kedjan aldrig fastnar permanent rejected). */
  private executionChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentDiscovery: DocumentDiscoveryService,
    private readonly searchPipeline: SearchDiscoveryPipelineService,
    private readonly settingsService: DocumentDiscoverySettingsService,
    private readonly ocrService: OcrService,
    private readonly tvBroadbandExtraction: TvBroadbandExtractionService,
    private readonly annualReportExtraction: AnnualReportExtractionService,
  ) {}

  /**
   * BRF-065A: heartbeat/lease-baserad orphan recovery - ersätter BÅDE
   * DEL 6:s ursprungliga, HELT OSCOPADE `updateMany()` (som reapade ALLA
   * PENDING/RUNNING-rader i hela databasen vid VILKEN SOM HELST
   * processomstart) OCH BRF-065:s FÖRSTA, otillräckliga fix (portscopning -
   * fungerade för "samma instans startar om", men löste inte det generella
   * fallet). En verklig, bekräftad incident: en isolerad pilot-backend
   * (port 4101, en riktig, pågående BRF-065-körning) dödades av att den
   * HELT ORELATERADE dev-watch-backenden (port 4100) råkade starta om -
   * trots att pilotens EGEN process aldrig kraschade.
   *
   * Den avgörande insikten: en NY processboot har per definition ett NYTT
   * `ownerInstanceId` (och ofta en ny PID) - den kan ALDRIG matcha sig
   * själv, eller någon annan levande instans, via en identitetsjämförelse.
   * Rätt signal är därför inte "vem skapade raden" utan "svarar någon
   * fortfarande på den" - en STALENESS-kontroll via `heartbeatAt`, som
   * varje aktiv instans löpande uppdaterar (piggybackar på de redan
   * befintliga per-item-progressuppdateringarna, se `touchHeartbeat()`
   * nedan). Detta fungerar korrekt oavsett hur många processinstanser som
   * körs parallellt: en levande instans håller sin egen rads heartbeat
   * färsk och blir ALDRIG reapad av någon annan instans som startar om,
   * medan en verkligt kraschad instans (oavsett vilken) slutar uppdatera
   * heartbeaten och blir korrekt reap-bar efter `STALE_HEARTBEAT_MS`.
   *
   * Legacy-rader (skapade före denna kolumn fanns, `heartbeatAt IS NULL`)
   * hanteras konservativt via `createdAt` istället - annars skulle en
   * nyskapad PENDING-rad (som ännu inte hunnit få sin första heartbeat)
   * riskera att reapas av nästa instans som råkar starta upp, se DEL E.
   */
  async onModuleInit(): Promise<void> {
    const staleThreshold = new Date(Date.now() - STALE_HEARTBEAT_MS);
    const orphaned = await this.prisma.brfEnrichmentRun.updateMany({
      where: {
        status: { in: ['PENDING', 'RUNNING'] },
        OR: [
          { heartbeatAt: { lt: staleThreshold } },
          { heartbeatAt: null, createdAt: { lt: staleThreshold } },
        ],
      },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage:
          'Run recovered as stale after owner heartbeat expired (ingen heartbeat på över 10 minuter). Redan importerade dokument/fynd i denna körning är oförändrade - starta en ny enrichment-run för resterande BRF:er.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `${orphaned.count} BrfEnrichmentRun-rad(er) hade en heartbeat äldre än ${STALE_HEARTBEAT_MS}ms (eller ingen heartbeat alls på en gammal legacy-rad) vid uppstart av instans ${INSTANCE_ID} (pid ${CURRENT_PID}, port ${CURRENT_PORT}) - markerade FAILED (stale recovery).`,
      );
    }
  }

  /**
   * BRF-065A: uppdaterar den löpande "lease"-signalen för en aktiv run.
   * Anropas tillsammans med VARJE befintlig per-item-progressuppdatering
   * (se de sex anropsställena nedan) - ingen separat timer/interval
   * behövs, eftersom dessa uppdateringar redan sker minst lika ofta som
   * `ITEM_TIMEOUT_MS` (120s) tillåter ett enskilt item att hänga.
   */
  private touchHeartbeat(): { heartbeatAt: Date } {
    return { heartbeatAt: new Date() };
  }

  // ---------------------------------------------------------------------
  // DEL 18: preflight - READ-ONLY, ingen Brave-query, ingen run skapas.
  // ---------------------------------------------------------------------
  async preflight(
    brfIds: string[],
    braveEligibleBrfIds?: string[],
  ): Promise<EnrichmentPreflightResult> {
    const settings = await this.settingsService.getSettings();
    const alreadyHas = await this.countBrfsWithUsableAnnualReport(brfIds);

    // BRF-064 DEL 9-11: kostnadsestimatet (och den faktiska körningen,
    // execute() nedan) beräknas ENDAST för den Brave-eligible delmängden -
    // en BRF utanför denna lista bidrar 0 kr och 0 Brave-anrop, oavsett hur
    // många sökningar den i teorin skulle "behöva". Utelämnas parametern
    // helt (befintliga anrop/tester) är hela `brfIds` eligible - identiskt
    // med tidigare, obegränsat beteende.
    const braveEligibleSet = braveEligibleBrfIds
      ? new Set(braveEligibleBrfIds)
      : null;
    const brfIdsForBrave = braveEligibleSet
      ? brfIds.filter((id) => braveEligibleSet.has(id))
      : brfIds;

    const websiteEstimate =
      await this.searchPipeline.estimateWebsiteSearchCost(brfIdsForBrave);
    const externalEstimate =
      await this.searchPipeline.estimateExternalDocumentSearchCost(
        brfIdsForBrave,
        settings.queriesPerBrf,
      );

    return {
      brfCount: brfIds.length,
      alreadyHasAnnualReport: alreadyHas,
      needsWebsiteDiscovery: websiteEstimate.targetBrfCount,
      needsExternalDocumentSearch: externalEstimate.targetBrfCount,
      websiteQueriesEstimate: websiteEstimate.maxRequests,
      externalDocumentQueriesEstimate: externalEstimate.maxRequests,
      estimatedMaxCostSek: roundToOre(
        websiteEstimate.estimatedMaxCostSek +
          externalEstimate.estimatedMaxCostSek,
      ),
      braveEligibleCount: brfIdsForBrave.length,
      braveDisabledCount: brfIds.length - brfIdsForBrave.length,
    };
  }

  // ---------------------------------------------------------------------
  // DEL 5: asynkron start - skapar raden, returnerar OMEDELBART, kör i
  // bakgrunden. Aldrig mer än en körning åt gången (executionChain).
  // ---------------------------------------------------------------------
  async createAndStart(
    brfIds: string[],
    selectionLabel?: string,
    braveEligibleBrfIds?: string[],
  ): Promise<BrfEnrichmentRun> {
    if (brfIds.length === 0) {
      throw new ConflictException('Urvalet är tomt - inget att köra.');
    }
    const activeRun = await this.prisma.brfEnrichmentRun.findFirst({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
    });
    if (activeRun) {
      throw new ConflictException(
        `En enrichment-run (${activeRun.id}) pågår redan - vänta tills den är klar eller avbryt den innan en ny startas.`,
      );
    }

    const preflight = await this.preflight(brfIds, braveEligibleBrfIds);
    const run = await this.prisma.brfEnrichmentRun.create({
      data: {
        status: 'PENDING',
        brfIds,
        selectionLabel,
        braveEligibleBrfIds: braveEligibleBrfIds ?? Prisma.JsonNull,
        totalSteps: EXECUTED_STEPS.length,
        estimatedCostSek: preflight.estimatedMaxCostSek,
        ownerInstanceId: INSTANCE_ID,
        ownerPid: CURRENT_PID,
        ownerPort: CURRENT_PORT,
        heartbeatAt: new Date(),
      },
    });

    this.executionChain = this.executionChain.then(() => this.execute(run.id));
    return run;
  }

  async getRun(runId: string): Promise<BrfEnrichmentRun> {
    const run = await this.prisma.brfEnrichmentRun.findUnique({
      where: { id: runId },
    });
    if (!run) throw new NotFoundException(`Run med id ${runId} hittades inte.`);
    return run;
  }

  /** DEL 6/19: markerar avbrytning - bakgrundsloopen kollar detta MELLAN
   * items/steg (aldrig mitt i ett pågående item), samma mönster som
   * BulkDiscoveryService.cancel(). */
  async cancel(runId: string): Promise<BrfEnrichmentRun> {
    const run = await this.getRun(runId);
    if (run.status !== 'RUNNING' && run.status !== 'PENDING') {
      throw new ConflictException('Endast en pågående körning kan avbrytas.');
    }
    await this.prisma.brfEnrichmentRun.update({
      where: { id: runId },
      data: { cancelRequestedAt: new Date() },
    });
    return this.getRun(runId);
  }

  private async isCancelled(runId: string): Promise<boolean> {
    const fresh = await this.prisma.brfEnrichmentRun.findUnique({
      where: { id: runId },
      select: { cancelRequestedAt: true },
    });
    return fresh?.cancelRequestedAt != null;
  }

  /**
   * BRF-066 DEL N (separat, isolerad teknisk skuld-fix, ORELATERAD till
   * denna sprints discovery-ändringar): kompletterar `isCancelled()` ovan
   * - stoppar den pågående bearbetningsloopen även om NÅGON ANNAN process
   * redan hunnit ändra denna runs status bort från RUNNING (t.ex.
   * `onModuleInit()`s heartbeat/lease-baserade stale-recovery, BRF-065A),
   * inte bara vid ett uttryckligt `cancel()`-anrop (`cancelRequestedAt`).
   *
   * Bakgrund: BRF-065A visade att en fortfarande aktiv, egen
   * bearbetningsloop kunde fortsätta processa items obemärkt även efter
   * att en HELT ANNAN mekanism redan markerat samma run FAILED/CANCELLED
   * - eftersom `isCancelled()` bara kontrollerade `cancelRequestedAt`.
   * Medvetet INTE åtgärdat under BRF-065A/BRF-066:s huvudarbete (skulle ha
   * blandat en separat teknisk skuld-fix med discovery-logiken) - görs nu
   * som en egen, liten, isolerad ändring med egna tester.
   */
  private async shouldStopProcessing(runId: string): Promise<boolean> {
    const fresh = await this.prisma.brfEnrichmentRun.findUnique({
      where: { id: runId },
      select: { cancelRequestedAt: true, status: true },
    });
    if (!fresh) return true;
    if (fresh.cancelRequestedAt != null) return true;
    return fresh.status !== 'RUNNING';
  }

  // ---------------------------------------------------------------------
  // DEL 2/7: huvudorkestreringen. Kastar ALDRIG (fångar allt internt) -
  // annars skulle executionChain fastna permanent rejected (samma princip
  // som WorkQueueExecutorService.execute()).
  // ---------------------------------------------------------------------
  private async execute(runId: string): Promise<void> {
    try {
      const run = await this.getRun(runId);
      const brfIds = run.brfIds as string[];
      // BRF-064 DEL 9-11: null = ingen begränsning (samtliga tidigare
      // körningars beteende, oförändrat). `?? null` normaliserar bort
      // `undefined` (fältet saknas i en äldre rad/en fejkad testrad).
      const braveEligibleBrfIds =
        (run.braveEligibleBrfIds as string[] | null | undefined) ?? null;
      // BRF-064 DEL 5/I: EN instans per körning - stängs ALDRIG permanent
      // (en ny körning börjar alltid CLOSED, se BraveCircuitBreaker).
      const braveBreaker = new BraveCircuitBreaker();
      const stepHistory: StepOutcome[] = [];

      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: { status: 'RUNNING', startedAt: new Date() },
      });

      // DEL 15: `discoveryBrfIds` smalnar av EFTER varje billig discovery-
      // fas (LOCAL/WEBSITE) - endast BRF:er som fortfarande saknar en
      // användbar årsredovisningskandidat går vidare till nästa,
      // dyrare/känsligare discovery-steg. IMPORT/TEXT_EXTRACTION/
      // FINDING_EXTRACTION/MANAGING_AGENT_EXTRACTION arbetar ALLTID mot
      // HELA det ursprungliga `brfIds` - en BRF som redan hade en
      // färdig kandidat FÖRE discovery-stegen (t.ex. från en tidigare
      // körning) ska fortfarande kunna importeras/textextraheras/få
      // fynd/förvaltare extraherad. Att av misstag smalna av dessa också
      // vore en verklig bugg (upptäckt och fixad under BRF-059:s egen
      // 10-BRF testbatch, DEL 20 - se DOKUMENTATION.md).
      let discoveryBrfIds = [...brfIds];

      for (let i = 0; i < EXECUTED_STEPS.length; i += 1) {
        if (await this.shouldStopProcessing(runId)) break;
        const step = EXECUTED_STEPS[i];
        const isDiscoveryStep =
          step === 'LOCAL_DOCUMENT_DISCOVERY' ||
          step === 'WEBSITE_DISCOVERY' ||
          step === 'EXTERNAL_DOCUMENT_DISCOVERY';
        const stepBrfIds = isDiscoveryStep ? discoveryBrfIds : brfIds;

        await this.prisma.brfEnrichmentRun.update({
          where: { id: runId },
          data: {
            currentStep: i + 1,
            stepName: step,
            totalItems: stepBrfIds.length,
            processedItems: 0,
            successCount: 0,
            failedCount: 0,
            skippedCount: 0,
            currentItemLabel: null,
            ...this.touchHeartbeat(),
          },
        });

        const outcome = await this.runStep(
          runId,
          step,
          stepBrfIds,
          braveEligibleBrfIds,
          braveBreaker,
        );
        stepHistory.push(outcome);
        await this.recordActualCost(runId);
        await this.prisma.brfEnrichmentRun.update({
          where: { id: runId },
          data: {
            stepHistory: stepHistory as unknown as Prisma.InputJsonValue,
          },
        });

        // DEL 15: efter de kostnadsfria/billiga stegen (1: lokal discovery
        // inkl. SvenskBRF, 2: webbplats+lokal crawl) - släpp ENDAST de
        // BRF:er som fortfarande saknar en användbar årsredovisnings-
        // kandidat vidare till Steg 3 (Brave-dokumentsökning, dyrast).
        if (
          step === 'LOCAL_DOCUMENT_DISCOVERY' ||
          step === 'WEBSITE_DISCOVERY'
        ) {
          discoveryBrfIds =
            await this.filterBrfsNeedingAnnualReport(discoveryBrfIds);
        }
      }

      // BRF-066 DEL N: läs det FAKTISKA aktuella tillståndet innan
      // slutstatusen sätts - om NÅGON ANNAN process redan hunnit ändra
      // status bort från RUNNING (t.ex. stale-recovery, BRF-065A) medan
      // denna loop avslutade sina sista steg, ska den ALDRIG skrivas över
      // här. Endast en rad som fortfarande är RUNNING (dvs. ingen extern
      // part redan avslutat den) får sin slutstatus satt av denna körning.
      const finalState = await this.prisma.brfEnrichmentRun.findUnique({
        where: { id: runId },
        select: { cancelRequestedAt: true, status: true },
      });
      if (finalState && finalState.status !== 'RUNNING') {
        this.logger.warn(
          `BrfEnrichmentRun ${runId}: status redan ändrad externt till '${finalState.status}' innan den egna bearbetningen hann avsluta - lämnas oförändrad.`,
        );
      } else {
        const cancelled = finalState?.cancelRequestedAt != null;
        await this.prisma.brfEnrichmentRun.update({
          where: { id: runId },
          data: {
            status: cancelled ? 'CANCELLED' : 'COMPLETED',
            completedAt: new Date(),
          },
        });
      }
    } catch (err) {
      this.logger.error(
        `BrfEnrichmentRun ${runId} misslyckades: ${(err as Error).message}`,
        (err as Error).stack,
      );
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: (err as Error).message.slice(0, 500),
        },
      });
    }
  }

  private async recordActualCost(runId: string): Promise<void> {
    const run = await this.prisma.brfEnrichmentRun.findUnique({
      where: { id: runId },
      select: { startedAt: true },
    });
    if (!run?.startedAt) return;
    const usage = await this.prisma.searchProviderUsage.aggregate({
      where: { createdAt: { gte: run.startedAt } },
      _sum: { estimatedCostSek: true },
    });
    await this.prisma.brfEnrichmentRun.update({
      where: { id: runId },
      data: { actualCostSek: usage._sum.estimatedCostSek ?? 0 },
    });
  }

  private async runStep(
    runId: string,
    step: BrfEnrichmentStep,
    brfIds: string[],
    braveEligibleBrfIds: string[] | null,
    braveBreaker: BraveCircuitBreaker,
  ): Promise<StepOutcome> {
    switch (step) {
      case 'LOCAL_DOCUMENT_DISCOVERY':
        return this.runPerBrf(
          runId,
          step,
          brfIds,
          (brfId) => this.documentDiscovery.runDiscovery(brfId),
          LOCAL_DISCOVERY_CONCURRENCY,
        );
      case 'WEBSITE_DISCOVERY':
        return this.runWebsiteDiscoveryStep(
          runId,
          brfIds,
          braveEligibleBrfIds,
          braveBreaker,
        );
      case 'EXTERNAL_DOCUMENT_DISCOVERY':
        return this.runExternalDocumentDiscoveryStep(
          runId,
          brfIds,
          braveEligibleBrfIds,
          braveBreaker,
        );
      case 'DOCUMENT_IMPORT':
        return this.runDocumentImportStep(runId, brfIds);
      case 'TEXT_EXTRACTION':
        return this.runTextExtractionStep(runId, brfIds);
      case 'FINDING_EXTRACTION':
        return this.runPerBrf(runId, step, brfIds, (brfId) =>
          this.tvBroadbandExtraction.persistFindingsForBrf(brfId),
        );
      case 'MANAGING_AGENT_EXTRACTION':
        return this.runManagingAgentExtractionStep(runId, brfIds);
      default:
        throw new Error(`Inget hanterat steg: ${step}`);
    }
  }

  /**
   * DEL 4/9: generisk per-BRF-körning med äkta progress - används av steg
   * vars underliggande tjänst redan opererar EN BRF i taget.
   *
   * BRF-061 DEL 6: `concurrency` (default 1, dvs. exakt samma sekventiella
   * beteende som tidigare) styr hur många BRF:er som får bearbetas
   * PARALLELLT av `runWithConcurrency` (delad index-pool, se
   * `bulk-discovery/concurrency-pool.ts`). Med concurrency=1 hämtar poolen
   * ett item i taget precis som den gamla `for`-loopen gjorde, så
   * `FINDING_EXTRACTION` m.fl. steg är helt oförändrade i praktiken.
   *
   * Räknarna (`processedItems`/`successCount`/`failedCount`) skrivs som
   * Prisma `{ increment }` snarare än ett lokalt räknat absolutvärde,
   * eftersom flera workers annars kan skriva över varandras uppdatering
   * (samma lärdom som BRF-052, se CLAUDE.md). `currentItemLabel` är en
   * bästa-försök-etikett under concurrency > 1 (sist skrivna vinner) -
   * den används bara för visning i UI, aldrig för progress-räkning.
   */
  private async runPerBrf(
    runId: string,
    step: BrfEnrichmentStep,
    brfIds: string[],
    action: (brfId: string) => Promise<unknown>,
    concurrency = 1,
  ): Promise<StepOutcome> {
    let success = 0;
    let failed = 0;
    await runWithConcurrency(brfIds, concurrency, async (brfId) => {
      if (await this.shouldStopProcessing(runId)) return;
      const brf = await this.prisma.brf.findUnique({
        where: { id: brfId },
        select: { name: true },
      });
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: { currentItemLabel: brf?.name ?? brfId },
      });
      try {
        await EnrichmentJobService.withItemTimeout(action(brfId));
        success += 1;
        await this.prisma.brfEnrichmentRun.update({
          where: { id: runId },
          data: {
            processedItems: { increment: 1 },
            successCount: { increment: 1 },
            ...this.touchHeartbeat(),
          },
        });
      } catch (err) {
        failed += 1;
        this.logger.warn(
          `${step} misslyckades för BRF ${brfId}: ${(err as Error).message}`,
        );
        await this.prisma.brfEnrichmentRun.update({
          where: { id: runId },
          data: {
            processedItems: { increment: 1 },
            failedCount: { increment: 1 },
            ...this.touchHeartbeat(),
          },
        });
      }
    });
    return {
      step,
      totalItems: brfIds.length,
      successCount: success,
      failedCount: failed,
      skippedCount: brfIds.length - success - failed,
    };
  }

  /**
   * BRF-060 DEL 1/9: orkestreringsnivå-timeout, EXAKT samma mönster som
   * DocumentDiscoveryService.withItemTimeout() (BRF-053) - ett enskilt
   * hängande item (en extern tjänst som inte respekterar sin egen timeout,
   * t.ex. den riktiga hängning som upptäcktes under denna sprints egen
   * 50-BRF-pilot) får ALDRIG kunna frysa hela batchen. Löser INTE upp det
   * underliggande löftet (JS-löften kan inte avbrytas) - stoppar bara VÄNTAN
   * på det, så batchen kan gå vidare till nästa BRF.
   */
  // BRF-053 (document-discovery.service.ts) etablerade 120_000ms för sitt
  // eget BATCH_ITEM_TIMEOUT_MS (dokumentimport/nedladdning) - samma värde
  // återanvänt här eftersom TEXT_EXTRACTION-steget kan innebära en
  // flersidig OCR-körning, som rimligen kan ta längre än 60s för ett stort
  // dokument.
  private static ITEM_TIMEOUT_MS = 120_000;

  /** BRF-061 DEL 25: ENDAST för test - rör aldrig produktionsvärdet på annat
   * sätt. Samma mönster som DocumentDiscoveryService.__setBatchItemTimeoutMsForTests(). */
  static __setItemTimeoutMsForTests(ms: number): void {
    EnrichmentJobService.ITEM_TIMEOUT_MS = ms;
  }

  private static async withItemTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `Tidsgränsen (${EnrichmentJobService.ITEM_TIMEOUT_MS} ms) överskreds för detta item.`,
            ),
          ),
        EnrichmentJobService.ITEM_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  /**
   * BRF-064 DEL 9-11: delar en BRF-lista i (a) de som får använda Brave
   * denna körning och (b) de som inte får det - `braveEligibleBrfIds` null
   * betyder ingen begränsning (samtliga är eligible, exakt tidigare
   * beteende). En BRF i den INELIGIBLE-hinken gör INGET Brave-anrop alls -
   * den räknas bara som "skipped" i det aktuella stegets utfall, precis som
   * en BRF utan Brave-provider konfigurerad redan gjorde tidigare.
   */
  private splitByBraveEligibility(
    brfIds: string[],
    braveEligibleBrfIds: string[] | null | undefined,
  ): { eligible: string[]; ineligibleCount: number } {
    // BRF-064: `== null` (löst) fångar BÅDE `null` (explicit "ingen
    // begränsning", satt av execute() nedan) och `undefined` (fältet saknas
    // helt, t.ex. i en fejkad Prisma-rad i ett enhetstest, eller en
    // framtida anropare som inte känner till fältet) - `new Set(undefined)`
    // hade annars tyst gett en TOM eligible-mängd, vilket felaktigt hade
    // stängt av Brave för ALLA BRF:er istället för att bevara det
    // ursprungliga, obegränsade beteendet.
    if (braveEligibleBrfIds == null) {
      return { eligible: brfIds, ineligibleCount: 0 };
    }
    const eligibleSet = new Set(braveEligibleBrfIds);
    const eligible = brfIds.filter((id) => eligibleSet.has(id));
    return { eligible, ineligibleCount: brfIds.length - eligible.length };
  }

  private async runWebsiteDiscoveryStep(
    runId: string,
    brfIds: string[],
    braveEligibleBrfIds: string[] | null,
    braveBreaker: BraveCircuitBreaker,
  ): Promise<StepOutcome> {
    const { eligible, ineligibleCount } = this.splitByBraveEligibility(
      brfIds,
      braveEligibleBrfIds,
    );
    const results = await this.searchPipeline.runWebsiteAndLocalCrawlStage(
      eligible,
      braveBreaker,
    );
    let success = 0;
    let skipped = ineligibleCount;
    let requestsExecuted = 0;
    let requestsReused = 0;
    for (const r of results) {
      if (
        r.websiteStatus === 'FOUND_VIA_BRAVE' ||
        r.websiteStatus === 'ALREADY_KNOWN'
      ) {
        success += 1;
      } else {
        skipped += 1;
      }
      requestsExecuted += r.websiteRequestsUsed;
      requestsReused += r.websiteRequestsReused;
    }
    await this.prisma.brfEnrichmentRun.update({
      where: { id: runId },
      data: {
        processedItems: brfIds.length,
        successCount: success,
        skippedCount: skipped,
        currentItemLabel: null,
      },
    });
    return {
      step: 'WEBSITE_DISCOVERY',
      totalItems: brfIds.length,
      successCount: success,
      failedCount: 0,
      skippedCount: skipped,
      requestsExecuted,
      requestsReused,
    };
  }

  private async runExternalDocumentDiscoveryStep(
    runId: string,
    brfIds: string[],
    braveEligibleBrfIds: string[] | null,
    braveBreaker: BraveCircuitBreaker,
  ): Promise<StepOutcome> {
    if (brfIds.length === 0) {
      return {
        step: 'EXTERNAL_DOCUMENT_DISCOVERY',
        totalItems: 0,
        successCount: 0,
        failedCount: 0,
        skippedCount: 0,
      };
    }
    const settings = await this.settingsService.getSettings();
    if (!settings.externalSearchEnabled) {
      return {
        step: 'EXTERNAL_DOCUMENT_DISCOVERY',
        totalItems: brfIds.length,
        successCount: 0,
        failedCount: 0,
        skippedCount: brfIds.length,
      };
    }
    const { eligible, ineligibleCount } = this.splitByBraveEligibility(
      brfIds,
      braveEligibleBrfIds,
    );
    const results = await this.searchPipeline.runExternalDocumentSearchStage(
      eligible,
      settings.queriesPerBrf,
      braveBreaker,
    );
    const success = results.filter(
      (r) => r.status === 'VERIFIED_DOCUMENT_FOUND',
    ).length;
    const requestsExecuted = results.reduce(
      (sum, r) => sum + r.requestsUsed,
      0,
    );
    const requestsReused = results.reduce(
      (sum, r) => sum + r.requestsReused,
      0,
    );
    await this.prisma.brfEnrichmentRun.update({
      where: { id: runId },
      data: {
        processedItems: brfIds.length,
        successCount: success,
        skippedCount: results.length - success + ineligibleCount,
        currentItemLabel: null,
      },
    });
    return {
      step: 'EXTERNAL_DOCUMENT_DISCOVERY',
      totalItems: brfIds.length,
      successCount: success,
      failedCount: 0,
      skippedCount: brfIds.length - success,
      requestsExecuted,
      requestsReused,
    };
  }

  /** DEL 12: godkänner/importerar ENDAST kandidater med VERY_HIGH/HIGH
   * identitetskonfidens - allt annat (LOW/MEDIUM/CONFLICT) lämnas orört,
   * PENDING, för mänsklig granskning. Ingen aggressiv auto-approval. */
  private async runDocumentImportStep(
    runId: string,
    brfIds: string[],
  ): Promise<StepOutcome> {
    const candidates = await this.prisma.documentCandidate.findMany({
      where: {
        brfId: { in: brfIds },
        status: 'PENDING',
        suggestedDocumentType: 'ANNUAL_REPORT',
        identityConfidence: { in: AUTO_IMPORT_CONFIDENCES },
      },
      select: { id: true, url: true, brf: { select: { name: true } } },
    });
    let success = 0;
    let failed = 0;
    let skipped = 0;
    for (const candidate of candidates) {
      if (await this.shouldStopProcessing(runId)) break;
      // BRF-059 DEL 8/12 (försvar i djup): en kandidat vars URL/filnamn
      // uttryckligen motsäger ANNUAL_REPORT (t.ex. en äldre, PENDING
      // Stadgar.pdf-kandidat skapad INNAN denna sprints Steg 4-fix, se
      // Kroklyckan-fyndet i BRF-058) importeras ALDRIG automatiskt, oavsett
      // vilken identityConfidence den redan fick vid skapandet. Lämnas
      // PENDING för mänsklig granskning istället.
      const filenameBasedType = detectDocumentType(candidate.url);
      if (filenameBasedType && filenameBasedType !== 'ANNUAL_REPORT') {
        skipped += 1;
        this.logger.warn(
          `DOCUMENT_IMPORT hoppade över kandidat ${candidate.id} (${candidate.brf.name}) - URL:en (${candidate.url}) indikerar ${filenameBasedType}, inte ANNUAL_REPORT.`,
        );
        await this.prisma.brfEnrichmentRun.update({
          where: { id: runId },
          data: {
            processedItems: { increment: 1 },
            skippedCount: skipped,
            ...this.touchHeartbeat(),
          },
        });
        continue;
      }
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: { currentItemLabel: candidate.brf.name },
      });
      try {
        await EnrichmentJobService.withItemTimeout(
          this.documentDiscovery.approveAndImport(candidate.id),
        );
        success += 1;
      } catch (err) {
        failed += 1;
        this.logger.warn(
          `DOCUMENT_IMPORT misslyckades för kandidat ${candidate.id}: ${(err as Error).message}`,
        );
      }
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: {
          processedItems: { increment: 1 },
          successCount: success,
          failedCount: failed,
          ...this.touchHeartbeat(),
        },
      });
    }
    return {
      step: 'DOCUMENT_IMPORT',
      totalItems: candidates.length,
      successCount: success,
      failedCount: failed,
      skippedCount: skipped,
    };
  }

  /** DEL 11 (BRF-053-mönstret): OCR körs bara för dokument som faktiskt
   * fortfarande är OCR_REQUIRED - vanlig textextraktion sker redan
   * automatiskt vid import (documentsService.createDocumentFromBuffer). */
  private async runTextExtractionStep(
    runId: string,
    brfIds: string[],
  ): Promise<StepOutcome> {
    const documents = await this.prisma.document.findMany({
      where: {
        brfId: { in: brfIds },
        documentType: 'ANNUAL_REPORT',
        status: 'OCR_REQUIRED',
      },
      select: { id: true, brf: { select: { name: true } } },
    });
    let success = 0;
    let failed = 0;
    for (const doc of documents) {
      if (await this.shouldStopProcessing(runId)) break;
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: { currentItemLabel: doc.brf.name },
      });
      try {
        await EnrichmentJobService.withItemTimeout(
          this.ocrService.runOcr(doc.id),
        );
        success += 1;
      } catch (err) {
        failed += 1;
        this.logger.warn(
          `TEXT_EXTRACTION (OCR) misslyckades för dokument ${doc.id}: ${(err as Error).message}`,
        );
      }
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: {
          processedItems: { increment: 1 },
          successCount: success,
          failedCount: failed,
          ...this.touchHeartbeat(),
        },
      });
    }
    return {
      step: 'TEXT_EXTRACTION',
      totalItems: documents.length,
      successCount: success,
      failedCount: failed,
      skippedCount: 0,
    };
  }

  private async runManagingAgentExtractionStep(
    runId: string,
    brfIds: string[],
  ): Promise<StepOutcome> {
    const documents = await this.prisma.document.findMany({
      where: {
        brfId: { in: brfIds },
        documentType: 'ANNUAL_REPORT',
        status: { in: ['TEXT_EXTRACTED', 'INDEXED'] },
      },
      select: { id: true, brf: { select: { name: true } } },
    });
    let success = 0;
    let failed = 0;
    for (const doc of documents) {
      if (await this.shouldStopProcessing(runId)) break;
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: { currentItemLabel: doc.brf.name },
      });
      try {
        await EnrichmentJobService.withItemTimeout(
          this.annualReportExtraction.analyzeAndPersist(doc.id),
        );
        success += 1;
      } catch (err) {
        failed += 1;
        this.logger.warn(
          `MANAGING_AGENT_EXTRACTION misslyckades för dokument ${doc.id}: ${(err as Error).message}`,
        );
      }
      await this.prisma.brfEnrichmentRun.update({
        where: { id: runId },
        data: {
          processedItems: { increment: 1 },
          successCount: success,
          failedCount: failed,
          ...this.touchHeartbeat(),
        },
      });
    }
    return {
      step: 'MANAGING_AGENT_EXTRACTION',
      totalItems: documents.length,
      successCount: success,
      failedCount: failed,
      skippedCount: 0,
    };
  }

  private async countBrfsWithUsableAnnualReport(
    brfIds: string[],
  ): Promise<number> {
    const withReport = await this.prisma.document.findMany({
      where: { brfId: { in: brfIds }, documentType: 'ANNUAL_REPORT' },
      select: { brfId: true },
      distinct: ['brfId'],
    });
    return withReport.length;
  }

  /**
   * BRF-066: BRF:er som EFTER ett billigare steg fortfarande saknar en
   * användbar årsredovisning FÖR NÅGOT AV DE PRIORITERADE ÅREN går vidare
   * till nästa, dyrare discovery-steg.
   *
   * Ersätter en tidigare, år-blind kontroll ("finns NÅGON ANNUAL_REPORT-rad
   * alls, oavsett år?") - denna var den bekräftade rotorsaken till att en
   * BRF med bara en gammal årsredovisning (t.ex. 2015 från SvenskBRF)
   * aldrig nådde WEBSITE_DISCOVERY, trots att föreningens egen webbplats
   * kunde ha betydligt nyare dokument (BRF-066, Brf 2-Rumsstandard/
   * 757200-9715-regressionsfallet). Delegerar nu till samma
   * täcknings-matris (`computeCoverageMatrix`/`selectActiveSearchTargets`,
   * document-coverage.ts) som redan styr den INRE "finns aktiva mål kvar?"-
   * kontrollen i `SearchDiscoveryPipelineService.runOneBrfWebsiteAndCrawl()`
   * - samma regel gäller nu konsekvent i båda lagren, istället för att den
   * yttre kunde kortsluta den inre innan den ens tillfrågades.
   */
  private async filterBrfsNeedingAnnualReport(
    brfIds: string[],
  ): Promise<string[]> {
    return this.searchPipeline.computeBrfIdsStillNeedingAnnualReport(brfIds);
  }
}

function roundToOre(value: number): number {
  return Math.round(value * 100) / 100;
}
