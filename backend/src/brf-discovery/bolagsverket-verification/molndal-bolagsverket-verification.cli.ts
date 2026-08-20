import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../generated/prisma/client';
import { SafeHttpClient } from '../../document-discovery/safe-fetch/safe-http-client';
import { SvenskBrfPopulationProvider } from '../providers/svenskbrf-population.provider';
import {
  matchAgainstExistingBrf,
  ExistingBrfLookup,
} from '../matcher/existing-brf-matcher';
import { PopulationRecordInput } from '../providers/population-provider.interface';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import {
  describeBolagsverketConfigStatus,
  loadBolagsverketConfig,
} from '../../bolagsverket/config/bolagsverket-config';
import { BolagsverketClientService } from '../../bolagsverket/bolagsverket-client.service';
import { BolagsverketCandidateVerificationService } from '../verification/bolagsverket-candidate-verification.service';
import type { BolagsverketVerificationResult } from '../verification/bolagsverket-candidate-verification.service';

/**
 * BRF-019E §10: READ-ONLY pilot. Efterföljare till BRF-019D:s experiment -
 * SKILLNADEN är att detta skript nu ENDAST är en tunn, läsning-only-harness
 * runt den RIKTIGA produktionskoden (`BolagsverketCandidateVerificationService`,
 * `classifyOrganisation`, `compareCandidateNames`) som nu även driver den
 * asynkrona /brf-discovery/runs-körningen (se
 * `BrfPopulationDiscoveryService.execute()`). BRF-019D hade sin egen,
 * parallella klassificerings-/namnjämförelselogik - den är BORTTAGEN härifrån
 * för att undvika två sanningar (§ produktionssättning av principen).
 *
 * Skriver ALDRIG till Brf/BrfCandidate/BrfPopulationDiscoveryRun/Source -
 * varken via denna körning eller via den underliggande koden den anropar
 * (`SvenskBrfPopulationProvider.fetchMunicipality()`, `matchAgainstExistingBrf()`
 * och `BolagsverketCandidateVerificationService.verify()` är alla rena/
 * read-only i sig - verify() returnerar bara ett resultatobjekt, det är
 * `BrfPopulationDiscoveryService.execute()` som faktiskt SKRIVER provenance/
 * BrfCandidate-rader, och den anropas INTE härifrån).
 */

const MUNICIPALITY = 'Mölndal';

interface VerificationRow {
  organisationNumber: string | null;
  svenskBrfName: string;
  svenskBrfAddress: string | null;
  svenskBrfPostalCode: string | null;
  svenskBrfCity: string | null;
  classification: BolagsverketVerificationResult['outcome'];
  bolagsverketName: string | null;
  bolagsverketOrganisationForm: string | null;
  bolagsverketOrganisationFormKod: string | null;
  nameComparison: BolagsverketVerificationResult['nameComparison'];
  nameConflict: boolean;
  errorMessage: string | null;
}

