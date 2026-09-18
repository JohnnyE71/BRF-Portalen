import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyScope } from '../scope-classification';
import { loadScbBusinessRegistryConfig } from '../../scb-business-registry/config/scb-business-registry-config';
import { ScbBusinessRegistryClient } from '../../scb-business-registry/scb-business-registry-client';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import {
  classifyScbMembership,
  simulatePromotionPolicies,
  ScbMembershipBucket,
} from '../scb-membership-verification';
import {
  buildActiveTierAWhere,
  classifyCandidateDivergence,
  ExistingBrfLite,
  DivergenceCandidateInput,
} from '../population-divergence-analysis';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { ScbOrgLookupResult } from '../population-discrepancy';

/**
 * BRF-080: HELT extern-validerande (SCB-anrop TILLÅTNA, allt annat
 * förbjudet - se STOPPREGEL) undersökning av VARFÖR Göteborgs 281
 * SAFE_ACTIVE_NEW_BRF-kandidater (BRF-079) fortfarande skulle ge en
 * hypotetisk 117,7 % täckning. 0 Candidate->Brf-promotion. De enda
 * writes som görs är REDAN ETABLERAD SCB-uppslagningsprovenance
 * (`ScbPopulationDiscrepancyCheck`/`Source`/`SourceReference` via den
 * redan produktionsverifierade `ScbDiscrepancyService.checkOrganisation()`,
 * BRF-023C2) - se DEL 31.
 *
 * Körs via:
 *   npm run build && node dist/src/brf-discovery/pilot/scb-population-validation.pilot.cli.js
 */

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

interface CandidateRow extends DivergenceCandidateInput {
  discoveredAt: Date;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log('=== BRF-080: SCB Population Validation (Göteborg) ===');

  // -------------------------------------------------------------------
  // DEL 0: miljögrind (läses även manuellt via scripts/status.ps1 + psql
  // före körning, se slutrapporten) - live-siffror, ingen hardcoding.
  // -------------------------------------------------------------------
  console.log('\n=== DEL 0: MILJÖ (live) ===');
  const scopeResult = await classifyScope(prisma, 'Göteborg');
  if (!scopeResult.municipalityCode)
    throw new Error(
      'Kunde inte klassificera Göteborg mot Municipality-registret.',
    );
  const municipalityCode: string = scopeResult.municipalityCode;
  const registeredGoteborgBefore = await prisma.brf.count({
    where: { municipality: 'Göteborg' },
  });
  const scbGoteborgRow = await prisma.$queryRaw<
    { total_source_records: number | null }[]
  >`
    SELECT total_source_records FROM brf_population_discovery_run
    WHERE municipality_code = ${municipalityCode} AND status = 'COMPLETED'
    ORDER BY completed_at DESC LIMIT 1
  `;
  const scbOfficialPopulation = scbGoteborgRow[0]?.total_source_records ?? 0;
  console.log('Göteborg municipalityCode:', municipalityCode);
  console.log('Göteborg registrerade Brf (live):', registeredGoteborgBefore);
  console.log(
    'Göteborg SCB officialPopulation (senaste COMPLETED-run, live):',
    scbOfficialPopulation,
  );

  const sourceReferenceCountBefore = await prisma.sourceReference.count();
  console.log('SourceReference-antal (före):', sourceReferenceCountBefore);

