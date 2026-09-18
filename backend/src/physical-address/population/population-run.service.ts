/**
 * BRF-134 — operatörsstyrd populationsorkestrering OVANPÅ BRF-131 (adress)
 * och BRF-132 (registerenhet), som BÅDA återanvänds HELT OFÖRÄNDRADE.
 *
 * STOPPREGEL efterlevd: ingen tredje reverification-resolver byggs här.
 * Denna tjänst gör ENDAST fyra saker:
 *   1. `prepare()` — väljer eligible mål via runnerns egen, redan säkra
 *      `findEligibleCandidates()` och FRYSER dem som `PopulationRunTarget`-rader.
 *   2. `runDryRun()` — kör runnerns `run([brfId], {apply:false})` EN gång per
 *      fruset, ännu obehandlat mål (aldrig en ny eligibility-fråga).
 *   3. `runApply()` — samma, men `{apply:true}`, ENDAST om safety-utvärderingen
 *      (STEG 5) godkänner batchen, och ENDAST mot samma frusna mål.
 *   4. `listRuns()`/`getRun()` — läsning för operatörskontroll/historik.
 *
 * Genom att alltid anropa `run()` med EN brfId åt gången (i stället för hela
 * listan i ett anrop) får varje mål sin egen, omedelbara persistens - det är
 * detta som gör en avbruten körning (processkrasch, omstart) säkert
 * återupptagbar (STEG 8): ett nytt anrop bearbetar bara de mål vars
 * `PopulationRunTargetStatus` fortfarande är PENDING/DRY_RUN_DONE, aldrig om.
 */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityReverificationService } from '../reverification/physical-identity-reverification.service';
import { RegisterUnitReverificationService } from '../register-unit-reverification/register-unit-reverification.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { computeIdentityFingerprint } from '../physical-identity-review/physical-identity-review-fingerprint';
import {
  evaluatePopulationSafety,
  PopulationSafetyCounts,
  PopulationSafetyEvaluation,
} from './population-safety';
import {
  classifyPopulationEligibility,
  PopulationEligibilitySummary,
  summarize,
} from './population-eligibility';
import {
  PopulationRunMode,
  PopulationRunStatus,
  Prisma,
} from '../../../generated/prisma/client';

interface EligibleCandidate {
  brfId: string;
  brfName: string;
  propertyCount: number;
  buildingCount: number;
}

/** STEG 4 — samma konservativa övre gräns som BRF-131/132. */
export const MAX_BATCH_SIZE = 25;
/** STEG 15 — absolut tak för antal batchar denna sprint tillåter (1 address-pilot + 1 register-unit-pilot + 4 extra). Ren dokumentation/operatörsvägledning - inte tekniskt framtvingad i koden (en framtida sprint kan höja den), men CLI:t skriver ut en tydlig varning när gränsen börjar närma sig. */
export const SPRINT_MAX_BATCHES = 6;

function emptyCounts(): PopulationSafetyCounts {
  return {
    targetCount: 0,
    enrichmentCount: 0,
    structuralCount: 0,
    conflictCount: 0,
    noChangeCount: 0,
    unavailableCount: 0,
    errorCount: 0,
    skippedCount: 0,
  };
}

function classificationBucket(
  outcome: string,
): keyof PopulationSafetyCounts | null {
  switch (outcome) {
    case 'ATTRIBUTE_ENRICHMENT':
      return 'enrichmentCount';
    case 'STRUCTURAL_CHANGE':
      return 'structuralCount';
    case 'IDENTITY_CONFLICT':
      return 'conflictCount';
    case 'NO_CHANGE':
      return 'noChangeCount';
    case 'SOURCE_UNAVAILABLE':
      return 'unavailableCount';
    case 'ERROR':
      return 'errorCount';
    case 'SKIPPED':
      return 'skippedCount';
    default:
      return null;
  }
}

const TERMINAL_STATUSES: PopulationRunStatus[] = [
  'SAFETY_BLOCKED',
  'COMPLETED',
  'FAILED',
];

export interface PrepareRunInput {
  mode: PopulationRunMode;
  batchSize: number;
}

@Injectable()
export class PopulationRunService {
  private readonly logger = new Logger(PopulationRunService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly addressRunner: PhysicalIdentityReverificationService,
    private readonly registerUnitRunner: RegisterUnitReverificationService,
    private readonly persistence: PhysicalIdentityPersistenceService,
  ) {}

