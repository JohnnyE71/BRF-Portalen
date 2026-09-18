import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import {
  classifyEvidenceTier,
  classifyGeographicConfidence,
  classifyOrgNumberValidity,
  simulateTierAPromotion,
  EvidenceTier,
  UnresolvedCandidateTierInput,
} from '../unresolved-candidate-tier';

/**
 * BRF-076: READ-ONLY audit av samtliga "unresolved unique" BrfCandidate
 * (BRF-075:s kanoniska mått). Gör INGA skrivningar - ingen promotion, ingen
 * ny discovery, inga externa anrop. Körs engångsvis via:
 *   npm run build && node dist/src/brf-discovery/pilot/unresolved-candidate-audit.pilot.cli.js
 */

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidateService = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );

  console.log('=== DEL 0/2: REFERENSVÄRDEN (LIVE) ===');
  const brfCount = await prisma.brf.count();
  const metrics = await candidateService.getCandidateMetrics();
  console.log('Brf (live):', brfCount);
  console.log('TOTAL_CANDIDATE_ROWS:', metrics.totalCandidateRows);
  console.log('UNIQUE_CANDIDATES:', metrics.uniqueCandidates);
  console.log(
    'ALREADY_REGISTERED (promotedOrAlreadyRegistered):',
    metrics.promotedOrAlreadyRegistered,
  );
  console.log('UNRESOLVED_UNIQUE:', metrics.unresolvedUniqueCandidates);
  console.log('WITHOUT_SAFE_IDENTITY:', metrics.candidatesWithoutSafeIdentity);

  const unresolvedIds = await candidateService.getUnresolvedCandidateIds();
  console.log(
    'getUnresolvedCandidateIds().length (kryssverifiering):',
    unresolvedIds.length,
  );

  const candidates = await prisma.brfCandidate.findMany({
    where: { id: { in: unresolvedIds } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      municipality: true,
      municipalityCode: true,
      address: true,
      postalCode: true,
      city: true,
      candidateStatus: true,
      identityConfidence: true,
      verificationOutcome: true,
      nameConflict: true,
      scbObservedAt: true,
      svenskBrfObservedAt: true,
      geographicVerificationStatus: true,
      geographicVerificationNote: true,
      bolagsverketName: true,
      bolagsverketOrganisationForm: true,
      bolagsverketPostalCity: true,
      sourceReferenceId: true,
      discoveredInRunId: true,
      linkedBrfId: true,
      discoveredAt: true,
      lastObservedAt: true,
    },
  });

  // DEL 4: sekundär, strikt matchning mot LIVE Brf - ska vara 0 om
  // getCandidateMetrics()/getUnresolvedCandidateIds() är korrekta.
  const liveBrfs = await prisma.brf.findMany({
    where: { organisationNumber: { not: null } },
    select: { organisationNumber: true },
  });
  const liveBrfOrgNumbers = new Set(
    liveBrfs
      .map((b) => normalizeOrgNumberDigits(b.organisationNumber as string))
      .filter((o) => o.length === 10),
  );
  const hiddenMatches = candidates.filter((c) => {
    const org = c.organisationNumber
      ? normalizeOrgNumberDigits(c.organisationNumber)
      : null;
    return org && org.length === 10 && liveBrfOrgNumbers.has(org);
  });
  console.log('\n=== DEL 4: HIDDEN_REGISTERED_MATCHES ===');
  console.log(
    'Antal:',
    hiddenMatches.length,
    hiddenMatches.length === 0
      ? '(förväntat - bekräftar BRF-075s dedup är korrekt)'
      : '(OVÄNTAT - utred!)',
  );

  // DEL 3: org.nr-validitet.
  console.log('\n=== DEL 3: ORG.NR-VALIDITET ===');
  const orgValidityCounts = {
    VALID_ORGNR: 0,
    INVALID_ORGNR: 0,
    MISSING_ORGNR: 0,
  };
  for (const c of candidates) {
    orgValidityCounts[classifyOrgNumberValidity(c.organisationNumber)] += 1;
  }
  console.log(orgValidityCounts);

  // DEL 5: duplikatanalys.
  console.log('\n=== DEL 5: DUPLIKATANALYS ===');
  const orgNrCounts = new Map<string, number>();
  for (const c of candidates) {
    if (!c.organisationNumber) continue;
    const org = normalizeOrgNumberDigits(c.organisationNumber);
    orgNrCounts.set(org, (orgNrCounts.get(org) ?? 0) + 1);
  }
  const maxRowsPerOrgNr = Math.max(0, ...orgNrCounts.values());
  const orgNrWithMultipleRows = [...orgNrCounts.values()].filter(
    (n) => n > 1,
  ).length;
  console.log('candidate rows:', candidates.length);
  console.log('unique org.nr:', orgNrCounts.size);
  console.log(
    'org.nr med >1 candidate row:',
    orgNrWithMultipleRows,
    '(förväntat 0 - DB-unik-constraint, BRF-075)',
  );
  console.log('max candidate rows för samma org.nr:', maxRowsPerOrgNr);
  const nameCounts = new Map<string, number>();
  for (const c of candidates) {
    const key = c.name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const duplicateNames = [...nameCounts.entries()].filter(([, n]) => n > 1);
  console.log(
    'namn som förekommer >1 gång bland unresolved (möjlig samma-organisation-under-olika-org.nr):',
    duplicateNames.length,
  );
  if (duplicateNames.length > 0) console.log(duplicateNames.slice(0, 10));

  // DEL 6: source distribution.
  console.log('\n=== DEL 6: SOURCE DISTRIBUTION ===');
  let scbOnly = 0;
  let svenskBrfOnly = 0;
  let both = 0;
  let neither = 0;
  for (const c of candidates) {
    if (c.scbObservedAt && c.svenskBrfObservedAt) both += 1;
    else if (c.scbObservedAt) scbOnly += 1;
    else if (c.svenskBrfObservedAt) svenskBrfOnly += 1;
    else neither += 1;
  }
  console.log('SCB_ONLY:', scbOnly, pct(scbOnly, candidates.length));
  console.log(
    'SVENSKBRF_ONLY:',
    svenskBrfOnly,
    pct(svenskBrfOnly, candidates.length),
  );
  console.log('SCB_AND_SVENSKBRF:', both, pct(both, candidates.length));
  console.log(
    'NEITHER (varken scbObservedAt eller svenskBrfObservedAt satt):',
    neither,
    pct(neither, candidates.length),
  );

  // DEL 7: status distribution.
  console.log('\n=== DEL 7: STATUS DISTRIBUTION ===');
  const statusCounts = new Map<string, number>();
  for (const c of candidates) {
    statusCounts.set(
      c.candidateStatus,
      (statusCounts.get(c.candidateStatus) ?? 0) + 1,
    );
  }
  for (const [status, n] of [...statusCounts.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(status, n, pct(n, candidates.length));
  }

  // DEL 8-10: municipality distribution.
  console.log('\n=== DEL 8-10: MUNICIPALITY DISTRIBUTION ===');
  const byMunicipality = new Map<string, typeof candidates>();
  for (const c of candidates) {
    const key = c.municipality ?? '(okänd kommun)';
    if (!byMunicipality.has(key)) byMunicipality.set(key, []);
    byMunicipality.get(key)!.push(c);
  }
  console.log('Kommuner med >=1 unresolved candidate:', byMunicipality.size);
  const municipalityRows = await prisma.municipality.findMany({
    where: { active: true },
    select: { code: true, name: true },
  });
  console.log(
    'Kommuner med 0 unresolved candidates:',
    municipalityRows.length - byMunicipality.size,
  );
  const countsPerMunicipality = [...byMunicipality.values()].map(
    (rows) => rows.length,
  );
  console.log(
    'Median candidates per berörd kommun:',
    median(countsPerMunicipality),
  );
  const topByCount = [...byMunicipality.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 30);
  console.log('\nTOP 30 (kommun, unresolved candidates):');
  for (const [name, rows] of topByCount) console.log(' ', name, rows.length);

  // DEL 9: named target municipalities.
  console.log('\n=== DEL 9: GÖTEBORG/MÖLNDAL/PARTILLE ===');
  for (const name of ['Göteborg', 'Mölndal', 'Partille']) {
    const rows = byMunicipality.get(name) ?? [];
    console.log(`\n${name}: ${rows.length} unresolved candidates`);
    const sampleSize = Math.min(20, rows.length);
    const stride =
      rows.length > sampleSize ? Math.floor(rows.length / sampleSize) : 1;
    const sampled = rows
      .filter((_, i) => i % stride === 0)
      .slice(0, sampleSize);
    for (const r of sampled) {
      console.log(
        `  id=${r.id} org=${r.organisationNumber} name="${r.name}" status=${r.candidateStatus} conf=${r.identityConfidence} scb=${!!r.scbObservedAt} svenskbrf=${!!r.svenskBrfObservedAt} geo=${r.geographicVerificationStatus ?? 'null'}`,
      );
    }
  }

  // DEL 11: geographic confidence.
  console.log('\n=== DEL 11: GEOGRAPHIC CONFIDENCE ===');
  const geoCounts = {
    VERIFIED_MUNICIPALITY: 0,
    SOURCE_MUNICIPALITY_ONLY: 0,
    CONFLICTING_MUNICIPALITY: 0,
    UNKNOWN_MUNICIPALITY: 0,
  };
  for (const c of candidates) {
    geoCounts[
      classifyGeographicConfidence({
        municipality: c.municipality,
        scbObservedAt: c.scbObservedAt,
        svenskBrfObservedAt: c.svenskBrfObservedAt,
        geographicVerificationStatus: c.geographicVerificationStatus,
      })
    ] += 1;
  }
  console.log(geoCounts);

  // DEL 12/19-21: evidence inventory.
  console.log('\n=== DEL 12/19-21: EXISTING EVIDENCE INVENTORY ===');
  const withSourceReference = candidates.filter(
    (c) => c.sourceReferenceId,
  ).length;
  const withDiscoveredInRun = candidates.filter(
    (c) => c.discoveredInRunId,
  ).length;
  const withBolagsverketData = candidates.filter(
    (c) =>
      c.bolagsverketName ||
      c.bolagsverketOrganisationForm ||
      c.bolagsverketPostalCity,
  ).length;
  const withAddress = candidates.filter(
    (c) => c.address || c.postalCode || c.city,
  ).length;
  console.log('Med sourceReferenceId:', withSourceReference);
  console.log('Med discoveredInRunId:', withDiscoveredInRun);
  console.log(
    'Med Bolagsverket-evidens (namn/form/postort):',
    withBolagsverketData,
  );
  console.log('Med adressinformation:', withAddress);
  console.log(
    'Med ExternalSourceCandidate/DocumentCandidate: 0 (STRUKTURELLT OMÖJLIGT - kräver en riktig brfId FK till en redan befintlig Brf, en olöst kandidat har ingen)',
  );
  const scbEvidence = candidates.filter((c) => c.scbObservedAt);
  console.log('\nSCB-evidens:', scbEvidence.length);
  console.log(
    '  SCB-only:',
    scbEvidence.filter((c) => !c.svenskBrfObservedAt).length,
  );
  console.log(
    '  SCB + annan källa:',
    scbEvidence.filter((c) => c.svenskBrfObservedAt).length,
  );
  const svenskBrfEvidence = candidates.filter((c) => c.svenskBrfObservedAt);
  console.log('\nSvenskBRF-evidens:', svenskBrfEvidence.length);
  console.log(
    '  SvenskBRF-only:',
    svenskBrfEvidence.filter((c) => !c.scbObservedAt).length,
  );
  console.log(
    '  SvenskBRF + SCB:',
    svenskBrfEvidence.filter((c) => c.scbObservedAt).length,
  );
  console.log(
    '  SvenskBRF-only, geographic verified (CONFIRMED_TARGET_MUNICIPALITY):',
    svenskBrfEvidence.filter(
      (c) =>
        !c.scbObservedAt &&
        c.geographicVerificationStatus === 'CONFIRMED_TARGET_MUNICIPALITY',
    ).length,
  );
  console.log(
    '  SvenskBRF-only, geographic unresolved (null/INSUFFICIENT_EVIDENCE):',
    svenskBrfEvidence.filter(
      (c) =>
        !c.scbObservedAt &&
        (!c.geographicVerificationStatus ||
          c.geographicVerificationStatus === 'INSUFFICIENT_EVIDENCE'),
    ).length,
  );
  console.log(
    '  SvenskBRF-only, conflict (CONFIRMED_OTHER_MUNICIPALITY/SOURCE_DATA_ERROR):',
    svenskBrfEvidence.filter(
      (c) =>
        !c.scbObservedAt &&
        (c.geographicVerificationStatus === 'CONFIRMED_OTHER_MUNICIPALITY' ||
          c.geographicVerificationStatus === 'SOURCE_DATA_ERROR'),
    ).length,
  );
  console.log(
    '\nBolagsverket-evidens (redan lagrad, ingen ny fetch):',
    withBolagsverketData,
    pct(withBolagsverketData, candidates.length),
  );

  // DEL 13-18: evidence tiers.
  console.log('\n=== DEL 13-18: EVIDENCE TIERS ===');
  const tierBuckets: Record<EvidenceTier, typeof candidates> = {
    A: [],
    B: [],
    C: [],
    D: [],
    E: [],
  };
  const tierReasonCounts: Record<EvidenceTier, Map<string, number>> = {
    A: new Map(),
    B: new Map(),
    C: new Map(),
    D: new Map(),
    E: new Map(),
  };
  for (const c of candidates) {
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
    const result = classifyEvidenceTier(input, liveBrfOrgNumbers);
    tierBuckets[result.tier].push(c);
    const key =
      result.conflictType ?? result.missingEvidence?.join('+') ?? result.reason;
    tierReasonCounts[result.tier].set(
      key,
      (tierReasonCounts[result.tier].get(key) ?? 0) + 1,
    );
  }
  for (const tier of ['A', 'B', 'C', 'D', 'E'] as EvidenceTier[]) {
    console.log(
      `\nTIER ${tier}: ${tierBuckets[tier].length} (${pct(tierBuckets[tier].length, candidates.length)})`,
    );
    for (const [reason, n] of [...tierReasonCounts[tier].entries()].sort(
      (a, b) => b[1] - a[1],
    )) {
      console.log(`  ${reason}: ${n}`);
    }
  }

  // DEL 24: sample quality - deterministiskt STRIDE-stickprov (var N:e rad
  // efter id-sortering, inte de FÖRSTA 20) - en ren "första 20 efter
  // id-sortering" visade sig klustra kraftigt kring EN enskild
  // upptäcktsbatch (t.ex. hela Partille-kommunens 20 kandidater, skapade i
  // samma körning med närliggande ID:n) - inte ett representativt tvärsnitt
  // av tierns faktiska mångfald (olika kommuner/källor/observationstider).
  console.log(
    '\n=== DEL 24: SAMPLE (20 st, jämnt utspridda efter id-sortering) ===',
  );
  for (const tier of ['A', 'B', 'C'] as EvidenceTier[]) {
    const sorted = [...tierBuckets[tier]].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const sampleSize = Math.min(20, sorted.length);
    const stride =
      sorted.length > sampleSize ? Math.floor(sorted.length / sampleSize) : 1;
    const sample = sorted
      .filter((_, i) => i % stride === 0)
      .slice(0, sampleSize);
    console.log(
      `\nTier ${tier} sample (${sample.length} av ${tierBuckets[tier].length}, stride=${stride}):`,
    );
    for (const c of sample) {
      console.log(
        `  id=${c.id} org=${c.organisationNumber} name="${c.name}" mun=${c.municipality} status=${c.candidateStatus} conf=${c.identityConfidence} verOutcome=${c.verificationOutcome} scb=${!!c.scbObservedAt} svenskbrf=${!!c.svenskBrfObservedAt} geo=${c.geographicVerificationStatus ?? 'null'} nameConflict=${c.nameConflict}`,
      );
    }
  }

  // DEL 22-23: promotion simulation.
  console.log(
    '\n=== DEL 22-23: PROMOTION SIMULATION (READ-ONLY, 0 writes) ===',
  );
  const municipalitySummaries = await prisma.$queryRawUnsafe<
    {
      municipality_code: string | null;
      municipality_name: string;
      population_total: number | null;
      registered_brf: bigint;
    }[]
  >(`
    SELECT m.code AS municipality_code, m.name AS municipality_name,
           (SELECT r.total_source_records FROM brf_population_discovery_run r
             WHERE r.municipality_code = m.code AND r.status = 'COMPLETED'
             ORDER BY r.completed_at DESC LIMIT 1) AS population_total,
           (SELECT COUNT(*) FROM brf b WHERE b.municipality = m.name) AS registered_brf
    FROM municipality m
    WHERE m.active = true
  `);
  const popByName = new Map(
    municipalitySummaries.map((r) => [r.municipality_name, r]),
  );
  let totalTierAAll = 0;
  const divergent: string[] = [];
  console.log(
    '\nKommun | Registered | TierA | HypotheticalTotal | SCB | HypotheticalCoverage%',
  );
  for (const [name, rows] of topByCount) {
    const tierA = rows.filter((c) => tierBuckets.A.includes(c)).length;
    totalTierAAll += tierA;
    const summary = popByName.get(name);
    const scbPop = summary?.population_total ?? null;
    const registered = summary ? Number(summary.registered_brf) : 0;
    const sim = simulateTierAPromotion(registered, tierA, scbPop);
    console.log(
      `  ${name} | ${registered} | ${tierA} | ${sim.hypotheticalTotal} | ${scbPop ?? 'okänd'} | ${sim.hypotheticalCoveragePercent ?? 'n/a'}${sim.divergence ? '  <== SOURCE_POPULATION_DIVERGENCE' : ''}`,
    );
    if (sim.divergence) divergent.push(name);
  }
  const totalTierA = tierBuckets.A.length;
  const nationalSummary = municipalitySummaries.reduce(
    (acc, r) => ({
      pop: acc.pop + (r.population_total ?? 0),
      reg: acc.reg + Number(r.registered_brf),
    }),
    { pop: 0, reg: 0 },
  );
  const nationalSim = simulateTierAPromotion(
    brfCount,
    totalTierA,
    nationalSummary.pop,
  );
  console.log('\nNATIONELLT:');
  console.log('  Brf före:', brfCount);
  console.log('  TIER A totalt:', totalTierA);
  console.log('  Hypotetisk Brf efter:', nationalSim.hypotheticalTotal);
  console.log('  SCB nationell population:', nationalSummary.pop);
  console.log('  Coverage före:', pct(brfCount, nationalSummary.pop));
  console.log(
    '  Hypotetisk coverage efter:',
    nationalSim.hypotheticalCoveragePercent,
    '%',
  );
  console.log(
    '\nKommuner med SOURCE_POPULATION_DIVERGENCE (registered+TierA > SCB) i topp-30-listan:',
    divergent,
  );

  // DEL 26-27: potential/workload.
  console.log('\n=== DEL 26-27: POTENTIAL VALUE & REVIEW WORKLOAD ===');
  console.log('FREE_PROMOTION_POTENTIAL (Tier A):', tierBuckets.A.length);
  console.log(
    'FREE_REVIEW_POTENTIAL (Tier A + Tier B):',
    tierBuckets.A.length + tierBuckets.B.length,
  );
  console.log('Review workload Tier B:', tierBuckets.B.length);
  console.log('Review workload Tier C:', tierBuckets.C.length);
  console.log('Review workload Tier D:', tierBuckets.D.length);
  console.log('Review workload Tier E:', tierBuckets.E.length);

  // DEL 28: cost verification.
  console.log('\n=== DEL 28: COST ===');
  console.log(
    'Externa paid calls: 0 (endast SELECT-frågor mot dev-databasen kördes)',
  );
  console.log('Brave: 0 kr');
  console.log('Ny SCB/Bolagsverket/SvenskBRF-fetch: 0');

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
