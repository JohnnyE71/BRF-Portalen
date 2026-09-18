import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { createBolagsverketSource } from '../../bolagsverket/provenance/bolagsverket-source';
import { DataQuality, SourceType } from '../../../generated/prisma/client';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import {
  computeDiffs,
  FIELD_TO_BRF_FIELD_NAME,
} from '../legacy-official-data-refresh-logic';
import { LEGACY_NAME_CONFLICT_OVERRIDES } from '../legacy-name-conflict-overrides';

/**
 * BRF-084B: slutför reconciliation av EXCEL_IMPORT-populationen efter
 * BRF-084A. Rör ENDAST de 4 individuellt granskade Riksbyggen-fallen
 * (`legacy-name-conflict-overrides.ts`, DEL 3/4/5) - de 193 redan
 * uppdaterade SAFE_TO_UPDATE-kandidaterna körs INTE om. De 2 INACTIVE
 * (Brf Spejaren/Öster om Heden) rörs INTE - se DEL 6/7/9, endast rapporterade.
 *
 * Officiell Bolagsverket-data för de 4 är REDAN hämtad (ett riktat,
 * 6-kandidaters uppslag utfört i denna sprint, se DOKUMENTATION.md) och
 * hardkodas HÄR - denna CLI gör 0 NYA Bolagsverket-anrop (DEL 13).
 *
 * Lägen:
 *   (inget flagg)  DEL 1-3: read-only rapport + DEL 10 populationssimulering.
 *   --apply        DEL 4/5: skarpt, uppdaterar ENDAST de 4 override-fallen.
 */

// Redan hämtad, verifierad Bolagsverket-data (BRF-084B, riktat 6-kandidaters
// uppslag - se DOKUMENTATION.md för fullständig analys per fall).
const OFFICIAL_DATA: Record<string, BolagsverketOrganisation> = {
  '7572017353': {
    organisationNumber: '7572017353',
    rawOrganisationNumber: '7572017353',
    name: 'Bostadsrättsföreningen Doktor Forselius',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1956-10-03',
    careOf: null,
    street: 'Dr Forselius gata 14 C',
    postalCode: '41326',
    postalCity: 'GÖTEBORG',
    municipality: null,
    businessDescription: null,
    raw: { organisationsform: { kod: 'BRF' } },
  },
  '7572017312': {
    organisationNumber: '7572017312',
    rawOrganisationNumber: '7572017312',
    name: 'Bostadsrättsförening Ruddalen 1',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1959-04-13',
    careOf: null,
    street: 'Box 31060',
    postalCode: '40032',
    postalCity: 'GÖTEBORG',
    municipality: null,
    businessDescription: null,
    raw: { organisationsform: { kod: 'BRF' } },
  },
  '7572017387': {
    organisationNumber: '7572017387',
    rawOrganisationNumber: '7572017387',
    name: 'Bostadsrättsföreningen de Geersgatan',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1953-09-08',
    careOf: 'c/o NABO 17969',
    street: 'Box 843',
    postalCode: '85123',
    postalCity: 'SUNDSVALL',
    municipality: null,
    businessDescription: null,
    raw: { organisationsform: { kod: 'BRF' } },
  },
  '7164095833': {
    organisationNumber: '7164095833',
    rawOrganisationNumber: '7164095833',
    name: 'Bostadsrättsföreningen Såpbruket',
    organisationForm: 'Bostadsrättsförening',
    status: null,
    registrationDate: '1979-03-08',
    careOf: 'c/o Bredablick Förvaltning',
    street: 'Box 24016',
    postalCode: '40022',
    postalCity: 'GÖTEBORG',
    municipality: null,
    businessDescription: null,
    raw: { organisationsform: { kod: 'BRF' } },
  },
};