  /**
   * BRF-136 STEG 3/6/7 — review-aware eligibilitetsfilter. Tar emot HELA
   * (ej sliceade) rå-eligible-listan från en runners OFÖRÄNDRADE
   * `findEligibleCandidates()` och exkluderar de kandidater som har ett
   * FORTFARANDE AKTUELLT OPEN BRF-133-granskningsobjekt för SAMMA
   * brfId+verificationMode (STEG 5 - mode-scopat, aldrig cross-mode).
   *
   * Query-effektivitet (STEG 7): EXAKT en batchad `findMany` för att
   * upptäcka VILKA kandidater som har ett OPEN-objekt (aldrig en fråga per
   * BRF i den fulla kandidatlistan). En sekundär `getStored()`-läsning görs
   * ENDAST för den (i praktiken mycket lilla, av hela granskningsköns
   * storlek begränsade) delmängd som faktiskt har ett OPEN-objekt - för att
   * avgöra om det objektets `currentFingerprint` fortfarande är AKTUELLT
   * (STEG 6, samma referenspunkt som BRF-133s egen `loadAndRevalidate()`
   * använder). Gör INGA canonical-skrivningar.
   */
  private async filterReviewPending(
    candidates: EligibleCandidate[],
    mode: PopulationRunMode,
  ): Promise<{
    effective: EligibleCandidate[];
    summary: PopulationEligibilitySummary;
  }> {
    if (candidates.length === 0) {
      return { effective: [], summary: summarize(0, []) };
    }

    const openReviews = await this.prisma.physicalIdentityReviewItem.findMany({
      where: {
        brfId: { in: candidates.map((c) => c.brfId) },
        verificationMode: mode,
        status: 'OPEN',
      },
      select: { brfId: true, currentFingerprint: true },
    });
    const openFingerprintByBrfId = new Map(
      openReviews.map((r) => [r.brfId, r.currentFingerprint]),
    );
    if (openFingerprintByBrfId.size === 0) {
      return {
        effective: candidates,
        summary: summarize(candidates.length, []),
      };
    }

    const effective: EligibleCandidate[] = [];
    const excludedBrfIds: string[] = [];
    for (const candidate of candidates) {
      const openReviewFingerprint =
        openFingerprintByBrfId.get(candidate.brfId) ?? null;
      if (openReviewFingerprint == null) {
        effective.push(candidate);
        continue;
      }
      const current = await this.persistence.getStored(candidate.brfId);
      const currentFingerprint = computeIdentityFingerprint(current);
      const decision = classifyPopulationEligibility({
        openReviewFingerprint,
        currentFingerprint,
      });
      if (decision.eligible) {
        effective.push(candidate);
      } else {
        excludedBrfIds.push(candidate.brfId);
      }
    }

    return {
      effective,
      summary: summarize(candidates.length, excludedBrfIds),
    };
  }

  /**
   * BRF-136 STEG 9 — read-only förhandsvisning (`--eligibility-summary`),
   * inga writes, ingen `PopulationRun` skapas. Beräknar exakt samma
   * review-aware filtrering som `prepare()` skulle använda, mot HELA den
   * aktuella rå-eligible-mängden (inget batchSize-tak).
   */
  async getEligibilitySummary(
    mode: PopulationRunMode,
  ): Promise<PopulationEligibilitySummary> {
    const rawCandidates =
      mode === 'ADDRESS_BASED'
        ? await this.addressRunner.findEligibleCandidates()
        : await this.registerUnitRunner.findEligibleCandidates();
    const { summary } = await this.filterReviewPending(rawCandidates, mode);
    return summary;
  }

  /**
   * STEG 2 — beräknar HELA eligibility-mängden via runnerns egen, redan
   * bevisat säkra `findEligibleCandidates()` (full-lista-sedan-slice, BRF-083),
   * filtrerar bort review-pending kandidater (BRF-136 STEG 3, FÖRE frysning
   * - STEG 8), och fryser resultatet som `PopulationRunTarget`-rader.
   * Skriver INGET mot fysisk identitet.
   */
  async prepare(input: PrepareRunInput): Promise<
    Prisma.PopulationRunGetPayload<{ include: { targets: true } }> & {
      eligibilitySummary: PopulationEligibilitySummary;
    }
  > {
    if (input.batchSize <= 0 || input.batchSize > MAX_BATCH_SIZE) {
      throw new BadRequestException(
        `batchSize måste vara mellan 1 och ${MAX_BATCH_SIZE} (fick ${input.batchSize}).`,
      );
    }

    const rawCandidates =
      input.mode === 'ADDRESS_BASED'
        ? await this.addressRunner.findEligibleCandidates()
        : await this.registerUnitRunner.findEligibleCandidates();

    const { effective, summary } = await this.filterReviewPending(
      rawCandidates,
      input.mode,
    );
    const candidates = effective.slice(0, input.batchSize);

    const run = await this.prisma.populationRun.create({
      data: {
        mode: input.mode,
        status: 'PREPARED',
        batchSize: input.batchSize,
        targetCount: candidates.length,
        targets: {
          create: candidates.map((c, i) => ({
            brfId: c.brfId,
            ordinal: i,
            eligibilityReason: `${c.propertyCount} fastighet(er), ${c.buildingCount} byggnad(er)${
              'registerUnitCount' in c
                ? `, ${(c as { registerUnitCount: number }).registerUnitCount} registerenhet(er)`
                : ''
            }`,
          })),
        },
      },
      include: { targets: { orderBy: { ordinal: 'asc' } } },
    });
    return { ...run, eligibilitySummary: summary };
  }

