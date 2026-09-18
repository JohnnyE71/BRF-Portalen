import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import {
  PrismaPhysicalAddressReader,
  PhysicalAddressService,
} from '../physical-address.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityExceptionService } from '../physical-identity-exception/physical-identity-exception.service';
import { PhysicalIdentityReviewService } from '../physical-identity-review/physical-identity-review.service';
import {
  createLantmaterietAddressLookup,
  createLantmaterietPropertyLookup,
} from '../physical-address.module';
import { PhysicalIdentityReverificationService } from '../reverification/physical-identity-reverification.service';
import { RegisterUnitReverificationService } from '../register-unit-reverification/register-unit-reverification.service';
import { PopulationRunMode } from '../../../generated/prisma/client';
import {
  PopulationRunService,
  MAX_BATCH_SIZE,
  SPRINT_MAX_BATCHES,
} from './population-run.service';

/**
 * BRF-134 — operatörs-CLI för den kontrollerade populationsorkestreringen.
 * Orkestrerar BRF-131 (`--mode=address`) och BRF-132 (`--mode=register-unit`)
 * OFÖRÄNDRADE - se `population-run.service.ts` moduldoc.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094,
 * endast Postgres igång):
 *
 *   node dist/.../population-run.cli.js --mode=address --batch-size=25 --prepare
 *   node dist/.../population-run.cli.js --run-id=<id> --dry-run
 *   node dist/.../population-run.cli.js --run-id=<id> --apply
 *   node dist/.../population-run.cli.js --list-runs
 *   node dist/.../population-run.cli.js --run-id=<id> --show
 *   node dist/.../population-run.cli.js --mode=address --eligibility-summary
 *
 * `--apply` kräver en redan genomförd `--dry-run` mot SAMMA run-id och
 * vägrar (SAFETY_BLOCKED) om safety-utvärderingen inte godkänner batchen.
 * Ingen implicit `--all`, ingen automatisk prepare+dry-run+apply i ett
 * kommando - varje fas är ett explicit, separat CLI-anrop.
 *
 * BRF-136: `--prepare`/`--eligibility-summary` är nu review-aware - en
 * kandidat med ett fortfarande AKTUELLT OPEN BRF-133-granskningsobjekt för
 * SAMMA läge exkluderas (`REVIEW_PENDING`) FÖRE frysning, se
 * `population-eligibility.ts`/`population-run.service.ts`s `filterReviewPending()`.
 */
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

interface RunLike {
  id: string;
  mode: string;
  status: string;
  batchSize: number;
  targetCount: number;
  processedCount: number;
  enrichmentCount: number;
  structuralCount: number;
  conflictCount: number;
  noChangeCount: number;
  unavailableCount: number;
  errorCount: number;
  skippedCount: number;
  failureReason: string | null;
  createdAt: Date;
  dryRunCompletedAt: Date | null;
  completedAt: Date | null;
}

function printRunSummary(run: RunLike): void {
  console.log(`\nRun: ${run.id}`);
  console.log(`Mode: ${run.mode}`);
  console.log(`Status: ${run.status}`);
  console.log(`Batchstorlek: ${run.batchSize}  Mål: ${run.targetCount}`);
  console.log(
    `Bearbetade: ${run.processedCount}  Enriched: ${run.enrichmentCount}  Strukturell: ${run.structuralCount}  Konflikt: ${run.conflictCount}  Oförändrad: ${run.noChangeCount}  Otillgänglig: ${run.unavailableCount}  Fel: ${run.errorCount}  Överhoppad: ${run.skippedCount}`,
  );
  console.log(`Kvarstår: ${run.targetCount - run.processedCount}`);
  if (run.failureReason)
    console.log(`Orsak (blockerad/misslyckad): ${run.failureReason}`);
}

