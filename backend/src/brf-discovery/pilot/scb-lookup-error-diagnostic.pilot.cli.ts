import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyScope } from '../scope-classification';
import { loadScbBusinessRegistryConfig } from '../../scb-business-registry/config/scb-business-registry-config';
import { ScbBusinessRegistryClient } from '../../scb-business-registry/scb-business-registry-client';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import {
  buildActiveTierAWhere,
  classifyCandidateDivergence,
  ExistingBrfLite,
} from '../population-divergence-analysis';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';

/**
 * BRF-080 diagnostik (READ-ONLY förutom befintlig SCB-provenance-write via
 * checkOrganisation): identifierar VILKA org.nr som gav LOOKUP_ERROR i
 * huvudkörningen (scb-population-validation.pilot.cli.ts DEL 11) och
 * loggar det FULLA felmeddelandet för var och en - huvudkörningen
 * loggade bara en räknare, inte orsaken per fall.
 */
async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const { municipalityCode } = await classifyScope(prisma, 'Göteborg');
  if (!municipalityCode) throw new Error('Göteborg ej klassificerad.');

  const rawCandidates = await prisma.brfCandidate.findMany({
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
    },
  });
  const target = rawCandidates.filter(
    (c) => c.sourceStatus === null && c.verifiedAt !== null,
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
  const safeInternal = target.filter(
    (c) =>
      classifyCandidateDivergence(c, brfByOrgNr, goteborgBrfRows, now).safe,
  );

  const checkedRows = await prisma.scbPopulationDiscrepancyCheck.findMany({
    where: {
      municipalityCode,
      checkedAt: { gt: new Date(Date.now() - 20 * 60 * 1000) },
    },
    select: { organisationNumber: true },
  });
  const checkedSet = new Set(checkedRows.map((r) => r.organisationNumber));

  const missing = safeInternal.filter(
    (c) =>
      !checkedSet.has(normalizeOrgNumberDigits(c.organisationNumber as string)),
  );
  console.log(
    'Antal org.nr utan lyckad kontroll denna körning:',
    missing.length,
  );
  for (const c of missing)
    console.log(`  org=${c.organisationNumber} name="${c.name}"`);

  const config = loadScbBusinessRegistryConfig();
  if (!config) throw new Error('SCB ej konfigurerat.');
  const client = new ScbBusinessRegistryClient(config);
  const discrepancy = new ScbDiscrepancyService(prisma, client);

  console.log('\n=== Riktade omförsök (var och en, fullt felmeddelande) ===');
  for (const c of missing) {
    try {
      const result = await discrepancy.checkOrganisation({
        organisationNumber: normalizeOrgNumberDigits(
          c.organisationNumber as string,
        ),
        municipalityCode,
      });
      console.log(
        `  org=${c.organisationNumber} -> LYCKADES vid omförsök (reasonCode=${result.reasonCode})`,
      );
    } catch (err) {
      console.log(
        `  org=${c.organisationNumber} -> FEL: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('Diagnostik misslyckades:', err);
  process.exit(1);
});
