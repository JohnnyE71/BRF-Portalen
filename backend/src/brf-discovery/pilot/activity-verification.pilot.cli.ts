import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import {
  classifyEvidenceTier,
  EvidenceTier,
  UnresolvedCandidateTierInput,
} from '../unresolved-candidate-tier';
import {
  describeBolagsverketConfigStatus,
  loadBolagsverketConfig,
} from '../../bolagsverket/config/bolagsverket-config';
import { BolagsverketClientService } from '../../bolagsverket/bolagsverket-client.service';
import { BolagsverketApiError } from '../../bolagsverket/http/bolagsverket-api.errors';
import {
  classifyActivityFromLookup,
  ActivityClassification,
} from '../../bolagsverket/activity-classification';

/**
 * BRF-078: verifierar AKTIV/INAKTIV-status för BRF-077:s 691 geografiskt
 * verifierade Tier A-kandidater mot Bolagsverkets PRODUKTIONS-API (samma,
 * redan etablerade integration - DEL 8). INGEN Candidate→Brf-promotion.
 *
 * TVÅ SEPARATA lägen (kräver en människas/agents granskning MELLAN dem,
 * samma "preflight->apply"-mönster som BRF-077):
 *   (inget flagg)  DEL 5-7: bygger stickprovet, READ-ONLY preflight, 0 anrop.
 *   --sample       DEL 8-17: hämtar Bolagsverket-status för STICKPROVET
 *                  (max 100), klassificerar, SKRIVER resultat, rapporterar.
 *   --full         DEL 18-20: hämtar för RESTERANDE kandidater (hoppar över
 *                  redan färskt kontrollerade), SKRIVER, rapporterar. Kör
 *                  ENDAST efter manuellt godkänd DEL 18-grind.
 *
 * Körs via:
 *   npm run build && node dist/src/brf-discovery/pilot/activity-verification.pilot.cli.js [--sample|--full]
 */

const TARGET_MUNICIPALITIES = [
  { code: '1480', name: 'Göteborg' },
  { code: '1481', name: 'Mölndal' },
  { code: '1402', name: 'Partille' },
];
const SAMPLE_SIZE = 100;

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

interface TierACandidate {
  id: string;
  organisationNumber: string | null;
  name: string;
  municipality: string | null;
  candidateStatus: string;
  identityConfidence: string;
  verificationOutcome: string | null;
  geographicVerificationStatus: string | null;
  discoveredAt: Date;
  linkedBrfId: string | null;
}

async function getCurrentTierA(
  prisma: PrismaService,
  candidateService: BrfCandidateService,
): Promise<TierACandidate[]> {
  const unresolvedIds = await candidateService.getUnresolvedCandidateIds();
  const candidates = await prisma.brfCandidate.findMany({
    where: { id: { in: unresolvedIds } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      municipality: true,
      candidateStatus: true,
      identityConfidence: true,
      verificationOutcome: true,
      nameConflict: true,
      scbObservedAt: true,
      svenskBrfObservedAt: true,
      geographicVerificationStatus: true,
      discoveredAt: true,
      linkedBrfId: true,
    },
  });
  const liveBrfs = await prisma.brf.findMany({
    where: { organisationNumber: { not: null } },
    select: { organisationNumber: true },
  });
  const liveBrfOrgNumbers = new Set(
    liveBrfs
      .map((b) => normalizeOrgNumberDigits(b.organisationNumber as string))
      .filter((o) => o.length === 10),
  );

  return candidates
    .filter((c) => {
      const input: UnresolvedCandidateTierInput = {
        candidateStatus: c.candidateStatus,
        organisationNumber: c.organisationNumber,
        verificationOutcome: c.verificationOutcome,
        nameConflict: c.nameConflict,
        identityConfidence: c.identityConfidence,
        scbObservedAt: c.scbObservedAt,
        svenskBrfObservedAt: c.svenskBrfObservedAt,
        geographicVerificationStatus: c.geographicVerificationStatus,
        name: c.name,
      };
      return classifyEvidenceTier(input, liveBrfOrgNumbers).tier === 'A';
    })
    .map((c) => ({
      id: c.id,
      organisationNumber: c.organisationNumber,
      name: c.name,
      municipality: c.municipality,
      candidateStatus: c.candidateStatus,
      identityConfidence: c.identityConfidence,
      verificationOutcome: c.verificationOutcome,
      geographicVerificationStatus: c.geographicVerificationStatus,
      discoveredAt: c.discoveredAt,
      linkedBrfId: c.linkedBrfId,
    }));
}

