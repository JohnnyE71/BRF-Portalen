import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyBrfActivity } from '../brf-activity-classification';

/**
 * BRF-085 SPÅR A: helt read-only analys av aktivitets-evidens för
 * SAMTLIGA 2120 Brf. Använder UTESLUTANDE redan lagrad data - 0 externa
 * anrop (DEL A2/C1) i rapport-läget; `--apply` skriver ENDAST raw status
 * för de två redan dubbelt verifierade INACTIVE-fallen (DEL A18). Bygger
 * på `classifyBrfActivity()` (`brf-activity-classification.ts`) - EN
 * kanonisk klassificerare (DEL A17) som ENDAST använder
 * `BolagsverketOrganisation`-snapshoten (200 Brf) som evidenskälla - se
 * den filens header för varför länkad `BrfCandidate`-data MEDVETET
 * uteslöts (en verklig, empiriskt uppmätt SCB/Bolagsverket-fältdelnings-
 * tvetydighet upptäckt under denna sprint).
 */

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log('=== BRF-085 SPÅR A: Active Population Analysis (READ-ONLY) ===');

  // DEL A1: Brf.status-inventering.
  const totalBrf = await prisma.brf.count();
  const statusNonNull = await prisma.brf.count({
    where: { status: { not: null } },
  });
  console.log('\n=== DEL A1: Brf.status-inventering ===');
  console.log(
    'TOTAL:',
    totalBrf,
    '| status NON-NULL:',
    statusNonNull,
    '| status NULL:',
    totalBrf - statusNonNull,
  );
  console.log(
    'OBS: null betyder "ingen status lagrad" - INTE bevisat ACTIVE (se DEL A2 för faktisk evidensbaserad klassificering).',
  );

  // Hämta all data som klassificeraren behöver, i EN batch (ingen N+1).
  // OBS: `linkedCandidate`-källan (sourceStatus/verifiedAt) användes
  // MEDVETET INTE, se `brf-activity-classification.ts`s header för den
  // fullständiga analysen av varför (SCB/Bolagsverket delar samma fält
  // med motsatt konvention, ingen tillförlitlig ursprungsmarkör finns).
  const allBrf = await prisma.brf.findMany({
    select: { id: true, municipality: true, status: true },
  });
  const snapshots = await prisma.bolagsverketOrganisation.findMany({
    select: { brfId: true, status: true, fetchedAt: true },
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

  console.log('\n=== DEL A7: FÖRESLAGEN MODELL - GLOBAL FÖRDELNING ===');
  console.log(
    'TOTAL_RECORDS:',
    totalBrf,
    '| VERIFIED_ACTIVE:',
    counts.VERIFIED_ACTIVE,
    '| VERIFIED_INACTIVE:',
    counts.VERIFIED_INACTIVE,
    '| UNKNOWN_ACTIVITY:',
    counts.UNKNOWN,
  );

  // DEL A11: verification coverage.
  const coverage =
    ((counts.VERIFIED_ACTIVE + counts.VERIFIED_INACTIVE) / totalBrf) * 100;
  console.log('\n=== DEL A11: ACTIVITY VERIFICATION COVERAGE (globalt) ===');
  console.log(`${coverage.toFixed(1)}% ((ACTIVE+INACTIVE)/TOTAL)`);

  // DEL A3: source breakdown.
  console.log('\n=== DEL A3: SOURCE BREAKDOWN ===');
  const brfWithSource = await prisma.brf.findMany({
    select: {
      id: true,
      sourceReference: { select: { source: { select: { type: true } } } },
    },
  });
  const sourceTypeByBrfId = new Map(
    brfWithSource.map((b) => [b.id, b.sourceReference?.source.type ?? 'NONE']),
  );
  const sourceBreakdown: Record<
    string,
    { total: number; active: number; inactive: number; unknown: number }
  > = {};
  for (const c of classifications) {
    const src = sourceTypeByBrfId.get(c.brf.id) ?? 'NONE';
    sourceBreakdown[src] ??= { total: 0, active: 0, inactive: 0, unknown: 0 };
    sourceBreakdown[src].total += 1;
    if (c.classification.status === 'VERIFIED_ACTIVE')
      sourceBreakdown[src].active += 1;
    else if (c.classification.status === 'VERIFIED_INACTIVE')
      sourceBreakdown[src].inactive += 1;
    else sourceBreakdown[src].unknown += 1;
  }
  console.log(sourceBreakdown);

  // DEL A4: municipality breakdown.
  console.log('\n=== DEL A4: MUNICIPALITY BREAKDOWN ===');
  const municipalities = ['Göteborg', 'Mölndal', 'Partille'];
  for (const m of municipalities) {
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
    console.log(
      `${m}: TOTAL=${rows.length} VERIFIED_ACTIVE=${active} VERIFIED_INACTIVE=${inactive} UNKNOWN=${unknown}`,
    );
  }

  // DEL A5: de två kända INACTIVE.
  console.log('\n=== DEL A5: DE TVÅ KÄNDA INACTIVE (verifiering) ===');
  const knownRows = await prisma.brf.findMany({
    where: { organisationNumber: { in: ['769605-4951', '769612-3343'] } },
    select: { id: true, organisationNumber: true, name: true, status: true },
  });
  for (const row of knownRows) {
    const c = classifications.find((x) => x.brf.id === row.id);
    console.log(
      `org=${row.organisationNumber} name="${row.name}" classification=${c?.classification.status} detail=${c?.classification.detail}`,
    );
  }

  // DEL A10: coverage simulation (Göteborg).
  console.log('\n=== DEL A10: COVERAGE SIMULATION (Göteborg) ===');
  const gbgRows = classifications.filter(
    (c) => c.brf.municipality === 'Göteborg',
  );
  const gbgActive = gbgRows.filter(
    (r) => r.classification.status === 'VERIFIED_ACTIVE',
  ).length;
  const gbgUnknown = gbgRows.filter(
    (r) => r.classification.status === 'UNKNOWN',
  ).length;
  const scbRow = await prisma.$queryRaw<
    { total_source_records: number | null }[]
  >`
    SELECT total_source_records FROM brf_population_discovery_run
    WHERE municipality_code = '1480' AND status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1
  `;
  const scbGoteborg = scbRow[0]?.total_source_records ?? 0;
  console.log(
    'Göteborg TOTAL:',
    gbgRows.length,
    '| SCB-referens:',
    scbGoteborg,
  );
  console.log(
    'TOTAL/SCB:',
    scbGoteborg > 0
      ? `${((gbgRows.length / scbGoteborg) * 100).toFixed(1)}%`
      : 'n/a',
  );
  console.log(
    'VERIFIED_ACTIVE/SCB:',
    scbGoteborg > 0
      ? `${((gbgActive / scbGoteborg) * 100).toFixed(1)}%`
      : 'n/a',
  );
  console.log(
    'UNKNOWN Göteborg:',
    gbgUnknown,
    `(${((gbgUnknown / gbgRows.length) * 100).toFixed(1)}% av Göteborg-populationen)`,
  );
  if (gbgUnknown / gbgRows.length > 0.3) {
    console.log(
      'VARNING: VERIFIED_ACTIVE-populationen är för ofullständig (>30% UNKNOWN) för att coverage-siffran ensam ska vara meningsfull utan att också ange verification coverage (se DEL A11).',
    );
  }

  // DEL A11 per kommun.
  console.log('\n=== DEL A11: VERIFICATION COVERAGE PER KOMMUN ===');
  for (const m of municipalities) {
    const rows = classifications.filter((c) => c.brf.municipality === m);
    const verified = rows.filter(
      (r) => r.classification.status !== 'UNKNOWN',
    ).length;
    console.log(
      `${m}: ${((verified / rows.length) * 100).toFixed(1)}% (${verified}/${rows.length})`,
    );
  }

  // DEL A14: freshness distribution (för de Brf som HAR ett fetchedAt via snapshot).
  console.log(
    '\n=== DEL A14: EVIDENCE FRESHNESS (för Brf med BolagsverketOrganisation-snapshot) ===',
  );
  const now = Date.now();
  const buckets = { '<30': 0, '30-90': 0, '91-365': 0, '>365': 0 };
  for (const s of snapshots) {
    const days = (now - s.fetchedAt.getTime()) / (1000 * 60 * 60 * 24);
    if (days < 30) buckets['<30'] += 1;
    else if (days < 90) buckets['30-90'] += 1;
    else if (days < 365) buckets['91-365'] += 1;
    else buckets['>365'] += 1;
  }
  console.log(
    buckets,
    '| unknown (ingen snapshot):',
    totalBrf - snapshots.length,
  );

  // DEL A15: external refresh preflight (simulering, 0 calls).
  console.log(
    '\n=== DEL A15: EXTERNAL REFRESH PREFLIGHT (simulering, 0 calls) ===',
  );
  const unknownCount = counts.UNKNOWN;
  console.log('Anrop för 100% coverage (samtliga UNKNOWN):', unknownCount);
  console.log(
    'Anrop för 95% coverage:',
    Math.max(0, unknownCount - Math.ceil(totalBrf * 0.05)),
  );
  console.log(
    'Anrop för 90% coverage:',
    Math.max(0, unknownCount - Math.ceil(totalBrf * 0.1)),
  );

  // DEL A18: raw status för de två kända INACTIVE - ENDAST dessa två,
  // ENDAST om läget är --apply. Evidensen är redan dubbelt bekräftad
  // (BRF-084A/B:s egna riktade uppslag OCH denna äldre, oberoende
  // BolagsverketOrganisation-snapshot - se DEL A5 ovan).
  const applyMode = process.argv.includes('--apply');
  console.log(
    `\n=== DEL A18: DE TVÅ INACTIVE - ${applyMode ? 'APPLY' : 'DRY-RUN'} ===`,
  );
  for (const row of knownRows) {
    const c = classifications.find((x) => x.brf.id === row.id);
    if (!c || c.classification.status !== 'VERIFIED_INACTIVE') {
      console.log(
        `org=${row.organisationNumber}: HOPPAR ÖVER - inte VERIFIED_INACTIVE enligt klassificeraren.`,
      );
      continue;
    }
    console.log(
      `org=${row.organisationNumber} name="${row.name}": Brf.status "${row.status ?? 'null'}" -> "${c.classification.rawStatus}"`,
    );
    if (applyMode) {
      await prisma.brf.update({
        where: { id: row.id },
        data: { status: c.classification.rawStatus },
      });
      console.log('  -> UPPDATERAD.');
    }
  }
  if (!applyMode) {
    console.log(
      '\nKör med --apply för att skriva raw status på ENDAST dessa två.',
    );
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-085 SPÅR A-analys misslyckades:', err);
  process.exit(1);
});
