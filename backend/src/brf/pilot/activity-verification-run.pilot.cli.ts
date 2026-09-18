import 'dotenv/config';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  describeBolagsverketConfigStatus,
  loadBolagsverketConfig,
} from '../../bolagsverket/config/bolagsverket-config';
import { BolagsverketClientService } from '../../bolagsverket/bolagsverket-client.service';
import { importBolagsverketOrganisationSnapshot } from '../../bolagsverket/snapshot/bolagsverket-organisation-import.service';

/**
 * BRF-087B DEL 5-15: den SKARPA Bolagsverket-aktivitetsverifieringen mot
 * EXAKT den frusna target-listan (`activity-verification-target.pilot.cli.
 * ts`, körd separat FÖRST) - ETT `importBolagsverketOrganisationSnapshot()`-
 * anrop per `Brf` (samma, redan etablerade, ENDA skrivvägen till
 * `BolagsverketOrganisation` - BRF-005-eran), aldrig en egen, parallell
 * skrivväg. Den funktionen gör REDAN allt DEL 13/14/15 kräver:
 *  - identitetskonflikt (svarat org.nr ≠ efterfrågat) -> kastar, 0 writes.
 *  - Bolagsverket NOT_FOUND -> kastar NotFoundException, 0 writes.
 *  - nätverks-/timeout-/rate limit-fel -> kastar en annan HttpException, 0
 *    writes (FETCH_ERROR - `classifyBrfActivity()` fortsätter ge UNKNOWN
 *    för denna Brf, aldrig en gissning åt något håll).
 *  - lyckad hämtning -> upsertar EN `BolagsverketOrganisation`-rad. `status`
 *    null = ACTIVE (`classifyBrfActivity()`s egen regel), satt = INACTIVE
 *    (rå Bolagsverket-avregistreringstext, samma modell som BRF-085).
 * Rör ALDRIG `Brf`-raden själv här (`Brf.status` sätts separat, se DEL 14 i
 * slutrapporten - en medveten, egen, senare skrivning ENDAST för nya
 * VERIFIED_INACTIVE, exakt BRF-085s modell).
 *
 * `--start`/`--limit` skär ur den FRUSNA JSON-filen (index-baserat,
 * statiskt) - se target-scriptets header för varför detta är säkert mot
 * BRF-083s "krympande lista"-fälla.
 *
 * Körs via:
 *   node dist/.../activity-verification-run.pilot.cli.js --start=0 --limit=50
 */

const TARGET_PATH = join(__dirname, 'data', 'brf-087b-target.json');
const ITEM_TIMEOUT_MS = 60_000; // klientens EGET timeout (10s) x 3 försök + backoff (~35s worst case) + marginal.
const PROGRESS_EVERY = 25;

interface TargetRow {
  id: string;
  organisationNumber: string;
  name: string;
  municipality: string | null;
}

type RunOutcome =
  | 'SUCCESS_ACTIVE'
  | 'SUCCESS_INACTIVE'
  | 'NOT_FOUND'
  | 'DATA_CONFLICT'
  | 'FETCH_ERROR';

interface RunResult {
  row: TargetRow;
  outcome: RunOutcome;
  rawStatus: string | null;
  detail: string;
}

function parseIntArg(name: string, fallback: number): number {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  const value = arg ? Number.parseInt(arg.split('=')[1], 10) : fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`--${name} måste vara ett icke-negativt heltal.`);
  }
  return value;
}