  async listRuns() {
    return this.prisma.populationRun.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  async getRun(runId: string) {
    const run = await this.prisma.populationRun.findUnique({
      where: { id: runId },
      include: {
        targets: {
          orderBy: { ordinal: 'asc' },
          include: { brf: { select: { name: true } } },
        },
      },
    });
    if (!run)
      throw new NotFoundException(`Ingen population run med id ${runId}.`);
    return run;
  }

  private assertNotTerminal(status: PopulationRunStatus, runId: string): void {
    if (TERMINAL_STATUSES.includes(status)) {
      throw new ConflictException(
        `Population run ${runId} är i ett terminalt tillstånd (${status}) och kan inte återupptas - förbered ett nytt run.`,
      );
    }
  }

  /**
   * STEG 8 — inneboende resumbar: bearbetar bara PENDING-mål för detta run.
   * En redan DRY_RUN_COMPLETED körning utan kvarvarande PENDING-mål är ett
   * säkert no-op (idempotent), inte ett fel.
   */
  async runDryRun(runId: string) {
    const run = await this.prisma.populationRun.findUnique({
      where: { id: runId },
      include: { targets: { orderBy: { ordinal: 'asc' } } },
    });
    if (!run)
      throw new NotFoundException(`Ingen population run med id ${runId}.`);
    this.assertNotTerminal(run.status, runId);

    const pending = run.targets.filter((t) => t.status === 'PENDING');
    for (const target of pending) {
      let outcome = 'ERROR';
      let reason = 'Okänt fel';
      try {
        const report =
          run.mode === 'ADDRESS_BASED'
            ? await this.addressRunner.run([target.brfId], { apply: false })
            : await this.registerUnitRunner.run([target.brfId], {
                apply: false,
              });
        const result = report.results[0];
        outcome = result.outcome;
        reason = result.reason;
      } catch (err) {
        reason = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `BRF-134: dry-run misslyckades orkestreringsnivå för BRF ${target.brfId}: ${reason}`,
        );
      }
      await this.prisma.populationRunTarget.update({
        where: { id: target.id },
        data: {
          status: 'DRY_RUN_DONE',
          dryRunClassification: outcome,
          dryRunReason: reason,
          dryRunAt: new Date(),
          attempts: { increment: 1 },
          lastError: outcome === 'ERROR' ? reason : null,
        },
      });
    }

    return this.finalizeDryRunIfComplete(runId);
  }

  private async finalizeDryRunIfComplete(runId: string) {
    const targets = await this.prisma.populationRunTarget.findMany({
      where: { runId },
    });
    const stillPending = targets.some((t) => t.status === 'PENDING');
    if (stillPending) {
      return this.getRun(runId);
    }

    const counts = emptyCounts();
    counts.targetCount = targets.length;
    for (const t of targets) {
      const bucket = t.dryRunClassification
        ? classificationBucket(t.dryRunClassification)
        : null;
      if (bucket) counts[bucket] += 1;
    }
    const evaluation = evaluatePopulationSafety(counts);

    await this.prisma.populationRun.update({
      where: { id: runId },
      data: {
        status: 'DRY_RUN_COMPLETED',
        dryRunCompletedAt: new Date(),
        processedCount: counts.targetCount,
        enrichmentCount: counts.enrichmentCount,
        structuralCount: counts.structuralCount,
        conflictCount: counts.conflictCount,
        noChangeCount: counts.noChangeCount,
        unavailableCount: counts.unavailableCount,
        errorCount: counts.errorCount,
        skippedCount: counts.skippedCount,
        safetyEvaluation: evaluation as unknown as Prisma.InputJsonValue,
      },
    });
    return this.getRun(runId);
  }