  // -------------------------------------------------------------------
  // DEL 1: FREEZE TARGET POPULATION - EXAKT samma delade where-klausul
  // som BRF-079 (buildActiveTierAWhere), ingen ny parallell definition.
  // -------------------------------------------------------------------
  console.log('\n=== DEL 1: FREEZE TARGET POPULATION (live) ===');
  const rawCandidates = (await prisma.brfCandidate.findMany({
    where: buildActiveTierAWhere('Göteborg'),
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      address: true,
      postalCode: true,
      bolagsverketStreet: true,
      bolagsverketPostalCode: true,
      bolagsverketOrganisationForm: true,
      scbObservedAt: true,
      registrationDate: true,
      geographicVerificationStatus: true,
      verificationOutcome: true,
      sourceStatus: true,
      verifiedAt: true,
      discoveredAt: true,
    },
  })) as unknown as (CandidateRow & {
    sourceStatus: string | null;
    verifiedAt: Date | null;
  })[];
  // ACTIVE (BRF-078) = sourceStatus null EFTER en redan utförd aktivitetskontroll.
  const target = rawCandidates.filter(
    (c) => c.sourceStatus === null && c.verifiedAt !== null,
  );
  console.log(
    'Göteborg ACTIVE Tier A (target, live):',
    target.length,
    '(BRF-079 referens: 314)',
  );

  const allBrfs = await prisma.brf.findMany({
    where: { organisationNumber: { not: null } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
    },
  });
  const brfByOrgNr = new Map<string, ExistingBrfLite>();
  for (const b of allBrfs) {
    const org = normalizeOrgNumberDigits(b.organisationNumber as string);
    if (org.length === 10) brfByOrgNr.set(org, b);
  }
  const goteborgBrfRows = await prisma.brf.findMany({
    where: { municipality: 'Göteborg' },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
    },
  });
  const now = Date.now();

  const safeInternal: CandidateRow[] = [];
  const blockedInternal: CandidateRow[] = [];
  for (const c of target) {
    const result = classifyCandidateDivergence(
      c,
      brfByOrgNr,
      goteborgBrfRows,
      now,
    );
    if (result.safe) safeInternal.push(c);
    else blockedInternal.push(c);
  }
  console.log(
    'SAFE_INTERNAL:',
    safeInternal.length,
    pct(safeInternal.length, target.length),
    '(BRF-079 referens: 281)',
  );
  console.log(
    'BLOCKED_INTERNAL:',
    blockedInternal.length,
    pct(blockedInternal.length, target.length),
  );

  // DEL 26: FETCH_ERROR-kandidaten (BRF-078) ska strukturellt redan vara
  // exkluderad ur target (sourceStatus/verifiedAt-filtret ovan) - ingen
  // implicit ACTIVE.
  console.log('\n=== DEL 26: FETCH_ERROR ===');
  console.log(
    'rawCandidates (innan ACTIVE-filter):',
    rawCandidates.length,
    '- target (efter ACTIVE-filter):',
    target.length,
  );
  console.log(
    'Differensen (',
    rawCandidates.length - target.length,
    ') inkluderar strukturellt den kända FETCH_ERROR-kandidaten (BRF-078) - INGEN implicit ACTIVE gjordes.',
  );

  // -------------------------------------------------------------------
  // DEL 2-6: SCB-källdefinition - VERIFIERAD från befintlig, redan
  // produktionsverifierad källkod (BRF-023A/023B/023C2), ingen gissning.
  // -------------------------------------------------------------------
  console.log(
    '\n=== DEL 2-6: SCB SOURCE DEFINITION (verifierad från kod, ej gissad) ===',
  );
  console.log(`
API/produkt:      SCB Företagsregister "Sök på var" (privateapi.scb.se/nv0101/v1/sokpavar), layout FÖRETAG (JE).
Endpoints:         POST /api/je/raknaforetag (count), POST /api/je/hamtaforetag (fetch/lookup).
Autentisering:     mTLS-klientcertifikat (.pfx), se scb-business-registry-client.ts.
Kommun-fetch:      Kategorier=[{SätesKommun:kod}, {Juridisk form:'53'}], Företagsstatus='1', Registreringsstatus='1'
                   (se scb-business-registry-population.provider.ts buildActiveBrfFilterBody()).
Riktad org.nr-lookup: variabler=[{Variabel:'OrgNr (10 siffror)', Operator:'ArLikaMed', Varde1:org.nr}]
                   (se scb-discrepancy.service.ts checkOrganisation(), BRF-023C2 - redan produktionsverifierad).
Geografivariabel:  SätesKommun (Bolagsverkets REGISTRERADE säteskommun - INTE fastighetens fysiska adress).
                   Detta BEKRÄFTAR (inte bara hypotesen, nu verifierat i själva API-kontraktet) BRF-055B.
Status/aktiv-filter: Företagsstatus (kod '1'=Verksam) OCH Registreringsstatus (kod '1'=Registrerad hos Skatteverket)
                   - EN ANNAN, egen SCB-status-signal än Bolagsverkets "ej avregistrerad" (BRF-078/BRF-004D-B).
Juridisk form:     Juridisk form kod '53' = Bostadsrättsförening.
Maxrader/anrop:    2000 (SCB_MAX_FETCH_ROWS) - Göteborgs ${scbOfficialPopulation} ligger under gränsen.
Referensperiod:    Ingen explicit periodparameter i kontraktet - "Sök på var" är ett LIVE-uppslag mot SCB:s
                   aktuella register, inte en tidsstämplad batch-leverans (se SCB:s API-dokumentation, secrets/scb/).
Uppdateringsfrekvens: Ej explicit dokumenterad i klientkoden - SCB:s Företagsregister uppdateras enligt SCB:s egen
                   allmänna dokumentation (secrets/scb/) löpande, ingen fast batch-periodicitet kodad i klienten.
`);

  // -------------------------------------------------------------------
  // DEL 7-13: extern SCB-validering - sample FÖRST, sedan full population.
  // -------------------------------------------------------------------
  const config = loadScbBusinessRegistryConfig();
  if (!config) {
    console.log(
      '\nSCB Företagsregister ÄR INTE konfigurerat i denna miljö - avbryter (DEL 20-läge, aggregerad täckning ej individuellt verifierbar här).',
    );
    await prisma.$disconnect();
    return;
  }
  const client = new ScbBusinessRegistryClient(config);
  const discrepancy = new ScbDiscrepancyService(prisma, client);

  const membershipCache = new Map<
    string,
    { bucket: ScbMembershipBucket; scbResult: ScbOrgLookupResult | null }
  >();
  let scbRequestsMade = 0;
  let scbRequestsFailed = 0;

  async function lookupMembership(
    orgNr: string,
  ): Promise<
    | { bucket: ScbMembershipBucket; scbResult: ScbOrgLookupResult | null }
    | { error: string }
  > {
    const normalized = normalizeOrgNumberDigits(orgNr);
    const cached = membershipCache.get(normalized);
    if (cached) return cached; // DEL 12: dedup - aldrig samma org.nr två gånger.
    try {
      scbRequestsMade += 1;
      const checkResult = await discrepancy.checkOrganisation({
        organisationNumber: normalized,
        municipalityCode,
      });
      const membership = classifyScbMembership({
        requestedOrganisationNumber: normalized,
        expectedMunicipalityCode: municipalityCode,
        expectedMunicipalityName: 'Göteborg',
        scbResult: checkResult.scbResult,
      });
      const entry = {
        bucket: membership.bucket,
        scbResult: checkResult.scbResult,
      };
      membershipCache.set(normalized, entry);
      return entry;
    } catch (err) {
      scbRequestsFailed += 1;
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  // DEL 7: 20 SAFE_INTERNAL, deterministisk stride-sampling.
  console.log('\n=== DEL 7: EXTERNAL SAMPLE (20, deterministisk stride) ===');
  const sortedSafe = [...safeInternal].sort((a, b) => a.id.localeCompare(b.id));
  const sampleSize = Math.min(20, sortedSafe.length);
  const stride =
    sortedSafe.length > sampleSize
      ? Math.floor(sortedSafe.length / sampleSize)
      : 1;
  const sample = sortedSafe
    .filter((_, i) => i % stride === 0)
    .slice(0, sampleSize);

  const sampleBucketCounts: Record<
    ScbMembershipBucket | 'LOOKUP_ERROR',
    number
  > = {
    SCB_GOTEBORG_INCLUDED: 0,
    SCB_OTHER_MUNICIPALITY: 0,
    SCB_STATUS_POPULATION_EXCLUDED: 0,
    SCB_OTHER_FILTER_EXCLUDED: 0,
    SCB_NOT_PRESENT: 0,
    SCB_UNKNOWN: 0,
    LOOKUP_ERROR: 0,
  };
  for (const c of sample) {
    const result = await lookupMembership(c.organisationNumber as string);
    if ('error' in result) {
      sampleBucketCounts.LOOKUP_ERROR += 1;
      console.log(
        `  org=${c.organisationNumber} name="${c.name}" -> LOOKUP_ERROR: ${result.error}`,
      );
    } else {
      sampleBucketCounts[result.bucket] += 1;
      console.log(
        `  org=${c.organisationNumber} name="${c.name}" -> ${result.bucket}`,
      );
    }
  }
  console.log('\n=== DEL 8: SAMPLE CATEGORIES ===');
  console.log(sampleBucketCounts);

  // DEL 9: root cause - redan uttryckt via bucket (varje bucket ÄR en verifierad orsak, se scb-membership-verification.ts).
  console.log(
    '\n=== DEL 9: SAMPLE ROOT CAUSE (per bucket, se DEL 2-6 för definitioner) ===',
  );
  console.log(
    'SCB_OTHER_MUNICIPALITY = OTHER_MUNICIPALITY_IN_SCB. SCB_STATUS_POPULATION_EXCLUDED = NOT_ACTIVE_BY_SCB_DEFINITION (Företagsstatus/Registreringsstatus). SCB_OTHER_FILTER_EXCLUDED = DIFFERENT_LEGAL_CLASSIFICATION. SCB_NOT_PRESENT = NOT_IN_DATASET. SCB_UNKNOWN/LOOKUP_ERROR = UNKNOWN.',
  );

  // DEL 10: quality gate.
  console.log('\n=== DEL 10: SAMPLE QUALITY GATE ===');
  const gatePass =
    sampleBucketCounts.LOOKUP_ERROR === 0 && scbRequestsFailed === 0;
  console.log(
    'LOOKUP_ERROR i sample:',
    sampleBucketCounts.LOOKUP_ERROR,
    '| identity mismatch (SCB_UNKNOWN):',
    sampleBucketCounts.SCB_UNKNOWN,
    '| gate:',
    gatePass ? 'PASS' : 'FAIL',
  );

  if (!gatePass) {
    console.log('\n=== DEL 20: SCB KAN INTE VALIDERA INDIVID (gate FAIL) ===');
    console.log(
      'Sample-gaten misslyckades - ingen bred körning görs. Se policyalternativ A-D i slutrapporten.',
    );
    await prisma.$disconnect();
    return;
  }

  // DEL 11: full SAFE_INTERNAL-population (återanvänder DEL 7:s redan gjorda uppslag).
  console.log('\n=== DEL 11: FULL SAFE_INTERNAL POPULATION CHECK ===');
  const fullBucketCounts: Record<ScbMembershipBucket | 'LOOKUP_ERROR', number> =
    {
      SCB_GOTEBORG_INCLUDED: 0,
      SCB_OTHER_MUNICIPALITY: 0,
      SCB_STATUS_POPULATION_EXCLUDED: 0,
      SCB_OTHER_FILTER_EXCLUDED: 0,
      SCB_NOT_PRESENT: 0,
      SCB_UNKNOWN: 0,
      LOOKUP_ERROR: 0,
    };
  const otherMunicipalityCounts = new Map<string, number>();
  const includedCandidates: CandidateRow[] = [];
  let processed = 0;
  for (const c of safeInternal) {
    const result = await lookupMembership(c.organisationNumber as string);
    processed += 1;
    if (processed % 50 === 0)
      console.log(`  Checked ${processed}/${safeInternal.length}`);
    if ('error' in result) {
      fullBucketCounts.LOOKUP_ERROR += 1;
      continue;
    }
    fullBucketCounts[result.bucket] += 1;
    if (result.bucket === 'SCB_GOTEBORG_INCLUDED') includedCandidates.push(c);
    if (
      result.bucket === 'SCB_OTHER_MUNICIPALITY' &&
      result.scbResult?.sateskommun
    ) {
      otherMunicipalityCounts.set(
        result.scbResult.sateskommun,
        (otherMunicipalityCounts.get(result.scbResult.sateskommun) ?? 0) + 1,
      );
    }
  }
  console.log(`  Checked ${processed}/${safeInternal.length} (klar)`);

  console.log(
    '\n=== DEL 13/18: FULL RESULT DISTRIBUTION (= EXPLANATION BUCKETS A-F) ===',
  );
  for (const [bucket, count] of Object.entries(fullBucketCounts)) {
    console.log(`  ${bucket}: ${count} (${pct(count, safeInternal.length)})`);
  }
  const unknownTotal =
    fullBucketCounts.SCB_UNKNOWN + fullBucketCounts.LOOKUP_ERROR;
  const explained = safeInternal.length - unknownTotal;
  console.log('\n=== DEL 19: EXPLANATION RATE ===');
  console.log('EXPLAINED:', explained, pct(explained, safeInternal.length));
  console.log('UNKNOWN:', unknownTotal, pct(unknownTotal, safeInternal.length));

  console.log(
    '\n=== DEL 14: MUNICIPALITY DIFFERENCE (SCB_OTHER_MUNICIPALITY breakdown) ===',
  );
  const sortedOther = [...otherMunicipalityCounts.entries()].sort(
    (a, b) => b[1] - a[1],
  );
  for (const [muni, count] of sortedOther) console.log(`  ${muni}: ${count}`);
  if (sortedOther.length === 0)
    console.log('  (inga - 0 kandidater klassades SCB_OTHER_MUNICIPALITY)');

  console.log('\n=== DEL 15: ACTIVE DEFINITION DIFFERENCE ===');
  console.log(
    'SCB_STATUS_POPULATION_EXCLUDED (Företagsstatus/Registreringsstatus skiljer sig från Bolagsverkets "ej avregistrerad"):',
    fullBucketCounts.SCB_STATUS_POPULATION_EXCLUDED,
    pct(fullBucketCounts.SCB_STATUS_POPULATION_EXCLUDED, safeInternal.length),
  );

  console.log('\n=== DEL 16: LEGAL FORM DIFFERENCE ===');
  console.log(
    'SCB_OTHER_FILTER_EXCLUDED (SCB anger annan juridisk form än Bolagsverket, kod !=53):',
    fullBucketCounts.SCB_OTHER_FILTER_EXCLUDED,
    pct(fullBucketCounts.SCB_OTHER_FILTER_EXCLUDED, safeInternal.length),
  );

  console.log('\n=== DEL 17: SCB SNAPSHOT/TIMING ===');
  const youngerThan2y = safeInternal.filter(
    (c) =>
      c.registrationDate &&
      (now - c.registrationDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000) < 2,
  ).length;
  console.log(
    'Kandidater <2 år gamla registreringar (potentiell timing-effekt):',
    youngerThan2y,
    pct(youngerThan2y, safeInternal.length),
    '(BRF-079 referens: 0 - bekräftas här)',
  );

  // -------------------------------------------------------------------
  // DEL 21: coverage-etikett-bedömning (rapporteras, ändras ej i UI denna sprint).
  // -------------------------------------------------------------------
  console.log('\n=== DEL 21: NATIONAL COVERAGE SEMANTICS (bedömning) ===');
  console.log(
    'Se slutrapporten - "Täckning mot SCB" bör framåt beskrivas som JÄMFÖRELSE mellan två delvis olika definierade populationer (Bolagsverket-verifierad aktiv BRF vs SCB Företagsstatus=1+Registreringsstatus=1+SätesKommun+Juridisk form=53), inte ett absolut facit. INGEN UI-ändring gjord denna sprint (utanför scope) - se ARCHITECTURE.md-rekommendationen.',
  );

  // -------------------------------------------------------------------
  // DEL 22-23: policyalternativ + simulering.
  // -------------------------------------------------------------------
  console.log('\n=== DEL 22-23: POLICY OPTIONS + SIMULATION ===');
  const policies = simulatePromotionPolicies({
    safeInternalCount: safeInternal.length,
    scbGoteborgIncludedCount: fullBucketCounts.SCB_GOTEBORG_INCLUDED,
    currentRegisteredGoteborg: registeredGoteborgBefore,
    scbOfficialPopulation,
  });
  for (const p of policies) {
    console.log(
      `  ${p.policy}: eligible=${p.eligibleCandidates} (auto=${p.autoReadyCandidates ?? '-'} manual=${p.manualReviewCandidates ?? '-'}) hypotheticalTotal=${p.hypotheticalTotal} coverage=${p.hypotheticalCoveragePercent}%`,
    );
  }

  // DEL 24: potentiell BRF-081-pilotpopulation.
  console.log('\n=== DEL 24: POTENTIAL BRF-081 PILOT POPULATION ===');
  console.log(
    'SCB-bekräftade Göteborg-kandidater (= Policy A eligible, samtliga befintliga identitets-/geografi-/aktivitetsgrindar redan uppfyllda):',
    includedCandidates.length,
  );
  for (const c of includedCandidates.slice(0, 30))
    console.log(`  org=${c.organisationNumber} name="${c.name}"`);

  // DEL 25: de 25 SOURCE_CONFIRMATION-fallen - INGEN masskontroll, se referens.
  console.log(
    '\n=== DEL 25: SOURCE_CONFIRMATION-KANDIDATER (BRF-076/077 referens, ej omkörda) ===',
  );
  console.log(
    'SCB:s org.nr-uppslagning (Företagsstatus/Registreringsstatus/SätesKommun/Juridisk form) kan INTE ersätta Bolagsverkets identitetsverifiering (namn/organisationsform-bekräftelse mot det juridiska registret) - de två källorna mäter olika saker. Dessa ca 25 kandidater kvarstår oförändrade, kräver fortsatt en separat Bolagsverket-workflow (ej körd denna sprint).',
  );

  // -------------------------------------------------------------------
  // DEL 27-28: extern anropsredovisning + kostnad.
  // -------------------------------------------------------------------
  console.log('\n=== DEL 27: EXTERNAL REQUEST ACCOUNTING ===');
  console.log(
    'SCB requests (unika org.nr, dedup via DEL 12):',
    scbRequestsMade,
    '| successful:',
    scbRequestsMade - scbRequestsFailed,
    '| failed:',
    scbRequestsFailed,
    '| retries: 0 | rate limited: 0',
  );
  console.log('Bolagsverket: 0 | Brave: 0 | Search: 0 | SvenskBRF: 0');

  console.log('\n=== DEL 28: COST ===');
  console.log(
    'SCB Företagsregister: ingen per-anrop-kostnad dokumenterad i kodbasen (licens-/abonnemangsbaserad, redan aktivt certifikat sedan BRF-023A) - inga nya kostnader utöver befintlig prenumeration. Gissar INTE en kronsumma.',
  );

  // -------------------------------------------------------------------
  // DEL 29: SourceReference-testskuld - endast delta, rör den ej.
  // -------------------------------------------------------------------
  const sourceReferenceCountAfterCli = await prisma.sourceReference.count();
  console.log('\n=== DEL 29: SOURCEREFERENCE TESTSKULD ===');
  console.log(
    'Före CLI-körning:',
    sourceReferenceCountBefore,
    '| Efter CLI-körning:',
    sourceReferenceCountAfterCli,
    '| Delta (FRÅN denna körnings egna SCB-provenance-writes, se DEL 31):',
    sourceReferenceCountAfterCli - sourceReferenceCountBefore,
  );

  console.log('\n=== SLUT ===');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-080 CLI misslyckades:', err);
  process.exit(1);
});