async function withItemTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`Tidsgränsen (${ms} ms) överskreds för detta item.`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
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

  const config = loadBolagsverketConfig();
  console.log('=== BRF-087B DEL 5: BOLAGSVERKET-KONFIGURATION ===');
  console.log(describeBolagsverketConfigStatus(config));
  if (!config) {
    console.log('Avbryter - inga nätverksanrop görs utan konfiguration.');
    await prisma.$disconnect();
    process.exit(1);
  }
  const client = BolagsverketClientService.create(config);

  console.log(
    `\n=== BRF-087B DEL 6-7: BOLAGSVERKET ACTIVITY VERIFICATION (start=${start}, limit=${limit}, ${batch.length} av ${target.length} totalt) ===`,
  );

  const results: RunResult[] = [];
  let processed = 0;
  let requestCount = 0;

  for (const row of batch) {
    requestCount += 1;
    try {
      const snapshot = await withItemTimeout(
        importBolagsverketOrganisationSnapshot(prisma, client, config, row.id),
        ITEM_TIMEOUT_MS,
      );
      const active =
        snapshot.status === null || snapshot.status.trim().length === 0;
      results.push({
        row,
        outcome: active ? 'SUCCESS_ACTIVE' : 'SUCCESS_INACTIVE',
        rawStatus: active ? null : snapshot.status,
        detail: active
          ? 'Ingen avregistrering hittades hos Bolagsverket.'
          : `Avregistrerad: "${snapshot.status}".`,
      });
    } catch (err) {
      if (err instanceof NotFoundException) {
        results.push({
          row,
          outcome: 'NOT_FOUND',
          rawStatus: null,
          detail: err.message,
        });
      } else if (err instanceof ConflictException) {
        results.push({
          row,
          outcome: 'DATA_CONFLICT',
          rawStatus: null,
          detail: err.message,
        });
      } else if (err instanceof HttpException) {
        results.push({
          row,
          outcome: 'FETCH_ERROR',
          rawStatus: null,
          detail: err.message,
        });
      } else {
        results.push({
          row,
          outcome: 'FETCH_ERROR',
          rawStatus: null,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }
    processed += 1;
    if (processed % PROGRESS_EVERY === 0 || processed === batch.length) {
      const soFar = {
        active: 0,
        inactive: 0,
        notFound: 0,
        error: 0,
        conflict: 0,
      };
      for (const r of results) {
        if (r.outcome === 'SUCCESS_ACTIVE') soFar.active += 1;
        else if (r.outcome === 'SUCCESS_INACTIVE') soFar.inactive += 1;
        else if (r.outcome === 'NOT_FOUND') soFar.notFound += 1;
        else if (r.outcome === 'DATA_CONFLICT') soFar.conflict += 1;
        else soFar.error += 1;
      }
      console.log(
        `Bolagsverket activity verification\nRunning ${processed}/${batch.length} - processed=${processed} active=${soFar.active} inactive=${soFar.inactive} notFound=${soFar.notFound} conflict=${soFar.conflict} errors=${soFar.error} remaining=${batch.length - processed}`,
      );
    }
  }

  const byOutcome: Record<RunOutcome, RunResult[]> = {
    SUCCESS_ACTIVE: [],
    SUCCESS_INACTIVE: [],
    NOT_FOUND: [],
    DATA_CONFLICT: [],
    FETCH_ERROR: [],
  };
  for (const r of results) byOutcome[r.outcome].push(r);

  console.log('\n=== SUMMARY ===');
  console.log('Requests totalt:', requestCount);
  for (const key of Object.keys(byOutcome) as RunOutcome[]) {
    console.log(`  ${key}: ${byOutcome[key].length}`);
  }

  console.log(
    '\n=== DEL 8: SAMTLIGA INACTIVE/NOT_FOUND/DATA_CONFLICT (full inspektion) ===',
  );
  for (const r of [
    ...byOutcome.SUCCESS_INACTIVE,
    ...byOutcome.NOT_FOUND,
    ...byOutcome.DATA_CONFLICT,
  ]) {
    console.log(
      `  ${r.outcome} org=${r.row.organisationNumber} name="${r.row.name}" municipality=${r.row.municipality} rawStatus="${r.rawStatus}" detail="${r.detail}"`,
    );
  }
  console.log('\n=== DEL 8: STICKPROV AV MINST 10 ACTIVE ===');
  for (const r of byOutcome.SUCCESS_ACTIVE.slice(0, 10)) {
    console.log(
      `  org=${r.row.organisationNumber} name="${r.row.name}" municipality=${r.row.municipality}`,
    );
  }

  console.log('\n=== DEL 19: RÅA INACTIVE-ORSAKER (bucketed) ===');
  const reasonBuckets = new Map<string, number>();
  for (const r of byOutcome.SUCCESS_INACTIVE) {
    const raw = r.rawStatus ?? '(okänd)';
    const lower = raw.toLowerCase();
    const bucket = lower.includes('konkurs')
      ? 'Konkurs'
      : lower.includes('likvidation')
        ? 'Likvidation'
        : lower.includes('ingen verksamhet')
          ? 'Ingen verksamhet de senaste tio åren'
          : 'annan inactive-orsak';
    reasonBuckets.set(bucket, (reasonBuckets.get(bucket) ?? 0) + 1);
  }
  console.log(Object.fromEntries(reasonBuckets));

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087B activity verification misslyckades:', err);
  process.exit(1);
});
