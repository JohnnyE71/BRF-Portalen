import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { DeepCheckCurrentStateService } from './current-state.service';
import type { DeepCheckCurrentState } from './current-state.service';
import {
  DEEP_CHECK_STEPS,
  TOTAL_DEEP_CHECK_STEPS,
  DeepCheckStep,
  StepResult,
  classifyStepOutcome,
  shouldAbortRemainingSteps,
  aggregateRunOutcome,
  deepCheckStepNumber,
} from './deep-check-steps';
import {
  resolveInput,
  BrfCandidateRow,
  InputResolutionResult,
} from './deep-check-input';
import {
  ChangeClassification,
  classifyDocumentObservation,
  classifySourceObservation,
  prioritizeMissingFiscalYears,
  summarizeChanges,
  ChangeSummary,
} from './change-detection';
import {
  BudgetState,
  RequestCategory,
  canSpend,
  createBudget,
  spend,
  recordExecuted,
  remainingFor,
  reserve,
  reconcileReservation,
} from './request-budget';
import {
  DeepCheckEvent,
  DeepCheckEventStatus,
  DeepCheckEventType,
  createEvent,
  sortEvents,
} from './deep-check-events';
import { BrfBolagsverketCompareService } from '../bolagsverket/compare/brf-bolagsverket-compare.service';
import { classifySnapshotFreshness } from '../bolagsverket/snapshot/snapshot-freshness';
import {
  describeBolagsverketFieldSummary,
  summarizeFieldComparisons,
} from './bolagsverket-change-mapping';
import type { ComparisonStatus } from '../bolagsverket/diff/brf-comparison.types';
import { SearchDiscoveryPipelineService } from '../search-discovery/search-discovery-pipeline.service';
import { SvenskBrfDocumentProvider } from '../document-discovery/providers/svenskbrf-document.provider';
import type { DiscoveryProvider } from '../document-discovery/providers/discovery-provider.interface';
import {
  newRequestAccounting,
  runInRequestAccounting,
} from '../document-discovery/safe-fetch/request-accounting';
import { emptyWebsiteCrawlTelemetry } from '../document-discovery/providers/brf-website.provider';
import {
  getActiveReportYears,
  resolveCurrentReportYear,
} from '../documents/active-report-years';
import {
  AnnualReportSourcePlan,
  type AnnualReportSourceId,
} from './annual-report-source-strategy';
import { BolagsverketDocumentSourceService } from '../bolagsverket/documents/bolagsverket-document-source.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { BoardContactService } from '../external-sources/board-contact.service';
import {
  MunicipalityDiscoveryResult,
  BjurforsMunicipalityDiscoveryService,
} from '../broker-discovery/bjurfors-municipality-discovery.service';
import { LundinMunicipalityDiscoveryService } from '../broker-discovery/lundin-municipality-discovery.service';
import { BrokerSourceSettingsService } from '../broker-discovery/broker-source-settings.service';
import {
  classifyListingAgainstKnown,
  mapBrokerEvent,
  mayReportNoLongerObserved,
  summarizeBrokerStep,
  scopeBrokerResultToTarget,
} from './deep-check-broker-step';
import { BrfWebsiteProvider } from '../document-discovery/providers/brf-website.provider';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';

/**
 * BRF-100: Deep Check - orkestrering av redan befintliga tjänster för EN BRF.
 *
 * Denna tjänst bygger INGEN egen datainsamling. Varje steg anropar en tjänst
 * som redan finns (Bolagsverket-compare, SCB-avvikelsekontroll,
 * dokumentdiscovery, styrelse-/kontaktsökning) och översätter dess utfall till
 * Deep Checks gemensamma stegvokabulär.
 *
 * Tre bärande regler:
 *  - DISCOVER -> COMPARE -> PRESENT, aldrig AUTO APPLY (DEL 36). Permanent data
 *    ändras bara via redan befintliga, explicita apply-actions.
 *  - Inga externa anrop innan identiteten är entydig (DEL 3/15).
 *  - Ett fel i en källa stoppar aldrig övriga steg (DEL 40) - utom när felet är
 *    identitetskritiskt, då inget externt steg får köras alls.
 */

/** Samma heartbeat-baserade reap-tröskel som BRF-065A etablerade för enrichment. */
/**
 * BRF-109: tidsgräns per riktad dokumentkälla i källkedjan.
 *
 * En källa som inte svarar inom detta räknas som ERROR för sina år och
 * kedjan går vidare - den får aldrig frysa hela kontrollen.
 */
const SOURCE_CHAIN_TIMEOUT_MS = 45_000;

const STALE_HEARTBEAT_MS = 10 * 60 * 1000;
const INSTANCE_ID = crypto.randomUUID();
/** DEL 39/BRF-053: varje steg får en egen övre tidsgräns - ett hängande steg fryser aldrig körningen. */
const STEP_TIMEOUT_MS = 120_000;
/**
 * DEL 41: hur färsk en lagrad SCB-kontroll får vara för att återanvändas.
 * Sju dygn är valt för att en omkörning samma dag/vecka ska vara helt
 * idempotent, samtidigt som en kontroll som faktiskt hunnit bli inaktuell
 * förnyas. SCB:s population uppdateras inte oftare än så.
 */
const SCB_CHECK_FRESHNESS_MS = 7 * 24 * 60 * 60 * 1000;

interface StepContext {
  runId: string;
  brfId: string | null;
  organisationNumber: string | null;
  currentState: DeepCheckCurrentState | null;
  budget: BudgetState;
  classifications: ChangeClassification[];
  sections: Record<string, unknown>;
  /** BRF-101: strukturerad händelselogg - varje rad från verkligt arbete. */
  events: DeepCheckEvent[];
}

