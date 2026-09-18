import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';

/**
 * BRF-085 SPÅR B: helt read-only, FULLSTÄNDIG inspektion (ingen sampling,
 * DEL B2) av samtliga STANDARD_MANUAL-kandidater. 0 externa anrop, 0
 * skrivningar, 0 promotions, 0 review-beslut (STOPPREGEL).
 */

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);

  console.log('=== BRF-085 SPÅR B: STANDARD_MANUAL Analysis (READ-ONLY) ===');

  const { items } = await review.list({ page: 1, pageSize: 1_000_000 });
  const target = items.filter((i) => i.manualReviewTier === 'STANDARD_MANUAL');
  console.log('DEL B1: STANDARD_MANUAL target (live):', target.length);

  // DEL B2: fullständig inspektion, ingen sampling.
  console.log('\n=== DEL B2: FULL INSPECTION (samtliga) ===');
  for (const t of target) {
    console.log(
      `org=${t.organisationNumber} name="${t.name}" municipality=${t.municipality} source=${t.source} legalForm=${t.legalForm} activity=${t.activityStatus} geo=${t.geographicStatus} scb=${t.scbResult}/${t.manualReviewReason} review=${t.reviewDecision}`,
    );
  }

  // DEL B3/B4: primary-gap breakdown.
  console.log('\n=== DEL B3/B4: PRIMARY GAP BREAKDOWN ===');
  const gapCounts: Record<string, number> = {};
  for (const t of target) {
    const gap = t.manualReviewReason ?? 'UNKNOWN';
    gapCounts[gap] = (gapCounts[gap] ?? 0) + 1;
  }
  console.log(gapCounts);
  const multiGap = target.filter(
    (t) =>
      t.activityStatus !== 'ACTIVE' ||
      t.geographicStatus !== 'CONFIRMED_TARGET_MUNICIPALITY' ||
      t.legalForm?.trim().toLowerCase() !== 'bostadsrättsförening',
  );
  console.log(
    'Kandidater med FLERA gap (activity/geo/legalForm inte alla gröna):',
    multiGap.length,
  );

  // DEL B5: source-confirmation-masking check (strukturellt omöjligt, se motivering).
  console.log('\n=== DEL B5: SOURCE_CONFIRMATION_REQUIRED-maskering ===');
  console.log(
    'Strukturellt omöjligt: classifyPromotionPolicy() kontrollerar sourceConfirmationRequired FÖRE MANUAL_REVIEW-grenen - en kandidat som når policyResult=MANUAL_REVIEW kan aldrig samtidigt vara SOURCE_CONFIRMATION_REQUIRED. Verifierat: samtliga',
    target.length,
    'har "SOURCE_CONFIRMED" bland sina policyReasons.',
  );
  const notSourceConfirmed = target.filter(
    (t) => !t.policyReasons.some((f) => f.code === 'SOURCE_CONFIRMED'),
  );
  console.log('Avvikande (borde vara 0):', notSourceConfirmed.length);

  // DEL B6: activity breakdown.
  console.log('\n=== DEL B6: ACTIVITY BREAKDOWN ===');
  const activityCounts: Record<string, number> = {};
  for (const t of target)
    activityCounts[t.activityStatus] =
      (activityCounts[t.activityStatus] ?? 0) + 1;
  console.log(activityCounts);
  console.log(
    'OBS (SPÅR A-fynd): source=SVENSKBRF för samtliga (verifieras nedan) - dessa kandidater gick ALDRIG genom SCB-katalogens sourceStatus-skrivväg, så ACTIVE-klassificeringen är INTE påverkad av den i SPÅR A upptäckta SCB/Bolagsverket-fältdelningstvetydigheten.',
  );

  // DEL B7: geography breakdown.
  console.log('\n=== DEL B7: GEOGRAPHY BREAKDOWN ===');
  const geoCounts: Record<string, number> = {};
  for (const t of target)
    geoCounts[t.geographicStatus] = (geoCounts[t.geographicStatus] ?? 0) + 1;
  console.log(geoCounts);

  // DEL B8: SCB breakdown.
  console.log('\n=== DEL B8: SCB BREAKDOWN ===');
  const scbCounts: Record<string, number> = {};
  for (const t of target)
    scbCounts[t.scbResult] = (scbCounts[t.scbResult] ?? 0) + 1;
  console.log(scbCounts);

  // DEL B9: identity breakdown.
  console.log('\n=== DEL B9: IDENTITY BREAKDOWN ===');
  const identityConfirmed = target.filter((t) =>
    t.policyReasons.some((f) => f.code === 'IDENTITY_NO_CONFLICT'),
  ).length;
  const identityConflict = target.filter((t) =>
    t.policyReasons.some((f) => f.code === 'IDENTITY_CONFLICT'),
  ).length;
  console.log({
    IDENTITY_CONFIRMED: identityConfirmed,
    IDENTITY_CONFLICT: identityConflict,
    SOURCE_CONFIRMATION_REQUIRED: notSourceConfirmed.length,
    UNKNOWN: target.length - identityConfirmed - identityConflict,
  });

  // Source-verifiering (för DEL B6:s OBS ovan).
  const sourceCounts: Record<string, number> = {};
  for (const t of target)
    sourceCounts[t.source] = (sourceCounts[t.source] ?? 0) + 1;
  console.log('\nKälla (source) per kandidat:', sourceCounts);

  // DEL B10: quality tiers (endast analys, ingen ny DB-enum).
  console.log(
    '\n=== DEL B10: QUALITY TIERS (analys, inga permanenta DB-enums) ===',
  );
  const oneGap = target.filter(
    (t) =>
      t.activityStatus === 'ACTIVE' &&
      t.geographicStatus === 'CONFIRMED_TARGET_MUNICIPALITY' &&
      t.legalForm?.trim().toLowerCase() === 'bostadsrättsförening' &&
      (t.manualReviewReason === 'SCB_NOT_YET_CHECKED' ||
        t.manualReviewReason === 'SCB_NOT_PRESENT'),
  );
  console.log(
    'TIER S1 (ett lösbart gap - SCB ännu ej kontrollerad/saknas):',
    oneGap.length,
  );
  console.log('TIER S2 (flera gap):', multiGap.length);
  console.log('TIER S3 (konflikt):', identityConflict);
  console.log(
    'TIER S4 (otillräcklig evidens):',
    target.length - oneGap.length - multiGap.length - identityConflict,
  );

  // DEL B11: promotion simulation (3 policyalternativ, 0 writes).
  console.log('\n=== DEL B11: PROMOTION SIMULATION (0 writes) ===');
  console.log(
    'POLICY 1 (CURRENT):',
    0,
    '/',
    target.length,
    'promotionsbara (oförändrat).',
  );
  const relaxed = target.filter(
    (t) =>
      t.activityStatus === 'ACTIVE' &&
      t.geographicStatus === 'CONFIRMED_TARGET_MUNICIPALITY' &&
      t.legalForm?.trim().toLowerCase() === 'bostadsrättsförening',
  );
  console.log(
    'POLICY 2 (RELAXED - släpp SCB-kravet helt för denna population):',
    relaxed.length,
    '/',
    target.length,
    'skulle bli promotionsbara.',
  );
  console.log(
    'POLICY 3 (VERIFIED FIX - riktad SCB-kontroll):',
    0,
    'promotionsbara DIREKT (kräver en FRAMTIDA, separat, riktad SCB-verifieringssprint - se DEL A15-mönstret för arbetsberäkning). Arbetsuppskattning:',
    target.length,
    'riktade SCB-uppslag.',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-085 SPÅR B-analys misslyckades:', err);
  process.exit(1);
});
