import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-083 SPÅR A DEL A1/A3/A4/A6: HELT READ-ONLY. Fryser LIVE
 * målpopulationen (HIGH_CONFIDENCE_MANUAL, ej redan registrerad/
 * promoverad), kör preflight (READY_FOR_REVIEW/ALREADY_REGISTERED/
 * BLOCKED_STATE_CHANGED) på HELA populationen, och skriver ut ett nytt,
 * deterministiskt 30-kandidatsstickprov (skilt från BRF-081/082s
 * tidigare stickprov) för manuell granskning FÖRE scale-up.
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

  console.log('=== BRF-083 SPÅR A: SCALE-UP PREFLIGHT (READ-ONLY) ===');

  const { items: all } = await review.list({ page: 1, pageSize: 1_000_000 });
  const target = all.filter(
    (i) => i.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL',
  );
  console.log(
    'DEL A1: HIGH_CONFIDENCE_MANUAL target (live):',
    target.length,
    '(BRF-082 referens: 255)',
  );

  const sorted = [...target].sort((a, b) =>
    a.candidateId.localeCompare(b.candidateId),
  );

  console.log('\n=== DEL A3: FULL PREFLIGHT (samtliga) ===');
  let ready = 0;
  let alreadyRegistered = 0;
  let blockedStateChanged = 0;
  const blockedDetails: {
    candidateId: string;
    org: string | null;
    name: string;
    reason: string | null;
  }[] = [];
  for (const item of sorted) {
    const dryRunResult = await promotion.dryRun(item.candidateId);
    if (
      dryRunResult.outcome === 'ALREADY_REGISTERED' ||
      dryRunResult.outcome === 'ALREADY_PROMOTED'
    ) {
      alreadyRegistered += 1;
    } else if (
      dryRunResult.outcome === 'BLOCKED' &&
      dryRunResult.blockReason === 'NOT_APPROVED_FOR_PROMOTION'
    ) {
      ready += 1;
    } else if (dryRunResult.outcome === 'WOULD_PROMOTE') {
      ready += 1;
    } else {
      blockedStateChanged += 1;
      blockedDetails.push({
        candidateId: item.candidateId,
        org: item.organisationNumber,
        name: item.name,
        reason: dryRunResult.blockReason,
      });
    }
  }
  console.log('READY_FOR_REVIEW:', ready);
  console.log('ALREADY_REGISTERED/ALREADY_PROMOTED:', alreadyRegistered);
  console.log(
    'BLOCKED_STATE_CHANGED:',
    blockedStateChanged,
    '(DEL A4: dessa exkluderas, ERSÄTTS ALDRIG automatiskt)',
  );
  for (const b of blockedDetails)
    console.log(
      `  DRIFT: candidateId=${b.candidateId} org=${b.org} name="${b.name}" reason=${b.reason}`,
    );

  console.log(
    '\n=== DEL A6: NYTT KVALITETSSTICKPROV (minst 30, deterministisk stride, skilt från BRF-081/082) ===',
  );
  const readyItems = sorted.filter(
    (item) => !blockedDetails.some((b) => b.candidateId === item.candidateId),
  );
  const sampleSize = Math.min(30, readyItems.length);
  const stride =
    readyItems.length > sampleSize
      ? Math.floor(readyItems.length / sampleSize)
      : 1;
  // Startindex 1 istället för 0 - garanterar ett ANNAT, delvis förskjutet
  // stickprov än BRF-081/082s tidigare stickprov ur samma sorterade lista.
  const startOffset = stride > 1 ? 1 : 0;
  const finalSample = readyItems
    .filter((_, i) => i >= startOffset && (i - startOffset) % stride === 0)
    .slice(0, sampleSize);
  console.log('Samplestorlek:', finalSample.length);
  for (const [idx, item] of finalSample.entries()) {
    console.log(
      `\n[${idx + 1}/${finalSample.length}] org=${item.organisationNumber} name="${item.name}" municipality=${item.municipality}`,
    );
    console.log(
      `  legalForm="${item.legalForm}" activity=${item.activityStatus} geo=${item.geographicStatus} scb=${item.scbResult}`,
    );
    console.log(
      `  scbDetail="${item.scbDetail}" source=${item.source} latestEvidenceAt=${item.latestEvidenceAt}`,
    );
  }

  console.log(
    '\n=== Fullständig, sorterad ready-lista (för batchindexering DEL A7) ===',
  );
  console.log('Antal ready:', readyItems.length);
  console.log(readyItems.map((i) => i.candidateId).join(','));

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-083 SPÅR A preflight misslyckades:', err);
  process.exit(1);
});
