import 'dotenv/config';
import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyBrfActivity } from '../brf-activity-classification';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';

/**
 * BRF-087B DEL 3/4: HELT READ-ONLY. Fryser (live query, INGEN hårdkodad
 * BRF-085-siffra) samtliga `Brf` som `classifyBrfActivity()` (BRF-085, ren,
 * oförändrad) klassificerar UNKNOWN - dvs. saknar HELT en
 * `BolagsverketOrganisation`-snapshot (den enda källa klassificeraren
 * använder). Skriver DEN FRUSNA listan till en JSON-fil (populationen kan
 * vara i storleksordningen tusentals - ohanterligt som en TS-array-literal,
 * se BRF-082/087A:s mönster för mindre populationer) - `activity-
 * verification-run.pilot.cli.ts` läser SEDAN uteslutande från DENNA fil med
 * statisk `--start`/`--limit`-chunkning, ALDRIG en ny, live-omhärledd
 * "återstående UNKNOWN"-fråga (BRF-083s permanenta regel: en sådan fråga
 * skulle krympa mellan varje chunk eftersom en lyckad verifiering FLYTTAR
 * en Brf ut ur UNKNOWN-bucketen).
 */

const OUTPUT_PATH = join(__dirname, 'data', 'brf-087b-target.json');

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    '=== BRF-087B DEL 0-1: LIVE BASELINE (classifyBrfActivity, hela populationen) ===',
  );
  const totalBrf = await prisma.brf.count();
  const allBrf = await prisma.brf.findMany({
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      municipality: true,
    },
  });
  const snapshots = await prisma.bolagsverketOrganisation.findMany({
    select: { brfId: true, status: true },
  });
  const snapshotByBrfId = new Map(snapshots.map((s) => [s.brfId, s]));

  const classifications = allBrf.map((brf) => ({
    brf,
    classification: classifyBrfActivity({
      snapshot: snapshotByBrfId.get(brf.id) ?? null,
    }),
  }));

  const counts = { VERIFIED_ACTIVE: 0, VERIFIED_INACTIVE: 0, UNKNOWN: 0 };
  for (const c of classifications) counts[c.classification.status] += 1;
  const coverage =
    ((counts.VERIFIED_ACTIVE + counts.VERIFIED_INACTIVE) / totalBrf) * 100;

  console.log('TOTAL_RECORDS:', totalBrf);
  console.log('VERIFIED_ACTIVE:', counts.VERIFIED_ACTIVE);
  console.log('VERIFIED_INACTIVE:', counts.VERIFIED_INACTIVE);
  console.log('UNKNOWN_ACTIVITY:', counts.UNKNOWN);
  console.log(
    'TOTAL check:',
    counts.VERIFIED_ACTIVE + counts.VERIFIED_INACTIVE + counts.UNKNOWN ===
      totalBrf
      ? 'OK (summan stämmer)'
      : 'AVVIKELSE!',
  );
  console.log('ACTIVITY_VERIFICATION_COVERAGE:', `${coverage.toFixed(1)}%`);

  console.log('\n=== DEL 2: MUNICIPALITY BASELINE ===');
  for (const m of ['Göteborg', 'Mölndal', 'Partille']) {
    const rows = classifications.filter((c) => c.brf.municipality === m);
    const active = rows.filter(
      (r) => r.classification.status === 'VERIFIED_ACTIVE',
    ).length;
    const inactive = rows.filter(
      (r) => r.classification.status === 'VERIFIED_INACTIVE',
    ).length;
    const unknown = rows.filter(
      (r) => r.classification.status === 'UNKNOWN',
    ).length;
    const cov =
      rows.length > 0
        ? (((active + inactive) / rows.length) * 100).toFixed(1)
        : 'n/a';
    console.log(
      `${m}: TOTAL=${rows.length} ACTIVE=${active} INACTIVE=${inactive} UNKNOWN=${unknown} coverage=${cov}%`,
    );
  }

  console.log('\n=== DEL 3: TARGET FREEZE (UNKNOWN_ACTIVITY, live) ===');
  const unknownRows = classifications.filter(
    (c) => c.classification.status === 'UNKNOWN',
  );
  console.log('UNKNOWN_ACTIVITY (kandidat-target):', unknownRows.length);

  console.log('\n=== DEL 4: PREFLIGHT-KLASSIFICERING ===');
  const orgNumberCounts = new Map<string, number>();
  for (const c of unknownRows) {
    if (!c.brf.organisationNumber) continue;
    const norm = normalizeOrgNumberDigits(c.brf.organisationNumber);
    orgNumberCounts.set(norm, (orgNumberCounts.get(norm) ?? 0) + 1);
  }

  const ready: {
    id: string;
    organisationNumber: string;
    name: string;
    municipality: string | null;
  }[] = [];
  const skipAlreadyVerified = 0; // strukturellt 0 här (target ÄR redan UNKNOWN-filtrerad), redovisas för fullständighet.
  let invalidOrgNr = 0;
  let dataConflict = 0;

  for (const c of unknownRows) {
    const raw = c.brf.organisationNumber;
    if (!raw) {
      invalidOrgNr += 1;
      continue;
    }
    const norm = normalizeOrgNumberDigits(raw);
    if (norm.length !== 10) {
      invalidOrgNr += 1;
      continue;
    }
    if ((orgNumberCounts.get(norm) ?? 0) > 1) {
      dataConflict += 1;
      console.log(
        `  DATA_CONFLICT: org=${raw} (normaliserat ${norm}) delas av flera Brf-rader - exkluderad från sharp run.`,
      );
      continue;
    }
    ready.push({
      id: c.brf.id,
      organisationNumber: norm,
      name: c.brf.name,
      municipality: c.brf.municipality,
    });
  }

  console.log('READY:', ready.length);
  console.log(
    'SKIP_ALREADY_VERIFIED:',
    skipAlreadyVerified,
    '(strukturellt 0 - target är redan UNKNOWN-filtrerad)',
  );
  console.log('INVALID_ORGNR:', invalidOrgNr);
  console.log('DATA_CONFLICT:', dataConflict);
  console.log(
    'Kontroll: READY + INVALID_ORGNR + DATA_CONFLICT =',
    ready.length + invalidOrgNr + dataConflict,
    '=== UNKNOWN_ACTIVITY?',
    ready.length + invalidOrgNr + dataConflict === unknownRows.length
      ? 'JA'
      : 'NEJ - AVVIKELSE',
  );

  const sorted = [...ready].sort((a, b) => a.id.localeCompare(b.id));

  console.log('\n=== DEL 3 (forts): REPRESENTATION I MÅLKOMMUNERNA ===');
  for (const m of ['Göteborg', 'Mölndal', 'Partille']) {
    console.log(
      `  ${m} i READY-target:`,
      sorted.filter((r) => r.municipality === m).length,
    );
  }

  // DEL 7: Fas A (piloten, --start=0 --limit=50) kräver deterministisk
  // representation från Göteborg/Mölndal/Partille "om populationen
  // tillåter". Ett blint första-50-utsnitt ur den id-sorterade listan
  // riskerar att missa de mindre kommunerna (Mölndal/Partille är en liten
  // andel av totalen) - lyft därför en stratifierad delmängd (id-sorterad
  // INOM varje kommun, för determinism) till FRONTEN av den frusna listan.
  // Resten av listan (alla kommuner, id-sorterad, exkl. pilotvalet) följer
  // därefter oförändrad - Fas B/C:s chunkning kräver INGEN stratifiering.
  const PILOT_QUOTA: Record<string, number> = {
    Göteborg: 20,
    Mölndal: 15,
    Partille: 15,
  };
  const pilotStratified: typeof sorted = [];
  for (const [m, quota] of Object.entries(PILOT_QUOTA)) {
    pilotStratified.push(
      ...sorted.filter((r) => r.municipality === m).slice(0, quota),
    );
  }
  const pilotIds = new Set(pilotStratified.map((r) => r.id));
  const remainder = sorted.filter((r) => !pilotIds.has(r.id));
  const finalOrder = [...pilotStratified, ...remainder];

  console.log(
    '\n=== DEL 7: FAS A-PILOTENS STRATIFIERADE URVAL (först i frusen lista) ===',
  );
  console.log('Pilot totalt:', pilotStratified.length);
  for (const m of ['Göteborg', 'Mölndal', 'Partille']) {
    console.log(
      `  ${m} i pilot:`,
      pilotStratified.filter((r) => r.municipality === m).length,
    );
  }

  mkdirSync(join(__dirname, 'data'), { recursive: true });
  writeFileSync(OUTPUT_PATH, JSON.stringify(finalOrder, null, 2), 'utf-8');
  console.log(
    `\nFrusen target skriven till ${OUTPUT_PATH} (${sorted.length} rader).`,
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087B target freeze misslyckades:', err);
  process.exit(1);
});
