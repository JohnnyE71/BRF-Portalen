import 'dotenv/config';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { PrismaService } from '../../prisma/prisma.service';
import {
  buildPersonKeyBackfillPlan,
  PersonKeyPlanResult,
  PersonKeyPlannerInputRow,
} from '../board-person-key-backfill-planner';

/**
 * BRF-144 — engångs-CLI för säker audit + backfill av
 * `BoardMember.personKey`. Ingen ny Prisma-modell/migration - se
 * `board-person-key-backfill-planner.ts` för den rena klassificeringslogiken
 * och sprintrapporten (DOKUMENTATION.md) för fullständig motivering.
 *
 * Körs (dev-backend kan vara igång - detta skriptet gör INGA
 * `nest start --watch`-inkompatibla saker, ren Prisma-klientanvändning,
 * ingen dist-byggnation krävs eftersom vi inte behöver Nest-DI):
 *
 *   npx ts-node -r tsconfig-paths/register ... (ANVÄNDS INTE - se BRF-094,
 *   ts-node förbjudet mot Prisma 7-klienten). Kör i stället via ett
 *   kompilerat skript:
 *     npm run build && node dist/src/external-sources/pilot/brf144-person-key-backfill.pilot.cli.js --plan
 *
 * Output skrivs till <projektrot>/BRF-144-output/ (gitignorad, samma
 * konvention som BRF-094/095/098/099A/099B).
 *
 *   --plan                         Read-only. Bygger planen, skriver JSON, 0 writes.
 *   --dry-run                      Som --plan men kör planen TVÅ gånger internt och
 *                                   verifierar identiskt fingerprint (STEG 10).
 *   --apply --plan-file=<path>     Skarp körning. Läser fingerprint från filen,
 *                                   räknar om planen LIVE, vägrar (NO-GO) vid mismatch.
 *   --verify                       Read-only. Skriver ingen fil, bara summering
 *                                   (används både för baseline och idempotenskontroll).
 */

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}

const OUTPUT_DIR = join(process.cwd(), '..', 'BRF-144-output');

async function fetchRows(
  prisma: PrismaService,
): Promise<PersonKeyPlannerInputRow[]> {
  const rows = await prisma.boardMember.findMany({
    select: {
      id: true,
      brfId: true,
      name: true,
      personKey: true,
      verificationStatus: true,
      role: true,
      reportingYear: true,
      documentId: true,
      phone: true,
      email: true,
    },
  });
  return rows;
}

function printSummary(plan: PersonKeyPlanResult): void {
  const s = plan.summary;
  console.log(`\nTotalt antal BoardMember: ${s.totalRows}`);
  console.log(`Distinkta BRF: ${s.distinctBrfCount}`);
  console.log(
    `Distinkta BRF med saknad personKey: ${s.distinctBrfWithMissingPersonKeyCount}`,
  );
  console.log('\nKlassificering:');
  for (const [cls, count] of Object.entries(s.countsByClassification)) {
    console.log(`  ${cls}: ${count}`);
  }
  console.log('\nKollisionsaudit:');
  console.log(
    `  Flerradsgrupper (2+ rader): ${s.collisionAudit.multiRowGroupCount}`,
  );
  console.log(`  Blockerade grupper: ${s.collisionAudit.blockedGroupCount}`);
  console.log(
    `  Rader med motstridig befintlig personKey: ${s.collisionAudit.existingPersonKeyMismatchCount}`,
  );
  console.log(
    `  Cross-BRF-blockerare: ${s.collisionAudit.crossBrfBlockerCount}`,
  );
  console.log(
    `  personKey återanvänd i flera BRF (informativt, ej blockerande): ${s.collisionAudit.personKeyReusedAcrossBrfCount}`,
  );
  console.log(`\nPlanner-version: ${s.plannerVersion}`);
  console.log(`Fingerprint: ${s.fingerprint}`);
  console.log(`Genererad: ${s.generatedAt}`);
}