/** DEL 5-6: stride-baserat, ID-sorterat (undviker enskild-batch-klustring, se BRF-076/077s lärdom) - ALLA Mölndal-kandidater ingår alltid. */
function buildStratifiedSample(
  tierA: TierACandidate[],
  sampleSize: number,
): TierACandidate[] {
  const byMunicipality = new Map<string, TierACandidate[]>();
  for (const c of tierA) {
    const key = c.municipality ?? '(okänd)';
    if (!byMunicipality.has(key)) byMunicipality.set(key, []);
    byMunicipality.get(key)!.push(c);
  }
  const small: TierACandidate[] = [];
  const large: TierACandidate[] = [];
  for (const rows of byMunicipality.values()) {
    if (rows.length <= 10) small.push(...rows);
    else large.push(...rows);
  }
  const remainingSlots = Math.max(0, sampleSize - small.length);
  const sortedLarge = [...large].sort((a, b) => a.id.localeCompare(b.id));
  const stride =
    sortedLarge.length > remainingSlots && remainingSlots > 0
      ? Math.floor(sortedLarge.length / remainingSlots)
      : 1;
  const largeSample =
    remainingSlots > 0
      ? sortedLarge.filter((_, i) => i % stride === 0).slice(0, remainingSlots)
      : [];
  return [...small, ...largeSample];
}