async function main(): Promise<void> {
  const prisma = new PrismaService();
  await prisma.$connect();

  const logger = new Logger('PopulationRunCli');
  const addressLookup = createLantmaterietAddressLookup(process.env, logger);
  const propertyLookup = createLantmaterietPropertyLookup(process.env, logger);

  const reader = new PrismaPhysicalAddressReader(prisma);
  const addressService = new PhysicalAddressService(
    reader,
    prisma,
    addressLookup,
  );
  const identityService = new PhysicalIdentityService(
    addressService,
    propertyLookup,
  );
  const persistence = new PhysicalIdentityPersistenceService(
    prisma,
    identityService,
    propertyLookup,
  );
  const exceptionService = new PhysicalIdentityExceptionService(
    prisma,
    persistence,
  );
  const reviewService = new PhysicalIdentityReviewService(prisma, persistence);
  const addressRunner = new PhysicalIdentityReverificationService(
    prisma,
    persistence,
    identityService,
    exceptionService,
    reviewService,
  );
  const registerUnitRunner = new RegisterUnitReverificationService(
    prisma,
    persistence,
    exceptionService,
    propertyLookup,
    reviewService,
  );
  const service = new PopulationRunService(
    prisma,
    addressRunner,
    registerUnitRunner,
    persistence,
  );

  try {
    if (hasFlag('list-runs')) {
      const runs = await service.listRuns();
      console.log(`=== BRF-134: tidigare population runs (${runs.length}) ===`);
      for (const r of runs) {
        console.log(
          `  ${r.id}  ${r.mode}  ${r.status}  batch=${r.batchSize}  mål=${r.targetCount}  enriched=${r.enrichmentCount}  strukturell=${r.structuralCount}  konflikt=${r.conflictCount}  fel=${r.errorCount}  skapad=${r.createdAt.toISOString()}`,
        );
      }
      const completedOrBlocked = runs.filter(
        (r) => r.status === 'COMPLETED' || r.status === 'SAFETY_BLOCKED',
      ).length;
      if (completedOrBlocked >= SPRINT_MAX_BATCHES) {
        console.log(
          `\nVARNING: ${completedOrBlocked} avslutade/blockerade batchar hittills - sprintens rekommenderade tak är ${SPRINT_MAX_BATCHES}.`,
        );
      }
      return;
    }

    if (hasFlag('eligibility-summary')) {
      const modeArg = parseArg('mode');
      if (modeArg !== 'address' && modeArg !== 'register-unit') {
        console.error(
          'STOPP: --mode=address|register-unit krävs för --eligibility-summary.',
        );
        process.exitCode = 1;
        return;
      }
      const mode: PopulationRunMode =
        modeArg === 'address' ? 'ADDRESS_BASED' : 'REGISTER_UNIT_BASED';
      console.log(`=== BRF-136: eligibility-summary (${mode}) ===`);
      const summary = await service.getEligibilitySummary(mode);
      console.log(`Raw eligible: ${summary.rawEligibleCount}`);
      console.log(
        `Excluded - review pending: ${summary.reviewPendingExcludedCount}`,
      );
      console.log(`Effective eligible: ${summary.effectiveEligibleCount}`);
      console.log('\nDB-writes: 0 (read-only).');
      return;
    }

    if (hasFlag('prepare')) {
      const modeArg = parseArg('mode');
      if (modeArg !== 'address' && modeArg !== 'register-unit') {
        console.error(
          'STOPP: --mode=address|register-unit krävs för --prepare.',
        );
        process.exitCode = 1;
        return;
      }
      const mode: PopulationRunMode =
        modeArg === 'address' ? 'ADDRESS_BASED' : 'REGISTER_UNIT_BASED';
      const batchSizeArg = parseArg('batch-size');
      const batchSize = batchSizeArg ? Number(batchSizeArg) : MAX_BATCH_SIZE;
      if (
        !Number.isInteger(batchSize) ||
        batchSize <= 0 ||
        batchSize > MAX_BATCH_SIZE
      ) {
        console.error(
          `STOPP: --batch-size måste vara ett heltal mellan 1 och ${MAX_BATCH_SIZE} (fick "${batchSizeArg}").`,
        );
        process.exitCode = 1;
        return;
      }
      console.log(
        `=== BRF-134: förbereder run (${mode}, batchSize=${batchSize}) ===`,
      );
      const run = await service.prepare({ mode, batchSize });
      console.log(
        `Raw eligible: ${run.eligibilitySummary.rawEligibleCount}  Excluded - review pending: ${run.eligibilitySummary.reviewPendingExcludedCount}  Effective eligible: ${run.eligibilitySummary.effectiveEligibleCount}`,
      );
      printRunSummary(run);
      console.log(`\nFrusna mål:`);
      for (const t of run.targets) {
        console.log(`  ${t.brfId} - ${t.eligibilityReason}`);
      }
      const outputPath = parseArg('output');
      if (outputPath) {
        writeFileSync(outputPath, JSON.stringify(run, null, 2));
        console.log(`\nFullständig run skriven till ${outputPath}.`);
      }
      console.log(`\nRun-id (använd för --dry-run/--apply): ${run.id}`);
      console.log(
        'DB-writes: endast population_run/population_run_target (ingen fysisk identitet).',
      );
      return;
    }

    const runId = parseArg('run-id');

    if (hasFlag('show')) {
      if (!runId) {
        console.error('STOPP: --run-id krävs för --show.');
        process.exitCode = 1;
        return;
      }
      const run = await service.getRun(runId);
      printRunSummary(run);
      for (const t of run.targets) {
        console.log(
          `  ${t.brfId} (${(t as unknown as { brf: { name: string } }).brf.name}) - ${t.status} - dryRun=${t.dryRunClassification ?? '-'} apply=${t.applyClassification ?? '-'} applied=${t.applied}`,
        );
      }
      return;
    }

    if (hasFlag('dry-run')) {
      if (!runId) {
        console.error(
          'STOPP: --run-id krävs för --dry-run. Kör --prepare först.',
        );
        process.exitCode = 1;
        return;
      }
      console.log(`=== BRF-134: DRY-RUN mot run ${runId} ===`);
      const run = await service.runDryRun(runId);
      printRunSummary(run);
      const evaluation = run.safetyEvaluation as unknown as {
        pass: boolean;
        reasons: string[];
      } | null;
      if (evaluation) {
        console.log(
          `\nSafety-utvärdering: ${evaluation.pass ? 'PASS' : 'BLOCK'}`,
        );
        for (const reason of evaluation.reasons) console.log(`  - ${reason}`);
      }
      console.log('\nDB-writes: 0 mot fysisk identitet (dry-run).');
      return;
    }

    if (hasFlag('apply')) {
      if (!runId) {
        console.error('STOPP: --run-id krävs för --apply.');
        process.exitCode = 1;
        return;
      }
      console.log(`=== BRF-134: SKARP KÖRNING mot run ${runId} ===`);
      const run = await service.runApply(runId);
      printRunSummary(run);
      if (run.status === 'SAFETY_BLOCKED') {
        console.log(
          '\nRESULTAT: BLOCKERAD av safety-tröskel - inget applicerades.',
        );
        return;
      }
      console.log(
        `\nDB-writes: ${run.enrichmentCount} (endast ATTRIBUTE_ENRICHMENT-klassificerade mål).`,
      );
      console.log('RESULTAT: KLART.');
      return;
    }

    console.error(
      'Ange en åtgärd: --prepare (med --mode och valfri --batch-size), --run-id=<id> --dry-run, --run-id=<id> --apply, --run-id=<id> --show, --list-runs, eller --eligibility-summary (med --mode).',
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
