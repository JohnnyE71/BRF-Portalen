import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-082 DEL 1/2: HELT READ-ONLY. Återskapar EXAKT samma deterministiska
 * 20-kandidatsurval som BRF-081 DEL 18 (stride-sampling ur
 * HIGH_CONFIDENCE_MANUAL, sorterat på candidateId) - genererar INGET nytt
 * urval. Kör därefter preflight (samma sharp-gate-utvärdering som den
 * skarpa promotion-vägen, via `CandidatePromotionService.dryRun()`) på
 * samtliga 20 och skriver ut full evidens per kandidat för mänsklig
 * granskning (DEL 3/4).
 */
async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);
  const promotion = new CandidatePromotionService(prisma, candidates);

  console.log(
    '=== BRF-082 DEL 1: FREEZE PILOT POPULATION (reproducerad från BRF-081 DEL 18) ===',
  );

  const { items: all } = await review.list({ page: 1, pageSize: 1_000_000 });
  const highConfidence = all.filter(
    (i) => i.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL',
  );
  console.log(
    'HIGH_CONFIDENCE_MANUAL totalt (live):',
    highConfidence.length,
    '(BRF-081 referens: 275)',
  );

  const sorted = [...highConfidence].sort((a, b) =>
    a.candidateId.localeCompare(b.candidateId),
  );
  const pilotSize = Math.min(20, sorted.length);
  const stride =
    sorted.length > pilotSize ? Math.floor(sorted.length / pilotSize) : 1;
  const pilot = sorted.filter((_, i) => i % stride === 0).slice(0, pilotSize);

  console.log('Pilotpopulation (samma deterministiska urval):', pilot.length);

  console.log('\n=== DEL 2: PILOT PREFLIGHT (per kandidat) ===');
  let readyCount = 0;
  let blockedCount = 0;
  let alreadyRegisteredCount = 0;
  for (const [idx, item] of pilot.entries()) {
    const dryRunResult = await promotion.dryRun(item.candidateId);
    console.log(
      `\n[${idx + 1}/${pilot.length}] candidateId=${item.candidateId} org=${item.organisationNumber} name="${item.name}"`,
    );
    console.log(
      `  municipality=${item.municipality} legalForm="${item.legalForm}" activity=${item.activityStatus} geo=${item.geographicStatus}`,
    );
    console.log(`  scbResult=${item.scbResult} scbDetail="${item.scbDetail}"`);
    console.log(
      `  source=${item.source} latestEvidenceAt=${item.latestEvidenceAt}`,
    );
    console.log(
      `  policyResult=${item.policyResult} manualReviewTier=${item.manualReviewTier}`,
    );
    console.log(`  promotionReviewDecision (nuvarande)=${item.reviewDecision}`);
    console.log(`  facts:`);
    for (const f of item.policyReasons) console.log(`    - ${f.label}`);
    // DEL 2: "READY_FOR_REVIEW" = samtliga hard gates FÖRUTOM review-
    // godkännandet är gröna (dryRun ger BLOCKED/NOT_APPROVED_FOR_PROMOTION
    // eftersom INGEN av dessa 20 ännu granskats, DEL 3/4 kommer separat) -
    // varje ANNAN BLOCKED-orsak betyder att kandidaten genuint driftat
    // sedan BRF-081 och ska exkluderas, ALDRIG ersättas automatiskt.
    let preflightVerdict: 'READY_FOR_REVIEW' | 'BLOCKED' | 'ALREADY_REGISTERED';
    if (
      dryRunResult.outcome === 'ALREADY_REGISTERED' ||
      dryRunResult.outcome === 'ALREADY_PROMOTED'
    ) {
      preflightVerdict = 'ALREADY_REGISTERED';
    } else if (
      dryRunResult.outcome === 'BLOCKED' &&
      dryRunResult.blockReason === 'NOT_APPROVED_FOR_PROMOTION'
    ) {
      preflightVerdict = 'READY_FOR_REVIEW';
    } else if (dryRunResult.outcome === 'WOULD_PROMOTE') {
      preflightVerdict = 'READY_FOR_REVIEW';
    } else {
      preflightVerdict = 'BLOCKED';
    }
    console.log(
      `  PREFLIGHT: ${preflightVerdict} (dryRun=${dryRunResult.outcome} blockReason=${dryRunResult.blockReason ?? '-'})`,
    );

    if (preflightVerdict === 'READY_FOR_REVIEW') readyCount += 1;
    else if (preflightVerdict === 'ALREADY_REGISTERED')
      alreadyRegisteredCount += 1;
    else blockedCount += 1;
  }

  console.log('\n=== DEL 2: SUMMARY ===');
  console.log('READY_FOR_REVIEW:', readyCount, '(förväntat: 20)');
  console.log('BLOCKED:', blockedCount);
  console.log('ALREADY_REGISTERED/ALREADY_PROMOTED:', alreadyRegisteredCount);

  console.log('\n=== Kandidat-ID + org.nr (för DEL 4/19/23-referens) ===');
  for (const item of pilot)
    console.log(
      `${item.candidateId}\t${item.organisationNumber}\t${item.name}`,
    );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-082 freeze/preflight misslyckades:', err);
  process.exit(1);
});