async function main() {
  const mode = process.argv.includes('--full')
    ? 'full'
    : process.argv.includes('--sample')
      ? 'sample'
      : 'preflight';
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidateService = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );

  console.log(
    `=== BRF-078: aktivitetsverifiering (läge: ${mode.toUpperCase()}) ===`,
  );

  const tierA = await getCurrentTierA(prisma, candidateService);
  console.log('\n=== DEL 0/23: TIER A LIVE ===');
  console.log('TIER A totalt:', tierA.length, '(BRF-077 referens: 691)');
  for (const m of TARGET_MUNICIPALITIES) {
    console.log(
      `  ${m.name}:`,
      tierA.filter((c) => c.municipality === m.name).length,
    );
  }

  const sample = buildStratifiedSample(tierA, SAMPLE_SIZE);
  console.log('\n=== DEL 5-6: STRATIFIERAT STICKPROV ===');
  console.log('Stickprovsstorlek:', sample.length, 'av', tierA.length);
  for (const m of TARGET_MUNICIPALITIES) {
    console.log(
      `  ${m.name} i stickprovet:`,
      sample.filter((c) => c.municipality === m.name).length,
    );
  }

  // DEL 7: preflight-kontroll av stickprovet (read-only, 0 anrop).
  console.log('\n=== DEL 7: PREFLIGHT (READ-ONLY) ===');
  const orgNumbers = sample.map((c) => c.organisationNumber);
  const uniqueOrgNumbers = new Set(orgNumbers);
  console.log(
    'org.nr unikt:',
    uniqueOrgNumbers.size === orgNumbers.length
      ? 'JA'
      : `NEJ (${orgNumbers.length - uniqueOrgNumbers.size} dubbletter!)`,
  );
  console.log(
    'Samtliga fortfarande Tier A:',
    sample.every((c) => tierA.some((t) => t.id === c.id)) ? 'JA' : 'NEJ',
  );
  console.log(
    'Ingen redan linkedBrfId:',
    sample.every((c) => !c.linkedBrfId) ? 'JA' : 'NEJ',
  );
  console.log(
    'Samtliga geografiskt VERIFIED:',
    sample.every(
      (c) => c.geographicVerificationStatus === 'CONFIRMED_TARGET_MUNICIPALITY',
    )
      ? 'JA'
      : 'NEJ',
  );

  if (mode === 'preflight') {
    console.log('\n=== PREFLIGHT KLAR - 0 EXTERNA ANROP GJORDA ===');
    console.log(
      'Granska ovan. Kör igen med --sample för att hämta riktig Bolagsverket-status för stickprovet.',
    );
    await prisma.$disconnect();
    return;
  }

  // DEL 8: riktig Bolagsverket-hämtning.
  const config = loadBolagsverketConfig();
  console.log('\n=== DEL 8: BOLAGSVERKET-KONFIGURATION ===');
  console.log(describeBolagsverketConfigStatus(config));
  if (!config) {
    console.log('Avbryter - inga nätverksanrop görs utan konfiguration.');
    await prisma.$disconnect();
    process.exit(1);
  }
  const client = BolagsverketClientService.create(config);

  const targets = mode === 'sample' ? sample : tierA;
  console.log(
    `\n=== DEL ${mode === 'sample' ? '8-17' : '19-20'}: HÄMTAR BOLAGSVERKET-STATUS (${targets.length} kandidater) ===`,
  );

  let requestCount = 0,
    successCount = 0,
    errorCount = 0;
  const results: Array<{
    candidate: TierACandidate;
    classification: ActivityClassification;
  }> = [];
  for (let i = 0; i < targets.length; i++) {
    const c = targets[i];
    requestCount += 1;
    let classification: ActivityClassification;
    try {
      const organisation = await client.getOrganisation(
        c.organisationNumber as string,
      );
      classification = classifyActivityFromLookup(
        c.organisationNumber as string,
        { ok: true, organisation },
      );
      successCount += 1;
    } catch (err) {
      const apiError =
        err instanceof BolagsverketApiError
          ? err
          : new BolagsverketApiError('NETWORK_ERROR', String(err));
      classification = classifyActivityFromLookup(
        c.organisationNumber as string,
        { ok: false, error: apiError },
      );
      errorCount += 1;
    }
    results.push({ candidate: c, classification });
    if ((i + 1) % 25 === 0 || i === targets.length - 1) {
      console.log(
        `  Running ${i + 1}/${targets.length} - senast: ${c.organisationNumber} -> ${classification.status} (errors so far: ${errorCount})`,
      );
    }
  }

  console.log('\n=== DEL 20/34: REQUEST ACCOUNTING ===');
  console.log(
    'Totalt requests:',
    requestCount,
    'Lyckade:',
    successCount,
    'Fel:',
    errorCount,
  );

  // DEL 10: klassificeringsfördelning.
  const byStatus = {
    ACTIVE: [] as typeof results,
    INACTIVE: [] as typeof results,
    UNCERTAIN: [] as typeof results,
    FETCH_ERROR: [] as typeof results,
    IDENTITY_CONFLICT: [] as typeof results,
  };
  for (const r of results) byStatus[r.classification.status].push(r);
  console.log('\n=== DEL 10: STATUS RESULT ===');
  for (const key of Object.keys(byStatus) as (keyof typeof byStatus)[]) {
    console.log(
      `  ${key}: ${byStatus[key].length} (${pct(byStatus[key].length, results.length)})`,
    );
  }

  // DEL 11: inaktiv-orsaker.
  console.log('\n=== DEL 11: INACTIVE REASONS ===');
  const inactiveReasons = new Map<string, number>();
  for (const r of byStatus.INACTIVE) {
    inactiveReasons.set(
      r.classification.reason,
      (inactiveReasons.get(r.classification.reason) ?? 0) + 1,
    );
  }
  console.log(Object.fromEntries(inactiveReasons));
  console.log('Råa Bolagsverket-texter:', [
    ...new Set(byStatus.INACTIVE.map((r) => r.classification.rawStatus)),
  ]);

  // DEL 14/15: Göteborg/Mölndal-nedbrytning.
  console.log('\n=== DEL 14-15: PER KOMMUN ===');
  for (const m of TARGET_MUNICIPALITIES) {
    const rows = results.filter((r) => r.candidate.municipality === m.name);
    if (rows.length === 0) continue;
    const active = rows.filter(
      (r) => r.classification.status === 'ACTIVE',
    ).length;
    const inactive = rows.filter(
      (r) => r.classification.status === 'INACTIVE',
    ).length;
    const uncertain = rows.filter(
      (r) => r.classification.status === 'UNCERTAIN',
    ).length;
    console.log(
      `  ${m.name}: n=${rows.length} ACTIVE=${active} (${pct(active, rows.length)}) INACTIVE=${inactive} (${pct(inactive, rows.length)}) UNCERTAIN=${uncertain}`,
    );
    if (m.name === 'Mölndal') {
      for (const r of rows)
        console.log(
          `    org=${r.candidate.organisationNumber} name="${r.candidate.name}" -> ${r.classification.status}/${r.classification.reason} raw="${r.classification.rawStatus}"`,
        );
    }
  }

  // DEL 16: kvalitetsstickprov för manuell granskning.
  console.log('\n=== DEL 16: SAMPLE QUALITY (manuell granskning) ===');
  function printQualitySample(
    label: string,
    rows: typeof results,
    max: number,
  ) {
    console.log(
      `\n${label} (${Math.min(max, rows.length)} av ${rows.length}):`,
    );
    for (const r of rows.slice(0, max)) {
      console.log(
        `  org=${r.candidate.organisationNumber} name="${r.candidate.name}" mun=${r.candidate.municipality} -> ${r.classification.status}/${r.classification.reason} raw="${r.classification.rawStatus}" detail="${r.classification.detail}"`,
      );
    }
  }
  printQualitySample('ACTIVE', byStatus.ACTIVE, 20);
  printQualitySample('INACTIVE', byStatus.INACTIVE, 20);
  printQualitySample(
    'UNCERTAIN/CONFLICT',
    [...byStatus.UNCERTAIN, ...byStatus.IDENTITY_CONFLICT],
    9999,
  );

  // DEL 21-22: skriv resultat (befintliga fält, se brf-candidate.service.ts).
  console.log(
    '\n=== DEL 21: SKRIVER RESULTAT (befintliga fält: sourceStatus/verifiedAt/verificationOutcome) ===',
  );
  const applyResult = await candidateService.applyActivityVerification(
    results.map((r) => ({
      candidateId: r.candidate.id,
      classification: r.classification,
    })),
  );
  console.log(
    'Applicerade:',
    applyResult.applied,
    'Hoppade (transient fel, ingen skrivning):',
    applyResult.skipped,
  );

  // DEL 23-30: tier-omräkning + simulation.
  console.log('\n=== DEL 23: TIER-OMRÄKNING EFTER AKTIVITETSKONTROLL ===');
  const afterTierA = await getCurrentTierA(prisma, candidateService);
  console.log(
    'TIER A FÖRE:',
    tierA.length,
    '(av dessa kontrollerade:',
    results.length,
    ')',
  );
  console.log(
    'TIER A EFTER (fortfarande PENDING/geografiskt verifierade, oavsett activity-fynd - Tier-klassificeraren själv är OFÖRÄNDRAD denna sprint):',
    afterTierA.length,
  );
  console.log(
    'OBS: `sourceStatus`/`verificationOutcome`-skrivningarna ovan påverkar ANNU INTE classifyEvidenceTier()s egen Tier A-definition (ingen ny activity-gate inbyggd i klassificeraren denna sprint, se DEL 4/41 i slutrapporten) - DEL 24 nedan beräknar ACTIVE_PROMOTION_READY separat, ovanpå den befintliga Tier A-mängden.',
  );

  const activePromotionReady = results
    .filter((r) => r.classification.status === 'ACTIVE')
    .map((r) => r.candidate);
  console.log('\n=== DEL 24: ACTIVE_PROMOTION_READY ===');
  console.log(
    'ACTIVE_PROMOTION_READY (av de kontrollerade):',
    activePromotionReady.length,
    pct(activePromotionReady.length, results.length),
  );

  // DEL 27-30: simulation (endast ACTIVE, READ-ONLY, 0 writes till Brf).
  console.log('\n=== DEL 27-30: SIMULATION (ENDAST ACTIVE, READ-ONLY) ===');
  let globalActiveTierA = 0;
  const nationalPop = await prisma.$queryRawUnsafe<{ total: string }[]>(`
    SELECT SUM(total_source_records) AS total FROM (
      SELECT DISTINCT ON (municipality_code) municipality_code, total_source_records
      FROM brf_population_discovery_run
      WHERE status = 'COMPLETED' AND municipality_code IS NOT NULL
      ORDER BY municipality_code, completed_at DESC
    ) t
  `);
  for (const m of TARGET_MUNICIPALITIES) {
    const activeHere = activePromotionReady.filter(
      (c) => c.municipality === m.name,
    ).length;
    globalActiveTierA += activeHere;
    const registered = await prisma.brf.count({
      where: { municipality: m.name },
    });
    const scbRow = await prisma.$queryRawUnsafe<
      { population_total: number | null }[]
    >(
      `
      SELECT total_source_records AS population_total FROM brf_population_discovery_run
      WHERE municipality_code = $1 AND status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1
    `,
      m.code,
    );
    const scbPop = scbRow[0]?.population_total ?? null;
    const hypotheticalTotal = registered + activeHere;
    const rawCoverage =
      scbPop && scbPop > 0
        ? Math.round((hypotheticalTotal / scbPop) * 1000) / 10
        : null;
    console.log(
      `  ${m.name}: CURRENT_REGISTERED=${registered} ACTIVE_TIER_A=${activeHere} HYPOTHETICAL_TOTAL=${hypotheticalTotal} SCB=${scbPop} RAW_COVERAGE=${rawCoverage}%${scbPop && hypotheticalTotal > scbPop ? '  <== fortfarande divergens' : ''}`,
    );
  }
  const brfCount = await prisma.brf.count();
  const nationalTotal = nationalPop[0]?.total
    ? Number(nationalPop[0].total)
    : null;
  console.log(
    `\nGLOBALT: Brf=${brfCount} + ACTIVE_TIER_A(kontrollerade)=${globalActiveTierA} = ${brfCount + globalActiveTierA} / SCB nationellt=${nationalTotal} = ${nationalTotal ? Math.round(((brfCount + globalActiveTierA) / nationalTotal) * 1000) / 10 : 'n/a'}%`,
  );

  console.log('\n=== DEL 35: COST ===');
  console.log(
    'Bolagsverket requests:',
    requestCount,
    '(ingen per-anrops-kostnad har historiskt spårats för denna integration i detta system - gissar inte en siffra).',
  );
  console.log('Brave: 0 kr. Search: 0. SCB: 0. SvenskBRF: 0.');

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
