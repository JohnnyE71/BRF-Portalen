import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import {
  classifyStoredGeographicEvidence,
  StoredGeographicVerificationOutcome,
} from '../geographic-verification';
import {
  classifyEvidenceTier,
  EvidenceTier,
  UnresolvedCandidateTierInput,
} from '../unresolved-candidate-tier';

/**
 * BRF-077: geografisk verifiering mot REDAN LAGRAD Bolagsverket-data.
 *
 * READ-ONLY som standard (preflight + DEL 14-stickprov för manuell
 * granskning). Skriver ENDAST om `--apply` skickas som argument, och då
 * ENDAST efter att preflight-kvalitetsgrinden (0 WRONG i stickprovet,
 * bedömt av en människa/agent MELLAN de två körningarna, se
 * sprintuppdragets DEL 14) manuellt bekräftats.
 *
 * Körs via:
 *   npm run build && node dist/src/brf-discovery/pilot/geographic-verification.pilot.cli.js
 *   npm run build && node dist/src/brf-discovery/pilot/geographic-verification.pilot.cli.js --apply
 */

const TARGET_MUNICIPALITIES = [
  { code: '1480', name: 'Göteborg' },
  { code: '1481', name: 'Mölndal' },
  { code: '1402', name: 'Partille' },
];

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