@Injectable()
export class DeepCheckService implements OnModuleInit {
  private readonly logger = new Logger(DeepCheckService.name);
  /** Max EN Deep Check åt gången i denna process - samma promise-kedjemönster som EnrichmentJobService. */
  private executionChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly currentStateService: DeepCheckCurrentStateService,
    private readonly bolagsverketCompare: BrfBolagsverketCompareService,
    private readonly scbDiscrepancy: ScbDiscrepancyService,
    private readonly documentDiscovery: DocumentDiscoveryService,
    private readonly boardContact: BoardContactService,
    // BRF-101: injiceras direkt (inte via DISCOVERY_PROVIDERS) eftersom
    // webbplatssteget medvetet ska köra ENBART denna provider - inga
    // SvenskBRF-/Search-providers som kostar sökfrågor.
    private readonly brfWebsiteProvider: BrfWebsiteProvider,
    // BRF-102: mäklarsteget gör nu verkligt, kommunbaserat arbete.
    private readonly bjurforsDiscovery: BjurforsMunicipalityDiscoveryService,
    private readonly lundinDiscovery: LundinMunicipalityDiscoveryService,
    private readonly brokerSettings: BrokerSourceSettingsService,
    private readonly searchPipeline: SearchDiscoveryPipelineService,
    // BRF-109: SvenskBRF körs som en egen, riktad källa i kedjan - före
    // bred websökning, aldrig via den generella providerlistan.
    private readonly svenskBrfProvider: SvenskBrfDocumentProvider,
    // BRF-110: Bolagsverkets dokumentlista - första externa källan i kedjan.
    private readonly bolagsverketDocuments: BolagsverketDocumentSourceService,
  ) {}

  /**
   * BRF-053/BRF-075-regeln: en fire-and-forget-körning MÅSTE ha orphan recovery
   * från början, annars blir en rad som dog med processen kvar som RUNNING för
   * alltid och visar en körning som pågår fast ingenting händer.
   */
  async onModuleInit(): Promise<void> {
    const staleThreshold = new Date(Date.now() - STALE_HEARTBEAT_MS);
    const orphaned = await this.prisma.brfDeepCheckRun.updateMany({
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
          'Körningen avbröts av en processomstart och kunde inte återupptas. Starta en ny kontroll.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `Markerade ${orphaned.count} övergivna Deep Check-körningar som FAILED.`,
      );
    }
  }

  /** DEL 2/3: tolkar fritextinmatning utan att göra ett enda externt anrop. */
  async resolveTarget(raw: string): Promise<InputResolutionResult> {
    const register = await this.loadRegister(raw);
    return resolveInput({ raw, register });
  }

  /**
   * Registret laddas medvetet SMALT: org.nr-frågor slår direkt på indexet,
   * namnfrågor hämtar bara rader vars namn innehåller söksträngen. Att läsa in
   * hela Brf-tabellen (2 152 rader) för varje tangenttryckning vore onödigt.
   */
  private async loadRegister(raw: string): Promise<BrfCandidateRow[]> {
    const trimmed = raw.trim();
    const digits = normalizeOrgNumberDigits(trimmed);
    const isOrgNumberLike = /^[\d\s-]+$/.test(trimmed) && digits.length >= 10;

    const rows = await this.prisma.brf.findMany({
      where: isOrgNumberLike
        ? {
            OR: [
              { organisationNumber: digits },
              {
                organisationNumber: `${digits.slice(0, 6)}-${digits.slice(6)}`,
              },
            ],
          }
        : { name: { contains: trimmed, mode: 'insensitive' } },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
        correspondenceStreet: true,
      },
      take: 50,
      orderBy: { name: 'asc' },
    });
    return rows.map((r) => ({
      brfId: r.id,
      name: r.name,
      organisationNumber: r.organisationNumber,
      municipality: r.municipality,
      address: r.correspondenceStreet,
    }));
  }

  /**
   * Startar en körning. Returnerar omedelbart med run-raden; arbetet fortsätter
   * i bakgrunden (samma fire-and-forget-mönster som övriga run-motorer, med den
   * orphan recovery som `onModuleInit()` ovan tillhandahåller).
   */
  async start(params: { brfId?: string; raw?: string }): Promise<{
    runId: string;
    resolution: InputResolutionResult | null;
    alreadyRunning?: boolean;
  }> {
    let brfId = params.brfId ?? null;
    let organisationNumber: string | null = null;
    let resolution: InputResolutionResult | null = null;

    if (!brfId) {
      if (!params.raw || params.raw.trim().length === 0) {
        throw new BadRequestException(
          'Ange ett organisationsnummer, ett BRF-namn eller välj en befintlig BRF.',
        );
      }
      resolution = await this.resolveTarget(params.raw);
      if (!resolution.externalCallsAllowed) {
        // DEL 3: tvetydig eller ogiltig identitet -> ingen körning startas alls.
        throw new BadRequestException(
          resolution.message ?? 'Identiteten kunde inte fastställas entydigt.',
        );
      }
      brfId = resolution.brfId;
      organisationNumber = resolution.normalizedOrganisationNumber;
    } else {
      const exists = await this.prisma.brf.findUnique({
        where: { id: brfId },
        select: { id: true, organisationNumber: true },
      });
      if (!exists) throw new NotFoundException('BRF hittades inte.');
      organisationNumber = exists.organisationNumber;
    }

    // DEL 58: en redan pågående körning för SAMMA BRF returneras i stället för
    // att en andra, identisk körning startas. Ett dubbelklick ska visa den
    // pågående kontrollen, inte dubbla kostnaden.
    if (brfId) {
      const active = await this.prisma.brfDeepCheckRun.findFirst({
        where: { brfId, status: { in: ['PENDING', 'RUNNING'] } },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (active) {
        this.logger.log(
          `Deep Check för ${brfId} pågår redan (${active.id}) - återanvänder den.`,
        );
        return { runId: active.id, resolution, alreadyRunning: true };
      }
    }

    const run = await this.prisma.brfDeepCheckRun.create({
      data: {
        status: 'PENDING',
        brfId,
        inputOrganisationNumber: organisationNumber,
        inputRaw: params.raw ?? null,
        totalSteps: TOTAL_DEEP_CHECK_STEPS,
        heartbeatAt: new Date(),
        ownerInstanceId: INSTANCE_ID,
      },
      select: { id: true },
    });

    this.executionChain = this.executionChain.then(() =>
      this.execute(run.id).catch((err: unknown) => {
        this.logger.error(
          `Deep Check ${run.id} misslyckades oväntat: ${String(err)}`,
        );
      }),
    );
    return { runId: run.id, resolution };
  }

  async getRun(runId: string) {
    const run = await this.prisma.brfDeepCheckRun.findUnique({
      where: { id: runId },
      include: {
        brf: { select: { id: true, name: true, municipality: true } },
      },
    });
    if (!run) throw new NotFoundException('Körningen hittades inte.');
    return run;
  }

  async listRunsForBrf(brfId: string, limit = 10) {
    return this.prisma.brfDeepCheckRun.findMany({
      where: { brfId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  /** DEL 37/38: senaste slutförda kontroll per BRF, för listan och detaljsidan. */
  async getLatestCompletedForBrf(brfId: string) {
    return this.prisma.brfDeepCheckRun.findFirst({
      where: { brfId, status: { in: ['COMPLETED', 'PARTIAL'] } },
      orderBy: { completedAt: 'desc' },
      select: {
        id: true,
        completedAt: true,
        summary: true,
        externalRequestCount: true,
        status: true,
      },
    });
  }

  // -------------------------------------------------------------------------
  // Körningen
  // -------------------------------------------------------------------------

  private async execute(runId: string): Promise<void> {
    const run = await this.prisma.brfDeepCheckRun.findUnique({
      where: { id: runId },
      select: { brfId: true, inputOrganisationNumber: true },
    });
    if (!run) return;

    await this.prisma.brfDeepCheckRun.update({
      where: { id: runId },
      data: {
        status: 'RUNNING',
        startedAt: new Date(),
        heartbeatAt: new Date(),
      },
    });

    const ctx: StepContext = {
      runId,
      brfId: run.brfId,
      organisationNumber: run.inputOrganisationNumber,
      currentState: null,
      budget: createBudget(),
      classifications: [],
      sections: {},
      events: [],
    };

    const results: StepResult[] = [];
    for (const step of DEEP_CHECK_STEPS) {
      this.emit(ctx, {
        type: 'STEP_STARTED',
        step,
        status: 'RUNNING',
        message: `Startar ${step}`,
        metadata: { stepNumber: deepCheckStepNumber(step) },
      });
      await this.markStepStarted(runId, step, ctx);
      const result = await this.runStep(step, ctx);
      results.push(result);
      this.emit(ctx, {
        type: 'STEP_FINISHED',
        step,
        status:
          result.outcome === 'SUCCESS'
            ? 'SUCCESS'
            : result.outcome === 'PARTIAL'
              ? 'WARNING'
              : result.outcome === 'FAILED'
                ? 'ERROR'
                : 'INFO',
        message: result.note ?? `Steget ${step} gav ${result.findings} fynd`,
        metadata: {
          outcome: result.outcome,
          findings: result.findings,
          externalRequests: result.externalRequests,
        },
      });
      await this.persistStepResult(runId, results, ctx);
      if (shouldAbortRemainingSteps(result)) {
        this.logger.warn(
          `Deep Check ${runId}: identiteten kunde inte fastställas - återstående steg hoppas över.`,
        );
        for (const remaining of DEEP_CHECK_STEPS.slice(
          DEEP_CHECK_STEPS.indexOf(step) + 1,
        )) {
          results.push(
            this.skippedStep(remaining, 'Identiteten kunde inte fastställas.'),
          );
        }
        break;
      }
    }

    const summary = summarizeChanges(ctx.classifications);
    const outcome = aggregateRunOutcome(results);
    await this.prisma.brfDeepCheckRun.update({
      where: { id: runId },
      data: {
        status:
          outcome === 'SUCCESS'
            ? 'COMPLETED'
            : outcome === 'PARTIAL'
              ? 'PARTIAL'
              : 'FAILED',
        completedAt: new Date(),
        heartbeatAt: new Date(),
        currentStep: TOTAL_DEEP_CHECK_STEPS,
        stepHistory: JSON.parse(JSON.stringify(results)) as object,
        externalRequestCount: ctx.budget.totalExecuted,
        requestsByCategory: {
          // BRF-105 DEL 27: två separata mått. `reserved` styr taken,
          // `executed` är vad användaren ser som "Externa anrop".
          reserved: ctx.budget.used,
          executed: ctx.budget.executed,
          totalReserved: ctx.budget.total,
          totalExecuted: ctx.budget.totalExecuted,
        },
        errors: results.flatMap((r) => r.errors),
        warnings: results.flatMap((r) => r.warnings),
        summary: JSON.parse(JSON.stringify(summary)) as object,
        result: JSON.parse(JSON.stringify(ctx.sections)) as object,
        events: JSON.parse(JSON.stringify(sortEvents(ctx.events))) as object,
      },
    });
  }

  /**
   * BRF-101: registrerar en verklig händelse. Anropas ENDAST när något
   * faktiskt hänt - aldrig för att fylla ut aktivitetsloggen.
   */
  private emit(
    ctx: StepContext,
    params: {
      type: DeepCheckEventType;
      step: DeepCheckStep;
      status: DeepCheckEventStatus;
      message: string;
      source?: string | null;
      metadata?: Record<string, unknown>;
    },
  ): void {
    ctx.events.push(createEvent(params));
  }

  private skippedStep(step: DeepCheckStep, note: string): StepResult {
    const now = new Date();
    return {
      step,
      outcome: 'SKIPPED',
      startedAt: now,
      completedAt: now,
      externalRequests: 0,
      findings: 0,
      errors: [],
      warnings: [],
      note,
    };
  }

  private async markStepStarted(
    runId: string,
    step: DeepCheckStep,
    ctx: StepContext,
  ): Promise<void> {
    await this.prisma.brfDeepCheckRun.update({
      where: { id: runId },
      data: {
        stepName: step,
        currentStep: deepCheckStepNumber(step),
        heartbeatAt: new Date(),
        externalRequestCount: ctx.budget.totalExecuted,
        events: JSON.parse(JSON.stringify(sortEvents(ctx.events))) as object,
      },
    });
  }

  private async persistStepResult(
    runId: string,
    results: StepResult[],
    ctx: StepContext,
  ): Promise<void> {
    await this.prisma.brfDeepCheckRun.update({
      where: { id: runId },
      data: {
        stepHistory: JSON.parse(JSON.stringify(results)) as object,
        externalRequestCount: ctx.budget.totalExecuted,
        requestsByCategory: {
          // BRF-105 DEL 27: två separata mått. `reserved` styr taken,
          // `executed` är vad användaren ser som "Externa anrop".
          reserved: ctx.budget.used,
          executed: ctx.budget.executed,
          totalReserved: ctx.budget.total,
          totalExecuted: ctx.budget.totalExecuted,
        },
        heartbeatAt: new Date(),
        events: JSON.parse(JSON.stringify(sortEvents(ctx.events))) as object,
      },
    });
  }

  /** DEL 40: varje steg körs isolerat och med egen tidsgräns. */
  private async runStep(
    step: DeepCheckStep,
    ctx: StepContext,
  ): Promise<StepResult> {
    const startedAt = new Date();
    const errors: string[] = [];
    const warnings: string[] = [];
    let findings = 0;
    let attempted = true;
    let note: string | null = null;
    const requestsBefore = ctx.budget.totalExecuted;

    try {
      const outcome = await this.withTimeout(
        this.executeStep(step, ctx, errors, warnings),
        STEP_TIMEOUT_MS,
        step,
      );
      findings = outcome.findings;
      attempted = outcome.attempted;
      note = outcome.note;
    } catch (err) {
      errors.push(
        `${step}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {
      step,
      outcome: classifyStepOutcome({
        attempted,
        errors,
        producedAnyResult: findings > 0,
      }),
      startedAt,
      completedAt: new Date(),
      externalRequests: ctx.budget.totalExecuted - requestsBefore,
      findings,
      errors,
      warnings,
      note,
    };
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    step: DeepCheckStep,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Steget ${step} överskred tidsgränsen.`)),
            ms,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * BRF-106: översätter en Bolagsverket-jämförelse till Deep Checks
   * förändringsmodell och registrerar klassificeringarna.
   *
   * Utan detta nådde fälten aldrig `summarizeChanges()` - en tom baseline som
   * just fått sex verifierade uppgifter kunde därför visa `totalChanges: 0`.
   *
   * En identitetskonflikt registrerar INGA klassificeringar: om svaret gäller
   * ett annat organisationsnummer får ingen uppgift i det litas på, och då
   * ska den absolut inte räknas som ett fynd.
   */
  private recordBolagsverketChanges(
    ctx: StepContext,
    comparison: {
      identityConflict: boolean;
      fields: readonly { field: string; status: ComparisonStatus }[];
    },
  ) {
    const mapped = summarizeFieldComparisons(comparison.fields);
    if (!comparison.identityConflict) {
      for (const outcome of mapped.outcomes) {
        if (outcome.classification) {
          ctx.classifications.push(outcome.classification);
        }
      }
    }
    return mapped;
  }

  /**
   * BRF-105: RESERVERAR kapacitet före ett externt anrop.
   *
   * Reservationen håller taken och måste därför ske i förväg. Den räknas
   * medvetet INTE som ett utfört anrop - se `recordExecuted()`.
   */
  private tryReserve(ctx: StepContext, category: RequestCategory): boolean {
    if (canSpend(ctx.budget, category) !== 'ALLOWED') return false;
    ctx.budget = spend(ctx.budget, category);
    return true;
  }

  /**
   * BRF-106: reserverar HELA det kvarvarande utrymmet för en DELEGERAD
   * operation, och returnerar gränsen så att den kan skickas ned till
   * tjänsten.
   *
   * En delegerad tjänst kan göra flera externa anrop internt. Reserverar vi
   * bara en enhet kan den skicka fem och kringgå taket - exakt det BRF-105
   * mätte (DOCUMENT: 1 reserverad, 2 utförda). Genom att hålla hela utrymmet
   * i förväg OCH skicka ned samma tal som gräns kan taket inte överskridas.
   * Outnyttjad reservation lämnas tillbaka av `settleDelegatedOperation()`.
   *
   * Returnerar 0 när budgeten är slut - då ska operationen inte köras alls.
   */
  private reserveDelegated(
    ctx: StepContext,
    category: RequestCategory,
  ): number {
    const available = remainingFor(ctx.budget, category);
    if (available <= 0) return 0;
    ctx.budget = reserve(ctx.budget, category, available);
    return available;
  }

  /**
   * BRF-106: stämmer av en delegerad operation efter att den kört.
   *
   * Registrerar de FAKTISKA anropen som utförda och lämnar tillbaka den
   * reservation som inte förbrukades.
   */
  private settleDelegatedOperation(
    ctx: StepContext,
    category: RequestCategory,
    reserved: number,
    actuallyUsed: number,
  ): void {
    if (actuallyUsed > 0) this.recordExecuted(ctx, category, actuallyUsed);
    ctx.budget = reconcileReservation(
      ctx.budget,
      category,
      reserved,
      actuallyUsed,
    );
  }

  /**
   * BRF-105: registrerar ett FAKTISKT utfört externt anrop, efter att det
   * gått iväg. Det är denna siffra användaren ser som "Externa anrop".
   */
  private recordExecuted(
    ctx: StepContext,
    category: RequestCategory,
    count = 1,
  ): void {
    ctx.budget = recordExecuted(ctx.budget, category, count);
  }

  private async executeStep(
    step: DeepCheckStep,
    ctx: StepContext,
    errors: string[],
    warnings: string[],
  ): Promise<{ findings: number; attempted: boolean; note: string | null }> {
    switch (step) {
      case 'IDENTITY':
        return this.stepIdentity(ctx, warnings);
      case 'BOLAGSVERKET':
        return this.stepBolagsverket(ctx, errors);
      case 'SCB':
        return this.stepScb(ctx, errors, warnings);
      case 'EXISTING_SOURCES':
        return this.stepExistingSources(ctx);
      case 'WEBSITE':
        return this.stepWebsite(ctx, errors);
      case 'MANAGER':
        return this.stepManager(ctx);
      case 'BROKER':
        return this.stepBroker(ctx, warnings);
      case 'ANNUAL_REPORTS':
        return this.stepAnnualReports(ctx, errors);
      case 'BOARD':
        return this.stepBoard(ctx, errors);
      case 'CONTACT':
        return this.stepContact(ctx);
      case 'TELECOM':
        return this.stepTelecom(ctx);
      case 'COMPARISON':
        return this.stepComparison(ctx);
      default:
        return { findings: 0, attempted: false, note: null };
    }
  }

  // --- Steg 1: identitet + CURRENT_STATE (DEL 4) ---------------------------

  private async stepIdentity(ctx: StepContext, warnings: string[]) {
    if (!ctx.brfId) {
      // DEL 5: giltigt org.nr utan registerrad. Identiteten är entydig -
      // externa uppslag får göras - men ingen Brf skapas någonsin automatiskt.
      ctx.sections.identity = {
        knownInPortal: false,
        organisationNumber: ctx.organisationNumber,
        message: 'BRF finns inte i portalen.',
      };
      warnings.push(
        'Föreningen finns inte i portalen - endast identitetskontroll mot officiella register görs.',
      );
      return { findings: 1, attempted: true, note: 'Okänd BRF' };
    }
    const state = await this.currentStateService.capture(ctx.brfId);
    if (!state) throw new Error('BRF hittades inte vid inläsning av nuläget.');
    ctx.currentState = state;
    this.emit(ctx, {
      type: 'FINDING',
      step: 'IDENTITY',
      status: 'SUCCESS',
      source: null,
      message: `BRF identifierad: ${state.name}`,
      metadata: {
        brfId: state.brfId,
        organisationNumber: state.organisationNumber,
        municipality: state.municipality,
      },
    });
    ctx.sections.identity = {
      knownInPortal: true,
      brfId: state.brfId,
      name: state.name,
      organisationNumber: state.organisationNumber,
      municipality: state.municipality,
      previousDeepCheckAt: state.previousDeepCheckAt,
      previousDeepCheckRunId: state.previousDeepCheckRunId,
    };
    return { findings: 1, attempted: true, note: null };
  }

  // --- Steg 2: Bolagsverket (DEL 8) ----------------------------------------

  private async stepBolagsverket(ctx: StepContext, errors: string[]) {
    if (!ctx.brfId) {
      ctx.sections.bolagsverket = {
        skipped: true,
        reason:
          'Föreningen finns inte i portalen - jämförelsen kräver en registrerad BRF.',
      };
      return { findings: 0, attempted: false, note: 'Okänd BRF' };
    }
    // BRF-105 DEL 5: avgör FÖRST om vi har något att jämföra mot.
    //
    // BRF-104A visade att `compare()` enbart läser en lagrad snapshot. Saknas
    // den returnerar den `fields: []`/`remoteFetchedAt: null`, vilket tidigare
    // redovisades som SUCCESS "0 fält skiljer sig" - alltså som om en kontroll
    // hade utförts. Nu hämtas snapshoten aktivt när den saknas eller är för
    // gammal, via den befintliga `refresh()`-vägen (import + compare). Ingen
    // egen Bolagsverket-klient byggs.
    const snapshot = await this.prisma.bolagsverketOrganisation.findUnique({
      where: { brfId: ctx.brfId },
      select: { fetchedAt: true },
    });
    const freshness = snapshot
      ? classifySnapshotFreshness(snapshot.fetchedAt)
      : null;
    const needsRefresh = freshness === null || freshness === 'OLD';

    if (!needsRefresh) {
      // Färsk nog enligt den etablerade policyn - återanvänd utan externt
      // anrop, och säg det uttryckligen i stället för att fejka en hämtning.
      this.emit(ctx, {
        type: 'SOURCE_REUSED',
        step: 'BOLAGSVERKET',
        status: 'INFO',
        source: 'BOLAGSVERKET',
        message: `Återanvänder lagrad Bolagsverket-uppgift (${freshness})`,
        metadata: {
          fetchedAt: snapshot?.fetchedAt?.toISOString() ?? null,
          freshness,
        },
      });
      try {
        const comparison = await this.bolagsverketCompare.compare(ctx.brfId);
        const mapped = this.recordBolagsverketChanges(ctx, comparison);
        ctx.sections.bolagsverket = {
          ...comparison,
          refreshed: false,
          fieldSummary: mapped.summary,
          fieldOutcomes: mapped.outcomes,
          appliedToBrf: false,
        };
        this.emit(ctx, {
          type: 'SOURCE_RESULT',
          step: 'BOLAGSVERKET',
          status: comparison.identityConflict ? 'ERROR' : 'SUCCESS',
          source: 'BOLAGSVERKET',
          message: `${describeBolagsverketFieldSummary(mapped.summary)} (lagrad uppgift)`,
          metadata: {
            ...mapped.summary,
            reused: true,
            identityConflict: comparison.identityConflict,
          },
        });
        if (comparison.identityConflict) {
          errors.push(
            'Bolagsverkets svar gäller ett annat organisationsnummer - ingen uppgift får litas på.',
          );
        }
        return {
          findings: comparison.fields.length,
          attempted: true,
          note: `${describeBolagsverketFieldSummary(mapped.summary)} (lagrad uppgift)`,
        };
      } catch (err) {
        errors.push(
          `Bolagsverket: ${err instanceof Error ? err.message : String(err)}`,
        );
        ctx.sections.bolagsverket = {
          error: err instanceof Error ? err.message : String(err),
        };
        return {
          findings: 0,
          attempted: true,
          note: 'Jämförelsen misslyckades',
        };
      }
    }

    if (!this.tryReserve(ctx, 'BOLAGSVERKET')) {
      // Budgeten tog slut INNAN vi hann hämta. Detta är uttryckligen inte
      // "0 skillnader" - vi vet fortfarande ingenting.
      this.emit(ctx, {
        type: 'SOURCE_UNAVAILABLE',
        step: 'BOLAGSVERKET',
        status: 'WARNING',
        source: 'BOLAGSVERKET',
        message: 'Request-taket nått innan Bolagsverket kunde hämtas',
        metadata: { reason: 'BUDGET_EXHAUSTED' },
      });
      ctx.sections.bolagsverket = {
        comparable: false,
        reason: 'BUDGET_EXHAUSTED',
        detail:
          'Ingen lagrad uppgift fanns och request-taket var nått - ingenting kunde jämföras.',
      };
      return {
        findings: 0,
        attempted: false,
        note: 'Request-taket nått',
      };
    }
    this.emit(ctx, {
      type: 'SOURCE_REQUEST',
      step: 'BOLAGSVERKET',
      status: 'RUNNING',
      source: 'BOLAGSVERKET',
      message: snapshot
        ? 'Hämtar aktuell uppgift från Bolagsverket (lagrad uppgift för gammal)'
        : 'Hämtar aktuell uppgift från Bolagsverket',
      metadata: {
        organisationNumber: ctx.organisationNumber,
        reason: snapshot ? 'STALE_SNAPSHOT' : 'NO_SNAPSHOT',
      },
    });
    try {
      // refresh() = import (externt anrop) + compare. Den enda vägen som
      // faktiskt hämtar - se BrfBolagsverketCompareService.
      const comparison = await this.bolagsverketCompare.refresh(ctx.brfId);
      this.recordExecuted(ctx, 'BOLAGSVERKET');
      ctx.sections.bolagsverket = { ...comparison, refreshed: true };

      // DEL 6: skilj NO_DIFFERENCES från NO_REMOTE_DATA_TO_COMPARE.
      if (comparison.remoteFetchedAt === null) {
        this.emit(ctx, {
          type: 'SOURCE_UNAVAILABLE',
          step: 'BOLAGSVERKET',
          status: 'WARNING',
          source: 'BOLAGSVERKET',
          message: 'Bolagsverket lämnade ingen uppgift att jämföra mot',
          metadata: { reason: 'NO_REMOTE_DATA_TO_COMPARE' },
        });
        ctx.sections.bolagsverket = {
          ...comparison,
          refreshed: true,
          comparable: false,
          reason: 'NO_REMOTE_DATA_TO_COMPARE',
        };
        errors.push(
          'Bolagsverket returnerade ingen uppgift för organisationsnumret - ingenting kunde jämföras.',
        );
        return {
          findings: 0,
          attempted: true,
          note: 'Ingen uppgift att jämföra mot',
        };
      }
      const mapped = this.recordBolagsverketChanges(ctx, comparison);
      ctx.sections.bolagsverket = {
        ...comparison,
        refreshed: true,
        fieldSummary: mapped.summary,
        fieldOutcomes: mapped.outcomes,
        // DISCOVERED != APPLIED: Deep Check skriver aldrig till Brf-raden.
        appliedToBrf: false,
      };
      this.emit(ctx, {
        type: 'SOURCE_RESULT',
        step: 'BOLAGSVERKET',
        status: comparison.identityConflict ? 'ERROR' : 'SUCCESS',
        source: 'BOLAGSVERKET',
        message: comparison.identityConflict
          ? 'Svaret gäller ett annat organisationsnummer'
          : describeBolagsverketFieldSummary(mapped.summary),
        metadata: {
          ...mapped.summary,
          identityConflict: comparison.identityConflict,
        },
      });
      if (comparison.identityConflict) {
        errors.push(
          'Bolagsverkets svar gäller ett annat organisationsnummer - ingen uppgift får litas på.',
        );
      }
      return {
        findings: comparison.fields.length,
        attempted: true,
        note: describeBolagsverketFieldSummary(mapped.summary),
      };
    } catch (err) {
      // DEL 40: en saknad Bolagsverket-konfiguration är ett steg-fel, inte ett
      // körnings-fel - övriga steg fortsätter.
      errors.push(
        `Bolagsverket: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.emit(ctx, {
        type: 'SOURCE_UNAVAILABLE',
        step: 'BOLAGSVERKET',
        status: 'ERROR',
        source: 'BOLAGSVERKET',
        message: 'Källan kunde inte kontrolleras',
        metadata: {},
      });
      ctx.sections.bolagsverket = {
        error: err instanceof Error ? err.message : String(err),
      };
      return { findings: 0, attempted: true, note: null };
    }
  }

  // --- Steg 3: SCB (DEL 9) -------------------------------------------------

  private async stepScb(
    ctx: StepContext,
    errors: string[],
    warnings: string[],
  ) {
    const orgNumber =
      ctx.organisationNumber ?? ctx.currentState?.organisationNumber ?? null;
    const municipality = ctx.currentState?.municipality ?? null;
    if (!orgNumber || !municipality) {
      ctx.sections.scb = {
        skipped: true,
        reason:
          'SCB-kontrollen kräver både organisationsnummer och känd kommun.',
      };
      return { findings: 0, attempted: false, note: null };
    }
    const municipalityRow = await this.prisma.municipality.findFirst({
      where: { name: municipality },
      select: { code: true },
    });
    if (!municipalityRow) {
      warnings.push(
        `Kommunen "${municipality}" saknas i det officiella kommunregistret - SCB-kontrollen hoppas över.`,
      );
      ctx.sections.scb = { skipped: true, reason: 'Okänd kommun.' };
      return { findings: 0, attempted: false, note: null };
    }
    // DEL 41 (idempotens): en redan lagrad, färsk SCB-kontroll återanvänds i
    // stället för att slå upp på nytt. Detta är inte en optimering utan ett
    // korrekthetskrav: `checkOrganisation()` skriver per anrop en
    // Source/SourceReference-rad som proveniens för uppslaget (BRF-023C2), så
    // ett ovillkorligt anrop hade gjort varje omkörning till en ny permanent
    // skrivning - vilket DEL 41 uttryckligen förbjuder och DEL 50 mäter.
    // Upptäckt konkret under sprinten: två identiska körningar gav +1 Source
    // vardera innan denna kontroll fanns.
    try {
      const stored = await this.scbDiscrepancy.getLatestCheck(
        orgNumber,
        municipalityRow.code,
      );
      if (
        stored &&
        Date.now() - stored.checkedAt.getTime() < SCB_CHECK_FRESHNESS_MS
      ) {
        this.emit(ctx, {
          type: 'SOURCE_REUSED',
          step: 'SCB',
          status: 'SUCCESS',
          source: 'SCB',
          message: 'Kontrollerad nyligen - återanvänder lagrat resultat',
          metadata: {
            reusedStoredCheck: true,
            checkedAt: stored.checkedAt.toISOString(),
            reasonCode: stored.reasonCode,
          },
        });
        ctx.sections.scb = {
          ...stored,
          reusedStoredCheck: true,
          note: 'Återanvänd, färsk SCB-kontroll - inget nytt externt anrop och ingen ny provenance-rad. SCB är en statistisk/geografisk referens och aldrig ensam definition av en juridiskt aktiv BRF.',
        };
        return { findings: 1, attempted: true, note: 'Återanvänd kontroll' };
      }
    } catch (err) {
      warnings.push(
        `Kunde inte läsa lagrad SCB-kontroll: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!this.tryReserve(ctx, 'SCB')) {
      return { findings: 0, attempted: false, note: 'Request-taket nått' };
    }
    this.emit(ctx, {
      type: 'SOURCE_REQUEST',
      step: 'SCB',
      status: 'RUNNING',
      source: 'SCB',
      message: 'Kontrollerar SCB',
      metadata: { municipality },
    });
    try {
      const result = await this.scbDiscrepancy.checkOrganisation({
        organisationNumber: orgNumber,
        municipalityCode: municipalityRow.code,
      });
      // BRF-105: SCB kontaktades faktiskt - registrera det som ett UTFÖRT
      // externt anrop (reservationen skedde redan i tryReserve ovan).
      this.recordExecuted(ctx, 'SCB');
      // DEL 9: SCB visas SEPARAT från Bolagsverket och får aldrig ensam
      // definiera om föreningen är juridiskt aktiv.
      // Avslutande händelse - MÅSTE finnas, annars fastnar UI:t i "hämtar"
      // för denna källa. Bolagsverket-steget har samma par sedan tidigare;
      // SCB:s live-gren saknade det.
      this.emit(ctx, {
        type: 'SOURCE_RESULT',
        step: 'SCB',
        status: 'SUCCESS',
        source: 'SCB',
        message: result.reason,
        metadata: { reasonCode: result.reasonCode, reusedStoredCheck: false },
      });
      ctx.sections.scb = {
        ...result,
        note: 'SCB är en statistisk/geografisk referens - aldrig ensam definition av en juridiskt aktiv BRF.',
      };
      return { findings: 1, attempted: true, note: null };
    } catch (err) {
      errors.push(`SCB: ${err instanceof Error ? err.message : String(err)}`);
      this.emit(ctx, {
        type: 'SOURCE_UNAVAILABLE',
        step: 'SCB',
        status: 'ERROR',
        source: 'SCB',
        message: 'Källan kunde inte kontrolleras',
        metadata: {},
      });
      ctx.sections.scb = {
        error: err instanceof Error ? err.message : String(err),
      };
      return { findings: 0, attempted: true, note: null };
    }
  }

  // --- Steg 4: befintliga källor (DEL 10) ----------------------------------

  private stepExistingSources(ctx: StepContext) {
    const state = ctx.currentState;
    if (!state) {
      ctx.sections.existingSources = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    ctx.sections.existingSources = {
      sources: state.sources,
      sourceReferenceCount: state.sourceReferenceCount,
      fieldEvidenceCount: state.fieldEvidenceCount,
      externalSourceCandidates: state.externalSourceCandidates,
      documentCandidates: state.documentCandidates.length,
      documents: state.documents.length,
      documentTextPages: state.documentTextPageCount,
      extractedFindings: state.extractedFindingCount,
      boardMembers: state.boardMembers.length,
      contacts: state.contacts.length,
      agreements: state.telecom.length,
    };
    // Redan kända källor räknas som bekräftelser, inte som fynd (DEL 32/34).
    for (const _source of state.sources) {
      ctx.classifications.push(
        classifySourceObservation({
          url: _source.url ?? '',
          previousRetrievedAt: _source.capturedAt,
          newRetrievedAt: null,
          reachable: true,
          contentChanged: false,
        }),
      );
    }
    return {
      findings: state.sources.length,
      attempted: true,
      note: `${state.sources.length} kända källor`,
    };
  }

  // --- Steg 5-7: webbplats, förvaltare, mäklare ----------------------------

  /**
   * DEL 9/10 (BRF-101): LIVE. Kontrollerar föreningens egen webbplats på
   * riktigt i stället för att bara inventera den.
   *
   * KNOWN SOURCE FIRST (DEL 5): en redan verifierad webbplats används som
   * crawl-mål före allt annat. Saknas både registrerad webbplats och verifierad
   * kandidat görs INGEN bred sökmotorfråga här - det är ett dyrare, separat
   * beslut - och steget rapporterar ärligt att ingen webbplats är känd.
   *
   * Discovery körs via den befintliga `runDiscoveryScoped()` med ENBART
   * `BrfWebsiteProvider`, vilket håller anropet till föreningens egen domän.
   * Den skapar `DocumentCandidate`/`ExternalSourceCandidate` som landar i
   * befintliga granskningsköer - aldrig ett `Document`, aldrig en import.
   */
  private async stepWebsite(ctx: StepContext, errors: string[]) {
    const state = ctx.currentState;
    if (!state || !ctx.brfId) {
      ctx.sections.website = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }

    const verifiedCandidate = state.externalSourceCandidates.find(
      (c) =>
        c.kind === 'BRF_WEBSITE' && ['APPROVED', 'CRAWLED'].includes(c.status),
    );
    const target = state.website ?? verifiedCandidate?.url ?? null;

    if (!target) {
      // BRF-105 DEL 8: ingen känd webbplats -> SÖK efter en.
      //
      // BRF-104A visade att steget tidigare bara konstaterade att webbplatsen
      // saknades och gjorde noll försök. Nu körs den BEFINTLIGA sökpipelinen
      // (samma `runWebsiteAndLocalCrawlStage()` som enrichment-jobbet
      // använder) - ingen egen sökimplementation, och identitetsreglerna i
      // den pipelinen gäller oförändrat: en kandidat accepteras aldrig på
      // enbart namnlikhet.
      const websiteAllowance = this.reserveDelegated(ctx, 'WEBSITE');
      if (websiteAllowance <= 0) {
        this.emit(ctx, {
          type: 'SOURCE_UNAVAILABLE',
          step: 'WEBSITE',
          status: 'WARNING',
          source: 'BRF_WEBSITE',
          message: 'Request-taket nått innan webbplatssökning kunde göras',
          metadata: { reason: 'BUDGET_EXHAUSTED' },
        });
        ctx.sections.website = {
          registeredWebsite: null,
          discoveryAttempted: false,
          reason: 'BUDGET_EXHAUSTED',
        };
        return { findings: 0, attempted: false, note: 'Request-taket nått' };
      }

      this.emit(ctx, {
        type: 'SOURCE_REQUEST',
        step: 'WEBSITE',
        status: 'RUNNING',
        source: 'BRF_WEBSITE',
        message: 'Söker efter officiell webbplats',
        metadata: { knownCandidates: state.externalSourceCandidates.length },
      });

      const candidatesBefore = await this.prisma.externalSourceCandidate.count({
        where: { brfId: ctx.brfId },
      });
      let stageResult: unknown = null;
      let stageError: string | null = null;
      let websiteRequestsUsed = 0;
      try {
        const results = await this.searchPipeline.runWebsiteAndLocalCrawlStage([
          ctx.brfId,
        ]);
        // Defensivt: pipelinen kan returnera en tom lista om den inte hade
        // något att göra. Det är inte ett fel och får inte kasta.
        const first = Array.isArray(results) ? results[0] : undefined;
        stageResult = first ?? null;
        websiteRequestsUsed =
          (first as { websiteRequestsUsed?: number } | undefined)
            ?.websiteRequestsUsed ?? 0;
      } catch (err) {
        stageError = err instanceof Error ? err.message : String(err);
      }
      // Faktisk förbrukning registreras, outnyttjad reservation lämnas
      // tillbaka - även när steget kastade.
      this.settleDelegatedOperation(
        ctx,
        'WEBSITE',
        websiteAllowance,
        websiteRequestsUsed,
      );
      const candidatesAfter = await this.prisma.externalSourceCandidate.count({
        where: { brfId: ctx.brfId },
      });
      const newWebsiteCandidates = candidatesAfter - candidatesBefore;

      // Efter sökningen: blev någon kandidat faktiskt verifierad?
      const verifiedNow = await this.prisma.externalSourceCandidate.findFirst({
        where: {
          brfId: ctx.brfId,
          kind: 'BRF_WEBSITE',
          status: { in: ['APPROVED', 'CRAWLED'] },
        },
        select: { url: true, identityConfidence: true },
      });

      if (stageError) {
        this.emit(ctx, {
          type: 'SOURCE_UNAVAILABLE',
          step: 'WEBSITE',
          status: 'ERROR',
          source: 'BRF_WEBSITE',
          message: 'Webbplatssökningen kunde inte slutföras',
          metadata: { error: stageError },
        });
      } else {
        this.emit(ctx, {
          type: 'SOURCE_RESULT',
          step: 'WEBSITE',
          status: verifiedNow ? 'SUCCESS' : 'INFO',
          source: 'BRF_WEBSITE',
          message: verifiedNow
            ? `Verifierad webbplats hittad: ${verifiedNow.url}`
            : `Sökning genomförd - ${newWebsiteCandidates} kandidat(er), ingen verifierad`,
          metadata: {
            newCandidates: newWebsiteCandidates,
            verified: !!verifiedNow,
          },
        });
      }

      ctx.sections.website = {
        registeredWebsite: null,
        discoveryAttempted: true,
        discoveryError: stageError,
        newCandidates: newWebsiteCandidates,
        verifiedWebsite: verifiedNow?.url ?? null,
        requestAllowance: websiteAllowance,
        requestsExecuted: websiteRequestsUsed,
        stageResult,
        identityPolicy:
          'Kandidater verifieras av den befintliga sökpipelinens identitetsregler - namnlikhet ensam accepteras aldrig.',
      };
      if (stageError) errors.push(`Webbplatssökning: ${stageError}`);
      return {
        findings: newWebsiteCandidates,
        attempted: true,
        note: verifiedNow
          ? 'Webbplats hittad'
          : `Sökning genomförd - ${newWebsiteCandidates} kandidat(er), ingen verifierad`,
      };
    }

    if (!this.tryReserve(ctx, 'WEBSITE')) {
      return { findings: 0, attempted: false, note: 'Request-taket nått' };
    }

    this.emit(ctx, {
      type: 'SOURCE_REQUEST',
      step: 'WEBSITE',
      status: 'RUNNING',
      source: 'BRF_WEBSITE',
      message: 'Kontrollerar föreningens webbplats',
      metadata: { url: target },
    });

    const before = await this.prisma.documentCandidate.count({
      where: { brfId: ctx.brfId },
    });
    const run = await this.documentDiscovery.runDiscoveryScoped(
      ctx.brfId,
      [this.brfWebsiteProvider],
      state.website ? undefined : target,
    );
    const after = await this.prisma.documentCandidate.count({
      where: { brfId: ctx.brfId },
    });
    const newCandidates = after - before;

    this.emit(ctx, {
      type: 'SOURCE_RESULT',
      step: 'WEBSITE',
      status: newCandidates > 0 ? 'SUCCESS' : 'INFO',
      source: 'BRF_WEBSITE',
      message:
        newCandidates > 0
          ? `${newCandidates} nya dokumentkandidater hittades`
          : 'Webbplatsen kontrollerad - inga nya dokument',
      metadata: { url: target, newCandidates },
    });

    ctx.sections.website = {
      registeredWebsite: state.website,
      checkedUrl: target,
      liveCheckPerformed: true,
      newDocumentCandidates: newCandidates,
      discoveryRun: run,
    };
    return {
      findings: newCandidates,
      attempted: true,
      note: `${newCandidates} nya kandidater`,
    };
  }

  private stepManager(ctx: StepContext) {
    const state = ctx.currentState;
    if (!state) {
      ctx.sections.manager = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    const managerCandidates = state.externalSourceCandidates.filter(
      (c) => c.kind === 'MANAGER_PAGE',
    );
    // BRF-026B är PAUSAD (0 träffar av 9 försök) - Deep Check redovisar därför
    // känt förvaltarmaterial men startar ingen ny HSB/Riksbyggen-sökning.
    // BRF-105 DEL 10: en pausad connector KÖRS ALDRIG - då får steget heller
    // inte redovisas som en genomförd kontroll. `attempted: false` ger
    // utfallet SKIPPED via classifyStepOutcome(), vilket är den etablerade
    // statusen för "kördes aldrig". SOURCE_NOT_USED är ett SLUTTILLSTÅND och
    // hindrar källan från att stå kvar som "Väntar" efter completion.
    this.emit(ctx, {
      type: 'SOURCE_NOT_USED',
      step: 'MANAGER',
      status: 'INFO',
      source: 'MANAGER',
      message: 'Förvaltarkontroll pausad',
      metadata: {
        reason: 'PAUSED',
        since: 'BRF-026B',
        knownCandidates: managerCandidates.length,
      },
    });
    ctx.sections.manager = {
      knownCandidates: managerCandidates,
      newSearchPerformed: false,
      status: 'PAUSED',
      reason:
        'HSB/Riksbyggen-sökning är pausad sedan BRF-026B (0 träffar av 9 försök). Endast redan känt förvaltarmaterial visas - ingen kontroll utfördes.',
    };
    return {
      findings: managerCandidates.length,
      attempted: false,
      note: 'Förvaltarkontroll pausad',
    };
  }

  /**
   * BRF-102 DEL 39/41/42/43 — mäklarsteget gör nu VERKLIGT arbete.
   *
   * Kommun först: föreningens kommun identifieras, kommunens Bjurfors-index
   * hämtas eller återanvänds, och först därefter matchas indexet mot just
   * denna förening. En per-förening-sökning görs aldrig - den var mätbart
   * 5,4 gånger dyrare (BRF-099B) och kan inte återanvändas av nästa Deep Check.
   *
   * Hemnet är fortsatt avstängt (BRF-026B): användarvillkoren förbjuder
   * automatiserad skrapning.
   */
  private async stepBroker(ctx: StepContext, warnings: string[]) {
    const state = ctx.currentState;
    if (!state) {
      ctx.sections.broker = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    const knownBrokerCandidates = state.externalSourceCandidates.filter(
      (c) => c.kind === 'BROKER_SITE',
    );
    const knownBrokerUrls = knownBrokerCandidates.map((c) => c.url);

    if (!state.municipality) {
      ctx.sections.broker = {
        knownCandidates: knownBrokerCandidates,
        liveDiscovery: false,
        reason:
          'Föreningen saknar kommun i registret - kommunbaserad mäklardiscovery kan inte köras utan den.',
      };
      this.emit(ctx, {
        type: 'SOURCE_UNAVAILABLE',
        step: 'BROKER',
        status: 'WARNING',
        source: 'BJURFORS',
        message: 'Kommun saknas - mäklardiscovery kan inte köras',
        metadata: { knownCandidates: knownBrokerCandidates.length },
      });
      warnings.push(
        'Mäklardiscovery hoppades över: föreningen saknar kommunuppgift.',
      );
      return { findings: 0, attempted: false, note: 'Kommun saknas' };
    }

    const municipality = await this.prisma.municipality.findFirst({
      where: { name: state.municipality },
      select: { code: true, name: true },
    });
    if (!municipality) {
      ctx.sections.broker = {
        knownCandidates: knownBrokerCandidates,
        liveDiscovery: false,
        reason: `Kommunen "${state.municipality}" finns inte i kommunregistret.`,
      };
      this.emit(ctx, {
        type: 'SOURCE_UNAVAILABLE',
        step: 'BROKER',
        status: 'WARNING',
        source: 'BJURFORS',
        message: `Okänd kommun: ${state.municipality}`,
        metadata: {},
      });
      return { findings: 0, attempted: false, note: 'Okänd kommun' };
    }

    // BRF-115: varje aktiverad mäklarconnector körs i prioritetsordning
    // (Inställningar/registret). Bjurfors är primär och bär sektionens
    // huvudfält (oförändrat kontrakt mot UI); övriga läggs i
    // `additionalBrokers`. Ett fel hos EN mäklare stoppar aldrig de andra.
    const connectors: {
      key: string;
      name: string;
      discover: (
        o: Parameters<BjurforsMunicipalityDiscoveryService['discover']>[0],
      ) => Promise<MunicipalityDiscoveryResult>;
    }[] = [];
    try {
      const sources = await this.brokerSettings.list();
      for (const source of sources) {
        if (!source.enabled || !source.municipalityDiscoveryEnabled) continue;
        if (source.id === 'BJURFORS') {
          connectors.push({
            key: 'BJURFORS',
            name: source.name,
            discover: (o) => this.bjurforsDiscovery.discover(o),
          });
        } else if (source.id === 'LUNDIN') {
          connectors.push({
            key: 'LUNDIN',
            name: source.name,
            discover: (o) => this.lundinDiscovery.discover(o),
          });
        }
      }
    } catch (error) {
      warnings.push(
        `Mäklarinställningar kunde inte läsas: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (connectors.length === 0) {
      ctx.sections.broker = {
        knownCandidates: knownBrokerCandidates,
        liveDiscovery: false,
        reason: 'Ingen mäklarkälla är aktiverad i Inställningar.',
        additionalBrokers: [],
      };
      this.emit(ctx, {
        type: 'SOURCE_UNAVAILABLE',
        step: 'BROKER',
        status: 'WARNING',
        source: 'BROKER',
        message: 'Ingen mäklarkälla är aktiverad',
        metadata: {},
      });
      return { findings: 0, attempted: false, note: 'Inga mäklare aktiverade' };
    }

    const brokerResults: {
      key: string;
      name: string;
      result: MunicipalityDiscoveryResult | null;
      error: string | null;
    }[] = [];
    for (const connector of connectors) {
      try {
        const r = await connector.discover({
          municipalityCode: municipality.code,
          municipalityName: municipality.name,
          targetBrfId: ctx.brfId ?? undefined,
          budget: ctx.budget,
          onEvent: (event) => {
            const mapped = mapBrokerEvent(event);
            this.emit(ctx, {
              type: mapped.type,
              step: 'BROKER',
              status: mapped.status,
              source: connector.key,
              message: event.message,
              metadata: {
                broker: connector.key,
                brokerName: connector.name,
                ...event.metadata,
              },
            });
          },
        });
        if (r.budget) {
          const executed = ctx.budget.executed;
          const totalExecuted = ctx.budget.totalExecuted;
          ctx.budget = { ...r.budget, executed, totalExecuted };
        }
        const executedNow =
          (r.requests?.listingFetch ?? 0) +
          (r.requests?.documentValidation ?? 0) +
          (r.requests?.municipalityDiscovery ?? 0);
        if (executedNow > 0) this.recordExecuted(ctx, 'BROKER', executedNow);
        if (r.inventoryReused) {
          this.emit(ctx, {
            type: 'SOURCE_REUSED',
            step: 'BROKER',
            status: 'INFO',
            source: connector.key,
            message: `Återanvänder kommunindex (${r.inventoryListingCount} annonser)`,
            metadata: {
              broker: connector.key,
              retrievedAt: r.inventoryRetrievedAt.toISOString(),
              listings: r.inventoryListingCount,
            },
          });
        }
        brokerResults.push({
          key: connector.key,
          name: connector.name,
          result: r,
          error: null,
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : `Okänt fel mot ${connector.name}.`;
        this.emit(ctx, {
          type: 'SOURCE_UNAVAILABLE',
          step: 'BROKER',
          status: 'ERROR',
          source: connector.key,
          message: `${connector.name} kunde inte nås: ${message}`,
          metadata: { broker: connector.key },
        });
        warnings.push(
          `Mäklardiscovery (${connector.name}) misslyckades: ${message}`,
        );
        brokerResults.push({
          key: connector.key,
          name: connector.name,
          result: null,
          error: message,
        });
      }
    }

    const primary = brokerResults.find((b) => b.result) ?? brokerResults[0];
    if (!primary.result) {
      ctx.sections.broker = {
        knownCandidates: knownBrokerCandidates,
        liveDiscovery: false,
        reason: primary.error ?? 'Mäklarkällorna svarade inte.',
        additionalBrokers: brokerResults.slice(1).map((b) => ({
          broker: b.key,
          brokerName: b.name,
          error: b.error,
          liveDiscovery: false,
        })),
      };
      return { findings: 0, attempted: true, note: 'Källan svarade inte' };
    }
    const result = primary.result;
    const primaryScoped = scopeBrokerResultToTarget(
      result.analyzed,
      ctx.brfId,
      knownBrokerUrls,
    );
    const additionalBrokers = brokerResults
      .filter((b) => b.key !== primary.key)
      .map((b) =>
        b.result
          ? {
              broker: b.key,
              brokerName: b.name,
              liveDiscovery: true,
              error: null,
              municipality: b.result.municipalityName,
              inventoryReused: b.result.inventoryReused,
              inventoryListingCount: b.result.inventoryListingCount,
              relevantListingCount: b.result.relevantListingCount,
              requests: b.result.requests,
              analyzed: b.result.analyzed,
              summary: summarizeBrokerStep(b.result.analyzed, knownBrokerUrls),
              candidatesWritten: b.result.candidatesWritten,
              warnings: b.result.warnings,
              reason: b.result.reason,
              // BRF-115A: endast mål-BRF:ens matchade annonser och deras dokument.
              ...scopeBrokerResultToTarget(
                b.result.analyzed,
                ctx.brfId,
                knownBrokerUrls,
              ),
            }
          : {
              broker: b.key,
              brokerName: b.name,
              liveDiscovery: false,
              error: b.error,
            },
      );
    for (const b of brokerResults) {
      if (b.result)
        for (const w of b.result.warnings)
          if (b.key !== primary.key) warnings.push(`${b.name}: ${w}`);
    }

    const summary = summarizeBrokerStep(result.analyzed, knownBrokerUrls);
    const newListings = (
      ctx.brfId ? primaryScoped.targetMatches : result.analyzed
    )
      .filter(
        (listing) =>
          classifyListingAgainstKnown(listing.url, knownBrokerUrls) ===
          'NEW_BROKER_LISTING',
      )
      .map((listing) => ({
        url: listing.url,
        broker: result.broker,
        address: listing.streetAddress,
        status: listing.status,
        identityConfidence: listing.primaryMatch?.level ?? 'NO_MATCH',
        retrievedAt: listing.retrievedAt.toISOString(),
      }));

    ctx.sections.broker = {
      knownCandidates: knownBrokerCandidates,
      liveDiscovery: true,
      broker: result.broker,
      municipality: result.municipalityName,
      inventoryReused: result.inventoryReused,
      inventoryRetrievedAt: result.inventoryRetrievedAt.toISOString(),
      inventoryListingCount: result.inventoryListingCount,
      relevantListingCount: result.relevantListingCount,
      checkedUrls: result.checkedUrls,
      requests: result.requests,
      analyzed: result.analyzed,
      newListings,
      summary,
      candidatesWritten: result.candidatesWritten,
      // DEL 46: en PARTIAL körning får aldrig ligga till grund för att en
      // tidigare känd annons skulle vara borta - därför redovisas det uttryckligen.
      noLongerObservedAllowed: mayReportNoLongerObserved({
        sameSource: true,
        sameMunicipalityScope: true,
        discoveryStatus: result.status,
        fullPopulationObserved:
          result.relevantListingCount === result.analyzed.length,
      }),
      warnings: result.warnings,
      hemnetEnabled: false,
      // BRF-115 §8: konkreta dokumentreferenser (typ, år, mäklare, BRF) - inte bara ett antal.
      // BRF-115A: `documents`/`targetMatches`/`targetSummary` är target-scopade;
      // `analyzed`/`summary`/`inventorySummary` är kommuninventeringens diagnostik.
      ...primaryScoped,
      additionalBrokers,
    };

    for (const warning of result.warnings) warnings.push(warning);

    // BRF-115A: stegets fynd räknas target-scopat - matchade annonser, deras
    // dokument och säkra telekomfält. Inventeringen räknas aldrig som fynd.
    const additionalFindings = additionalBrokers.reduce(
      (sum, b) =>
        sum +
        ('targetSummary' in b && b.targetSummary
          ? b.targetSummary.matchedListings +
            b.targetSummary.documents +
            b.targetSummary.safeTelecomFields
          : 0),
      0,
    );
    return {
      findings:
        primaryScoped.targetSummary.matchedListings +
        primaryScoped.targetSummary.documents +
        primaryScoped.targetSummary.safeTelecomFields +
        additionalFindings,
      attempted: true,
      note: result.inventoryReused ? 'Kommunindex återanvänt' : null,
    };
  }

  // --- Steg 8: årsredovisningar (DEL 17/18/19/20) --------------------------

  /**
   * BRF-109 - kör EN riktad dokumentkälla och för in utfallet i planen.
   *
   * Använder den befintliga, redan säkerhetsgranskade discovery-vägen
   * (`runDiscoveryScoped`) - ingen ny crawler. Endast kandidater som
   * tillkom under just detta anrop räknas, och årtalet i kandidaten styr
   * vilket år som fylls: en källa som söktes för 2025 men levererade 2024
   * löser 2024, aldrig 2025.
   */
  private async runScopedDocumentSource(
    ctx: StepContext,
    plan: AnnualReportSourcePlan,
    source: AnnualReportSourceId,
    providers: DiscoveryProvider[],
    websiteUrlOverride: string | undefined,
    errors: string[],
  ): Promise<void> {
    if (!ctx.brfId) return;
    const pendingBefore = plan.pendingYears();
    // BRF-112: providern får veta vilka år som saknas (early-stop) och
    // rapporterar sidtelemetri. Alla HTTP-anrop under operationen räknas
    // exakt (AsyncLocalStorage) - BRF-109 bokförde crawlen som "1".
    // Räkneverket ägs här så att räkningen överlever ett kastat fel.
    const websiteTelemetry = emptyWebsiteCrawlTelemetry();
    const accounting = newRequestAccounting();
    const discoverOptions = {
      activeFiscalYears: pendingBefore,
      websiteTelemetry,
    };
    try {
      const existing = await this.prisma.documentCandidate.findMany({
        where: { brfId: ctx.brfId },
        select: { id: true },
      });
      const existingIds = new Set(existing.map((c) => c.id));

      // BRF-053/060/072-regeln: en orkestrering som anropar en I/O-beroende
      // tjänst MÅSTE ha en EGEN tidsgräns per anrop. Källans egen timeout
      // räcker inte - pilotkörningen fastnade konkret här, i en
      // webbplatscrawl som aldrig återvände, och blockerade hela kontrollen.
      const brfId = ctx.brfId;
      await this.withTimeout(
        runInRequestAccounting(accounting, () =>
          this.documentDiscovery.runDiscoveryScoped(
            brfId,
            providers,
            websiteUrlOverride,
            discoverOptions,
          ),
        ),
        SOURCE_CHAIN_TIMEOUT_MS,
        'ANNUAL_REPORTS',
      );
      if (source === 'WEBSITE') {
        this.emit(ctx, {
          type: 'SOURCE_REQUEST',
          step: 'ANNUAL_REPORTS',
          status: 'INFO',
          source: 'BRF_WEBSITE',
          message: `Webbplatsen genomsökt: ${websiteTelemetry.pagesFetched} sidor, ${websiteTelemetry.archivePages.length} arkivsida(or), ${accounting.attempted} anrop${websiteTelemetry.earlyStop.triggered ? ' (early-stop)' : ''}`,
          metadata: {
            requests: accounting.attempted,
            redirects: accounting.redirects,
            pagesFetched: websiteTelemetry.pagesFetched,
            archivePages: websiteTelemetry.archivePages,
            multiYearArchivePages: websiteTelemetry.multiYearArchivePages,
            earlyStop: websiteTelemetry.earlyStop,
            visited: websiteTelemetry.visited.map((v) => ({
              url: v.url,
              priority: v.priority,
              kind: v.kind,
              annualReportYears: v.annualReportYears,
            })),
          },
        });
      }
      if (accounting.attempted > 0) {
        this.recordExecuted(
          ctx,
          source === 'WEBSITE' ? 'WEBSITE' : 'DOCUMENT',
          accounting.attempted,
        );
      }

      const after = await this.prisma.documentCandidate.findMany({
        where: { brfId: ctx.brfId },
        select: {
          id: true,
          suggestedFiscalYear: true,
          suggestedDocumentType: true,
          identityConfidence: true,
        },
      });
      const fresh = after.filter((c) => !existingIds.has(c.id));

      if (fresh.length === 0) {
        // En scoped källa gör EN operation som täcker samtliga olösta år.
        // Kostnaden bokförs därför en gång - på det första året - och
        // övriga år får samma status med noll anrop. Att bokföra 1 per år
        // skulle multiplicera ett enda anrop till flera (krav 25).
        pendingBefore.forEach((fiscalYear, index) => {
          plan.recordAttempt({
            source,
            fiscalYear,
            status: 'NOT_FOUND',
            requests: index === 0 ? accounting.attempted : 0,
          });
        });
        return;
      }

      let matchedAny = false;
      for (const candidate of fresh) {
        if (candidate.suggestedDocumentType !== 'ANNUAL_REPORT') continue;
        if (candidate.suggestedFiscalYear === null) continue;
        // Samma identitetströskel som den befintliga pipelinen använder för
        // ett verifierat dokument - en svagare träff blir en kandidat, inte
        // ett löst år.
        const verified =
          candidate.identityConfidence === 'VERY_HIGH' ||
          candidate.identityConfidence === 'HIGH';
        plan.acceptDocument({
          fiscalYear: candidate.suggestedFiscalYear,
          source,
          verified,
        });
        matchedAny = true;
      }

      if (!matchedAny) {
        pendingBefore.forEach((fiscalYear, index) => {
          plan.recordAttempt({
            source,
            fiscalYear,
            status: 'NOT_FOUND',
            requests: index === 0 ? accounting.attempted : 0,
          });
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Dokumentkälla ${source}: ${message}`);
      pendingBefore.forEach((fiscalYear, index) => {
        plan.recordAttempt({
          source,
          fiscalYear,
          status: 'ERROR',
          requests: index === 0 ? accounting.attempted : 0,
          note: message,
        });
      });
    }
  }

  /**
   * Läser dokumentbärande mäklarfynd som redan samlats in i denna körning.
   *
   * Annonssidan är discovery-proveniens; det länkade dokumentet är
   * dokumentkällan. De två blandas aldrig ihop, och ett robots-blockerat
   * dokument räknas aldrig som verifierat.
   */
  private collectBrokerDocumentYears(
    ctx: StepContext,
  ): { fiscalYear: number; verified: boolean; blocked: boolean }[] {
    type BrokerDoc = {
      fiscalYear?: number | null;
      blocked?: boolean;
      brfId?: string | null;
    };
    const broker = ctx.sections.broker as
      | {
          documents?: BrokerDoc[];
          additionalBrokers?: { documents?: BrokerDoc[] }[];
        }
      | undefined;
    const docs = [
      ...(Array.isArray(broker?.documents) ? broker.documents : []),
      ...(Array.isArray(broker?.additionalBrokers)
        ? broker.additionalBrokers.flatMap((b) =>
            Array.isArray(b.documents) ? b.documents : [],
          )
        : []),
    ];
    // BRF-115: bara dokument som är knutna till MÅLFÖRENINGEN - en annons för
    // en annan förening i samma kommun är inte ett fynd för denna BRF.
    return docs
      .filter(
        (
          d,
        ): d is {
          fiscalYear: number;
          blocked?: boolean;
          brfId?: string | null;
        } => typeof d?.fiscalYear === 'number' && d.brfId === ctx.brfId,
      )
      .map((d) => ({
        fiscalYear: d.fiscalYear,
        verified: d.blocked !== true,
        blocked: d.blocked === true,
      }));
  }

  private async stepAnnualReports(ctx: StepContext, errors: string[]) {
    const state = ctx.currentState;
    if (!state || !ctx.brfId) {
      ctx.sections.annualReports = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    // BRF-109: det aktiva fönstret är TRE år och ankras i den KONFIGURERADE
    // `primaryYear`, inte i väggklockan. `new Date().getFullYear()` sa
    // ingenting om vilket räkenskapsår som faktiskt är avslutat och inlämnat,
    // och gick dessutom förbi administratörens egen inställning.
    const settingsRow = await this.prisma.documentDiscoverySettings.findFirst({
      select: { primaryYear: true },
    });
    const reportYear = resolveCurrentReportYear({
      configuredPrimaryYear: settingsRow?.primaryYear ?? null,
      calendarYear: new Date().getFullYear(),
    });
    const configuredPriorityYears = getActiveReportYears(
      reportYear.currentReportYear,
    );
    const missingYears = prioritizeMissingFiscalYears({
      knownFiscalYears: state.knownAnnualReportFiscalYears,
      configuredPriorityYears,
    });

    // Steg 0 i källkedjan: redan lagrade årsredovisningar. Ett år som fylls
    // här kostar noll externa anrop och hoppas över av samtliga senare
    // källor.
    const sourcePlan = new AnnualReportSourcePlan(
      configuredPriorityYears,
      state.knownAnnualReportFiscalYears,
    );
    const sourceChainNotes: string[] = [];

    let latestRun: unknown = null;
    try {
      latestRun = await this.documentDiscovery.getLatestRunForBrf(ctx.brfId);
    } catch (err) {
      errors.push(
        `Dokumentdiscovery: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // BRF-105 DEL 12: saknade prioriterade år -> SÖK efter dem.
    //
    // BRF-104A visade att steget bara konstaterade vilka år som saknades och
    // gjorde noll dokumentanrop. Nu körs den BEFINTLIGA externa
    // dokumentsökningen (`runExternalDocumentSearchStage()` - samma kodväg som
    // enrichment-jobbets steg 4). Ingen ny connector byggs, och BRF-097:s
    // importpolicy gäller oförändrat: äldre räkenskapsår importeras aldrig,
    // och okänt år klassas ALDRIG som för gammalt.
    //
    // DEL 14/15: äldre år hoppas ALDRIG över med hänvisning till att mindre
    // BRF:er saknade generell inlämningsskyldighet före räkenskapsår 2025.
    // Att en uppgift inte behövde lämnas in betyder varken att den saknas
    // eller att den inte kan hittas hos någon annan källa.
    const documentSearch: {
      attempted: boolean;
      reason: string | null;
      /** Reserverat utrymme - också gränsen pipelinen fick. */
      requestAllowance: number;
      requestsExecuted: number;
      /** BRF-108: år som FAKTISKT fick ett sökförsök. */
      attemptedYears: number[];
      /** BRF-108: saknade år som budgeten aldrig räckte till. */
      notAttemptedYears: number[];
      yearTelemetry: unknown[];
      resultsFilteredPreFetch: number;
      newCandidates: number;
      error: string | null;
      stageResult: unknown;
    } = {
      attempted: false,
      reason: null,
      requestAllowance: 0,
      requestsExecuted: 0,
      attemptedYears: [],
      notAttemptedYears: [],
      yearTelemetry: [],
      resultsFilteredPreFetch: 0,
      newCandidates: 0,
      error: null,
      stageResult: null,
    };

    // ---------------------------------------------------------------
    // BRF-109 - den centrala källkedjan.
    //
    // Ordningen ligger i `annual-report-source-strategy.ts` och är den enda
    // sanningen. Varje källa rapporterar sitt utfall per år; ett år som
    // blivit löst hoppas över av alla senare källor, och en källa som inte
    // är byggd kostar noll anrop i stället för att tyst utebli.
    // ---------------------------------------------------------------

    // --- BOLAGSVERKET ---
    // BRF-110: ETT `POST /dokumentlista` per förening kan täcka samtliga
    // aktiva år (multi-year, sprintkrav 14). Bakom feature flag - avstängd
    // ger NOT_CONFIGURED och noll anrop. NOT_FOUND betyder ENBART "ingen
    // digital årsredovisning i listan", aldrig att den inte finns.
    if (sourcePlan.hasPendingWork()) {
      const orgnr = state.organisationNumber ?? null;
      if (!orgnr) {
        sourcePlan.recordSourceUnavailable(
          'BOLAGSVERKET',
          'NOT_APPLICABLE',
          'Föreningen saknar organisationsnummer.',
        );
      } else {
        const list = await this.withTimeout(
          this.bolagsverketDocuments.listAnnualReports(orgnr),
          SOURCE_CHAIN_TIMEOUT_MS,
          'ANNUAL_REPORTS',
        ).catch((err: unknown) => ({
          status: 'ERROR' as const,
          organisationNumber: orgnr,
          documents: [],
          skippedEntries: 0,
          actualRequests: 1,
          httpStatus: null,
          durationMs: 0,
          note: err instanceof Error ? err.message : String(err),
          notFoundSemantics: 'NOT_FOUND_AT_SOURCE' as const,
        }));
        sourceChainNotes.push(`Bolagsverket: ${list.status} (${list.note})`);
        if (list.actualRequests > 0) {
          this.recordExecuted(ctx, 'DOCUMENT', list.actualRequests);
        }

        if (list.status === 'FOUND') {
          // Årtalet i DOKUMENTET styr - aldrig året som söktes.
          for (const doc of list.documents) {
            sourcePlan.acceptDocument({
              fiscalYear: doc.fiscalYear,
              source: 'BOLAGSVERKET',
              verified: true,
            });
          }
          // Kostnaden bokförs EN gång (BRF-109-regeln), på det nyaste
          // aktiva året som listan täckte; övriga aktiva år utan träff
          // får NOT_FOUND med noll anrop.
          let costBooked = false;
          for (const fiscalYear of sourcePlan.pendingYears()) {
            sourcePlan.recordAttempt({
              source: 'BOLAGSVERKET',
              fiscalYear,
              status: 'NOT_FOUND',
              requests: costBooked ? 0 : list.actualRequests,
              note: 'Inte i Bolagsverkets dokumentlista (NOT_FOUND_AT_SOURCE).',
            });
            costBooked = true;
          }
          if (!costBooked) {
            // Alla aktiva år fylldes - lägg kostnaden på det första.
            const first = sourcePlan.allYears()[0];
            const att = first?.attempts.find(
              (a) => a.source === 'BOLAGSVERKET',
            );
            if (att) att.requests = list.actualRequests;
          }
        } else {
          const mapped =
            list.status === 'NOT_CONFIGURED'
              ? 'NOT_CONFIGURED'
              : list.status === 'UNAUTHORIZED'
                ? 'ERROR'
                : list.status === 'NOT_FOUND'
                  ? 'NOT_FOUND'
                  : 'ERROR';
          const pending = sourcePlan.pendingYears();
          pending.forEach((fiscalYear, index) => {
            sourcePlan.recordAttempt({
              source: 'BOLAGSVERKET',
              fiscalYear,
              status: mapped,
              requests: index === 0 ? list.actualRequests : 0,
              note:
                list.status === 'UNAUTHORIZED'
                  ? `UNAUTHORIZED: ${list.note}`
                  : list.note,
            });
          });
          this.emit(ctx, {
            type:
              list.status === 'NOT_FOUND'
                ? 'SOURCE_REQUEST'
                : 'SOURCE_UNAVAILABLE',
            step: 'ANNUAL_REPORTS',
            status: list.status === 'NOT_FOUND' ? 'INFO' : 'WARNING',
            source: 'BOLAGSVERKET',
            message:
              list.status === 'NOT_CONFIGURED'
                ? 'Bolagsverkets dokumenthämtning är inte aktiverad'
                : list.status === 'UNAUTHORIZED'
                  ? 'Bolagsverket nekade åtkomst till dokumentlistan'
                  : list.status === 'NOT_FOUND'
                    ? 'Ingen digital årsredovisning i Bolagsverkets lista'
                    : 'Bolagsverkets dokumentlista kunde inte hämtas',
            metadata: { status: list.status, httpStatus: list.httpStatus },
          });
        }
      }
    }
    sourcePlan.recordSkippedSatisfied('BOLAGSVERKET');

    // --- KÄND WEBBPLATS ---
    // Skild från webbplats-DISCOVERY (som letar efter adressen). Här är
    // adressen redan känd och genomsöks efter dokument.
    const knownWebsite = state.website ?? null;
    if (sourcePlan.hasPendingWork()) {
      if (!knownWebsite) {
        sourcePlan.recordSourceUnavailable(
          'WEBSITE',
          'NOT_APPLICABLE',
          'Föreningen har ingen känd webbplats.',
        );
      } else {
        await this.runScopedDocumentSource(
          ctx,
          sourcePlan,
          'WEBSITE',
          [this.brfWebsiteProvider],
          knownWebsite,
          errors,
        );
      }
    }
    sourcePlan.recordSkippedSatisfied('WEBSITE');

    // --- MÄKLARE ---
    // Mäklarsteget har redan körts i denna kontroll. Här konsumeras dess
    // resultat; inga nya anrop görs för dokumentens skull.
    if (sourcePlan.hasPendingWork()) {
      const brokerDocs = this.collectBrokerDocumentYears(ctx);
      if (brokerDocs.length === 0) {
        sourcePlan.recordSourceUnavailable(
          'BROKER',
          'NOT_FOUND',
          'Inga dokumentbärande annonser hittades för föreningen.',
        );
      } else {
        for (const doc of brokerDocs) {
          sourcePlan.acceptDocument({
            fiscalYear: doc.fiscalYear,
            source: 'BROKER',
            verified: doc.verified,
            blocked: doc.blocked,
          });
        }
      }
    }
    sourcePlan.recordSkippedSatisfied('BROKER');

    // --- FÖRVALTARE / HOSTAD SIDA ---
    // HsbProvider och RiksbyggenProvider är medvetna stubbar. De ska synas
    // som NOT_IMPLEMENTED, aldrig som en genomförd sökning utan träff.
    if (sourcePlan.hasPendingWork()) {
      sourcePlan.recordSourceUnavailable(
        'MANAGER',
        'NOT_IMPLEMENTED',
        'HSB-/Riksbyggen-konnektorerna är stubbar (se BRF-026B).',
      );
    }
    sourcePlan.recordSkippedSatisfied('MANAGER');

    // --- SVENSKBRF ---
    if (sourcePlan.hasPendingWork()) {
      await this.runScopedDocumentSource(
        ctx,
        sourcePlan,
        'SVENSKBRF',
        [this.svenskBrfProvider],
        undefined,
        errors,
      );
    }
    sourcePlan.recordSkippedSatisfied('SVENSKBRF');

    // --- BRAVE (fallback) ---
    // Endast för år som fortfarande saknas efter de riktade källorna.
    const yearsForBraveFallback = sourcePlan.pendingYears();

    if (yearsForBraveFallback.length > 0) {
      // BRF-106: reservera HELA det kvarvarande utrymmet och skicka ned det
      // som gräns till pipelinen. Utan gränsen kunde den göra fler anrop än
      // som reserverats (BRF-105 mätte 1 reserverad / 2 utförda).
      const documentAllowance = this.reserveDelegated(ctx, 'DOCUMENT');
      documentSearch.requestAllowance = documentAllowance;
      if (documentAllowance <= 0) {
        documentSearch.reason = 'BUDGET_EXHAUSTED';
        this.emit(ctx, {
          type: 'SOURCE_UNAVAILABLE',
          step: 'ANNUAL_REPORTS',
          status: 'WARNING',
          source: 'DOCUMENT_DISCOVERY',
          message: 'Request-taket nått innan dokumentsökning kunde göras',
          metadata: { reason: 'BUDGET_EXHAUSTED', missingYears },
        });
      } else {
        documentSearch.attempted = true;
        // BRF-108: meddelandet får INTE lova vilka år som kontrolleras -
        // budgeten kan ta slut innan de äldre nås. Vilka år som FAKTISKT
        // fick ett försök redovisas efteråt, ur pipelinens telemetri.
        this.emit(ctx, {
          type: 'SOURCE_REQUEST',
          step: 'ANNUAL_REPORTS',
          status: 'RUNNING',
          source: 'DOCUMENT_DISCOVERY',
          message: `Söker årsredovisning (${missingYears.length} år saknas)`,
          metadata: { missingYears },
        });
        const before = await this.prisma.documentCandidate.count({
          where: { brfId: ctx.brfId },
        });
        try {
          const results =
            await this.searchPipeline.runExternalDocumentSearchStage(
              [ctx.brfId],
              // Gränsen skickas ned: pipelinen får aldrig göra fler
              // sökanrop än Deep Check har budget för.
              documentAllowance,
            );
          const first = Array.isArray(results) ? results[0] : undefined;
          documentSearch.stageResult = first ?? null;
          documentSearch.requestsExecuted =
            (first as { requestsUsed?: number } | undefined)?.requestsUsed ?? 0;
        } catch (err) {
          documentSearch.error =
            err instanceof Error ? err.message : String(err);
          errors.push(`Dokumentsökning: ${documentSearch.error}`);
        }
        this.settleDelegatedOperation(
          ctx,
          'DOCUMENT',
          documentAllowance,
          documentSearch.requestsExecuted,
        );
        const after = await this.prisma.documentCandidate.count({
          where: { brfId: ctx.brfId },
        });
        documentSearch.newCandidates = after - before;

        const sr = (documentSearch.stageResult ?? {}) as {
          coverageAttemptedYears?: number[];
          yearTelemetry?: unknown[];
          resultsFilteredPreFetch?: number;
        };
        const attemptedYears = sr.coverageAttemptedYears ?? [];
        documentSearch.attemptedYears = attemptedYears;
        documentSearch.notAttemptedYears = missingYears.filter(
          (y) => !attemptedYears.includes(y),
        );
        documentSearch.yearTelemetry = sr.yearTelemetry ?? [];
        documentSearch.resultsFilteredPreFetch =
          sr.resultsFilteredPreFetch ?? 0;

        // BRF-109: Brave är sista länken i källkedjan och MÅSTE redovisas
        // där som alla andra. Utan detta körde fallbacken på riktigt medan
        // telemetrin visade noll - exakt den sortens tysta lucka sprinten
        // finns till för att stänga.
        const braveTelemetry = (sr.yearTelemetry ?? []) as {
          fiscalYear?: number;
          documentType?: string;
          coverageAttempted?: boolean;
          searchRequests?: number;
          documentCandidates?: number;
          verifiedDocuments?: number;
          blockedDocuments?: number;
        }[];
        for (const fiscalYear of yearsForBraveFallback) {
          // Kostnaden för ett år är ALLA frågor som ställdes för det året,
          // oavsett dokumenttyp - pipelinen söker både årsredovisning och
          // förvaltningsberättelse per år. Att bara räkna den ena gjorde att
          // kedjan visade noll anrop för en källa som faktiskt kostade flera.
          const yearRows = braveTelemetry.filter(
            (t) => t.fiscalYear === fiscalYear,
          );
          // Fynden räknas däremot bara från årsredovisningsmålet - det är
          // det målet kedjan försöker fylla.
          const rows = yearRows.filter(
            (t) => t.documentType === 'ANNUAL_REPORT',
          );
          const requests = yearRows.reduce(
            (n, r) => n + (r.searchRequests ?? 0),
            0,
          );
          const verified = rows.reduce(
            (n, r) => n + (r.verifiedDocuments ?? 0),
            0,
          );
          const candidates = rows.reduce(
            (n, r) => n + (r.documentCandidates ?? 0),
            0,
          );
          const blocked = rows.reduce(
            (n, r) => n + (r.blockedDocuments ?? 0),
            0,
          );
          const attempted = yearRows.some((r) => r.coverageAttempted === true);
          sourcePlan.recordAttempt({
            source: 'BRAVE',
            fiscalYear,
            // Ett år som budgeten aldrig räckte till får ALDRIG se ut som
            // ett år som söktes utan träff (BRF-105/108-regeln).
            status: !attempted
              ? 'BUDGET_EXHAUSTED'
              : verified > 0
                ? 'FOUND'
                : 'NOT_FOUND',
            requests,
            candidates,
            verified,
            blocked,
          });
        }

        const yearsText = attemptedYears.length
          ? ` (kontrollerade ${attemptedYears.join(', ')})`
          : '';
        this.emit(ctx, {
          type: documentSearch.error ? 'SOURCE_UNAVAILABLE' : 'SOURCE_RESULT',
          step: 'ANNUAL_REPORTS',
          status: documentSearch.error
            ? 'ERROR'
            : documentSearch.newCandidates > 0
              ? 'SUCCESS'
              : 'INFO',
          source: 'DOCUMENT_DISCOVERY',
          message: documentSearch.error
            ? 'Dokumentsökningen kunde inte slutföras'
            : documentSearch.newCandidates > 0
              ? `${documentSearch.newCandidates} dokumentkandidat(er) hittades${yearsText}`
              : `Sökning genomförd - inga nya dokument${yearsText}`,
          metadata: {
            newCandidates: documentSearch.newCandidates,
            requestsExecuted: documentSearch.requestsExecuted,
            missingYears,
            attemptedYears,
            notAttemptedYears: documentSearch.notAttemptedYears,
            resultsFilteredPreFetch: documentSearch.resultsFilteredPreFetch,
          },
        });
      }
    } else {
      // DEL 22: allt prioriterat material finns redan - ingen sökning alls.
      documentSearch.reason = 'ALL_PRIORITY_YEARS_KNOWN';
      this.emit(ctx, {
        type: 'SOURCE_NOT_USED',
        step: 'ANNUAL_REPORTS',
        status: 'INFO',
        source: 'DOCUMENT_DISCOVERY',
        message: 'Alla prioriterade år finns redan - ingen sökning behövdes',
        metadata: { knownYears: state.knownAnnualReportFiscalYears },
      });
    }

    // DEL 19: kandidater som pekar på redan känt material klassificeras som
    // ALREADY_KNOWN_DOCUMENT och skapar aldrig ett andra Document.
    //
    // Endast URL jämförs här, medvetet: en `DocumentCandidate` har ingen
    // filhash förrän den faktiskt hämtats och importerats, så hashjämförelsen
    // hör hemma i importsteget (`createDocumentFromBuffer()`s redan befintliga
    // dubblettkontroll) - inte här. Att låtsas kontrollera en hash som inte
    // finns hade gett en falsk trygghet.
    const knownUrls = new Set(
      state.documents.map((d) => d.sourceUrl).filter(Boolean) as string[],
    );
    // AVGÖRANDE (BRF-101): en kandidat som redan fanns i CURRENT_STATE är per
    // definition REDAN KÄND - den upptäcktes av en tidigare körning, inte av
    // denna. Bara kandidater som tillkommit UNDER denna körning får räknas som
    // nya fynd. Utan denna jämförelse rapporterade varje körning föreningens
    // hela befintliga kandidatlista som "nya dokument", vilket är precis den
    // sortens fabricerade fynd sprinten förbjuder.
    const knownCandidateIds = new Set(
      state.documentCandidates.map((c) => c.id),
    );
    const candidatesNow = await this.prisma.documentCandidate.findMany({
      where: { brfId: ctx.brfId },
      select: { id: true, url: true, suggestedFiscalYear: true },
    });
    for (const candidate of candidatesNow) {
      const alreadyKnown =
        knownCandidateIds.has(candidate.id) || knownUrls.has(candidate.url);
      ctx.classifications.push(
        classifyDocumentObservation({
          url: candidate.url,
          fiscalYear: candidate.suggestedFiscalYear,
          knownFileHash: false,
          knownUrl: alreadyKnown,
        }),
      );
    }

    // DEL 22/23: en verklig dokumentkandidat ger en verklig händelse.
    // Inget dokument hittat -> ingen dokumenthändelse, ingen animation.
    const newCandidates = candidatesNow.filter(
      (c) => !knownCandidateIds.has(c.id) && !knownUrls.has(c.url),
    );
    for (const candidate of newCandidates.slice(0, 10)) {
      this.emit(ctx, {
        type: 'FINDING',
        step: 'ANNUAL_REPORTS',
        status: 'SUCCESS',
        source: 'DOCUMENT_DISCOVERY',
        message: candidate.suggestedFiscalYear
          ? `Dokumentkandidat ${candidate.suggestedFiscalYear}`
          : 'Dokumentkandidat utan känt årtal',
        metadata: {
          url: candidate.url,
          fiscalYear: candidate.suggestedFiscalYear,
          autoImported: false,
        },
      });
    }
    if (missingYears.length > 0) {
      this.emit(ctx, {
        type: 'COMPARISON',
        step: 'ANNUAL_REPORTS',
        status: 'INFO',
        source: null,
        message: `${missingYears.length} prioriterade år saknas`,
        metadata: {
          missingYears,
          knownYears: state.knownAnnualReportFiscalYears,
        },
      });
    }

    ctx.sections.annualReports = {
      knownFiscalYears: state.knownAnnualReportFiscalYears,
      latestKnownFiscalYear: state.latestAnnualReportFiscalYear,
      configuredPriorityYears,
      missingPriorityYears: missingYears,
      documentCandidates: state.documentCandidates,
      latestDiscoveryRun: latestRun,
      importPolicy:
        'BRF-097 gäller: räkenskapsår äldre än sex år importeras aldrig, och okänt år klassas ALDRIG som för gammalt.',
      autoImport: false,
      documentSearch,
      // BRF-109: hela källkedjan per år - vilken källa som prövades, i
      // vilken ordning, med vilket utfall och till vilken kostnad.
      activeReportYearPolicy: {
        currentReportYear: reportYear.currentReportYear,
        anchorSource: reportYear.source,
        activeYears: configuredPriorityYears,
        note: 'Tre aktiva år, ankrade i konfigurerad primaryYear (BRF-109). Äldre år söks inte aktivt men tas emot enligt BRF-097.',
      },
      sourceChain: sourcePlan.allYears(),
      sourceChainNotes,
      historicalDocuments: sourcePlan.historicalDocuments(),
      historicalFilingSemantics:
        'Att en mindre BRF före räkenskapsår 2025 saknade generell skyldighet att lämna in årsredovisningen till Bolagsverket betyder varken att årsredovisningen saknas eller att källan ska hoppas över. Ett uteblivet fynd för 2024 och äldre är NOT_FOUND_AT_SOURCE - aldrig ANNUAL_REPORT_DOES_NOT_EXIST eller FILING_VIOLATION.',
    };
    const satisfiedYears = sourcePlan
      .allYears()
      .filter((y) => sourcePlan.isSatisfied(y.fiscalYear));
    const stillMissing = sourcePlan.pendingYears();
    return {
      findings: state.documents.length,
      attempted: true,
      // BRF-106-regeln, här per källkedja: sammanfattningen ska beskriva
      // HELA utfallet, inte bara det som saknas.
      note:
        `${configuredPriorityYears.length} aktiva år · ` +
        `${satisfiedYears.length} klara · ${stillMissing.length} saknas`,
    };
  }

  // --- Steg 9-10: styrelse och kontakt (DEL 28/29) -------------------------

  private async stepBoard(ctx: StepContext, errors: string[]) {
    const state = ctx.currentState;
    if (!state || !ctx.brfId) {
      ctx.sections.board = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    let latestRun: unknown = null;
    try {
      latestRun = await this.boardContact.getLatestRunForBrf(ctx.brfId);
    } catch (err) {
      errors.push(
        `Styrelse: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const current = state.boardMembers.filter((m) => m.documentId === null);
    const historical = state.boardMembers.filter((m) => m.documentId !== null);
    // BRF-114 §29: rapportera (aldrig applicera) styrelseobservationer ur
    // importerade årsredovisningar som väntar på granskning.
    let pendingDocumentBoardReview: {
      documentId: string;
      fiscalYear: number | null;
      pending: number;
    }[] = [];
    try {
      const pending = await this.prisma.extractedFinding.findMany({
        where: {
          brfId: ctx.brfId,
          findingType: 'BOARD_MEMBER_MENTION',
          verificationStatus: 'UNVERIFIED',
        },
        select: {
          documentText: {
            select: { document: { select: { id: true, fiscalYear: true } } },
          },
        },
      });
      const byDoc = new Map<
        string,
        { documentId: string; fiscalYear: number | null; pending: number }
      >();
      for (const f of pending) {
        const d = f.documentText.document;
        const e = byDoc.get(d.id) ?? {
          documentId: d.id,
          fiscalYear: d.fiscalYear,
          pending: 0,
        };
        e.pending += 1;
        byDoc.set(d.id, e);
      }
      pendingDocumentBoardReview = [...byDoc.values()];
    } catch (err) {
      errors.push(
        `Styrelse (dokumentgranskning): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    ctx.sections.board = {
      currentMembers: current,
      historicalMembers: historical.length,
      latestSearchRun: latestRun,
      autoOverwrite: false,
      pendingDocumentBoardReview,
    };
    const note =
      pendingDocumentBoardReview.length > 0
        ? pendingDocumentBoardReview
            .map(
              (p) =>
                `Importerad ÅR ${p.fiscalYear ?? '?'} innehåller ${p.pending} styrelseuppgift(er) som väntar på granskning`,
            )
            .join('; ')
        : null;
    return { findings: state.boardMembers.length, attempted: true, note };
  }

  private stepContact(ctx: StepContext) {
    const state = ctx.currentState;
    if (!state) {
      ctx.sections.contact = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    ctx.sections.contact = {
      current: state.contacts.filter((c) => c.documentId === null),
      historical: state.contacts.filter((c) => c.documentId !== null).length,
      note: 'Ingen ny generell persondatainsamling görs i Deep Check.',
    };
    return { findings: state.contacts.length, attempted: true, note: null };
  }

  // --- Steg 11: telekom (DEL 22-27) ----------------------------------------

  private stepTelecom(ctx: StepContext) {
    const state = ctx.currentState;
    if (!state) {
      ctx.sections.telecom = { skipped: true, reason: 'Okänd BRF.' };
      return { findings: 0, attempted: false, note: null };
    }
    ctx.sections.telecom = {
      agreements: state.telecom,
      priceRecords: state.priceRecordCount,
      extractedFindings: state.extractedFindingCount,
      note: 'Endast explicit angiven information registreras. Leverantörsroll (tjänsteleverantör/nätägare/kommunikationsoperatör) hålls isär, och en avgift för värme, el, städ eller parkering klassas aldrig som telekom.',
    };
    return {
      findings: state.telecom.length,
      attempted: true,
      note: null,
    };
  }

  // --- Steg 12: jämförelse (DEL 30-35) -------------------------------------

  private stepComparison(ctx: StepContext) {
    const summary: ChangeSummary = summarizeChanges(ctx.classifications);
    this.emit(ctx, {
      type: 'COMPARISON',
      step: 'COMPARISON',
      status: summary.totalChanges > 0 ? 'SUCCESS' : 'INFO',
      source: null,
      message:
        summary.totalChanges > 0
          ? `${summary.totalChanges} nya fynd`
          : 'Ingen ny verifierbar information hittades',
      metadata: { ...summary },
    });
    ctx.sections.comparison = {
      summary,
      previousDeepCheckAt: ctx.currentState?.previousDeepCheckAt ?? null,
      previousDeepCheckRunId: ctx.currentState?.previousDeepCheckRunId ?? null,
      applySafety:
        'Deep Check är DISCOVER -> COMPARE -> PRESENT. Permanent data ändras endast via befintliga, explicita apply-actions.',
    };
    return { findings: 1, attempted: true, note: null };
  }
}
