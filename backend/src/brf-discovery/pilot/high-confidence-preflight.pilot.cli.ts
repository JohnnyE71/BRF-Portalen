import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-087A DEL 6: HELT READ-ONLY promotion-preflight (dry-run, 0 writes)
 * för EXAKT samma 32 kandidater som DEL 5 review-godkände - re-evaluerar
 * samtliga hard gates VID DETTA ÖGONBLICK via `CandidatePromotionService.
 * dryRun()` (identisk kontrollogik som den skarpa vägen). Krav för att
 * fortsätta till DEL 7 (skarp promotion): READY=32, BLOCKED=0,
 * ALREADY_PROMOTED=0.
 */

const APPROVED_CANDIDATE_IDS = [
  'cmtbrqr320bcccgohu1cok432',
  'cmtbrqs7w0bcxcgoh2y62zt2k',
  'cmtbrr1wo0bh6cgohrhuzc6yq',
  'cmtbrr48g0bi2cgoh0w346abx',
  'cmtbrs2g60bvjcgohrbfvjhjs',
  'cmtbrt1td0c97cgohv4528mn0',
  'cmtbru56r0co6cgohbqd6uh7o',
  'cmtbru44j0cnwcgoh73em1fxx',
  'cmtbru5o50cogcgoh4ed88bnf',
  'cmtbruw260cx5cgoh9g0rutpq',
  'cmtbruz6o0cyecgoh7320zs0b',
  'cmtbruyf70cy2cgohhphzgl7f',
  'cmtbrwxnh0df0cgohgaaquukm',
  'cmtbrwyyi0dfkcgohtmagsqkx',
  'cmtbrwxz10dfacgohefqwe6ev',
  'cmtbrwzcj0dfucgohk0vtzr5i',
  'cmtbrxqyt0dplcgoh8svrcaqd',
  'cmtbrybh60dxlcgoh1zuelzha',
  'cmtbs1ie30f6ecgohuf699iio',
  'cmtbs1hoh0f64cgohvcbprpxa',
  'cmtbs3y6h0g5ncgohlwvmpiig',
  'cmtbs47kt0g9dcgohfc9alqgi',
  'cmtbs4idu0gdocgohnyeupi65',
  'cmtbs51100gl0cgohs38nszi3',
  'cmtbs61vm0gzocgohehp9xlg5',
  'cmtbs6g9w0h5acgoh5837dkvf',
  'cmtbs84tb0hsgcgohc68rt253',
  'cmtbs8tj90i1vcgohzwtnn6if',
  'cmtbs8vv40i2tcgohmcienvck',
  'cmtbs8ubl0i26cgohnka31hnz',
  'cmtbrpypy0b4ycgohjqg65c65',
  'cmtbrrx0s0btfcgohri8s32kk',
];

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const promotion = new CandidatePromotionService(prisma, candidates);

  console.log(
    '=== BRF-087A DEL 6: PROMOTION PREFLIGHT (dry-run, 0 writes) ===',
  );
  let ready = 0;
  let blocked = 0;
  let alreadyPromoted = 0;
  for (const [idx, candidateId] of APPROVED_CANDIDATE_IDS.entries()) {
    const result = await promotion.dryRun(candidateId);
    console.log(
      `[${idx + 1}/${APPROVED_CANDIDATE_IDS.length}] ${candidateId} -> ${result.outcome} ${result.blockReason ?? ''}`,
    );
    if (result.outcome === 'WOULD_PROMOTE') ready += 1;
    else if (
      result.outcome === 'ALREADY_PROMOTED' ||
      result.outcome === 'ALREADY_REGISTERED'
    )
      alreadyPromoted += 1;
    else blocked += 1;
  }

  console.log('\n=== SUMMARY ===');
  console.log('READY (WOULD_PROMOTE):', ready, '(krav: 32)');
  console.log('BLOCKED:', blocked, '(krav: 0)');
  console.log(
    'ALREADY_PROMOTED/ALREADY_REGISTERED:',
    alreadyPromoted,
    '(krav: 0)',
  );
  console.log(
    ready === 32 && blocked === 0 && alreadyPromoted === 0
      ? '\nGATE: PASS - fortsätt till DEL 7 (Phase A).'
      : '\nGATE: FAIL - STOPPA, avvikelse från krav.',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087A preflight misslyckades:', err);
  process.exit(1);
});
