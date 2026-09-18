import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-082 DEL 18-24: den SKARPA promotion-körningen - EN kandidat per
 * explicit `CandidatePromotionService.promote()`-anrop (aldrig en
 * bulk-metod), i en loop styrd av denna CLI. Tar ett `--limit=N`-argument
 * (5 för FAS A, 20 för FAS B - vilket i praktiken bara promotar de
 * ÅTERSTÅENDE eftersom redan-promoverade kandidater deterministiskt ger
 * ALREADY_PROMOTED, 0 nya Brf). STOPPREGEL: max 20 totalt - denna lista
 * är EXAKT densamma 20-kandidatlistan som DEL 1/2/4.
 *
 * Körs via:
 *   node dist/src/brf-discovery/pilot/promotion-pilot-promote.pilot.cli.js --limit=5
 */

const PILOT_CANDIDATE_IDS = [
  'cmtbrpapm0avpcgohxy9kf6wx',
  'cmtbrpwdy0b44cgoh32bie2gl',
  'cmtbrraff0bkjcgohe6g5n0r7',
  'cmtbrs6cv0bx5cgohc7gcw26b',
  'cmtbrt92v0cc4cgohreu4u2c0',
  'cmtbru1to0cn2cgohkw3rru1r',
  'cmtbruxpr0cxscgohfrmms0uq',
  'cmtbrwtvr0ddtcgohpeb5lf69',
  'cmtbrxuv80dr4cgohf948p96p',
  'cmtbryq5c0e39cgohk3f5kppy',
  'cmtbrzm0u0efmcgohd3rw75zl',
  'cmtbs05cx0en5cgohw6ct45r8',
  'cmtbs14d50f0xcgohy5g55cty',
  'cmtbs1xvm0fcucgohtxxbvbj6',
  'cmtbs2swu0fpccgoh4mfvvqru',
  'cmtbs3tnj0g3ocgohus43zee7',
  'cmtbs509f0gkqcgohxbfw6ags',
  'cmtbs5yon0gydcgohctum8av1',
  'cmtbs719o0hdicgohay1spxku',
  'cmtbs7quv0hn9cgoh9ej0cflb',
];

function parseLimit(): number {
  const arg = process.argv.find((a) => a.startsWith('--limit='));
  const value = arg ? Number.parseInt(arg.split('=')[1], 10) : 20;
  if (!Number.isFinite(value) || value < 1 || value > 20) {
    throw new Error(
      '--limit måste vara ett heltal mellan 1 och 20 (STOPPREGEL: max 20 totalt).',
    );
  }
  return value;
}

async function main() {
  const limit = parseLimit();
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const promotion = new CandidatePromotionService(prisma, candidates);

  console.log(
    `=== BRF-082: SHARP PROMOTION RUN (limit=${limit}, en kandidat per explicit anrop) ===`,
  );
  const targets = PILOT_CANDIDATE_IDS.slice(0, limit);

  let promoted = 0;
  let alreadyRegistered = 0;
  let blocked = 0;
  let failed = 0;

  for (const [idx, candidateId] of targets.entries()) {
    try {
      const result = await promotion.promote(candidateId);
      const brfTotal = await prisma.brf.count();
      console.log(
        `Pilot ${idx + 1}/${targets.length}\tcandidate=${candidateId}\tresult=${result.outcome}\tbrfId=${result.brfId ?? '-'}\tblockReason=${result.blockReason ?? '-'}\tBrf-totalt-nu=${brfTotal}`,
      );
      if (result.outcome === 'CREATED') promoted += 1;
      else if (
        result.outcome === 'ALREADY_PROMOTED' ||
        result.outcome === 'ALREADY_REGISTERED'
      )
        alreadyRegistered += 1;
      else blocked += 1;
    } catch (err) {
      failed += 1;
      console.log(
        `Pilot ${idx + 1}/${targets.length}\tcandidate=${candidateId}\tresult=FAILED\terror=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log('PROMOTED (nya Brf):', promoted);
  console.log('ALREADY_PROMOTED/ALREADY_REGISTERED:', alreadyRegistered);
  console.log('BLOCKED:', blocked);
  console.log('FAILED:', failed);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-082 sharp promotion misslyckades:', err);
  process.exit(1);
});
