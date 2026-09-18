import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-087A DEL 1-4: HELT READ-ONLY. Fryser (live query, ALDRIG ett
 * hårdkodat urval från en tidigare sprint) HELA den nuvarande
 * HIGH_CONFIDENCE_MANUAL-populationen (väntad referens: 32, resultatet av
 * BRF-086:s riktade SCB-verifiering). Rapporterar separat de två explicit
 * kända EXKLUDERADE kandidaterna (SCB_OTHER_MUNICIPALITY/SCB_NOT_PRESENT,
 * BRF-086 DEL B4) - dessa ska INTE ingå i promotion-target. Kör därefter
 * full, individuell preflight (samma sharp-gate-utvärdering som den skarpa
 * promotion-vägen, via `CandidatePromotionService.dryRun()`) på samtliga
 * frusna kandidater och klassificerar var och en
 * APPROVE_FOR_PROMOTION/KEEP_MANUAL_REVIEW/BLOCK (DEL 3/4) - full
 * inspektion, ingen sampling (populationen är bara 32).
 */

const KNOWN_EXCLUDED_ORG_NUMBERS = [
  '7696262836', // Brf Betula i Kungsbacka - SCB_OTHER_MUNICIPALITY -> BLOCKED_MUNICIPALITY_MISMATCH
  '7164082302', // Brf Swedish Building Company - SCB_NOT_PRESENT -> kvar MANUAL_REVIEW/STANDARD_MANUAL
];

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
    '=== BRF-087A DEL 1: FREEZE TARGET (live HIGH_CONFIDENCE_MANUAL) ===',
  );
  const { items: all } = await review.list({ page: 1, pageSize: 1_000_000 });
  const target = all.filter(
    (i) => i.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL',
  );
  console.log(
    'HIGH_CONFIDENCE_MANUAL (live):',
    target.length,
    '(förväntad referens: 32)',
  );

  console.log('\n=== DEL 2: EXPLICIT EXCLUSIONS ===');
  for (const orgNr of KNOWN_EXCLUDED_ORG_NUMBERS) {
    const item = all.find((i) => i.organisationNumber === orgNr);
    if (!item) {
      console.log(
        `org=${orgNr}: EJ HITTAD i den olösta kön (redan länkad/borta?)`,
      );
      continue;
    }
    console.log(
      `org=${orgNr} name="${item.name}" municipality=${item.municipality} policy=${item.policyResult}/${item.blockedReason ?? item.manualReviewTier ?? ''} scbResult=${item.scbResult}`,
    );
  }
  const inTargetByMistake = target.filter((t) =>
    KNOWN_EXCLUDED_ORG_NUMBERS.includes(t.organisationNumber ?? ''),
  );
  console.log(
    'Kontroll - exkluderade kandidater felaktigt i target:',
    inTargetByMistake.length,
    '(förväntat: 0)',
  );

  console.log(
    '\n=== DEL 3/4: FULL REVIEW + KLASSIFICERING (32/32, ingen sampling) ===',
  );
  const approved: typeof target = [];
  const keepReview: typeof target = [];
  const blockList: typeof target = [];

  for (const [idx, item] of target.entries()) {
    console.log(
      `\n[${idx + 1}/${target.length}] candidateId=${item.candidateId} org=${item.organisationNumber} name="${item.name}"`,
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
    console.log('  facts:');
    for (const f of item.policyReasons) console.log(`    - ${f.label}`);

    const dryRunResult = await promotion.dryRun(item.candidateId);
    console.log(
      `  DRYRUN=${dryRunResult.outcome} blockReason=${dryRunResult.blockReason ?? '-'}`,
    );

    // Alla explicita DEL 3-kriterier uttrycks redan mekaniskt av
    // `manualReviewTier==='HIGH_CONFIDENCE_MANUAL'` (SCB_STATUS_POPULATION_
    // EXCLUDED, ACTIVE, CONFIRMED_TARGET_MUNICIPALITY, ingen identitetskonflikt,
    // källbekräftad identitet, giltigt org.nr, ingen befintlig registrering -
    // se classifyPromotionPolicy()) - ett live omderiverat resultat är
    // SJÄLVA re-verifieringen (inte en cachad slutsats från BRF-086).
    if (
      item.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL' &&
      dryRunResult.outcome === 'BLOCKED' &&
      dryRunResult.blockReason === 'NOT_APPROVED_FOR_PROMOTION'
    ) {
      console.log('  REVIEW RESULT: APPROVE_FOR_PROMOTION');
      approved.push(item);
    } else if (
      dryRunResult.outcome === 'ALREADY_PROMOTED' ||
      dryRunResult.outcome === 'ALREADY_REGISTERED'
    ) {
      console.log(
        '  REVIEW RESULT: BLOCK (redan promoverad/registrerad sedan BRF-086)',
      );
      blockList.push(item);
    } else if (item.manualReviewTier !== 'HIGH_CONFIDENCE_MANUAL') {
      console.log(
        '  REVIEW RESULT: KEEP_MANUAL_REVIEW (har driftat sedan BRF-086)',
      );
      keepReview.push(item);
    } else {
      console.log(
        `  REVIEW RESULT: BLOCK (oväntad dryRun-avvikelse: ${dryRunResult.outcome}/${dryRunResult.blockReason})`,
      );
      blockList.push(item);
    }
  }

  console.log('\n=== DEL 4: SUMMARY ===');
  console.log('APPROVE_FOR_PROMOTION:', approved.length, '(förväntat: 32)');
  console.log('KEEP_MANUAL_REVIEW:', keepReview.length, '(förväntat: 0)');
  console.log('BLOCK:', blockList.length, '(förväntat: 0)');

  console.log(
    '\n=== Kandidat-ID + org.nr (för DEL 5/7/9-referens, sorterat på org.nr) ===',
  );
  const sorted = [...approved].sort((a, b) =>
    (a.organisationNumber ?? '').localeCompare(b.organisationNumber ?? ''),
  );
  for (const item of sorted) {
    console.log(
      `${item.candidateId}\t${item.organisationNumber}\t${item.name}\t${item.municipality}`,
    );
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087A freeze/review misslyckades:', err);
  process.exit(1);
});
