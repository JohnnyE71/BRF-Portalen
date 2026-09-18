import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import {
  classifyOutsideScbReason,
  computeExplanationRate,
  computeMunicipalityComparison,
  isLabelMisleading,
  safeRatioPercent,
} from '../population-definition-audit-logic';

/**
 * BRF-096A: READ-ONLY audit - reproducerar de centrala frågorna bakom
 * "varför visar BRF-Portalen ~24 911 BRF i Sverige samtidigt som portalens
 * egen, verifierat aktiva population per kommun ofta överstiger detta tal".
 * 0 skrivningar, 0 nya externa anrop (SCB/Bolagsverket/Brave/SvenskBRF) -
 * läser UTESLUTANDE redan lagrad data (Municipality, BrfPopulationDiscoveryRun,
 * Brf, BolagsverketOrganisation, ScbPopulationDiscrepancyCheck).
 */

function printHeader(title: string) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    '=== SPRINT BRF-096A: POPULATION DEFINITION AUDIT (READ-ONLY) ===',
  );
  console.log('Körningstidpunkt:', new Date().toISOString());

  // -------------------------------------------------------------------
  // DEL 2/3: nationell SCB-summa - EXAKT samma logik som
  // computeNationalPopulationTotal() (senaste COMPLETED SCB_BUSINESS_
  // REGISTRY/PREVIEW-körning per kommun), reproducerad här direkt mot
  // BrfPopulationDiscoveryRun för full transparens om källan.
  // -------------------------------------------------------------------
  printHeader('DEL 1-3: SCB-NATIONELL SUMMA - SPÅRNING TILL KÄLLA');
  const runs = await prisma.brfPopulationDiscoveryRun.findMany({
    where: {
      source: 'SCB_BUSINESS_REGISTRY',
      mode: 'PREVIEW',
      status: 'COMPLETED',
    },
    orderBy: { startedAt: 'desc' },
    select: {
      scopeValue: true,
      municipalityCode: true,
      totalSourceRecords: true,
      totalBrfRecords: true,
      startedAt: true,
    },
  });
  const latestByMunicipality = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    if (!latestByMunicipality.has(run.scopeValue)) {
      latestByMunicipality.set(run.scopeValue, run);
    }
  }
  const latest = [...latestByMunicipality.values()];
  const scbNationalSum = latest.reduce((s, r) => s + r.totalSourceRecords, 0);
  const analyzed = latest.filter(
    (r) => r.totalBrfRecords === r.totalSourceRecords && r.totalBrfRecords > 0,
  ).length;
  const countOnly = latest.filter(
    (r) => r.totalBrfRecords === 0 && r.totalSourceRecords > 0,
  ).length;
  console.log({
    MUNICIPALITIES_WITH_SCB_COUNT: latest.length,
    SCB_NATIONAL_SUM: scbNationalSum,
    ANALYZED_MUNICIPALITIES: analyzed,
    COUNT_ONLY_MUNICIPALITIES: countOnly,
    oldestSnapshot: latest.reduce(
      (min, r) => (r.startedAt < min ? r.startedAt : min),
      latest[0]?.startedAt ?? new Date(),
    ),
    newestSnapshot: latest.reduce(
      (max, r) => (r.startedAt > max ? r.startedAt : max),
      latest[0]?.startedAt ?? new Date(),
    ),
  });
  console.log(
    'Källa (verifierad i kod, ej gissad): SCB Företagsregistret hamtaforetag-API, filter Företagsstatus=1 (verksam)+Registreringsstatus=1 (registrerad)+Juridisk form=53 (Bostadsrättsförening)+SätesKommun=<kod>. Se scb-business-registry-population.provider.ts buildActiveBrfFilterBody().',
  );

  // -------------------------------------------------------------------
  // DEL 9: portalens egen, globala aktivitetsklassificering.
  // -------------------------------------------------------------------
  printHeader(
    'DEL 9: BRF-PORTALENS LIVE-POPULATION (classifyBrfActivity-proxy)',
  );
  const [totalBrf, snapshots] = await Promise.all([
    prisma.brf.count(),
    prisma.bolagsverketOrganisation.findMany({
      select: { brfId: true, status: true },
    }),
  ]);
  const inactiveCount = snapshots.filter((s) => s.status !== null).length;
  const activeCount = snapshots.filter((s) => s.status === null).length;
  const unknownCount = totalBrf - snapshots.length;
  console.log({
    TOTAL_BRF: totalBrf,
    VERIFIED_ACTIVE: activeCount,
    VERIFIED_INACTIVE: inactiveCount,
    UNKNOWN_ACTIVITY: unknownCount,
    ACTIVITY_VERIFICATION_COVERAGE: safeRatioPercent(
      activeCount + inactiveCount,
      totalBrf,
    ),
  });

  // -------------------------------------------------------------------
  // DEL 10: kommunjämförelse.
  // -------------------------------------------------------------------
  printHeader('DEL 10: KOMMUNJÄMFÖRELSE');
  const targetMunicipalities = [
    'Göteborg',
    'Mölndal',
    'Partille',
    'Askersund',
    'Alvesta',
    'Bjuv',
  ];
  const [brfGroups] = await Promise.all([
    prisma.brf.findMany({
      where: { municipality: { in: targetMunicipalities } },
      select: { municipality: true, id: true },
    }),
  ]);
  const brfIds = brfGroups.map((b) => b.id);
  const snapshotsForTargets = await prisma.bolagsverketOrganisation.findMany({
    where: { brfId: { in: brfIds } },
    select: { brfId: true, status: true },
  });
  const activeSetForTargets = new Set(
    snapshotsForTargets.filter((s) => s.status === null).map((s) => s.brfId),
  );
  const runsByMuniName = new Map(latest.map((r) => [r.scopeValue, r]));
  for (const muni of targetMunicipalities) {
    const rows = brfGroups.filter((b) => b.municipality === muni);
    const active = rows.filter((r) => activeSetForTargets.has(r.id)).length;
    const scbRef = runsByMuniName.get(muni)?.totalSourceRecords ?? null;
    const comparison = computeMunicipalityComparison({
      municipality: muni,
      portalTotal: rows.length,
      verifiedActive: active,
      scbReference: scbRef,
    });
    console.log(
      `  ${muni}: portal=${comparison.portalTotal} aktiva=${comparison.verifiedActive} SCB=${comparison.scbReference ?? 'okänd'} | portal/SCB=${comparison.portalToScbPercent ?? 'N/A'}% aktiva/SCB=${comparison.activeToScbPercent ?? 'N/A'}%`,
    );
  }

  // -------------------------------------------------------------------
  // DEL 11-13: Göteborg deep dive via redan lagrad ScbPopulationDiscrepancyCheck.
  // INGEN ny SCB-lookup - läser ENDAST redan cachade rader.
  // -------------------------------------------------------------------
  printHeader(
    'DEL 11-13: GÖTEBORG DEEP DIVE (redan lagrad individdata, 0 nya SCB-anrop)',
  );
  const goteborg = await prisma.municipality.findFirst({
    where: { name: 'Göteborg' },
  });
  const checks = goteborg
    ? await prisma.scbPopulationDiscrepancyCheck.findMany({
        where: { municipalityCode: goteborg.code },
        select: { organisationNumber: true, reasonCode: true, checkedAt: true },
      })
    : [];
  const reasons = checks.map((c) => classifyOutsideScbReason(c.reasonCode));
  const explanation = computeExplanationRate(reasons);
  const reasonCounts = new Map<string, number>();
  for (const r of reasons) reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
  console.log({
    CHECKED_ORGANISATIONS: checks.length,
    checkedAtRange:
      checks.length > 0
        ? [
            checks.reduce(
              (min, c) => (c.checkedAt < min ? c.checkedAt : min),
              checks[0].checkedAt,
            ),
            checks.reduce(
              (max, c) => (c.checkedAt > max ? c.checkedAt : max),
              checks[0].checkedAt,
            ),
          ]
        : null,
    reasonDistribution: Object.fromEntries(reasonCounts),
    ...explanation,
  });
  console.log(
    'DEL 12 (membership-granularitet): INDIVIDNIVÅ finns för denna redan kontrollerade delmängd (ScbPopulationDiscrepancyCheck, en rad per verkligt kontrollerat org.nr) - INTE bara ett aggregat. Utanför denna delmängd (kandidater aldrig individuellt kontrollerade) finns ENDAST det kommun-aggregerade SCB-antalet - INGEN individuell membership kan då avgöras, och ingen ny kontroll gjordes i denna sprint.',
  );

  // -------------------------------------------------------------------
  // DEL 14/15/17: registreringsdatum, organisationsform, källa - för samma checkade Göteborg-delmängd.
  // -------------------------------------------------------------------
  printHeader(
    'DEL 14/15/17: REGISTRERINGSDATUM / ORGANISATIONSFORM / KÄLLA (samma delmängd)',
  );
  const orgNumbers = checks.map((c) => c.organisationNumber);
  const brfRows = await prisma.brf.findMany({
    where: { organisationNumber: { in: orgNumbers } },
    select: {
      organisationForm: true,
      registeredAt: true,
      sourceReference: { select: { source: { select: { type: true } } } },
    },
  });
  const formCounts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();
  let registeredBefore2024 = 0;
  let registeredFrom2024 = 0;
  let registeredUnknown = 0;
  for (const b of brfRows) {
    const form = b.organisationForm ?? '(okänd)';
    formCounts.set(form, (formCounts.get(form) ?? 0) + 1);
    const sourceType = b.sourceReference?.source?.type ?? '(ingen källa)';
    sourceCounts.set(sourceType, (sourceCounts.get(sourceType) ?? 0) + 1);
    if (!b.registeredAt) registeredUnknown += 1;
    else if (b.registeredAt >= new Date('2024-01-01')) registeredFrom2024 += 1;
    else registeredBefore2024 += 1;
  }
  console.log('Organisationsform:', Object.fromEntries(formCounts));
  console.log(
    'Källa (Brf.sourceReference.source.type):',
    Object.fromEntries(sourceCounts),
  );
  console.log({ registeredBefore2024, registeredFrom2024, registeredUnknown });

  // -------------------------------------------------------------------
  // DEL 22/23: enkel UI-label-audit (statisk lista, verifierad manuellt mot faktisk kod - se Slutrapport).
  // -------------------------------------------------------------------
  printHeader(
    'DEL 22/23: UI-LABEL-SANITY-CHECK (statiska etiketter, manuellt inventerade)',
  );
  const knownLabels = [
    'BRF enligt SCB',
    'BRF-Portalen',
    'Täckning mot SCB-referens',
    'Kommuner med SCB-data',
    'Officiell population',
    'Kända i portalen',
    'Täckningsgrad (analyserade)',
  ];
  for (const label of knownLabels) {
    console.log(`  "${label}": misleading=${isLabelMisleading(label)}`);
  }

  console.log('\n=== BRF-096A AUDIT KLAR ===');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-096A audit misslyckades:', err);
  process.exit(1);
});
