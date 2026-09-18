import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { CandidatePromotionService } from '../candidate-promotion.service';

/**
 * BRF-087A DEL 7-9: den SKARPA promotion-körningen - EN kandidat per
 * explicit `CandidatePromotionService.promote()`-anrop (aldrig en
 * bulk-metod), mot ETT FRUSET, statiskt 32-kandidatsurval (samma lista som
 * DEL 5/6 - identisk med `high-confidence-review-write.pilot.cli.ts`).
 *
 * VIKTIGT (BRF-083s permanenta regel): `--start`/`--limit` skär ut ett
 * indexintervall ur DENNA FRUSNA, STATISKA array - INGEN live-omhärledd
 * populationsfråga (t.ex. "alla NOT_REVIEWED") som skulle kunna krympa
 * mellan anrop. Ett upprepat anrop med samma `--start`/`--limit` promoverar
 * därför alltid EXAKT samma kandidater (idempotenstestet, DEL 8) - ingen
 * kompounderande offset-risk.
 *
 * Körs via:
 *   node dist/.../high-confidence-promote.pilot.cli.js --start=0 --limit=5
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

function parseIntArg(name: string, fallback: number): number {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  const value = arg ? Number.parseInt(arg.split('=')[1], 10) : fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`--${name} måste vara ett icke-negativt heltal.`);
  }
  return value;
}

async function main() {
  const start = parseIntArg('start', 0);
  const limit = parseIntArg('limit', APPROVED_CANDIDATE_IDS.length - start);
  if (start >= APPROVED_CANDIDATE_IDS.length) {
    throw new Error(
      `--start=${start} är utanför den frusna listan (längd ${APPROVED_CANDIDATE_IDS.length}).`,
    );
  }
  const targets = APPROVED_CANDIDATE_IDS.slice(start, start + limit);

  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const promotion = new CandidatePromotionService(prisma, candidates);

  console.log(
    `=== BRF-087A: SHARP PROMOTION RUN (start=${start}, limit=${limit}, ${targets.length} kandidater ur frusen 32-lista) ===`,
  );

  let promoted = 0;
  let alreadyRegistered = 0;
  let blocked = 0;
  let failed = 0;

  for (const [idx, candidateId] of targets.entries()) {
    try {
      const result = await promotion.promote(candidateId);
      const brfTotal = await prisma.brf.count();
      console.log(
        `Promotion ${idx + 1}/${targets.length}\tcandidate=${candidateId}\tresult=${result.outcome}\tbrfId=${result.brfId ?? '-'}\tblockReason=${result.blockReason ?? '-'}\tBrf-totalt-nu=${brfTotal}`,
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
        `Promotion ${idx + 1}/${targets.length}\tcandidate=${candidateId}\tresult=FAILED\terror=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log('CREATED (nya Brf):', promoted);
  console.log('ALREADY_PROMOTED/ALREADY_REGISTERED:', alreadyRegistered);
  console.log('BLOCKED:', blocked);
  console.log('FAILED:', failed);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087A sharp promotion misslyckades:', err);
  process.exit(1);
});