  /**
   * STEG 5/7 — kräver en FÄRDIG dry-run. Utvärderar safety FÄRSKT (aldrig
   * bara den lagrade `safetyEvaluation`, som kan vara inaktuell om targets
   * på något oväntat sätt hunnit ändras) innan NÅGOT apply-anrop görs. Vid
   * ett misslyckat resultat markeras hela run:et SAFETY_BLOCKED (terminalt)
   * och INGET av dess mål apply-behandlas.
   */
  async runApply(runId: string) {
    const run = await this.prisma.populationRun.findUnique({
      where: { id: runId },
      include: { targets: { orderBy: { ordinal: 'asc' } } },
    });
    if (!run)
      throw new NotFoundException(`Ingen population run med id ${runId}.`);
    this.assertNotTerminal(run.status, runId);
    if (run.status === 'PREPARED') {
      throw new BadRequestException(
        `Population run ${runId} har ingen färdig dry-run ännu - apply kräver en genomförd dry-run först.`,
      );
    }

    const counts = emptyCounts();
    counts.targetCount = run.targets.length;
    for (const t of run.targets) {
      const bucket = t.dryRunClassification
        ? classificationBucket(t.dryRunClassification)
        : null;
      if (bucket) counts[bucket] += 1;
    }
    const evaluation: PopulationSafetyEvaluation =
      evaluatePopulationSafety(counts);
    if (!evaluation.pass) {
      await this.prisma.populationRun.update({
        where: { id: runId },
        data: {
          status: 'SAFETY_BLOCKED',
          safetyEvaluation: evaluation as unknown as Prisma.InputJsonValue,
          failureReason: evaluation.reasons.join(' | '),
        },
      });
      return this.getRun(runId);
    }

    if (!run.applyStartedAt) {
      await this.prisma.populationRun.update({
        where: { id: runId },
        data: { applyStartedAt: new Date() },
      });
    }

    // STEG 7 — endast ATTRIBUTE_ENRICHMENT-klassificerade mål FÅR en
    // faktisk apply-körning (`shouldApply()` inuti runnern skyddar detta
    // ändå oförändrat - denna filtrering är bara för att undvika onödiga
    // apply-anrop mot mål vi REDAN vet från dry-run inte kommer skrivas).
    const toApply = run.targets.filter((t) => t.status === 'DRY_RUN_DONE');
    for (const target of toApply) {
      let outcome = 'ERROR';
      let reason = 'Okänt fel';
      let applied = false;
      try {
        const report =
          run.mode === 'ADDRESS_BASED'
            ? await this.addressRunner.run([target.brfId], { apply: true })
            : await this.registerUnitRunner.run([target.brfId], {
                apply: true,
              });
        const result = report.results[0];
        outcome = result.outcome;
        reason = result.reason;
        applied = result.applied;
        if (
          target.dryRunClassification &&
          outcome !== target.dryRunClassification
        ) {
          this.logger.warn(
            `BRF-134: klassificeringsavvikelse mellan dry-run (${target.dryRunClassification}) och apply (${outcome}) för BRF ${target.brfId} i run ${runId} - Lantmäteriet-data har sannolikt ändrats mellan de två körningarna.`,
          );
        }
      } catch (err) {
        reason = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `BRF-134: apply misslyckades orkestreringsnivå för BRF ${target.brfId}: ${reason}`,
        );
      }
      await this.prisma.populationRunTarget.update({
        where: { id: target.id },
        data: {
          status: 'APPLY_DONE',
          applyClassification: outcome,
          applyReason: reason,
          applied,
          appliedAt: new Date(),
          attempts: { increment: 1 },
          lastError: outcome === 'ERROR' ? reason : null,
        },
      });
    }

    return this.finalizeApplyIfComplete(runId);
  }

  private async finalizeApplyIfComplete(runId: string) {
    const targets = await this.prisma.populationRunTarget.findMany({
      where: { runId },
    });
    const stillNotApplied = targets.some((t) => t.status !== 'APPLY_DONE');
    if (stillNotApplied) {
      return this.getRun(runId);
    }

    const counts = emptyCounts();
    counts.targetCount = targets.length;
    for (const t of targets) {
      const bucket = t.applyClassification
        ? classificationBucket(t.applyClassification)
        : null;
      if (bucket) counts[bucket] += 1;
    }

    await this.prisma.populationRun.update({
      where: { id: runId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        processedCount: counts.targetCount,
        enrichmentCount: counts.enrichmentCount,
        structuralCount: counts.structuralCount,
        conflictCount: counts.conflictCount,
        noChangeCount: counts.noChangeCount,
        unavailableCount: counts.unavailableCount,
        errorCount: counts.errorCount,
        skippedCount: counts.skippedCount,
      },
    });
    return this.getRun(runId);
  }
}
