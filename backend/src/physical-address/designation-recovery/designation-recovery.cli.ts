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
import {
  createLantmaterietAddressLookup,
  createLantmaterietPropertyLookup,
} from '../physical-address.module';
import { createFastighetsindelningDesignationLookup } from './designation-recovery.module';
import {
  DesignationRecoveryService,
  DesignationRecoveryRunReport,
} from './designation-recovery.service';

/**
 * BRF-125 STEG 9/11 — kontrollerad, produktions-CLI för fastighetsbeteckning
 * → registerenhet-recovery. INTE en `.pilot.cli.ts` (BRF-084A-namngivningen
 * för engångsprober) - detta är den faktiska, återanvändbara vägen för
 * kontrollerad, chunkad population, avsedd att köras om vid behov.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094,
 * endast Postgres igång):
 *
 *   node dist/src/physical-address/designation-recovery/designation-recovery.cli.js --dry-run
 *   node dist/src/physical-address/designation-recovery/designation-recovery.cli.js --populate --brf-ids=id1,id2,id3
 *   node dist/src/physical-address/designation-recovery/designation-recovery.cli.js --dry-run --output=report.json
 *
 * VIKTIG PRINCIP (sprintuppdraget): utan `--brf-ids` körs mot HELA det
 * aktuella kandidatunderlaget (alla BRF:er med en extraherad fastighets-
 * beteckning) - `--brf-ids` finns för att köra i kontrollerade, mindre
 * chunkar (samma princip som BRF-119/120B:s populationskörningar).
 */
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function printReport(
  label: string,
  report: DesignationRecoveryRunReport,
): void {
  console.log(`\n=== ${label} ===`);
  console.log(`TOTAL: ${report.results.length}`);
  for (const [outcome, count] of Object.entries(report.counts)) {
    console.log(`${outcome}: ${count}`);
  }
  console.log(`ELIGIBLE_FOR_POPULATION: ${report.eligibleForPopulationCount}`);
  console.log(`POPULATED (VERIFIED): ${report.populatedCount}`);
  console.log(
    `  varav med minst en adress: ${report.chainStats.populatedWithAddress}`,
  );
  console.log(
    `  varav med minst en byggnad: ${report.chainStats.populatedWithBuilding}`,
  );
}

async function main(): Promise<void> {
  const dryRun = !hasFlag('populate');
  console.log(
    `=== BRF-125: fastighetsbeteckning → registerenhet (${dryRun ? 'DRY-RUN, 0 databasskrivningar' : 'SKARP POPULATION'}) ===`,
  );

  const brfIdsArg = parseArg('brf-ids');
  const filterBrfIds = brfIdsArg
    ? brfIdsArg
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  if (filterBrfIds) {
    console.log(`Begränsat till ${filterBrfIds.length} angivna BRF-id:n.`);
  } else {
    console.log(
      'Inget --brf-ids angivet - kör mot HELA det aktuella kandidatunderlaget.',
    );
  }

  const prisma = new PrismaService();
  await prisma.$connect();

  const logger = new Logger('DesignationRecoveryCli');
  const addressLookup = createLantmaterietAddressLookup(process.env, logger);
  const propertyLookup = createLantmaterietPropertyLookup(process.env, logger);
  const designationLookup = createFastighetsindelningDesignationLookup(
    process.env,
    logger,
  );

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
  const recovery = new DesignationRecoveryService(
    prisma,
    persistence,
    designationLookup,
  );

  try {
    const report = dryRun
      ? await recovery.runDryRun(filterBrfIds)
      : await recovery.runPopulation(filterBrfIds);

    printReport(dryRun ? 'DRY-RUN-RESULTAT' : 'POPULATIONSRESULTAT', report);

    console.log(
      dryRun
        ? '\nDB-writes: 0 (dry-run gör varken provenance- eller identitetsskrivningar).'
        : `\nDB-writes: 1 PropertyDesignationLookup-rad per kandidat (append-only) + fysisk identitet för varje faktiskt populerad BRF.`,
    );

    const outputPath = parseArg('output');
    if (outputPath) {
      writeFileSync(outputPath, JSON.stringify(report, null, 2));
      console.log(`\nFullständig rapport skriven till ${outputPath}.`);
    }
    console.log('\nRESULTAT: KLART');
  } finally {
    await prisma.$disconnect();
  }
}

void main();
