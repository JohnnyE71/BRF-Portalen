import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import {
  classifyNameMatch,
  classifyAddressMatch,
  isPossibleOrgNrReplacement,
  classifyLegalForm,
  classifyCurrentExistence,
  classifyDivergenceBucket,
  isSafeActiveNewBrf,
  DivergenceBucket,
  NameMatchClassification,
  AddressMatchClassification,
} from '../population-divergence-analysis';

/**
 * BRF-079: HELT READ-ONLY analys av varför Göteborgs 313 geografiskt+
 * aktivitetsverifierade Tier A-kandidater fortfarande skulle ge en
 * hypotetisk 119,8 % täckning. 0 writes, 0 externa anrop (utom DEL 28:s
 * separata, uttryckligen motiverade retry-möjlighet, EJ körd som standard).
 *
 * Körs via:
 *   npm run build && node dist/src/brf-discovery/pilot/population-divergence-analysis.pilot.cli.js
 */

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

interface CandidateRow {
  id: string;
  organisationNumber: string | null;
  name: string;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  municipality: string | null;
  discoveredAt: Date;
  candidateStatus: string;
  scbObservedAt: Date | null;
  svenskBrfObservedAt: Date | null;
  bolagsverketName: string | null;
  bolagsverketOrganisationForm: string | null;
  bolagsverketStreet: string | null;
  bolagsverketPostalCode: string | null;
  bolagsverketPostalCity: string | null;
  geographicVerificationStatus: string | null;
  sourceStatus: string | null;
  verifiedAt: Date | null;
  verificationOutcome: string | null;
  registrationDate: Date | null;
  nameConflict: boolean;
  identityConfidence: string;
}

