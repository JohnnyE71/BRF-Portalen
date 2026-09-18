import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AddressSourceConflictReviewService } from './address-source-conflict-review.service';

/**
 * BRF-145 STEG 34 — kontrollerad, produktions-CLI för att upptäcka och
 * registrera genuina, kvarvarande adresskällkonflikter (BRF-post vs
 * Bolagsverket) som granskningsobjekt. Detta är den ENDA avsiktliga
 * live-datamutationen i BRF-145 - samtliga 84/26/58-siffror i sprintens
 * analys är annars rena, read-only klassificeringar.
 *
 *   node dist/src/physical-address/address-source-conflict-review/address-source-conflict-review.cli.js --preview
 *   node dist/src/physical-address/address-source-conflict-review/address-source-conflict-review.cli.js --discover
 *
 * `--preview` (STEG 34: "Före creation: frys target set, dry-run count,
 * fingerprint count, duplicate check") gör 0 skrivningar. `--discover` är
 * det enda kommando som skapar/superseder `AddressSourceConflictReview`-rader
 * - alltid mot HELA den aktuella no-row-populationen (ingen `--brf-ids`-
 * begränsning här; en riktad omkörning för enstaka BRF görs i så fall via
 * servicens egna, testade metoder direkt, inte denna CLI).
 */
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const service = new AddressSourceConflictReviewService(prisma);

  try {
    if (hasFlag('preview')) {
      const result = await service.previewConflicts();
      console.log(
        '\n=== BRF-145: previewConflicts() (READ-ONLY, 0 skrivningar) ===',
      );
      console.log(
        `Skannade BRF (utan physical-identity-rad): ${result.scanned}`,
      );
      console.log(
        `Genuina adresskällkonflikter hittade: ${result.conflicts.length}`,
      );
      for (const c of result.conflicts) {
        console.log(`  - ${c.brfId}: ${c.conflictReason}`);
      }
      return;
    }

    if (hasFlag('discover')) {
      const result = await service.discoverConflicts();
      console.log('\n=== BRF-145: discoverConflicts() (SKARP KÖRNING) ===');
      console.log(
        `Skannade BRF (utan physical-identity-rad): ${result.scanned}`,
      );
      console.log(
        `Genuina adresskällkonflikter hittade: ${result.conflictsFound}`,
      );
      console.log(
        `Nya OPEN-granskningsobjekt: ${result.created - result.superseded}`,
      );
      console.log(
        `Superseded (ändrad konflikt sedan senast): ${result.superseded}`,
      );
      console.log(
        `Oförändrade (redan kända, samma fingerprint): ${result.unchanged}`,
      );
      return;
    }

    console.log(
      'Ange --preview (read-only) eller --discover (skarp körning som skapar granskningsobjekt).',
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
