import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';

/**
 * BRF-087A DEL 5: den explicita mänskliga granskningsåtgärden för EXAKT de
 * 32 kandidater som DEL 3/4 (`high-confidence-freeze.pilot.cli.ts`, körd
 * och inspekterad separat FÖRST) klassificerade APPROVE_FOR_PROMOTION - ett
 * fruset urval (candidateId+org.nr), inte en live-omhärledd lista. Skriver
 * ENDAST `promotionReviewDecision`-fälten via den redan existerande
 * `PromotionReviewService.review()` - INGEN Brf skapas här (CLAUDE.md DEL
 * 14/15). Ingen fejkad reviewer-identitet (userId medvetet `undefined`).
 */

const APPROVED_CANDIDATE_IDS = [
  'cmtbrqr320bcccgohu1cok432', // 7572001449 Brf Berget
  'cmtbrqs7w0bcxcgoh2y62zt2k', // 7572001621 Brf Berghem
  'cmtbrr1wo0bh6cgohrhuzc6yq', // 7572002066 Brf Björkstammen
  'cmtbrr48g0bi2cgoh0w346abx', // 7572002207 Brf Blodnävan nr 6 i Göteborg
  'cmtbrs2g60bvjcgohrbfvjhjs', // 7572003809 Brf Chalmersgatan 17
  'cmtbrt1td0c97cgohv4528mn0', // 7572005200 Brf Faba
  'cmtbru56r0co6cgohbqd6uh7o', // 7572006711 Brf Gerumsberget 4
  'cmtbru44j0cnwcgoh73em1fxx', // 7572006729 Brf Gerumsberget 2
  'cmtbru5o50cogcgoh4ed88bnf', // 7572006737 Brf Gerumsberget nr 3
  'cmtbruw260cx5cgoh9g0rutpq', // 7572007081 Brf Gullriset
  'cmtbruz6o0cyecgoh7320zs0b', // 7572007115 Brf Gullvivan nr 8
  'cmtbruyf70cy2cgohhphzgl7f', // 7572007123 Brf Gullvivan nr 2
  'cmtbrwxnh0df0cgohgaaquukm', // 7572009509 Brf Hunneberg nr 1
  'cmtbrwyyi0dfkcgohtmagsqkx', // 7572009517 Brf Hunneberg nr 5
  'cmtbrwxz10dfacgohefqwe6ev', // 7572009525 Brf Hunneberg nr 4
  'cmtbrwzcj0dfucgohk0vtzr5i', // 7572009533 Brf Hunneberg nr 6
  'cmtbrxqyt0dplcgoh8svrcaqd', // 7572010531 Brf Kabyssen nr 12
  'cmtbrybh60dxlcgoh1zuelzha', // 7572010978 Brf Klemmingen nr 11
  'cmtbs1ie30f6ecgohuf699iio', // 7572015167 Brf Mösseberg nr 8
  'cmtbs1hoh0f64cgohvcbprpxa', // 7572015175 Brf Mösseberg nr 4
  'cmtbs3y6h0g5ncgohlwvmpiig', // 7572019516 Brf Slingan 1945, Göteborg
  'cmtbs47kt0g9dcgohfc9alqgi', // 7572019847 Brf Solbacken
  'cmtbs4idu0gdocgohnyeupi65', // 7572020340 Brf Spetsen
  'cmtbs51100gl0cgohs38nszi3', // 7572020902 Brf Storebackegatan 14
  'cmtbs61vm0gzocgohehp9xlg5', // 7572021991 Brf Tegnérsgatan 13-15
  'cmtbs6g9w0h5acgoh5837dkvf', // 7572022528 Brf Toppen nr 30
  'cmtbs84tb0hsgcgohc68rt253', // 7572024441 Brf Vinga 4
  'cmtbs8tj90i1vcgohzwtnn6if', // 7572025042 Brf Ymer
  'cmtbs8vv40i2tcgohmcienvck', // 7572025190 Brf Åkermyntan nr 7
  'cmtbs8ubl0i26cgohnka31hnz', // 7572025208 Brf Åkermyntan nr 6
  'cmtbrpypy0b4ycgohjqg65c65', // 7572027824 Brf Aschebergsgatan 33
  'cmtbrrx0s0btfcgohri8s32kk', // 7696276653 Brf Carlbergsgatan 20
];

const REVIEW_REASON =
  'BRF-087A DEL 3/4: samtliga hard gates bekräftat gröna vid en fullständig, individuell live-omvärdering (giltigt org.nr, juridisk form bekräftad Bostadsrättsförening, Bolagsverket ACTIVE, geografiskt verifierad målkommun, ingen identitetskonflikt, ingen befintlig registrering, Bolagsverkets identitetsverifiering bekräftad). SCB_STATUS_POPULATION_EXCLUDED (HIGH_CONFIDENCE_MANUAL, BRF-086:s riktade SCB-verifiering) blockerar enligt Policy C (BRF-080/081) inte en explicit godkänd kandidat. Evidens manuellt granskad per kandidat, 32/32, ingen sampling.';

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);

  console.log(
    '=== BRF-087A DEL 5: REVIEW WRITE (APPROVE_FOR_PROMOTION för 32 kandidater) ===',
  );
  let approved = 0;
  let skipped = 0;
  for (const [idx, candidateId] of APPROVED_CANDIDATE_IDS.entries()) {
    const result = await review.review(
      candidateId,
      'APPROVE_FOR_PROMOTION',
      REVIEW_REASON,
      undefined,
    );
    console.log(
      `[${idx + 1}/${APPROVED_CANDIDATE_IDS.length}] ${candidateId} org=${result.organisationNumber} -> reviewDecision=${result.reviewDecision}`,
    );
    if (result.reviewDecision === 'APPROVE_FOR_PROMOTION') approved += 1;
    else skipped += 1;
  }

  console.log('\n=== SUMMARY ===');
  console.log('Approved (APPROVE_FOR_PROMOTION satt):', approved);
  console.log('Ej godkända:', skipped);

  const brfCountAfterReview = await prisma.brf.count();
  console.log(
    '\nDEL 5-kontroll: Brf-antal efter review-write:',
    brfCountAfterReview,
    '(review skriver ALDRIG Brf - detta ska vara oförändrat mot DEL 0-baseline)',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087A review write misslyckades:', err);
  process.exit(1);
});