async function main() {
  const applyMode = process.argv.includes('--apply');
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidateService = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );

  console.log(
    `=== BRF-077: geografisk verifiering (${applyMode ? 'APPLY-läge - SKRIVER' : 'PREFLIGHT - READ-ONLY'}) ===`,
  );

  console.log(
    '\n=== DEL 5: target population (Tier B / GEOGRAPHY) per kommun ===',
  );
  const allTargets: Array<{
    municipalityCode: string;
    municipalityName: string;
    candidate: Awaited<
      ReturnType<typeof candidateService.getStoredGeographicVerificationTargets>
    >[number];
  }> = [];
  for (const m of TARGET_MUNICIPALITIES) {
    const targets =
      await candidateService.getStoredGeographicVerificationTargets(m.code);
    console.log(`  ${m.name}: ${targets.length}`);
    for (const t of targets)
      allTargets.push({
        municipalityCode: m.code,
        municipalityName: m.name,
        candidate: t,
      });
  }
  console.log(
    'TOTAL target population:',
    allTargets.length,
    '(BRF-076 referens: 844)',
  );

  // DEL 6/11/13: klassificera lagrad Bolagsverket-evidens för varje mål.
  console.log('\n=== DEL 6-13: KLASSIFICERING AV LAGRAD EVIDENS ===');
  const classified: Array<{
    municipalityCode: string;
    municipalityName: string;
    candidate: (typeof allTargets)[number]['candidate'];
    result: Awaited<ReturnType<typeof classifyStoredGeographicEvidence>>;
  }> = [];
  for (const t of allTargets) {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: t.candidate.bolagsverketPostalCity,
      city: t.candidate.city,
      targetMunicipalityCode: t.municipalityCode,
      targetMunicipalityName: t.municipalityName,
    });
    classified.push({ ...t, result });
  }

  const byOutcome: Record<
    StoredGeographicVerificationOutcome,
    typeof classified
  > = {
    VERIFIED_TARGET_MUNICIPALITY: [],
    OTHER_MUNICIPALITY: [],
    CONFLICT: [],
    INSUFFICIENT_STORED_EVIDENCE: [],
  };
  for (const c of classified) byOutcome[c.result.outcome].push(c);

  console.log(
    'VERIFIED_TARGET_MUNICIPALITY:',
    byOutcome.VERIFIED_TARGET_MUNICIPALITY.length,
    pct(byOutcome.VERIFIED_TARGET_MUNICIPALITY.length, classified.length),
  );
  console.log(
    'OTHER_MUNICIPALITY:',
    byOutcome.OTHER_MUNICIPALITY.length,
    pct(byOutcome.OTHER_MUNICIPALITY.length, classified.length),
  );
  console.log(
    'CONFLICT:',
    byOutcome.CONFLICT.length,
    pct(byOutcome.CONFLICT.length, classified.length),
  );
  console.log(
    'INSUFFICIENT_STORED_EVIDENCE:',
    byOutcome.INSUFFICIENT_STORED_EVIDENCE.length,
    pct(byOutcome.INSUFFICIENT_STORED_EVIDENCE.length, classified.length),
  );

  const insufficientReasons = new Map<string, number>();
  for (const c of byOutcome.INSUFFICIENT_STORED_EVIDENCE) {
    const key = c.result.insufficientReason ?? 'unknown';
    insufficientReasons.set(key, (insufficientReasons.get(key) ?? 0) + 1);
  }
  console.log(
    '  INSUFFICIENT breakdown:',
    Object.fromEntries(insufficientReasons),
  );

  const otherDestinations = new Map<string, number>();
  for (const c of byOutcome.OTHER_MUNICIPALITY) {
    const key = c.result.destinationMunicipalityName ?? 'unknown';
    otherDestinations.set(key, (otherDestinations.get(key) ?? 0) + 1);
  }
  console.log(
    '  OTHER_MUNICIPALITY destinationer:',
    Object.fromEntries(
      [...otherDestinations.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15),
    ),
  );

  console.log('\nPer kommun:');
  for (const m of TARGET_MUNICIPALITIES) {
    const rows = classified.filter((c) => c.municipalityCode === m.code);
    const v = rows.filter(
      (r) => r.result.outcome === 'VERIFIED_TARGET_MUNICIPALITY',
    ).length;
    const o = rows.filter(
      (r) => r.result.outcome === 'OTHER_MUNICIPALITY',
    ).length;
    const cf = rows.filter((r) => r.result.outcome === 'CONFLICT').length;
    const ins = rows.filter(
      (r) => r.result.outcome === 'INSUFFICIENT_STORED_EVIDENCE',
    ).length;
    console.log(
      `  ${m.name}: target=${rows.length} VERIFIED=${v} OTHER=${o} CONFLICT=${cf} INSUFFICIENT=${ins}`,
    );
  }

  // DEL 14: deterministiskt stride-stickprov från VERIFIED_TARGET_MUNICIPALITY.
  console.log(
    '\n=== DEL 14: STICKPROV FÖR MANUELL GRANSKNING (VERIFIED_TARGET_MUNICIPALITY) ===',
  );
  const verifiedSorted = [...byOutcome.VERIFIED_TARGET_MUNICIPALITY].sort(
    (a, b) => a.candidate.id.localeCompare(b.candidate.id),
  );
  const sampleSize = Math.min(30, verifiedSorted.length);
  const stride =
    verifiedSorted.length > sampleSize
      ? Math.floor(verifiedSorted.length / sampleSize)
      : 1;
  const sample = verifiedSorted
    .filter((_, i) => i % stride === 0)
    .slice(0, sampleSize);
  console.log(
    `Stickprov: ${sample.length} av ${verifiedSorted.length} (stride=${stride})`,
  );
  for (const s of sample) {
    console.log(
      `  id=${s.candidate.id} org=${s.candidate.organisationNumber} name="${s.candidate.name}" candidateMun=${s.candidate.municipality} bolagsverketPostort=${s.candidate.bolagsverketPostalCity} targetMun=${s.municipalityName}`,
    );
  }

  // DEL 23: de ~25 SOURCE_CONFIRMATION-fallen (read-only, ingen skrivning).
  console.log(
    '\n=== DEL 23: SOURCE_CONFIRMATION-fallen (READ-ONLY, ingen ny Bolagsverket-fetch) ===',
  );
  const unresolvedIds = await candidateService.getUnresolvedCandidateIds();
  const allUnresolved = await prisma.brfCandidate.findMany({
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
      bolagsverketName: true,
      bolagsverketPostalCity: true,
      bolagsverketOrganisationForm: true,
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

  const sourceConfirmationCases = allUnresolved.filter((c) => {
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
    const tier = classifyEvidenceTier(input, liveBrfOrgNumbers);
    return (
      tier.tier === 'B' && tier.missingEvidence?.includes('SOURCE_CONFIRMATION')
    );
  });
  console.log(
    'Antal:',
    sourceConfirmationCases.length,
    '(BRF-076 referens: 25)',
  );
  let resolvable = 0,
    needsExternal = 0,
    conflictCount = 0;
  for (const c of sourceConfirmationCases) {
    const hasUsableBolagsverketData = Boolean(
      c.bolagsverketName && c.bolagsverketPostalCity,
    );
    if (c.nameConflict) conflictCount += 1;
    else if (hasUsableBolagsverketData) resolvable += 1;
    else needsExternal += 1;
  }
  console.log(
    '  RESOLVABLE_WITH_STORED_DATA (redan har namn+postort lagrat):',
    resolvable,
  );
  console.log(
    '  NEEDS_EXTERNAL_RECHECK (ingen användbar Bolagsverket-data lagrad):',
    needsExternal,
  );
  console.log('  CONFLICT:', conflictCount);
  console.log(
    '  OBS: "RESOLVABLE_WITH_STORED_DATA" betyder att adressdata finns, INTE att verificationOutcome kan sättas till VERIFIED_BRF utan en riktig Bolagsverket-JA/NEJ-kontroll - det kräver fortfarande en (billig, redan etablerad) Bolagsverket-fetch, som INTE görs i BRF-077 (STOPPREGEL).',
  );

  // DEL 24: de 49 conflict-fallen (Tier D) - endast inventering, ingen skrivning.
  console.log(
    '\n=== DEL 24: TIER D (CONFLICT) - oförändrad status, endast ny inventering ===',
  );
  const tierDCounts = {
    VERIFICATION_NEGATIVE: 0,
    NAME_CONFLICT: 0,
    MUNICIPALITY_CONFLICT: 0,
    ORGNR_CONFLICT: 0,
    SOURCE_CONFLICT: 0,
    OTHER: 0,
  };
  let tierDTotal = 0;
  for (const c of allUnresolved) {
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
    const tier = classifyEvidenceTier(input, liveBrfOrgNumbers);
    if (tier.tier === 'D') {
      tierDTotal += 1;
      const key = tier.conflictType ?? 'OTHER';
      tierDCounts[key as keyof typeof tierDCounts] =
        (tierDCounts[key as keyof typeof tierDCounts] ?? 0) + 1;
    }
  }
  console.log('TIER D totalt:', tierDTotal, '(BRF-076 referens: 49)');
  console.log(tierDCounts);

  // DEL 30: active/inactive-signal.
  console.log(
    '\n=== DEL 30: ACTIVE/INACTIVE-EVIDENS (redan lagrad, ingen ny fetch) ===',
  );
  const withSourceStatus = allUnresolved.filter(
    (c) => (c as { sourceStatus?: string | null }).sourceStatus,
  );
  const sourceStatusCandidates = await prisma.brfCandidate.findMany({
    where: { id: { in: allUnresolved.map((c) => c.id) } },
    select: { sourceStatus: true },
  });
  const withStatus = sourceStatusCandidates.filter(
    (c) => c.sourceStatus,
  ).length;
  console.log(
    `Kandidater med lagrad sourceStatus-text: ${withStatus} av ${sourceStatusCandidates.length}`,
  );
  console.log(
    withSourceStatus.length === 0 && withStatus === 0
      ? '  INGEN aktiv/inaktiv-signal lagrad alls för denna population (SvenskBRF-källan bär ingen Bolagsverket-statustext för dessa rader).'
      : '',
  );

  if (!applyMode) {
    console.log('\n=== PREFLIGHT KLAR - INGEN SKRIVNING GJORD ===');
    console.log(
      'Granska DEL 14-stickprovet manuellt. Kör igen med --apply ENDAST om samtliga stickprovsrader är CORRECT (0 WRONG).',
    );
    await prisma.$disconnect();
    return;
  }

  // ===== APPLY-läge =====
  console.log('\n=== DEL 15: APPLICERAR GEOGRAFISK VERIFIERING ===');
  const results = classified.map((c) => ({
    candidateId: c.candidate.id,
    outcome: c.result.outcome,
    note: c.result.note,
  }));
  const applyResult =
    await candidateService.applyStoredGeographicVerification(results);
  console.log('Applicerade:', applyResult.applied);
  console.log(
    'Redan verifierade (hoppade, atomiskt skyddade mot överskrivning):',
    applyResult.skippedAlreadyVerified,
  );

  // DEL 19: kör evidence-tier-klassificeraren igen.
  console.log('\n=== DEL 19: EVIDENCE TIERS EFTER VERIFIERING ===');
  const afterUnresolvedIds = await candidateService.getUnresolvedCandidateIds();
  const afterCandidates = await prisma.brfCandidate.findMany({
    where: { id: { in: afterUnresolvedIds } },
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
    },
  });
  const afterLiveBrfs = await prisma.brf.findMany({
    where: { organisationNumber: { not: null } },
    select: { organisationNumber: true },
  });
  const afterLiveBrfOrgNumbers = new Set(
    afterLiveBrfs
      .map((b) => normalizeOrgNumberDigits(b.organisationNumber as string))
      .filter((o) => o.length === 10),
  );
  const afterTiers: Record<EvidenceTier, typeof afterCandidates> = {
    A: [],
    B: [],
    C: [],
    D: [],
    E: [],
  };
  for (const c of afterCandidates) {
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
    const tier = classifyEvidenceTier(input, afterLiveBrfOrgNumbers);
    afterTiers[tier.tier].push(c);
  }
  console.log('TIER A efter:', afterTiers.A.length, '(före: 0)');
  console.log('TIER B efter:', afterTiers.B.length, '(före: 869)');
  console.log('TIER C efter:', afterTiers.C.length, '(före: 1)');
  console.log('TIER D efter:', afterTiers.D.length, '(före: 49)');
  console.log('TIER E efter:', afterTiers.E.length, '(före: 0)');

  // DEL 21: nytt Tier A-stickprov.
  console.log('\n=== DEL 21: NYTT TIER A-STICKPROV ===');
  const tierASorted = [...afterTiers.A].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const tierASampleSize = Math.min(50, tierASorted.length);
  const tierAStride =
    tierASorted.length > tierASampleSize
      ? Math.floor(tierASorted.length / tierASampleSize)
      : 1;
  const tierASample = tierASorted
    .filter((_, i) => i % tierAStride === 0)
    .slice(0, tierASampleSize);
  console.log(
    `Stickprov: ${tierASample.length} av ${afterTiers.A.length} (stride=${tierAStride})`,
  );
  for (const c of tierASample) {
    console.log(
      `  id=${c.id} org=${c.organisationNumber} name="${c.name}" mun=${c.municipality} conf=${c.identityConfidence} verOutcome=${c.verificationOutcome} geo=${c.geographicVerificationStatus}`,
    );
  }

  // DEL 25-29: simulation per kommun + divergence.
  console.log(
    '\n=== DEL 25-29: PROMOTION SIMULATION (READ-ONLY, 0 writes) ===',
  );
  for (const m of TARGET_MUNICIPALITIES) {
    const newTierA = afterTiers.A.filter(
      (c) => c.municipality === m.name,
    ).length;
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
    const hypotheticalTotal = registered + newTierA;
    const rawCoverage =
      scbPop && scbPop > 0
        ? Math.round((hypotheticalTotal / scbPop) * 1000) / 10
        : null;
    console.log(
      `  ${m.name}: CURRENT_REGISTERED=${registered} NEW_TIER_A=${newTierA} HYPOTHETICAL_REGISTERED=${hypotheticalTotal} SCB=${scbPop} RAW_COVERAGE=${rawCoverage}%${scbPop && hypotheticalTotal > scbPop ? '  <== SOURCE_POPULATION_DIVERGENCE' : ''}`,
    );
  }

  console.log('\n=== DEL 32: EXTERNAL CALLS ===');
  console.log(
    'Externa paid calls: 0. Brave: 0 kr. SCB/Bolagsverket/SvenskBRF-fetch: 0.',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