async function main() {
  const mode = process.argv.includes('--apply') ? 'apply' : 'report';
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(`=== BRF-084B: Legacy Exceptions Resolution (mode=${mode}) ===`);

  // DEL 12: legacy reconciliation - verifiera live, ingen hardkodning av totalsumman.
  const legacyTotal = await prisma.brf.count({
    where: { sourceReference: { source: { type: SourceType.EXCEL_IMPORT } } },
  });
  console.log('DEL 12: Legacy EXCEL_IMPORT total (live):', legacyTotal);

  console.log('\n=== DEL 2/3: DE FYRA RIKSBYGGEN-FALLEN ===');
  // DEL.nr i databasen lagras MED bindestreck (t.ex. "757201-7353") - matcha
  // därför via normaliserade siffror (samma etablerade mönster som resten av
  // kodbasen, se `normalizeOrgNumberDigits()`), aldrig en rå strängjämförelse.
  const legacyCandidates = await prisma.brf.findMany({
    where: { sourceReference: { source: { type: SourceType.EXCEL_IMPORT } } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      municipality: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
      correspondencePostalCity: true,
      correspondenceCareOf: true,
      organisationForm: true,
      status: true,
    },
  });
  const candidates = legacyCandidates.filter((c) => {
    const normalized = c.organisationNumber
      ? normalizeOrgNumberDigits(c.organisationNumber)
      : '';
    return LEGACY_NAME_CONFLICT_OVERRIDES.some(
      (o) => o.organisationNumber === normalized,
    );
  });

  let applied = 0;
  for (const override of LEGACY_NAME_CONFLICT_OVERRIDES) {
    const row = candidates.find(
      (c) =>
        normalizeOrgNumberDigits(c.organisationNumber ?? '') ===
        override.organisationNumber,
    );
    if (!row) {
      console.log(
        `[SAKNAS] org=${override.organisationNumber} - hittades inte bland legacy-kandidaterna.`,
      );
      continue;
    }
    const org = OFFICIAL_DATA[override.organisationNumber];
    const diffs = computeDiffs(row, org);
    console.log(
      `\norg=${override.organisationNumber} id=${row.id} classification=LEGACY_NAME_STALE (fall A)`,
    );
    console.log(`  legacy-namn: "${override.legacyName}"`);
    console.log(`  officiellt namn: "${override.officialName}"`);
    console.log(`  motivering: ${override.reviewedReason}`);
    console.log(
      `  DEL 4: SAFE_TO_UPDATE_OFFICIAL_NAME - ${diffs.length} fält skiljer sig.`,
    );
    for (const d of diffs) {
      console.log(
        `    ${d.field}: "${d.currentValue ?? ''}" -> "${d.officialValue}"`,
      );
    }

    if (mode === 'apply' && diffs.length > 0) {
      const { sourceReferenceId } = await createBolagsverketSource(prisma, {
        organisationNumber: override.organisationNumber,
        requestUrl: `bolagsverket://organisationer/${override.organisationNumber}`,
        fetchedAt: new Date(),
        excerpt: `BRF-084B legacy-exceptions-resolution: manuellt granskad namnkonflikt (LEGACY_NAME_STALE), ${diffs.length} fält uppdaterade. ${override.reviewedReason}`,
      });
      const updateData: Record<string, string> = {};
      for (const d of diffs) updateData[d.field] = d.officialValue;
      await prisma.brf.update({ where: { id: row.id }, data: updateData });
      await prisma.brfFieldEvidence.createMany({
        data: diffs.map((d) => ({
          brfId: row.id,
          fieldName: FIELD_TO_BRF_FIELD_NAME[d.field],
          valueText: d.officialValue,
          dataQuality: DataQuality.VERIFIED,
          sourceReferenceId,
        })),
      });
      applied += 1;
      console.log('  -> UPPDATERAD.');
    }
  }
  if (mode === 'apply') {
    console.log(
      `\nUppdaterade: ${applied}/${LEGACY_NAME_CONFLICT_OVERRIDES.length}`,
    );
  }

  // DEL 6: de två INACTIVE - ENDAST rapportering, INGEN skrivning (se DEL 7/9).
  console.log(
    '\n=== DEL 6: DE TVÅ INACTIVE (endast rapportering, 0 writes) ===',
  );
  const inactiveOrgNumbers = ['7696054951', '7696123343'];
  const inactiveRows = legacyCandidates.filter((c) =>
    inactiveOrgNumbers.includes(
      normalizeOrgNumberDigits(c.organisationNumber ?? ''),
    ),
  );
  for (const row of inactiveRows) {
    const [documents, agreements, boardMembers, contacts] = await Promise.all([
      prisma.document.count({ where: { brfId: row.id } }),
      prisma.agreement.count({ where: { brfId: row.id } }),
      prisma.boardMember.count({ where: { brfId: row.id } }),
      prisma.brfContact.count({ where: { brfId: row.id } }),
    ]);
    console.log(
      `org=${row.organisationNumber} name="${row.name}" municipality=${row.municipality} currentStatus=${row.status ?? 'null'}`,
    );
    console.log(
      `  documents=${documents} agreements=${agreements} boardMembers=${boardMembers} contacts=${contacts}`,
    );
  }

  // DEL 10: read-only populationssimulering med BEFINTLIGT status-fält (DEL 8/9).
  console.log('\n=== DEL 10: POPULATIONSSIMULERING (read-only, 0 writes) ===');
  const [totalBrf, activeBrf, inactiveBrf] = await Promise.all([
    prisma.brf.count(),
    prisma.brf.count({ where: { status: null } }),
    prisma.brf.count({ where: { status: { not: null } } }),
  ]);
  console.log(
    'TOTAL BRF:',
    totalBrf,
    '| ACTIVE (status=null):',
    activeBrf,
    '| INACTIVE (status satt):',
    inactiveBrf,
  );

  const [gbgTotal, gbgActive, gbgInactive] = await Promise.all([
    prisma.brf.count({ where: { municipality: 'Göteborg' } }),
    prisma.brf.count({ where: { municipality: 'Göteborg', status: null } }),
    prisma.brf.count({
      where: { municipality: 'Göteborg', status: { not: null } },
    }),
  ]);
  console.log(
    'Göteborg TOTAL:',
    gbgTotal,
    '| ACTIVE:',
    gbgActive,
    '| INACTIVE:',
    gbgInactive,
  );

  // UNKNOWN STATUS: BRF:er som ALDRIG genomgått en Bolagsverket-
  // aktivitetskontroll alls - varken bekräftat aktiv eller inaktiv, skilt
  // från "status=null" som (per BRF-084A/B:s konvention) betyder "kontrollerad,
  // bekräftat aktiv". Härleds via samma redan etablerade `verifiedAt`-liknande
  // avsaknad som candidate-sidan (BRF-078) - `Brf` saknar dock ett eget
  // `verifiedAt`, så denna siffra approximeras här via `sourceReferenceId
  // IS NULL` (aldrig någon extern källa alls, den svagast möjliga signalen)
  // och redovisas ÖPPET som en grov approximation, inte en exakt räkning.
  const unknownStatus = await prisma.brf.count({
    where: { sourceReferenceId: null },
  });
  console.log(
    'UNKNOWN STATUS (grov approximation, sourceReferenceId=null):',
    unknownStatus,
  );

  // Projektion: de 2 redan Bolagsverket-bekräftade INACTIVE legacy-fallen
  // (Brf Spejaren, Brf Öster om Heden) räknas HÄR separat ovanpå den
  // ovanstående, rena `status`-fält-simuleringen - eftersom `status`-fältet
  // medvetet INTE skrivs för dem denna sprint (DEL 9: ingen bred migration
  // ännu), skulle en simulering som ENDAST läser `status` annars missvisande
  // visa 0 kända INACTIVE trots att vi FAKTISKT vet om dessa två. Detta är
  // en PROJEKTION av vad en framtida, fullt implementerad policy skulle visa
  // - INGEN skrivning sker.
  const knownAdditionalInactiveGoteborg = 2; // Brf Spejaren + Brf Öster om Heden, båda Göteborg.
  console.log(
    `\nProjektion (0 writes) - om de 2 redan Bolagsverket-bekräftade INACTIVE-fallen (Spejaren, Öster om Heden) räknades in:`,
  );
  console.log(
    '  Göteborg ACTIVE (projicerad):',
    gbgActive - knownAdditionalInactiveGoteborg,
    '| Göteborg INACTIVE (projicerad):',
    gbgInactive + knownAdditionalInactiveGoteborg,
  );

  const scbRow = await prisma.$queryRaw<
    { total_source_records: number | null }[]
  >`
    SELECT total_source_records FROM brf_population_discovery_run
    WHERE municipality_code = '1480' AND status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1
  `;
  const scbGoteborg = scbRow[0]?.total_source_records ?? 0;
  console.log(
    'SCB Göteborg-referens:',
    scbGoteborg,
    '| TOTAL/SCB:',
    scbGoteborg > 0 ? `${((gbgTotal / scbGoteborg) * 100).toFixed(1)}%` : 'n/a',
    '| ACTIVE(simulerad)/SCB:',
    scbGoteborg > 0
      ? `${((gbgActive / scbGoteborg) * 100).toFixed(1)}%`
      : 'n/a',
    '| ACTIVE(projicerad, inkl. de 2 kända)/SCB:',
    scbGoteborg > 0
      ? `${(((gbgActive - knownAdditionalInactiveGoteborg) / scbGoteborg) * 100).toFixed(1)}%`
      : 'n/a',
  );

  console.log(
    '\nOBS: detta är ENDAST en simulering av en möjlig framtida princip (DEL 9) - ingen dashboard-matematik ändras av denna körning.',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-084B misslyckades:', err);
  process.exit(1);
});
