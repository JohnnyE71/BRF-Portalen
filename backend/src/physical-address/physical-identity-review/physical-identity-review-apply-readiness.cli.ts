import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PrismaPhysicalAddressReader,
  PhysicalAddressService,
} from '../physical-address.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import {
  createLantmaterietAddressLookup,
  createLantmaterietPropertyLookup,
} from '../physical-address.module';
import { PhysicalIdentityReviewService } from './physical-identity-review.service';

/**
 * BRF-140 STEG 18 — READ-ONLY preflight-klassificering av samtliga OPEN
 * STRUCTURAL_CHANGE-granskningsobjekt (`SAFE_TO_APPLY`/`AMBIGUOUS_MAPPING`/
 * `STALE`/`OTHER_BLOCKER`, se `physical-identity-review-apply-readiness.ts`).
 * Gör 0 skrivningar och 0 externa anrop (`getStored()` läser uteslutande
 * lagrad data) - avsedd att köras FÖRE en sharp pilot (STEG 19/20) för att
 * prioritera de fall som redan ser ut att kunna godkännas.
 *
 * Körs (efter `npm run build`, se BRF-064/BRF-094 - stoppa dev-watch FÖRST):
 *
 *   node dist/src/physical-address/physical-identity-review/physical-identity-review-apply-readiness.cli.js
 */
async function main(): Promise<void> {
  const prisma = new PrismaService();
  await prisma.$connect();

  const logger = new Logger('PhysicalIdentityReviewApplyReadinessCli');
  const addressLookup = createLantmaterietAddressLookup(process.env, logger);
  const propertyLookup = createLantmaterietPropertyLookup(process.env, logger);
  const reader = new PrismaPhysicalAddressReader(prisma);
  const addressService = new PhysicalAddressService(
    reader,
    prisma,
    addressLookup,
  );
  const identityService = new PhysicalIdentityService(
    addressService,
    propertyLookup,
  );
  const persistence = new PhysicalIdentityPersistenceService(
    prisma,
    identityService,
    propertyLookup,
  );
  const reviewService = new PhysicalIdentityReviewService(prisma, persistence);

  try {
    const results = await reviewService.previewApplyReadiness();
    console.log(
      `\n=== BRF-140 STEG 18: previewApplyReadiness() (READ-ONLY, 0 skrivningar, 0 externa anrop) ===`,
    );
    console.log(`Öppna STRUCTURAL_CHANGE-objekt: ${results.length}`);
    const counts = new Map<string, number>();
    for (const r of results) {
      counts.set(r.classification, (counts.get(r.classification) ?? 0) + 1);
    }
    for (const [classification, count] of counts) {
      console.log(`  ${classification}: ${count}`);
    }
    console.log('\nDetalj:');
    for (const r of results) {
      console.log(
        `  [${r.classification}] reviewItemId=${r.reviewItemId} brfId=${r.brfId} - ${r.reason}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
