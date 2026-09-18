import 'dotenv/config';
import { readFileSync } from 'fs';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * BRF-091 DEL 8/9/10: den SKARPA backfillen - skapar EN ny `Source`-rad
 * (samma modell/fält den ORIGINALA, redan korrekta importkoden
 * `DocumentsService.createDocumentFromBuffer()` alltid använt: type=
 * 'WEBSITE' oavsett `discoveryMethod`, se DEL 13 - "Generellt för ALLA
 * kandidater... ingen SBC-specialkod") per dokument och länkar
 * `Document.sourceId` till den. `discoveryPageUrl` sätts på SAMMA rad
 * OM OCH ENDAST OM den frusna targetraden har ett värde (annars `null`,
 * ALDRIG kopierat från `url`).
 *
 * Idempotent: en transaktion omkontrollerar `Document.sourceId===null`
 * innan skrivning - ett upprepat anrop mot ett redan backfillat dokument
 * gör 0 nya writes (DEL 26 punkt 18).
 *
 * `--start`/`--limit` skär index-baserat ur den FRUSNA JSON-filen
 * (statiskt, ALDRIG en live-omhärledd fråga - BRF-083s permanenta regel).
 *
 * Körs via:
 *   node dist/.../provenance-backfill-run.pilot.cli.js --start=0 --limit=20
 */

const TARGET_PATH = join(__dirname, 'data', 'brf-091-sourceid-target.json');

interface TargetRow {
  documentId: string;
  brfId: string;
  uploadedAt: string;
  resolvedUrl: string;
  resolvedDiscoveryPageUrl: string | null;
  descriptionDiscoveryMethod: string;
  descriptionSourceDomain: string;
  descriptionSourcePageUrl: string | null;
}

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
  const target = JSON.parse(readFileSync(TARGET_PATH, 'utf-8')) as TargetRow[];
  const limit = parseIntArg('limit', target.length - start);
  if (start >= target.length) {
    throw new Error(
      `--start=${start} är utanför den frusna listan (längd ${target.length}).`,
    );
  }
  const batch = target.slice(start, start + limit);

  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    `=== BRF-091: SKARP PROVENANCE-BACKFILL (start=${start}, limit=${limit}, ${batch.length} av ${target.length} totalt) ===`,
  );

  let created = 0;
  let alreadySet = 0;
  let withDiscoveryUrl = 0;
  let failed = 0;

  for (const [idx, row] of batch.entries()) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        // Idempotens/race-säkerhet: omkontrollera INUTI transaktionen.
        const fresh = await tx.document.findUniqueOrThrow({
          where: { id: row.documentId },
          select: { id: true, brfId: true, sourceId: true, uploadedAt: true },
        });
        if (fresh.sourceId) {
          return { outcome: 'ALREADY_SET' as const, sourceId: fresh.sourceId };
        }
        // DEL 26 punkt 17: säkerhetskontroll - BRF:et får aldrig ha ändrats
        // sedan target frystes.
        if (fresh.brfId !== row.brfId) {
          throw new Error(
            `BRF-mismatch: dokument ${row.documentId} tillhör nu ${fresh.brfId}, target frystes för ${row.brfId}.`,
          );
        }

        const description = `Automatiskt hittad via ${row.descriptionDiscoveryMethod} (${row.descriptionSourceDomain})${
          row.descriptionSourcePageUrl
            ? ` - sida: ${row.descriptionSourcePageUrl}`
            : ''
        } [BRF-091 deterministisk backfill från DocumentCandidate]`;

        const source = await tx.source.create({
          data: {
            type: 'WEBSITE',
            url: row.resolvedUrl,
            discoveryPageUrl: row.resolvedDiscoveryPageUrl,
            description,
            capturedAt: fresh.uploadedAt,
          },
        });
        await tx.document.update({
          where: { id: row.documentId },
          data: { sourceId: source.id },
        });
        return { outcome: 'CREATED' as const, sourceId: source.id };
      });

      if (result.outcome === 'CREATED') {
        created += 1;
        if (row.resolvedDiscoveryPageUrl) withDiscoveryUrl += 1;
      } else {
        alreadySet += 1;
      }
      console.log(
        `[${idx + 1}/${batch.length}] document=${row.documentId} -> ${result.outcome} sourceId=${result.sourceId} discoveryPageUrl=${row.resolvedDiscoveryPageUrl ? 'satt' : 'null'}`,
      );
    } catch (err) {
      failed += 1;
      console.log(
        `[${idx + 1}/${batch.length}] document=${row.documentId} -> FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log('CREATED (nya Source-rader):', created);
  console.log('  - varav med discoveryPageUrl satt:', withDiscoveryUrl);
  console.log('ALREADY_SET (idempotent, 0 nya writes):', alreadySet);
  console.log('FAILED:', failed);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-091 backfill misslyckades:', err);
  process.exit(1);
});
