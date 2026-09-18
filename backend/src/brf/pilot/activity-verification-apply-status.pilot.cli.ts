import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyBrfActivity } from '../brf-activity-classification';

/**
 * BRF-087B DEL 14: skriver `Brf.status` med Bolagsverkets råa
 * avregistreringstext - EXAKT samma modell som BRF-085 DEL A18
 * (`active-population-analysis.pilot.cli.ts`), nu generaliserad till HELA
 * populationen istället för de två då redan kända fallen. Skriver ENDAST
 * för `Brf`-rader där `classifyBrfActivity()` (oförändrad) ger
 * VERIFIED_INACTIVE OCH `Brf.status` fortfarande är `null` (dvs. en
 * NY upptäckt sedan förra körningen - redan skrivna rader rörs aldrig om
 * igen, idempotent). Skriver ALDRIG "ACTIVE" - `classifyBrfActivity()`s
 * egen modell använder `null` för "ingen avregistrering hittad" (DEL 15).
 *
 * Standardläge: DRY-RUN (0 writes). `--apply` skriver på riktigt.
 */

async function main() {
  const applyMode = process.argv.includes('--apply');
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    `=== BRF-087B DEL 14: Brf.status för nya VERIFIED_INACTIVE (${applyMode ? 'APPLY' : 'DRY-RUN'}) ===`,
  );

  const allBrf = await prisma.brf.findMany({
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      municipality: true,
      status: true,
    },
  });
  const snapshots = await prisma.bolagsverketOrganisation.findMany({
    select: { brfId: true, status: true, fetchedAt: true },
  });
  const snapshotByBrfId = new Map(snapshots.map((s) => [s.brfId, s]));

  let written = 0;
  let alreadySet = 0;
  for (const brf of allBrf) {
    const classification = classifyBrfActivity({
      snapshot: snapshotByBrfId.get(brf.id) ?? null,
    });
    if (classification.status !== 'VERIFIED_INACTIVE') continue;
    if (brf.status !== null) {
      alreadySet += 1;
      continue;
    }
    console.log(
      `org=${brf.organisationNumber} name="${brf.name}" municipality=${brf.municipality}: Brf.status null -> "${classification.rawStatus}"`,
    );
    if (applyMode) {
      await prisma.brf.update({
        where: { id: brf.id },
        data: { status: classification.rawStatus },
      });
    }
    written += 1;
  }

  console.log('\n=== SUMMARY ===');
  console.log(
    'Nya VERIFIED_INACTIVE (status skriven/skulle skrivas):',
    written,
  );
  console.log('Redan tidigare skrivna (oförändrade, idempotent):', alreadySet);
  if (!applyMode) {
    console.log('\nKör med --apply för att skriva på riktigt.');
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-087B Brf.status-skrivning misslyckades:', err);
  process.exit(1);
});
