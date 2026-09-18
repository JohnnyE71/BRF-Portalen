import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';

/**
 * BRF-082 DEL 4: den explicita mänskliga granskningsåtgärden för de 20
 * pilotkandidaterna (identiska med DEL 1/2:s frusna urval - se
 * promotion-pilot-freeze.pilot.cli.ts, körd och inspekterad separat FÖRST).
 * Skriver ENDAST `promotionReviewDecision`-fälten via den redan
 * existerande `PromotionReviewService.review()` - INGEN Brf skapas här
 * (se CLAUDE.md DEL 14/15). Ingen fejkad reviewer-identitet (userId
 * lämnas medvetet `undefined`, samma princip som website-review/BoardMember).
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

const REVIEW_REASON =
  'BRF-082 pilotgranskning: samtliga hard gates bekräftat gröna vid DEL 2-preflight (giltigt org.nr, juridisk form bekräftad Bostadsrättsförening, Bolagsverket ACTIVE, geografiskt verifierad målkommun, ingen identitetskonflikt, ingen befintlig registrering, Bolagsverkets identitetsverifiering bekräftad). SCB_STATUS_POPULATION_EXCLUDED (HIGH_CONFIDENCE_MANUAL) - blockerar enligt Policy C (BRF-080/081) inte en explicit godkänd kandidat. Evidens manuellt granskad per kandidat.';

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);

  console.log(
    '=== BRF-082 DEL 4: PILOT REVIEW (APPROVE_FOR_PROMOTION för 20 kandidater) ===',
  );
  let approved = 0;
  let skipped = 0;
  for (const [idx, candidateId] of PILOT_CANDIDATE_IDS.entries()) {
    const result = await review.review(
      candidateId,
      'APPROVE_FOR_PROMOTION',
      REVIEW_REASON,
      undefined,
    );
    console.log(
      `[${idx + 1}/${PILOT_CANDIDATE_IDS.length}] ${candidateId} org=${result.organisationNumber} -> reviewDecision=${result.reviewDecision}`,
    );
    if (result.reviewDecision === 'APPROVE_FOR_PROMOTION') approved += 1;
    else skipped += 1;
  }

  console.log('\n=== SUMMARY ===');
  console.log('Approved (APPROVE_FOR_PROMOTION satt):', approved);
  console.log('Ej godkända:', skipped);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-082 pilot review misslyckades:', err);
  process.exit(1);
});
