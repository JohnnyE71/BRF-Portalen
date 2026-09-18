import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { loadBolagsverketConfig } from '../../bolagsverket/config/bolagsverket-config';
import { BolagsverketClientService } from '../../bolagsverket/bolagsverket-client.service';
import { BolagsverketApiError } from '../../bolagsverket/http/bolagsverket-api.errors';
import { createBolagsverketSource } from '../../bolagsverket/provenance/bolagsverket-source';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { DataQuality, SourceType } from '../../../generated/prisma/client';
import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';
import {
  classifyLegacyBrf,
  FIELD_TO_BRF_FIELD_NAME,
  FieldDiff,
  FieldLabel,
  LegacyBrfRow,
  ResultGroup,
} from '../legacy-official-data-refresh-logic';

/**
 * BRF-084A: uppdaterar de ursprungligen Excel-importerade BRF:erna (DEL 1:
 * `Brf.sourceReferenceId -> SourceReference -> Source.type='EXCEL_IMPORT'`,
 * INTE en createdAt-approximation) med aktuell officiell Bolagsverket-data.
 * Organisationsnummer är alltid primär, oföränderlig identitet (DEL 2) -
 * ALDRIG uppdaterad. Fältallowlista, klassificering och diff-beräkning
 * finns i `../legacy-official-data-refresh-logic.ts` (ren, testbar, INGET
 * körbart entrypoint - se den filens header-kommentar för VARFÖR den är
 * separat). `status` sätts UTESLUTANDE från Bolagsverkets EGEN `org.status`
 * (rå avregistreringstext, null=aktiv) - ALDRIG från SCB (DEL 15, se
 * CLAUDE.md/BRF-080). Denna CLI gör därför INGA SCB-anrop alls.
 *
 * Lägen:
 *   (inget flagg)  DEL 6: read-only dry-run, hela populationen, full diff-rapport.
 *   --pilot        DEL 9: skarpt, 10 representativa SAFE_TO_UPDATE-kandidater.
 *   --apply        DEL 11: skarpt, resterande SAFE_TO_UPDATE (kräver godkänd pilot).
 */

