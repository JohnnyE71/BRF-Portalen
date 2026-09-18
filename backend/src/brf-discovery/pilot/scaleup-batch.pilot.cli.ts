import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-083 SPÅR A DEL A5/A7-A15: EN batch (--batch=N --size=25) av den
 * kontrollerade scale-up:en. Härleder MÅLPOPULATIONEN LIVE vid varje
 * körning (aldrig en frusen, hårdkodad lista) - en kandidat som driftat
 * sedan förra batchen (DEL A4/A9) syns då naturligt inte längre, ERSÄTTS
 * ALDRIG automatiskt med en annan för att "nå 25". Review (explicit,
 * per kandidat) körs FÖRST, sedan promotion (en per explicit anrop, samma
 * `CandidatePromotionService` som BRF-082 - DEL A11, ingen ny write-path).
 *
 * Körs via:
 *   node dist/src/brf-discovery/pilot/scaleup-batch.pilot.cli.js --batch=1 --size=25
 */

const REVIEW_REASON =
  'BRF-083 controlled scale-up: samtliga hard gates bekräftat gröna vid preflight (giltigt org.nr, juridisk form bekräftad Bostadsrättsförening, Bolagsverket ACTIVE, geografiskt verifierad målkommun, ingen identitetskonflikt, ingen befintlig registrering, Bolagsverkets identitetsverifiering bekräftad). SCB_STATUS_POPULATION_EXCLUDED (HIGH_CONFIDENCE_MANUAL) - blockerar enligt Policy C (BRF-080/081) inte en explicit godkänd kandidat. Evidens manuellt granskad i ett 30-kandidaters stickprov (DEL A6) innan scale-up påbörjades.';

function parseArg(name: string, fallback: number): number {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  const value = arg ? Number.parseInt(arg.split('=')[1], 10) : fallback;
  if (!Number.isFinite(value) || value < 1)
    throw new Error(`--${name} måste vara ett positivt heltal.`);
  return value;
}

async function main() {
  const batch = parseArg('batch', 1);
  const size = parseArg('size', 25);
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);
  const promotion = new CandidatePromotionService(prisma, candidates);

  console.log(`=== BRF-083 SPÅR A: BATCH ${batch} (size=${size}) ===`);

  const brfBefore = await prisma.brf.count();
  const goteborgBefore = await prisma.brf.count({
    where: { municipality: 'Göteborg' },
  });
  const countsBefore = await review.getCounts();

  // DEL A7: LIVE målpopulation - aldrig en frusen lista mellan batcher.
  const { items: all } = await review.list({ page: 1, pageSize: 1_000_000 });
  const target = all
    .filter(
      (i) =>
        i.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL' &&
        i.reviewDecision === 'NOT_REVIEWED',
    )
    .sort((a, b) => a.candidateId.localeCompare(b.candidateId));

  const start = (batch - 1) * size;
  const batchItems = target.slice(start, start + size);
  console.log(
    `Målpopulation (live, ej granskade HIGH_CONFIDENCE_MANUAL): ${target.length} - denna batch: ${batchItems.length} (index ${start}-${start + batchItems.length - 1})`,
  );

  if (batchItems.length === 0) {
    console.log('Inga kandidater kvar för denna batch - avslutar.');
    await prisma.$disconnect();
    return;
  }

  let created = 0;
  let alreadyRegistered = 0;
  let blocked = 0;
  let failed = 0;

  for (const [idx, item] of batchItems.entries()) {
    try {
      // DEL A5: explicit review PER kandidat.
      await review.review(
        item.candidateId,
        'APPROVE_FOR_PROMOTION',
        REVIEW_REASON,
        undefined,
      );
      // DEL A11: samma CandidatePromotionService, full omvärdering i transaktionen.
      const result = await promotion.promote(item.candidateId);
      const brfTotal = await prisma.brf.count();
      console.log(
        `Batch ${batch} ${idx + 1}/${batchItems.length}\tcandidate=${item.candidateId}\torg=${item.organisationNumber}\tresult=${result.outcome}\tbrfId=${result.brfId ?? '-'}\tblockReason=${result.blockReason ?? '-'}\tBrf-totalt-nu=${brfTotal}`,
      );
      if (result.outcome === 'CREATED') created += 1;
      else if (
        result.outcome === 'ALREADY_PROMOTED' ||
        result.outcome === 'ALREADY_REGISTERED'
      )
        alreadyRegistered += 1;
      else blocked += 1;
    } catch (err) {
      failed += 1;
      console.log(
        `Batch ${batch} ${idx + 1}/${batchItems.length}\tcandidate=${item.candidateId}\tresult=FAILED\terror=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const brfAfter = await prisma.brf.count();
  const goteborgAfter = await prisma.brf.count({
    where: { municipality: 'Göteborg' },
  });
  const countsAfter = await review.getCounts();
  const scbRow = await prisma.$queryRaw<
    { total_source_records: number | null }[]
  >`
    SELECT total_source_records FROM brf_population_discovery_run
    WHERE municipality_code = '1480' AND status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1
  `;
  const scbGoteborg = scbRow[0]?.total_source_records ?? 0;

  console.log(`\n=== DEL A9/A14: BATCH ${batch} RECONCILIATION ===`);
  console.log(
    'CREATED:',
    created,
    '| ALREADY_REGISTERED/PROMOTED:',
    alreadyRegistered,
    '| BLOCKED:',
    blocked,
    '| FAILED:',
    failed,
  );
  console.log(
    'Brf före:',
    brfBefore,
    '| Brf efter:',
    brfAfter,
    '| delta:',
    brfAfter - brfBefore,
    '(förväntat: ' + created + ')',
  );
  console.log(
    'Göteborg före:',
    goteborgBefore,
    '| Göteborg efter:',
    goteborgAfter,
    '| delta:',
    goteborgAfter - goteborgBefore,
  );
  console.log(
    'MANUAL_REVIEW före:',
    countsBefore.MANUAL_REVIEW,
    '| efter:',
    countsAfter.MANUAL_REVIEW,
    '| delta:',
    countsAfter.MANUAL_REVIEW - countsBefore.MANUAL_REVIEW,
  );
  console.log(
    'total (unresolved) före:',
    countsBefore.total,
    '| efter:',
    countsAfter.total,
    '| delta:',
    countsAfter.total - countsBefore.total,
  );

  console.log(
    `\n=== DEL A15: GÖTEBORG COVERAGE (uncapped, >100% är korrekt) ===`,
  );
  console.log(
    'Göteborg registrerade:',
    goteborgAfter,
    '| SCB-referens:',
    scbGoteborg,
    '| täckning:',
    scbGoteborg > 0
      ? `${((goteborgAfter / scbGoteborg) * 100).toFixed(1)}%`
      : 'n/a',
  );

  const duplicateCheck = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*) as count FROM (SELECT organisation_number FROM brf GROUP BY organisation_number HAVING COUNT(*) > 1) x
  `;
  console.log(
    '\nDuplicate org.nr-kontroll:',
    duplicateCheck[0].count.toString(),
    '(förväntat: 0)',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-083 SPÅR A batch misslyckades:', err);
  process.exit(1);
});
