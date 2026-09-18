import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import {
  PromotionReviewService,
  PromotionReviewQueueItem,
} from '../promotion-review.service';

/**
 * BRF-081 DEL 6/17/18/23-28: HELT READ-ONLY rapport - kör den delade
 * `PromotionReviewService` (SAMMA kod som backend-kön, DEL 1: "ingen
 * duplicerad logik i CLI") över ALLA olösta kandidater, globalt och per
 * kommun. 0 writes, 0 externa anrop (STOPPREGEL).
 *
 * Körs via:
 *   npm run build && node dist/src/brf-discovery/pilot/promotion-policy-report.pilot.cli.js
 */

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);

  console.log('=== BRF-081: Promotion Policy Report (READ-ONLY) ===');

  const { items: all, total } = await review.list({
    page: 1,
    pageSize: 1_000_000,
  });
  console.log(
    '\n=== DEL 6: POLICY RESULT - GLOBALT (samtliga olösta kandidater) ===',
  );
  console.log('Totalt:', total);
  const globalCounts = { AUTO_READY: 0, MANUAL_REVIEW: 0, BLOCKED: 0 };
  for (const item of all) globalCounts[item.policyResult] += 1;
  for (const [k, v] of Object.entries(globalCounts))
    console.log(`  ${k}: ${v} (${pct(v, total)})`);

  console.log('\n=== DEL 6: BLOCKED - fördelning per orsak ===');
  const blockedReasonCounts = new Map<string, number>();
  for (const item of all) {
    if (item.policyResult !== 'BLOCKED') continue;
    const key = item.blockedReason ?? 'OKÄND';
    blockedReasonCounts.set(key, (blockedReasonCounts.get(key) ?? 0) + 1);
  }
  for (const [reason, count] of [...blockedReasonCounts.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${reason}: ${count}`);
  }

  console.log('\n=== DEL 6: MANUAL_REVIEW - fördelning per SCB-orsak/tier ===');
  const manualReasonCounts = new Map<string, number>();
  const manualTierCounts = new Map<string, number>();
  for (const item of all) {
    if (item.policyResult !== 'MANUAL_REVIEW') continue;
    manualReasonCounts.set(
      item.manualReviewReason ?? 'OKÄND',
      (manualReasonCounts.get(item.manualReviewReason ?? 'OKÄND') ?? 0) + 1,
    );
    manualTierCounts.set(
      item.manualReviewTier ?? 'OKÄND',
      (manualTierCounts.get(item.manualReviewTier ?? 'OKÄND') ?? 0) + 1,
    );
  }
  for (const [reason, count] of manualReasonCounts)
    console.log(`  reason=${reason}: ${count}`);
  for (const [tier, count] of manualTierCounts)
    console.log(`  tier=${tier}: ${count}`);

  const municipalityGroups = new Map<string, PromotionReviewQueueItem[]>();
  for (const item of all) {
    const key = item.municipality ?? '(okänd kommun)';
    const list = municipalityGroups.get(key) ?? [];
    list.push(item);
    municipalityGroups.set(key, list);
  }

  console.log('\n=== DEL 6: PER KOMMUN (samtliga) ===');
  for (const [muni, items] of [...municipalityGroups.entries()].sort(
    (a, b) => b[1].length - a[1].length,
  )) {
    const c = { AUTO_READY: 0, MANUAL_REVIEW: 0, BLOCKED: 0 };
    for (const item of items) c[item.policyResult] += 1;
    console.log(
      `  ${muni}: total=${items.length} AUTO_READY=${c.AUTO_READY} MANUAL_REVIEW=${c.MANUAL_REVIEW} BLOCKED=${c.BLOCKED}`,
    );
  }

  console.log(
    '\n=== DEL 23: MÖLNDAL (verifiera fortsatt BLOCKED, ingen lösare query) ===',
  );
  const molndal = municipalityGroups.get('Mölndal') ?? [];
  console.log(
    'Mölndal totalt:',
    molndal.length,
    '- samtliga BLOCKED?',
    molndal.every((i) => i.policyResult === 'BLOCKED'),
  );
  for (const item of molndal)
    console.log(
      `  org=${item.organisationNumber} name="${item.name}" policy=${item.policyResult} reason=${item.blockedReason}`,
    );

  console.log(
    '\n=== DEL 24: PARTILLE (samma delade kriterier, ingen speciallogik) ===',
  );
  const partille = municipalityGroups.get('Partille') ?? [];
  const partilleCounts = { AUTO_READY: 0, MANUAL_REVIEW: 0, BLOCKED: 0 };
  for (const item of partille) partilleCounts[item.policyResult] += 1;
  console.log('Partille totalt:', partille.length, partilleCounts);

  console.log(
    '\n=== DEL 25: SCB_OTHER_MUNICIPALITY (BLOCKED_MUNICIPALITY_MISMATCH via SCB) ===',
  );
  const scbOtherMuni = all.filter(
    (i) => i.scbResult === 'SCB_OTHER_MUNICIPALITY',
  );
  console.log('Antal:', scbOtherMuni.length);
  for (const item of scbOtherMuni.slice(0, 30)) {
    console.log(
      `  org=${item.organisationNumber} name="${item.name}" municipality=${item.municipality} scbDetail="${item.scbDetail}"`,
    );
  }

  console.log(
    '\n=== DEL 26: SCB_NOT_PRESENT (endast MANUAL_REVIEW om övriga gates gröna) ===',
  );
  const scbNotPresent = all.filter((i) => i.scbResult === 'SCB_NOT_PRESENT');
  const scbNotPresentManual = scbNotPresent.filter(
    (i) => i.policyResult === 'MANUAL_REVIEW',
  );
  const scbNotPresentBlocked = scbNotPresent.filter(
    (i) => i.policyResult === 'BLOCKED',
  );
  console.log(
    'Totalt SCB_NOT_PRESENT:',
    scbNotPresent.length,
    '- MANUAL_REVIEW:',
    scbNotPresentManual.length,
    '- BLOCKED (annan gate röd):',
    scbNotPresentBlocked.length,
  );

  console.log('\n=== DEL 27: FETCH_ERROR / BLOCKED_VERIFICATION_ERROR ===');
  const fetchErrorBlocked = all.filter(
    (i) => i.blockedReason === 'BLOCKED_VERIFICATION_ERROR',
  );
  console.log(
    'Antal (0 implicit ACTIVE, se promotion-policy-signals.ts DEL 26-kommentar för känd begränsning kring FETCH_ERROR vs NOT_YET_CHECKED):',
    fetchErrorBlocked.length,
  );

  console.log(
    '\n=== DEL 19: SOURCE_CONFIRMATION_REQUIRED (BLOCKED_SOURCE_CONFIRMATION) ===',
  );
  const sourceConfirmation = all.filter(
    (i) => i.blockedReason === 'SOURCE_CONFIRMATION_REQUIRED',
  );
  console.log(
    'Antal (BRF-076/077 referens: ca 25):',
    sourceConfirmation.length,
  );

  // DEL 16: HIGH_CONFIDENCE_MANUAL.
  console.log('\n=== DEL 16: HIGH_CONFIDENCE_MANUAL ===');
  const highConfidence = all.filter(
    (i) => i.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL',
  );
  console.log('Antal:', highConfidence.length);

  // DEL 17: kvalitetsstickprov (minst 50 MANUAL_REVIEW eller samtliga).
  console.log(
    '\n=== DEL 17: QUALITY SAMPLE (MANUAL_REVIEW, deterministisk stride, minst 50) ===',
  );
  const manualReview = all
    .filter((i) => i.policyResult === 'MANUAL_REVIEW')
    .sort((a, b) => a.candidateId.localeCompare(b.candidateId));
  const sampleSize = Math.min(50, manualReview.length);
  const stride =
    manualReview.length > sampleSize
      ? Math.floor(manualReview.length / sampleSize)
      : 1;
  const qualitySample = manualReview
    .filter((_, i) => i % stride === 0)
    .slice(0, sampleSize);
  console.log(
    'Samplestorlek:',
    qualitySample.length,
    'av',
    manualReview.length,
    'MANUAL_REVIEW totalt',
  );
  for (const item of qualitySample) {
    console.log(
      `  org=${item.organisationNumber} name="${item.name}" municipality=${item.municipality} legalForm="${item.legalForm}" activity=${item.activityStatus} geo=${item.geographicStatus} scb=${item.scbResult} tier=${item.manualReviewTier}`,
    );
  }

  // DEL 18: BRF-082 pilotkandidater - max 20, deterministisk stride, från HIGH_CONFIDENCE_MANUAL.
  console.log(
    '\n=== DEL 18: BRF-082 PILOTKANDIDATER (max 20, deterministisk stride ur HIGH_CONFIDENCE_MANUAL) ===',
  );
  const sortedHighConfidence = [...highConfidence].sort((a, b) =>
    a.candidateId.localeCompare(b.candidateId),
  );
  const pilotSize = Math.min(20, sortedHighConfidence.length);
  const pilotStride =
    sortedHighConfidence.length > pilotSize
      ? Math.floor(sortedHighConfidence.length / pilotSize)
      : 1;
  const pilotCandidates = sortedHighConfidence
    .filter((_, i) => i % pilotStride === 0)
    .slice(0, pilotSize);
  console.log('Antal valda:', pilotCandidates.length);
  for (const item of pilotCandidates)
    console.log(
      `  org=${item.organisationNumber} name="${item.name}" municipality=${item.municipality}`,
    );

  // DEL 28: simulation - AUTO_READY (redan promotion-ready utan mänsklig åtgärd) per kommun.
  console.log(
    '\n=== DEL 28: SIMULATION (AUTO_READY per kommun, read-only) ===',
  );
  for (const [muni, items] of municipalityGroups) {
    const autoReady = items.filter(
      (i) => i.policyResult === 'AUTO_READY',
    ).length;
    if (autoReady > 0) console.log(`  ${muni}: ${autoReady} AUTO_READY`);
  }
  const totalAutoReady = all.filter(
    (i) => i.policyResult === 'AUTO_READY',
  ).length;
  console.log(
    'Totalt AUTO_READY (hypotetisk, ingen skrivning gjord):',
    totalAutoReady,
  );

  console.log('\n=== SLUT (0 writes, 0 externa anrop) ===');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-081 policyrapport misslyckades:', err);
  process.exit(1);
});