async function main() {
  const mode = process.argv.includes('--apply')
    ? 'apply'
    : process.argv.includes('--pilot')
      ? 'pilot'
      : 'dry-run';
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    `=== BRF-084A: Legacy BRF Official Data Refresh (mode=${mode}) ===`,
  );

  // DEL 1: exakt legacy-population via provenance (Source.type=EXCEL_IMPORT), aldrig createdAt-approximation.
  const legacy = await prisma.brf.findMany({
    where: { sourceReference: { source: { type: SourceType.EXCEL_IMPORT } } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      correspondenceStreet: true,
      correspondencePostalCode: true,
      correspondencePostalCity: true,
      correspondenceCareOf: true,
      organisationForm: true,
      status: true,
    },
    orderBy: { id: 'asc' },
  });
  console.log(
    'DEL 1: Legacy-population (EXCEL_IMPORT-källa, live):',
    legacy.length,
  );

  const config = loadBolagsverketConfig();
  if (!config) {
    console.log(
      'Bolagsverket-integrationen är INTE konfigurerad i denna miljö - avbryter.',
    );
    await prisma.$disconnect();
    return;
  }
  const client = BolagsverketClientService.create(config);

  const classified: {
    row: LegacyBrfRow;
    group: ResultGroup;
    diffs: FieldDiff[];
    org: BolagsverketOrganisation | null;
    detail: string;
  }[] = [];

  let requests = 0;
  for (const row of legacy) {
    const normalized = row.organisationNumber
      ? normalizeOrgNumberDigits(row.organisationNumber)
      : '';
    if (normalized.length !== 10) {
      classified.push({
        row,
        group: 'OFFICIAL_LOOKUP_FAILED',
        diffs: [],
        org: null,
        detail: 'Ogiltigt/saknat organisationsnummer - kan inte slås upp.',
      });
      continue;
    }

    requests += 1;
    let org: BolagsverketOrganisation | null = null;
    let lookupError: string | null = null;
    try {
      org = await client.getOrganisation(normalized);
    } catch (err) {
      lookupError = `Bolagsverket-uppslag misslyckades: ${
        err instanceof BolagsverketApiError ? err.message : String(err)
      }`;
    }

    const result = classifyLegacyBrf(row, normalized, org, lookupError);
    classified.push({ row, org, ...result });
  }

  const counts: Record<ResultGroup, number> = {
    NO_CHANGE: 0,
    SAFE_TO_UPDATE: 0,
    NEEDS_REVIEW: 0,
    INACTIVE: 0,
    IDENTITY_CONFLICT: 0,
    OFFICIAL_LOOKUP_FAILED: 0,
  };
  for (const c of classified) counts[c.group] += 1;

  console.log('\n=== DEL 7: RESULTATGRUPPER ===');
  console.log(counts);
  console.log('Bolagsverket requests:', requests);

  console.log('\n=== DEL 8: ÄNDRINGSSTATISTIK (per fält, SAFE_TO_UPDATE) ===');
  const fieldChangeCounts: Record<FieldLabel, number> = {
    name: 0,
    correspondenceStreet: 0,
    correspondencePostalCode: 0,
    correspondencePostalCity: 0,
    correspondenceCareOf: 0,
    organisationForm: 0,
    status: 0,
  };
  for (const c of classified) {
    if (c.group !== 'SAFE_TO_UPDATE') continue;
    for (const d of c.diffs) fieldChangeCounts[d.field] += 1;
  }
  console.log(fieldChangeCounts);
  console.log(
    'BRF med >=1 ändring:',
    counts.SAFE_TO_UPDATE,
    '| BRF oförändrade:',
    counts.NO_CHANGE,
  );

  if (mode === 'dry-run') {
    console.log('\n=== DEL 6: DRY-RUN DIFF (samtliga SAFE_TO_UPDATE) ===');
    for (const c of classified) {
      if (c.group !== 'SAFE_TO_UPDATE') continue;
      console.log(
        `\norg=${c.row.organisationNumber} name="${c.row.name}" id=${c.row.id}`,
      );
      for (const d of c.diffs) {
        console.log(
          `  ${d.field}: "${d.currentValue ?? ''}" -> "${d.officialValue}"  ACTION: UPDATE`,
        );
      }
    }
    console.log('\n=== Övriga grupper (detalj) ===');
    for (const c of classified) {
      if (c.group === 'SAFE_TO_UPDATE' || c.group === 'NO_CHANGE') continue;
      console.log(
        `[${c.group}] org=${c.row.organisationNumber} name="${c.row.name}" - ${c.detail}`,
      );
    }
    console.log(
      '\nKör med --pilot (10 representativa) eller --apply (resterande, kräver godkänd pilot).',
    );
    await prisma.$disconnect();
    return;
  }

  // --- Skarpt läge: --pilot eller --apply ---
  const safeToUpdate = classified.filter((c) => c.group === 'SAFE_TO_UPDATE');

  let targets: typeof safeToUpdate;
  if (mode === 'pilot') {
    // DEL 9: representativt urval - täck så många OLIKA fälttyper som möjligt bland de första 10.
    const picked: typeof safeToUpdate = [];
    const seenFieldSignatures = new Set<string>();
    for (const c of safeToUpdate) {
      const sig = c.diffs
        .map((d) => d.field)
        .sort()
        .join(',');
      if (!seenFieldSignatures.has(sig) && picked.length < 10) {
        picked.push(c);
        seenFieldSignatures.add(sig);
      }
    }
    for (const c of safeToUpdate) {
      if (picked.length >= 10) break;
      if (!picked.includes(c)) picked.push(c);
    }
    targets = picked.slice(0, 10);
  } else {
    // --apply: ALLA SAFE_TO_UPDATE som INTE redan ingick i en tidigare pilot
    // (en redan uppdaterad rad ger NO_CHANGE vid en ny beräkning - se DEL 17
    // #13 - så detta filter är i praktiken redundant men uttryckligt här för
    // tydlighetens skull).
    targets = safeToUpdate;
  }

  console.log(
    `\n=== ${mode === 'pilot' ? 'DEL 9: PILOT' : 'DEL 11: FULL APPLY'} (${targets.length} kandidater) ===`,
  );

  let applied = 0;
  for (const [idx, c] of targets.entries()) {
    const { sourceId, sourceReferenceId } = await createBolagsverketSource(
      prisma,
      {
        organisationNumber: c.row.organisationNumber!,
        requestUrl: `bolagsverket://organisationer/${normalizeOrgNumberDigits(c.row.organisationNumber!)}`,
        fetchedAt: new Date(),
        excerpt: `BRF-084A legacy-data-refresh: ${c.diffs.length} fält uppdaterade (${c.diffs.map((d) => d.field).join(', ')}).`,
      },
    );
    void sourceId;

    const updateData: Record<string, string> = {};
    for (const d of c.diffs) updateData[d.field] = d.officialValue;

    await prisma.brf.update({ where: { id: c.row.id }, data: updateData });

    await prisma.brfFieldEvidence.createMany({
      data: c.diffs.map((d) => ({
        brfId: c.row.id,
        fieldName: FIELD_TO_BRF_FIELD_NAME[d.field],
        valueText: d.officialValue,
        dataQuality: DataQuality.VERIFIED,
        sourceReferenceId,
      })),
    });

    applied += 1;
    console.log(
      `${idx + 1}/${targets.length}\torg=${c.row.organisationNumber}\tid=${c.row.id}\tfält=${c.diffs.length}\tuppdaterad`,
    );
  }

  console.log(`\nUppdaterade: ${applied}/${targets.length}`);

  const brfCount = await prisma.brf.count();
  console.log('DEL 16: Brf-totalt (ska vara exakt oförändrat):', brfCount);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-084A misslyckades:', err);
  process.exit(1);
});
