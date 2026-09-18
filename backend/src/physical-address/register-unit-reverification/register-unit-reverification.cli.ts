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
  RegisterUnitReverificationService,
  MAX_BATCH_SIZE,
  RegisterUnitRunReport,
} from './register-unit-reverification.service';

/**
 * BRF-132 — kontrollerad, operatörsdriven CLI för REGISTER-UNIT-baserad
 * omverifiering (de ~62 fastighetsbeteckning-verifierade identiteterna
 * BRF-131 medvetet hoppar över). Syskon-CLI till
 * `../reverification/physical-identity-reverification.cli.ts` (BRF-131) -
 * en HELT SEPARAT fil, medvetet, så att BRF-131s redan verifierade
 * adress-CLI aldrig behöver röras eller riskera regression av detta arbete
 * (sprintuppdragets ABSOLUTA STOPPREGEL: "BRF-131:s address-runner får inte
 * byggas om i onödan"). Ett `--mode`-flagga på EN delad CLI hade krävt att
 * ändra en redan pilotverifierad, fungerande fil - detta är den mer
 * konservativa tolkningen av sprintuppdragets "eller motsvarande explicit
 * semantics".
 *
 * Samma tvåläges-mönster (dry-run/skarpt) och `--brf-ids`-scoping som
 * BRF-131/BRF-125.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094,
 * endast Postgres igång):
 *
 *   node dist/.../register-unit-reverification.cli.js --list --limit=25 --output=candidates.json
 *   node dist/.../register-unit-reverification.cli.js --dry-run --brf-ids=id1,id2,id3
 *   node dist/.../register-unit-reverification.cli.js --apply --brf-ids=id1,id2,id3
 *
 * `--apply` kräver `--brf-ids` (aldrig implicit) och tillåter högst
 * `MAX_BATCH_SIZE` mål per anrop.
 */
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function printReport(report: RegisterUnitRunReport): void {
  console.log(`\n=== BRF-132 (Run mode: REGISTER_UNIT) ${report.mode} ===`);
  console.log(`Mål: ${report.targets.length}`);
  for (const [outcome, count] of Object.entries(report.counts)) {
    console.log(`${outcome}: ${count}`);
  }
  console.log(`Tid: ${report.durationMs} ms`);
  console.log('\nPer BRF:');
  for (const r of report.results) {
    console.log(
      `  ${r.brfId} (${r.brfName}) [registerenheter: ${r.registerUnitsUsed.join(', ') || '-'}]: ${r.outcome}${r.applied ? ' [SKRIVEN]' : ''} - ${r.reason}`,
    );
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaService();
  await prisma.$connect();

  const logger = new Logger('RegisterUnitReverificationCli');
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
  const service = new RegisterUnitReverificationService(
    prisma,
    persistence,
    exceptionService,
    propertyLookup,
    reviewService,
  );

  try {
    if (hasFlag('list')) {
      const limitArg = parseArg('limit');
      const limit = limitArg ? Number(limitArg) : undefined;
      console.log(
        '=== BRF-132: register-unit eligibility-lista (READ-ONLY, 0 Lantmäteriet-anrop) ===',
      );
      const candidates = await service.findEligibleCandidates(limit);
      console.log(
        `Kandidater: ${candidates.length}${limit != null ? ` (kapat till limit=${limit})` : ''}`,
      );
      for (const c of candidates) {
        console.log(
          `  ${c.brfId} (${c.brfName}) - ${c.propertyCount} fastighet(er), ${c.buildingCount} byggnad(er), ${c.registerUnitCount} registerenhet(er)`,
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
      `=== BRF-132: ${apply ? 'SKARP KÖRNING' : 'DRY-RUN'} (register-unit) mot ${brfIds.length} explicit angivna BRF ===`,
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
