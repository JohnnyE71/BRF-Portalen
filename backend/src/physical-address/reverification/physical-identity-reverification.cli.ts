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
import {
  PhysicalIdentityReverificationService,
  MAX_BATCH_SIZE,
  ReverificationRunReport,
} from './physical-identity-reverification.service';

/**
 * BRF-131 — kontrollerad, operatörsdriven CLI för omverifiering av redan
 * VERIFIED fysiska identiteter (fyller i BRF-130s huvudbyggnad/byggår/
 * centroid-attribut). Samma tvåläges-mönster (dry-run/skarpt) och
 * `--brf-ids`-scoping som `designation-recovery.cli.ts` (BRF-125) - INGEN
 * ny, parallell batchmotor.
 *
 * VIKTIGT: ingen implicit "kör mot alla VERIFIED". `--list` producerar en
 * kandidatlista (frivilligt `--limit`); `--brf-ids` (kommaseparerad,
 * OBLIGATORISK för både dry-run och skarpt läge mot specifika mål) fryser
 * EXAKT vilka BRF som körs - samma lista kan återanvändas oförändrad mellan
 * ett dry-run-anrop och ett senare, separat skarpt anrop.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094,
 * endast Postgres igång):
 *
 *   node dist/.../physical-identity-reverification.cli.js --list --limit=25 --output=candidates.json
 *   node dist/.../physical-identity-reverification.cli.js --dry-run --brf-ids=id1,id2,id3
 *   node dist/.../physical-identity-reverification.cli.js --apply --brf-ids=id1,id2,id3
 *
 * `--apply` kräver `--brf-ids` (aldrig implicit) och tillåter högst
 * `MAX_BATCH_SIZE` mål per anrop (se modulens egen konstant).
 */
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function printReport(report: ReverificationRunReport): void {
  console.log(`\n=== BRF-131 ${report.mode} ===`);
  console.log(`Mål: ${report.targets.length}`);
  for (const [outcome, count] of Object.entries(report.counts)) {
    console.log(`${outcome}: ${count}`);
  }
  console.log(`Tid: ${report.durationMs} ms`);
  console.log('\nPer BRF:');
  for (const r of report.results) {
    console.log(
      `  ${r.brfId} (${r.brfName}): ${r.outcome}${r.applied ? ' [SKRIVEN]' : ''} - ${r.reason}`,
    );
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaService();
  await prisma.$connect();

  const logger = new Logger('PhysicalIdentityReverificationCli');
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
  const service = new PhysicalIdentityReverificationService(
    prisma,
    persistence,
    identityService,
    exceptionService,
    reviewService,
  );

  try {
    if (hasFlag('list')) {
      const limitArg = parseArg('limit');
      const limit = limitArg ? Number(limitArg) : undefined;
      console.log(
        '=== BRF-131: eligibility-lista (READ-ONLY, 0 Lantmäteriet-anrop) ===',
      );
      const candidates = await service.findEligibleCandidates(limit);
      console.log(
        `Kandidater: ${candidates.length}${limit != null ? ` (kapat till limit=${limit})` : ''}`,
      );
      for (const c of candidates) {
        console.log(
          `  ${c.brfId} (${c.brfName}) - ${c.propertyCount} fastighet(er), ${c.buildingCount} byggnad(er)`,
        );
      }
      const outputPath = parseArg('output');
      if (outputPath) {
        writeFileSync(outputPath, JSON.stringify(candidates, null, 2));
        console.log(`\nFullständig kandidatlista skriven till ${outputPath}.`);
      }
      console.log('\nDB-writes: 0.');
      return;
    }

    const brfIdsArg = parseArg('brf-ids');
    if (!brfIdsArg) {
      console.error(
        'STOPP: --brf-ids=<id1,id2,...> krävs för --dry-run/--apply - ingen implicit "alla VERIFIED". Använd --list för att ta fram kandidater först.',
      );
      process.exitCode = 1;
      return;
    }
    const brfIds = brfIdsArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const apply = hasFlag('apply');
    if (apply && brfIds.length > MAX_BATCH_SIZE) {
      console.error(
        `STOPP: --apply tillåter högst ${MAX_BATCH_SIZE} mål per körning (fick ${brfIds.length}). Dela upp i mindre, explicita batcher.`,
      );
      process.exitCode = 1;
      return;
    }

    console.log(
      `=== BRF-131: ${apply ? 'SKARP KÖRNING' : 'DRY-RUN'} mot ${brfIds.length} explicit angivna BRF ===`,
    );
    const report = await service.run(brfIds, { apply });
    printReport(report);

    const outputPath = parseArg('output');
    if (outputPath) {
      writeFileSync(outputPath, JSON.stringify(report, null, 2));
      console.log(`\nFullständig rapport skriven till ${outputPath}.`);
    }
    console.log(
      apply
        ? `\nDB-writes: ${report.counts.ATTRIBUTE_ENRICHMENT} (endast ATTRIBUTE_ENRICHMENT-klassificerade mål).`
        : '\nDB-writes: 0 (dry-run).',
    );
    console.log('\nRESULTAT: KLART.');
  } finally {
    await prisma.$disconnect();
  }
}

void main();
