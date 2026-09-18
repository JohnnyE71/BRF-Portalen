import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { CandidatePromotionService } from '../candidate-promotion.service';
import { ScbBusinessRegistryClient } from '../../scb-business-registry/scb-business-registry-client';
import { loadScbBusinessRegistryConfig } from '../../scb-business-registry/config/scb-business-registry-config';

/**
 * BRF-086 SPÅR B: riktad SCB-verifiering av EXAKT target-populationen
 * (STANDARD_MANUAL, DEL B1 fryst lista). Återanvänder `ScbDiscrepancyService.
 * checkOrganisation()` OFÖRÄNDRAT (samma mekanism som BRF-080) - skriver
 * UTESLUTANDE en ny `ScbPopulationDiscrepancyCheck`-rad, RÖR ALDRIG
 * `BrfCandidate.sourceStatus` (DEL B5: strukturellt omöjligt att detta
 * senare feltolkas som Bolagsverket-aktivitet, eftersom det är en helt
 * separat tabell/modell). 0 Candidate-promotions, 0 review-godkännanden
 * (DEL B9/STOPPREGEL) - ENDAST rapport + dry-run.
 */

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );

  console.log('=== BRF-086 SPÅR B: STANDARD_MANUAL SCB Verification ===');

  // DEL B1: target freeze (live, före externa anrop).
  const reviewBefore = new PromotionReviewService(prisma, candidates);
  const { items: itemsBefore } = await reviewBefore.list({
    page: 1,
    pageSize: 1_000_000,
  });
  const target = itemsBefore.filter(
    (i) => i.manualReviewTier === 'STANDARD_MANUAL',
  );
  console.log('DEL B1: target (fryst):', target.length);

  // DEL B2: preflight - exkludera driftade kandidater.
  console.log('\n=== DEL B2: PREFLIGHT ===');
  const preflightReady = target.filter(
    (t) =>
      t.activityStatus === 'ACTIVE' &&
      t.geographicStatus === 'CONFIRMED_TARGET_MUNICIPALITY' &&
      t.reviewDecision === 'NOT_REVIEWED' &&
      t.policyReasons.some((f) => f.code === 'SOURCE_CONFIRMED') &&
      !t.policyReasons.some((f) => f.code === 'IDENTITY_CONFLICT'),
  );
  const excluded = target.filter((t) => !preflightReady.includes(t));
  console.log(
    'READY:',
    preflightReady.length,
    '| EXKLUDERADE:',
    excluded.length,
  );
  for (const e of excluded) {
    console.log(
      `  EXKLUDERAD: org=${e.organisationNumber} activity=${e.activityStatus} geo=${e.geographicStatus} review=${e.reviewDecision}`,
    );
  }

  const config = loadScbBusinessRegistryConfig();
  if (!config) {
    console.log(
      '\nSCB Företagsregister är INTE konfigurerat i denna miljö - avbryter (kan inte utföra DEL B3).',
    );
    await prisma.$disconnect();
    return;
  }
  const scbClient = new ScbBusinessRegistryClient(config);
  const scb = new ScbDiscrepancyService(prisma, scbClient);

  // DEL B3: riktad SCB-verifiering, EXAKT target-populationen, faktisk kommun per kandidat.
  console.log(`\n=== DEL B3: SCB LOOKUPS (${preflightReady.length}) ===`);
  const results: {
    item: (typeof preflightReady)[number];
    reasonCode: string | null;
    error: string | null;
  }[] = [];
  let idx = 0;
  for (const item of preflightReady) {
    idx += 1;
    console.log(`Running SCB verification ${idx}/${preflightReady.length}`);
    const municipality = await prisma.municipality.findFirst({
      where: { name: item.municipality ?? undefined },
      select: { code: true },
    });
    if (!municipality) {
      results.push({
        item,
        reasonCode: null,
        error: `Okänd kommun "${item.municipality}" - kan inte slå upp kommunkod.`,
      });
      continue;
    }
    try {
      const check = await scb.checkOrganisation({
        organisationNumber: item.organisationNumber!,
        municipalityCode: municipality.code,
      });
      results.push({ item, reasonCode: check.reasonCode, error: null });
    } catch (err) {
      results.push({
        item,
        reasonCode: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // DEL B4: klassificering (faktisk kommun, ingen hårdkodning).
  console.log('\n=== DEL B4: SCB RESULT ===');
  const REASON_TO_LABEL: Record<string, string> = {
    SOURCE_DATA_CONFLICT: 'SCB_TARGET_INCLUDED',
    NOT_REGISTERED: 'SCB_STATUS_POPULATION_EXCLUDED',
    INACTIVE: 'SCB_STATUS_POPULATION_EXCLUDED',
    DIFFERENT_MUNICIPALITY: 'SCB_OTHER_MUNICIPALITY',
    NOT_FOUND_IN_SCB: 'SCB_NOT_PRESENT',
    WRONG_LEGAL_FORM: 'SCB_OTHER_FILTER_EXCLUDED',
    ORG_NUMBER_MISMATCH: 'SCB_UNKNOWN',
    UNKNOWN: 'SCB_UNKNOWN',
  };
  const labelCounts: Record<string, number> = {};
  for (const r of results) {
    const label = r.error
      ? 'SCB_ERROR'
      : (REASON_TO_LABEL[r.reasonCode ?? ''] ?? 'SCB_UNKNOWN');
    labelCounts[label] = (labelCounts[label] ?? 0) + 1;
    console.log(
      `org=${r.item.organisationNumber} name="${r.item.name}" municipality=${r.item.municipality} -> ${label}${r.error ? ` (${r.error})` : ''}`,
    );
  }
  console.log('\nSammanfattning:', labelCounts);

  // DEL B5: persistence - redan gjord av checkOrganisation() (skriver
  // ENDAST ScbPopulationDiscrepancyCheck, ALDRIG BrfCandidate.sourceStatus).
  console.log(
    '\n=== DEL B5: PERSISTENCE ===\nRedan utfört av checkOrganisation() - skriver UTESLUTANDE ScbPopulationDiscrepancyCheck, rör ALDRIG BrfCandidate.sourceStatus (strukturellt omöjligt att detta feltolkas som Bolagsverket-aktivitet).',
  );

  // DEL B6: policy reclassification (read-only, EFTER SCB-resultatet).
  console.log('\n=== DEL B6: POLICY RECLASSIFICATION (efter SCB) ===');
  const reviewAfter = new PromotionReviewService(prisma, candidates);
  const { items: itemsAfter } = await reviewAfter.list({
    page: 1,
    pageSize: 1_000_000,
  });
  const afterCounts = { AUTO_READY: 0, MANUAL_REVIEW: 0, BLOCKED: 0 };
  const targetIds = new Set(preflightReady.map((t) => t.candidateId));
  const afterForTarget = itemsAfter.filter((i) => targetIds.has(i.candidateId));
  for (const i of afterForTarget) afterCounts[i.policyResult] += 1;
  console.log('Före (hela populationen, DEL B1):', {
    AUTO_READY: 0,
    MANUAL_REVIEW: target.length,
    BLOCKED: 0,
  });
  console.log('Efter (samma target-population, omklassificerad):', afterCounts);

  // DEL B7: quality review av samtliga som blev AUTO_READY/HIGH_CONFIDENCE_MANUAL.
  console.log(
    '\n=== DEL B7: QUALITY REVIEW (AUTO_READY/HIGH_CONFIDENCE_MANUAL) ===',
  );
  const promotable = afterForTarget.filter(
    (i) =>
      i.policyResult === 'AUTO_READY' ||
      (i.policyResult === 'MANUAL_REVIEW' &&
        i.manualReviewTier === 'HIGH_CONFIDENCE_MANUAL'),
  );
  console.log('Antal:', promotable.length);
  for (const p of promotable) {
    console.log(
      `org=${p.organisationNumber} name="${p.name}" municipality=${p.municipality} policy=${p.policyResult}/${p.manualReviewTier ?? ''} activity=${p.activityStatus} geo=${p.geographicStatus} source=${p.source}`,
    );
  }

  // DEL B8: promotion preflight (dry-run, 0 writes).
  console.log('\n=== DEL B8: PROMOTION PREFLIGHT (dry-run, 0 writes) ===');
  const promotion = new CandidatePromotionService(prisma, candidates);
  const dryRunCounts: Record<string, number> = {};
  for (const p of promotable) {
    const result = await promotion.dryRun(p.candidateId);
    dryRunCounts[result.outcome] = (dryRunCounts[result.outcome] ?? 0) + 1;
    console.log(
      `org=${p.organisationNumber}: ${result.outcome} ${result.blockReason ?? ''}`,
    );
  }
  console.log('Sammanfattning:', dryRunCounts);
  console.log(
    '\nDEL B9: 0 promotions, 0 review-godkännanden utförda i denna sprint (endast rapport/dry-run).',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-086 SPÅR B misslyckades:', err);
  process.exit(1);
});