interface ExistingBrfRow {
  id: string;
  organisationNumber: string | null;
  name: string;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    '=== BRF-079: Göteborg population divergence analysis (READ-ONLY) ===',
  );

  // DEL 1: target population - live, ingen hardcoding.
  const candidates = (await prisma.brfCandidate.findMany({
    where: {
      linkedBrfId: null,
      organisationNumber: { not: null },
      municipality: 'Göteborg',
      candidateStatus: 'PENDING',
      identityConfidence: { in: ['HIGH', 'VERY_HIGH'] },
      nameConflict: false,
      svenskBrfObservedAt: { not: null },
      scbObservedAt: null,
      geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY',
      verifiedAt: { not: null },
    },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      address: true,
      postalCode: true,
      city: true,
      municipality: true,
      discoveredAt: true,
      candidateStatus: true,
      scbObservedAt: true,
      svenskBrfObservedAt: true,
      bolagsverketName: true,
      bolagsverketOrganisationForm: true,
      bolagsverketStreet: true,
      bolagsverketPostalCode: true,
      bolagsverketPostalCity: true,
      geographicVerificationStatus: true,
      sourceStatus: true,
      verifiedAt: true,
      verificationOutcome: true,
      registrationDate: true,
      nameConflict: true,
      identityConfidence: true,
    },
  })) as CandidateRow[];
  // ACTIVE (BRF-078s klassificering) = sourceStatus null EFTER en redan
  // utförd aktivitetskontroll (verifiedAt satt av BRF-078). Filtreras här
  // i kod (inte i Prisma-where ovan, som bara gör en grov förfiltrering)
  // för att undvika en skör OR-konstruktion.
  const target = candidates.filter(
    (c) => c.sourceStatus === null && c.verifiedAt !== null,
  );

  console.log('\n=== DEL 1: TARGET POPULATION (live) ===');
  console.log(
    'Göteborg ACTIVE Tier A (target):',
    target.length,
    '(BRF-078 referens: 313)',
  );

  // DEL 3: org.nr collision audit mot SAMTLIGA Brf nationellt.
  console.log('\n=== DEL 3: ORGNR COLLISION AUDIT (nationellt) ===');
  const allBrfs = (await prisma.brf.findMany({
    where: { organisationNumber: { not: null } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
    },
  })) as ExistingBrfRow[];
  const brfByOrgNr = new Map<string, ExistingBrfRow>();
  for (const b of allBrfs) {
    const org = normalizeOrgNumberDigits(b.organisationNumber as string);
    if (org.length === 10) brfByOrgNr.set(org, b);
  }
  let exactOrgnrMatch = 0;
  for (const c of target) {
    const org = normalizeOrgNumberDigits(c.organisationNumber as string);
    if (brfByOrgNr.has(org)) exactOrgnrMatch += 1;
  }
  console.log(
    'EXACT_ORGNR_MATCH_EXISTING_BRF:',
    exactOrgnrMatch,
    exactOrgnrMatch === 0 ? '(förväntat 0)' : '(OVÄNTAT - utred!)',
  );
  console.log('NO_ORGNR_MATCH:', target.length - exactOrgnrMatch);

  // Göteborg-only existing Brf för namn/adress-jämförelse (DEL 4-7).
  const goteborgBrfRows = (await prisma.brf.findMany({
    where: { municipality: 'Göteborg' },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
    },
  })) as ExistingBrfRow[];

  // DEL 4-7: namn-/adressdublettanalys mot BEFINTLIGA Göteborg-Brf (annat org.nr).
  console.log(
    '\n=== DEL 4-7: NAME/ADDRESS DUPLICATE ANALYSIS (mot befintliga Göteborg-Brf) ===',
  );
  interface DuplicateCheckResult {
    candidate: CandidateRow;
    bestNameMatch: NameMatchClassification;
    bestAddressMatch: AddressMatchClassification;
    possibleReplacement: boolean;
    matchedBrf: ExistingBrfRow | null;
  }
  const duplicateChecks: DuplicateCheckResult[] = [];
  for (const c of target) {
    let bestNameMatch: NameMatchClassification = 'NO_NAME_MATCH';
    let bestAddressMatch: AddressMatchClassification = 'ADDRESS_MISSING';
    let matchedBrf: ExistingBrfRow | null = null;
    let possibleReplacement = false;
    const candidateStreet = c.bolagsverketStreet ?? c.address;
    const candidatePostal = c.bolagsverketPostalCode ?? c.postalCode;
    for (const b of goteborgBrfRows) {
      const nameMatch = classifyNameMatch(c.name, b.name);
      const addressMatch = classifyAddressMatch(
        candidateStreet,
        candidatePostal,
        b.correspondenceStreet,
        b.correspondencePostalCode,
      );
      const replacement = isPossibleOrgNrReplacement(nameMatch, addressMatch);
      if (replacement) {
        bestNameMatch = nameMatch;
        bestAddressMatch = addressMatch;
        matchedBrf = b;
        possibleReplacement = true;
        break; // starkast möjliga fynd - ingen anledning att leta vidare
      }
      // Spara näst bästa icke-replacement-fynd för rapportering (DEL 5/6).
      if (
        nameMatch === 'EXACT_NORMALIZED_NAME' &&
        bestNameMatch !== 'EXACT_NORMALIZED_NAME'
      ) {
        bestNameMatch = nameMatch;
        bestAddressMatch = addressMatch;
        matchedBrf = b;
      } else if (
        nameMatch === 'STRONG_NAME_SIMILARITY' &&
        bestNameMatch === 'NO_NAME_MATCH'
      ) {
        bestNameMatch = nameMatch;
        bestAddressMatch = addressMatch;
        matchedBrf = b;
      }
    }
    duplicateChecks.push({
      candidate: c,
      bestNameMatch,
      bestAddressMatch,
      possibleReplacement,
      matchedBrf,
    });
  }
  const nameMatchCounts = {
    EXACT_NORMALIZED_NAME: 0,
    STRONG_NAME_SIMILARITY: 0,
    NO_NAME_MATCH: 0,
  };
  const addressMatchCounts = {
    EXACT_ADDRESS_MATCH: 0,
    SAME_STREET_DIFFERENT_NUMBER: 0,
    SAME_POSTAL_ADDRESS: 0,
    NO_ADDRESS_MATCH: 0,
    ADDRESS_MISSING: 0,
  };
  const possibleReplacements = duplicateChecks.filter(
    (d) => d.possibleReplacement,
  );
  for (const d of duplicateChecks) {
    nameMatchCounts[d.bestNameMatch] += 1;
    addressMatchCounts[d.bestAddressMatch] += 1;
  }
  console.log('Namn-matchfördelning:', nameMatchCounts);
  console.log('Adress-matchfördelning:', addressMatchCounts);
  console.log(
    'OBS - metodologisk läsanvisning: "ADDRESS_MISSING" ovan betyder "ingen Göteborg-Brf med matchande NAMN hittades att ens jämföra adress mot" (loopen uppdaterar bestAddressMatch bara vid en namnträff) - INTE nödvändigtvis att kandidaten SJÄLV saknar adressdata. Kandidatens egna adressuppgift:',
    target.filter((c) => (c.bolagsverketStreet ?? c.address) !== null).length,
    '/',
    target.length,
    'har en lagrad gatuadress.',
  );
  console.log(
    '\nDEL 7: POSSIBLE_ORGNR_REPLACEMENT:',
    possibleReplacements.length,
  );
  for (const d of possibleReplacements.slice(0, 30)) {
    console.log(
      `  candidate org=${d.candidate.organisationNumber} name="${d.candidate.name}" <-> existing org=${d.matchedBrf?.organisationNumber} name="${d.matchedBrf?.name}"`,
    );
  }

  // DEL 8-9: legal form + SCB-evidens.
  console.log('\n=== DEL 8: LEGAL FORM ===');
  const legalFormCounts = {
    CONFIRMED_BRF_LEGAL_FORM: 0,
    OTHER_LEGAL_FORM: 0,
    UNKNOWN_LEGAL_FORM: 0,
  };
  for (const c of target)
    legalFormCounts[classifyLegalForm(c.bolagsverketOrganisationForm)] += 1;
  console.log(legalFormCounts);

  console.log('\n=== DEL 9: SCB EVIDENCE ===');
  const withScb = target.filter((c) => c.scbObservedAt !== null).length;
  console.log(
    'ACTIVE with SCB observation:',
    withScb,
    '(förväntat 0 - target är per definition SvenskBRF-only)',
  );
  console.log(
    'ACTIVE without SCB observation (SvenskBRF-only):',
    target.length - withScb,
  );

  // DEL 13: registreringsdatum-ålder.
  console.log('\n=== DEL 13: REGISTRATION AGE ===');
  const now = Date.now();
  const ageBuckets = { '<1y': 0, '1-2y': 0, '2-5y': 0, '>5y': 0, UNKNOWN: 0 };
  let recentlyRegisteredCount = 0;
  for (const c of target) {
    if (!c.registrationDate) {
      ageBuckets.UNKNOWN += 1;
      continue;
    }
    const ageYears =
      (now - c.registrationDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
    if (ageYears < 1) {
      ageBuckets['<1y'] += 1;
      recentlyRegisteredCount += 1;
    } else if (ageYears < 2) {
      ageBuckets['1-2y'] += 1;
      recentlyRegisteredCount += 1;
    } else if (ageYears < 5) ageBuckets['2-5y'] += 1;
    else ageBuckets['>5y'] += 1;
  }
  console.log(ageBuckets);
  const regDates = target
    .map((c) => c.registrationDate)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  console.log(
    'Äldsta registrering:',
    regDates[0]?.toISOString().slice(0, 10),
    'Nyaste:',
    regDates[regDates.length - 1]?.toISOString().slice(0, 10),
  );

  // DEL 14: SCB snapshot age vs Bolagsverket checkedAt.
  console.log('\n=== DEL 14: SCB SNAPSHOT AGE ===');
  const scbRow = await prisma.$queryRawUnsafe<{ completed_at: Date | null }[]>(`
    SELECT completed_at FROM brf_population_discovery_run
    WHERE municipality_code = '1480' AND status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1
  `);
  console.log(
    'Senaste Göteborg SCB-snapshot (fetchedAt):',
    scbRow[0]?.completed_at?.toISOString() ?? 'okänt',
  );
  const verifiedAtDates = target
    .map((c) => c.verifiedAt)
    .filter((d): d is Date => d !== null);
  console.log(
    'Bolagsverket activity checkedAt (samtliga, BRF-078):',
    verifiedAtDates[0]?.toISOString(),
    '-',
    verifiedAtDates[verifiedAtDates.length - 1]?.toISOString(),
  );
  console.log(
    'Candidate discoveredAt (SvenskBRF-crawl):',
    target[0]?.discoveredAt.toISOString().slice(0, 10),
    '(kluster - se DEL 16-kommentar nedan)',
  );

  // DEL 16: latest evidence age - discoveredAt/lastObservedAt är KLUSTRADE
  // (en enda crawl-batch, inte en per-kandidat färskhetssignal) - se modulens
  // egen kommentar. Rapporteras ändå kort för transparens.
  const discoveredDates = [
    ...new Set(target.map((c) => c.discoveredAt.toISOString().slice(0, 10))),
  ];
  console.log(
    '\n=== DEL 16: LATEST EVIDENCE (discoveredAt) - ANTAL DISTINKTA DATUM ===',
  );
  console.log(
    'Distinkta discoveredAt-datum i populationen:',
    discoveredDates.length,
    discoveredDates,
  );
  console.log(
    'OBS: extremt klustrat (en enda crawl-batch) - INTE en användbar per-kandidat stale-signal, se DEL 19/20s klassificering nedan som istället använder registreringsålder.',
  );

  // DEL 12: municipality semantics - redan garanterat Göteborg via Bolagsverket (se kommentar).
  console.log('\n=== DEL 11-12: MUNICIPALITY SEMANTICS ===');
  console.log(
    'Samtliga',
    target.length,
    'kandidater har Bolagsverkets EGEN postort exakt = "GÖTEBORG" (det ÄR definitionen av CONFIRMED_TARGET_MUNICIPALITY, se geographic-verification.ts) - municipalityMismatch=false för HELA denna population per konstruktion.',
  );
  console.log(
    'SCB:s EGEN, separata klassificeringsmekanism kan INTE verifieras utan en ny SCB-förfrågan (ej tillåtet denna sprint) - se BRF-055B: SCB speglar sannolikt Bolagsverkets REGISTRERADE adress, vilket HÄR redan är bekräftat Göteborg. Om SCB ändå INTE räknar dessa är orsaken alltså UNKNOWN, inte en identifierbar kommunkonflikt i våra egna, lagrade data.',
  );

  // DEL 19-20: current existence + DEL 22: divergensbucket.
  console.log('\n=== DEL 19-23: DIVERGENCE BUCKETS ===');
  const buckets: Record<DivergenceBucket, CandidateRow[]> = {
    A_EXISTING_BRF_DUPLICATE_OR_SUCCESSOR: [],
    B_NOT_CONFIRMED_BRF_LEGAL_FORM: [],
    C_MUNICIPALITY_CLASSIFICATION_DIFFERENCE: [],
    D_SCB_SNAPSHOT_TIMING: [],
    E_STALE_ACTIVE_STATUS: [],
    F_STRONG_NEW_ACTIVE_BRF: [],
    G_UNKNOWN: [],
  };
  const safeSubset: CandidateRow[] = [];
  for (const dc of duplicateChecks) {
    const c = dc.candidate;
    const ageYears = c.registrationDate
      ? (now - c.registrationDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000)
      : null;
    const recentlyRegistered = ageYears !== null && ageYears < 2;
    const currentExistence = classifyCurrentExistence({
      hasScbObservation: c.scbObservedAt !== null,
      registrationDate: c.registrationDate,
      hasPossibleOrgNrReplacementSignal: dc.possibleReplacement,
    });
    const legalForm = classifyLegalForm(c.bolagsverketOrganisationForm);
    const bucket = classifyDivergenceBucket({
      possibleOrgNrReplacement: dc.possibleReplacement,
      legalForm,
      municipalityMismatch: false, // se DEL 11-12 - garanterat false för denna population
      recentlyRegistered,
      currentExistence,
    });
    buckets[bucket].push(c);

    const orgNorm = normalizeOrgNumberDigits(c.organisationNumber as string);
    const safe = isSafeActiveNewBrf({
      bucket,
      legalForm,
      hasValidOrgNumber: orgNorm.length === 10,
      hasExistingBrfOrgNrMatch: brfByOrgNr.has(orgNorm),
      geographicVerified:
        c.geographicVerificationStatus === 'CONFIRMED_TARGET_MUNICIPALITY',
      hasIdentityConflict: c.verificationOutcome === 'IDENTITY_CONFLICT',
    });
    if (safe) safeSubset.push(c);
  }
  for (const [bucket, rows] of Object.entries(buckets)) {
    console.log(
      `  ${bucket}: ${rows.length} (${pct(rows.length, target.length)})`,
    );
  }
  const explained = target.length - buckets.G_UNKNOWN.length;
  console.log(
    '\nEXPLAINED_CANDIDATES:',
    explained,
    pct(explained, target.length),
  );
  console.log(
    'UNKNOWN_CANDIDATES:',
    buckets.G_UNKNOWN.length,
    pct(buckets.G_UNKNOWN.length, target.length),
  );

  // DEL 21: kvalitetsstickprov.
  console.log('\n=== DEL 21: QUALITY SAMPLE (stride, min 60) ===');
  const sortedTarget = [...target].sort((a, b) => a.id.localeCompare(b.id));
  const sampleSize = Math.min(60, sortedTarget.length);
  const stride =
    sortedTarget.length > sampleSize
      ? Math.floor(sortedTarget.length / sampleSize)
      : 1;
  const qualitySample = sortedTarget
    .filter((_, i) => i % stride === 0)
    .slice(0, sampleSize);
  for (const c of qualitySample) {
    const dc = duplicateChecks.find((d) => d.candidate.id === c.id)!;
    const bucketEntry = Object.entries(buckets).find(([, rows]) =>
      rows.includes(c),
    )?.[0];
    console.log(
      `  org=${c.organisationNumber} name="${c.name}" reg=${c.registrationDate?.toISOString().slice(0, 10)} nameMatch=${dc.bestNameMatch} addrMatch=${dc.bestAddressMatch} bucket=${bucketEntry}`,
    );
  }

  // DEL 24-26: SAFE_ACTIVE_NEW_BRF + simulering.
  console.log('\n=== DEL 24-26: SAFE_ACTIVE_NEW_BRF ===');
  console.log('ACTIVE total:', target.length);
  console.log(
    'SAFE_ACTIVE_NEW_BRF:',
    safeSubset.length,
    pct(safeSubset.length, target.length),
  );
  console.log('BLOCKED/UNCERTAIN:', target.length - safeSubset.length);

  const registeredGoteborg = await prisma.brf.count({
    where: { municipality: 'Göteborg' },
  });
  const scbGoteborg = await prisma.$queryRawUnsafe<
    { total_source_records: number | null }[]
  >(`
    SELECT total_source_records FROM brf_population_discovery_run
    WHERE municipality_code = '1480' AND status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1
  `);
  const scbPop = scbGoteborg[0]?.total_source_records ?? null;
  const hypotheticalSafe = registeredGoteborg + safeSubset.length;
  const rawCoverageSafe = scbPop
    ? Math.round((hypotheticalSafe / scbPop) * 1000) / 10
    : null;
  console.log(`\nGöteborg current registered: ${registeredGoteborg}`);
  console.log(`Göteborg SCB: ${scbPop}`);
  console.log(`Hypothetical safe-subset total: ${hypotheticalSafe}`);
  console.log(
    `Hypothetical safe-subset coverage: ${rawCoverageSafe}%${scbPop && hypotheticalSafe > scbPop ? ' (fortfarande över 100%)' : ''}`,
  );

  // DEL 29: Mölndal/Partille-bekräftelse (ingen bred analys). MÅSTE
  // använda EXAKT samma Tier A-kriterier som DEL 1s target-fråga (inte en
  // löslig municipality+status-filtrering) - annars läcker kandidater in
  // som ALDRIG genomgick BRF-078s Bolagsverket-kontroll (deras
  // `verifiedAt` kan komma från en ÄLDRE, separat identitetskontroll,
  // vilket gav en felaktig, för hög siffra i ett första körningsförsök).
  console.log(
    '\n=== DEL 29: MÖLNDAL/PARTILLE (bekräftelse, ingen ändring) ===',
  );
  const tierACriteria = (municipality: string) => ({
    linkedBrfId: null,
    organisationNumber: { not: null },
    municipality,
    candidateStatus: 'PENDING' as const,
    identityConfidence: {
      in: ['HIGH', 'VERY_HIGH'] as ('HIGH' | 'VERY_HIGH')[],
    },
    nameConflict: false,
    svenskBrfObservedAt: { not: null },
    scbObservedAt: null,
    geographicVerificationStatus: 'CONFIRMED_TARGET_MUNICIPALITY' as const,
  });
  const molndalActive = await prisma.brfCandidate.count({
    where: {
      ...tierACriteria('Mölndal'),
      sourceStatus: null,
      verifiedAt: { not: null },
    },
  });
  const partilleActive = await prisma.brfCandidate.count({
    where: {
      ...tierACriteria('Partille'),
      sourceStatus: null,
      verifiedAt: { not: null },
    },
  });
  console.log(
    'Mölndal ACTIVE (samma Tier A-kriterier som DEL 1):',
    molndalActive,
    '(förväntat 0, BRF-078 referens)',
  );
  console.log(
    'Partille ACTIVE (samma Tier A-kriterier som DEL 1):',
    partilleActive,
    '(förväntat 0)',
  );

  console.log('\n=== DEL 30: EXTERNAL CALLS ===');
  console.log(
    'SCB: 0. Brave: 0. Search: 0. SvenskBRF crawl: 0. Website discovery: 0. Bolagsverket: 0 (ingen ny fetch gjord).',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