async function main(): Promise<void> {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    if (hasFlag('plan') || hasFlag('dry-run')) {
      const rows = await fetchRows(prisma);
      const plan1 = buildPersonKeyBackfillPlan(rows);
      printSummary(plan1);

      if (hasFlag('dry-run')) {
        console.log(
          '\n=== DRY-RUN: verifierar reproducerbarhet (körs igen) ===',
        );
        const rows2 = await fetchRows(prisma);
        const plan2 = buildPersonKeyBackfillPlan(rows2);
        const reproducible =
          plan1.summary.fingerprint === plan2.summary.fingerprint;
        console.log(
          reproducible
            ? 'REPRODUCERBAR: identiskt fingerprint vid omkörning.'
            : 'VARNING: fingerprint skiljer sig mellan två körningar - databasen förändrades under körningen.',
        );
        if (!reproducible) {
          process.exitCode = 1;
          return;
        }
      }

      mkdirSync(OUTPUT_DIR, { recursive: true });
      const outPath = join(
        OUTPUT_DIR,
        `plan-${Date.now()}-${plan1.summary.fingerprint.slice(0, 12)}.json`,
      );
      writeFileSync(outPath, JSON.stringify(plan1, null, 2));
      console.log(`\nFullständig plan skriven till: ${outPath}`);
      console.log('DB-writes: 0 (read-only).');
      return;
    }

    if (hasFlag('verify')) {
      const rows = await fetchRows(prisma);
      const plan = buildPersonKeyBackfillPlan(rows);
      printSummary(plan);
      console.log('\nDB-writes: 0 (read-only).');
      return;
    }

    if (hasFlag('apply')) {
      const planFile = parseArg('plan-file');
      if (!planFile) {
        console.error('STOPP: --plan-file=<path> krävs för --apply.');
        process.exitCode = 1;
        return;
      }
      const filePlan = JSON.parse(
        readFileSync(planFile, 'utf-8'),
      ) as PersonKeyPlanResult;
      const expectedFingerprint = filePlan.summary.fingerprint;
      console.log(
        `Förväntat fingerprint (från plan-fil): ${expectedFingerprint}`,
      );

      const rows = await fetchRows(prisma);
      const livePlan = buildPersonKeyBackfillPlan(rows);
      console.log(`Live-beräknat fingerprint: ${livePlan.summary.fingerprint}`);

      if (livePlan.summary.fingerprint !== expectedFingerprint) {
        console.error(
          '\nNO-GO: fingerprint matchar INTE - populationen har förändrats sedan planen/dry-run skapades. Ingen skrivning gjord.',
        );
        process.exitCode = 1;
        return;
      }

      const safeEntries = livePlan.entries.filter(
        (e) => e.classification === 'SAFE_AUTO_BACKFILL',
      );
      console.log(
        `\nGO: fingerprint matchar. Uppdaterar ${safeEntries.length} BoardMember.personKey i en transaktion...`,
      );

      const beforeTotal = await prisma.boardMember.count();

      await prisma.$transaction(
        safeEntries.map((e) =>
          prisma.boardMember.update({
            where: { id: e.boardMemberId },
            data: { personKey: e.proposedPersonKey },
          }),
        ),
      );

      const afterTotal = await prisma.boardMember.count();

      const auditEntry = {
        appliedAt: new Date().toISOString(),
        plannerVersion: livePlan.summary.plannerVersion,
        fingerprint: livePlan.summary.fingerprint,
        rowsChanged: safeEntries.length,
        totalBoardMemberBefore: beforeTotal,
        totalBoardMemberAfter: afterTotal,
        changes: safeEntries.map((e) => ({
          boardMemberId: e.boardMemberId,
          brfId: e.brfId,
          oldPersonKey: e.existingPersonKey,
          newPersonKey: e.proposedPersonKey,
        })),
      };
      mkdirSync(OUTPUT_DIR, { recursive: true });
      const auditPath = join(
        OUTPUT_DIR,
        `apply-${Date.now()}-${livePlan.summary.fingerprint.slice(0, 12)}.json`,
      );
      writeFileSync(auditPath, JSON.stringify(auditEntry, null, 2));

      console.log(`\nKLART. ${safeEntries.length} rader uppdaterade.`);
      console.log(
        `BoardMember totalt: ${beforeTotal} -> ${afterTotal} (ska vara identiskt).`,
      );
      console.log(`Audit-logg skriven till: ${auditPath}`);
      return;
    }

    console.error(
      'Ange en åtgärd: --plan, --dry-run, --verify, eller --apply --plan-file=<path>.',
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