async function main() {
  const config = loadBolagsverketConfig();
  console.log(
    '\n=== BRF-019E: Mölndal Population Discovery x Bolagsverket Verification Gate (READ-ONLY pilot) ===',
  );
  console.log(describeBolagsverketConfigStatus(config));
  if (!config) {
    console.log('\nAvbryter - inga nätverksanrop görs.\n');
    process.exit(1);
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const safeHttp = new SafeHttpClient();
  const provider = new SvenskBrfPopulationProvider(safeHttp);
  const bolagsverketClient = BolagsverketClientService.create(config);
  const verificationService = new BolagsverketCandidateVerificationService(
    bolagsverketClient,
    config,
  );
  const overallStart = Date.now();

  try {
    console.log(
      `\nHämtar ${MUNICIPALITY}s population från svenskbrf.se (read-only, samma provider som produktionskörningen)...`,
    );
    const fetchStart = Date.now();
    const fetchResult = await provider.fetchMunicipality(MUNICIPALITY);
    console.log(
      `Population hämtad: ${fetchResult.records.length} poster (${((Date.now() - fetchStart) / 1000).toFixed(1)}s).`,
    );

    const brfs = await prisma.brf.findMany({
      where: { organisationNumber: { not: null } },
      select: {
        id: true,
        name: true,
        municipality: true,
        organisationNumber: true,
      },
    });
    const existingByOrgNumber = new Map<string, ExistingBrfLookup>();
    for (const brf of brfs) {
      if (!brf.organisationNumber) continue;
      const normalized = normalizeOrgNumberDigits(brf.organisationNumber);
      if (normalized.length === 10) {
        existingByOrgNumber.set(normalized, {
          id: brf.id,
          name: brf.name,
          municipality: brf.municipality,
        });
      }
    }

    // Samma avgränsning som BRF-019D: ENDAST NEW (potentiellt nya BRF:er) -
    // detta är exakt vad produktionskörningen (execute()) också verifierar,
    // aldrig EXACT_MATCH/IDENTITY_CONFLICT mot vårt eget register.
    const newCandidates: PopulationRecordInput[] = fetchResult.records.filter(
      (record) =>
        matchAgainstExistingBrf(record, existingByOrgNumber, MUNICIPALITY)
          .kind === 'NEW',
    );
    const withOrgNumber = newCandidates.filter((r) => {
      if (!r.organisationNumber) return false;
      return normalizeOrgNumberDigits(r.organisationNumber).length === 10;
    });
    const withoutOrgNumber = newCandidates.length - withOrgNumber.length;

    console.log(
      `\nPotentiellt nya SvenskBRF-kandidater: ${newCandidates.length} (${withOrgNumber.length} med org.nr → verifieringsbara, ${withoutOrgNumber} utan → NOT_VERIFIABLE).`,
    );

    const rows: VerificationRow[] = [];
    let stoppedEarly = false;

    for (let i = 0; i < withOrgNumber.length; i++) {
      const record = withOrgNumber[i];
      const verification = await verificationService.verify(record);
      rows.push({
        organisationNumber: verification.organisationNumberRequested,
        svenskBrfName: record.name,
        svenskBrfAddress: record.address,
        svenskBrfPostalCode: record.postalCode,
        svenskBrfCity: record.city,
        classification: verification.outcome,
        bolagsverketName: verification.bolagsverketName,
        bolagsverketOrganisationForm: verification.bolagsverketOrganisationForm,
        bolagsverketOrganisationFormKod:
          verification.bolagsverketOrganisationFormKod,
        nameComparison: verification.nameComparison,
        nameConflict: verification.nameConflict,
        errorMessage: verification.errorMessage,
      });

      if ((i + 1) % 10 === 0 || i === withOrgNumber.length - 1) {
        console.log(
          `  [${i + 1}/${withOrgNumber.length}] senast: ${verification.outcome} (${record.name})`,
        );
      }

      // Säkerhetsbrytare (BRF-019D §6, oförändrad): om de FÖRSTA 5
      // uppslagen ALLA blir LOOKUP_ERROR är något systematiskt fel - avbryt
      // hellre än att köra alla poster mot en trasig integration.
      if (i === 4) {
        const firstFive = rows.slice(0, 5);
        if (firstFive.every((r) => r.classification === 'LOOKUP_ERROR')) {
          console.error(
            '\nSTOPPAR: samtliga första 5 Bolagsverket-uppslag misslyckades med LOOKUP_ERROR. ' +
              'Fortsätter INTE mot resterande poster - se felmeddelanden nedan innan en ny körning.',
          );
          stoppedEarly = true;
          break;
        }
      }
    }

    const totalDurationMs = Date.now() - overallStart;
    const counts: Record<BolagsverketVerificationResult['outcome'], number> = {
      VERIFIED_BRF: 0,
      NOT_BRF: 0,
      NOT_FOUND: 0,
      IDENTITY_CONFLICT: 0,
      LOOKUP_ERROR: 0,
      NOT_VERIFIABLE: 0,
    };
    for (const row of rows) counts[row.classification] += 1;
    const nameConflicts = rows.filter((r) => r.nameConflict);

    const report = {
      generatedAt: new Date().toISOString(),
      municipality: MUNICIPALITY,
      bolagsverketEnvironment: config.environment,
      stoppedEarly,
      totalPopulationRecords: fetchResult.records.length,
      newCandidateCount: newCandidates.length,
      newCandidatesWithoutOrgNumber: withoutOrgNumber,
      bolagsverketCallsAttempted: rows.length,
      classificationCounts: counts,
      nameConflictCount: nameConflicts.length,
      totalDurationMs,
      verifiedBrfShareOfNewCandidates:
        newCandidates.length > 0
          ? counts.VERIFIED_BRF / newCandidates.length
          : null,
      verifiedBrfShareOfAttempted:
        rows.length > 0 ? counts.VERIFIED_BRF / rows.length : null,
      rows,
    };

    console.log('\n=== Sammanfattning ===');
    console.log(
      `Potentiellt nya kandidater (SvenskBRF): ${newCandidates.length}`,
    );
    console.log(`Verifieringsbara (med org.nr): ${withOrgNumber.length}`);
    console.log(`Bolagsverket-anrop gjorda: ${rows.length}`);
    console.log(`VERIFIED_BRF: ${counts.VERIFIED_BRF}`);
    console.log(`NOT_BRF: ${counts.NOT_BRF}`);
    console.log(`NOT_FOUND: ${counts.NOT_FOUND}`);
    console.log(`IDENTITY_CONFLICT: ${counts.IDENTITY_CONFLICT}`);
    console.log(`LOOKUP_ERROR: ${counts.LOOKUP_ERROR}`);
    console.log(`NOT_VERIFIABLE (saknar org.nr): ${withoutOrgNumber}`);
    console.log(`NAME_CONFLICT (§6, sekundär flagga): ${nameConflicts.length}`);
    console.log(`Total körtid: ${(totalDurationMs / 1000).toFixed(1)}s`);

    const logDir = path.resolve(
      __dirname,
      '../../../../bolagsverket-pilot-logs',
    );
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const timestamp = report.generatedAt.replace(/[:.]/g, '-');
    const logPath = path.join(
      logDir,
      `brf-019e-molndal-verification-gate-${timestamp}.json`,
    );
    fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`\nFullständig rapport (JSON) skriven till: ${logPath}`);
    console.log(
      '\nOBS: READ-ONLY - inga BrfCandidate/Brf/BrfPopulationDiscoveryRun/Source-rader har skapats eller ändrats.\n',
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('BRF-019E-verifieringspiloten misslyckades:', err);
  process.exit(1);
});
