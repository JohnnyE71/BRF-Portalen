import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BoardPersonIdentityReviewService } from '../board-person-identity-review.service';

/**
 * BRF-145 (Board Person Identity Review) — kontrollerad CLI för att
 * generera/synka granskningskön. Samma mönster som address-source-
 * conflict-review.cli.ts (BRF-145, Address Source Conflict Review, den
 * TIDIGARE, orelaterade sprinten):
 *
 *   node dist/src/external-sources/pilot/brf145-board-person-identity-review.cli.js --preview
 *   node dist/src/external-sources/pilot/brf145-board-person-identity-review.cli.js --sync
 *
 * `--preview` (STEG 9/18) gör 0 skrivningar - bygger kandidaterna och
 * skriver ut en sammanfattning (antal grupper/BRF/reason-fördelning/
 * population-fingerprint). `--sync` är den ENDA kommando som skapar/
 * superseder `BoardPersonIdentityReview`-rader. `--brf-ids=id1,id2` scopar
 * båda till en delmängd (STEG 18-piloten).
 */
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const service = new BoardPersonIdentityReviewService(prisma);
  const brfIdsArg = parseArg('brf-ids');
  const brfIds = brfIdsArg ? brfIdsArg.split(',').filter(Boolean) : undefined;

  try {
    if (hasFlag('preview')) {
      const { summary, candidates } = await service.previewCandidates(brfIds);
      console.log(
        '\n=== BRF-145 (Board Person Identity Review): previewCandidates() (READ-ONLY, 0 skrivningar) ===',
      );
      console.log(`Kandidatgrupper: ${summary.totalCandidateGroups}`);
      console.log(`Distinkta BRF: ${summary.totalBrf}`);
      console.log('Reason-kategorifördelning:');
      for (const [cat, count] of Object.entries(summary.reasonCategoryCounts)) {
        console.log(`  ${cat}: ${count}`);
      }
      console.log(`Population-fingerprint: ${summary.populationFingerprint}`);
      for (const c of candidates) {
        console.log(
          `  - ${c.brfId} / "${c.candidatePersonKey}" (${c.boardMemberIds.length} rader, ${c.roleConflictCategory})`,
        );
      }
      return;
    }

    if (hasFlag('sync')) {
      const result = await service.syncReviewQueue(brfIds);
      console.log(
        '\n=== BRF-145 (Board Person Identity Review): syncReviewQueue() (SKARP KÖRNING) ===',
      );
      console.log(`Skannade BRF: ${result.scanned}`);
      console.log(`Kandidatgrupper hittade: ${result.candidateGroupsFound}`);
      console.log(`Nya OPEN-granskningsobjekt: ${result.created}`);
      console.log(
        `Superseded (ändrad grupp sedan senast): ${result.superseded}`,
      );
      console.log(
        `Suppressed (identisk med ett tidigare terminalt beslut): ${result.suppressed}`,
      );
      console.log(
        `Oförändrade (redan kända, samma fingerprint): ${result.unchanged}`,
      );
      return;
    }

    console.log(
      'Ange --preview (read-only) eller --sync (skarp körning). Valfritt: --brf-ids=id1,id2.',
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
