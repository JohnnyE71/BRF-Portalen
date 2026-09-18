import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BlockingReason,
  GroupARow,
  PRIORITY_ORDER,
  classifyBlockingReason,
} from './brf126-target-classification-logic';

/**
 * BRF-126 STEG 1-3 — READ-ONLY: fastställer aktuell targetpopulation (grupp
 * A/B/C) och prioriterar grupp A efter blockeringsorsak. Skriver INGET till
 * databasen. Tunn wrapper (BRF-084A) - all ren logik i
 * `brf126-target-classification-logic.ts`.
 *
 * Körs (efter `npm run build`, BRF-094-proceduren):
 *   node dist/src/physical-address/pilot/brf126-target-classification.pilot.cli.js \
 *     --output=<targets-and-report.json>
 */
async function main(): Promise<void> {
  const outputArg = process.argv
    .find((a) => a.startsWith('--output='))
    ?.slice('--output='.length);
  if (!outputArg) {
    console.error('STOPP: --output=<path.json> krävs.');
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const totals = await prisma.$queryRaw<
      {
        total_brf: bigint;
        without_trusted_map: bigint;
        group_a: bigint;
        group_b: bigint;
        group_c: bigint;
      }[]
    >`
      WITH verified_brf AS (SELECT brf_id FROM brf_physical_address WHERE status='VERIFIED'),
      ar_brf AS (SELECT DISTINCT brf_id FROM document WHERE document_type='ANNUAL_REPORT'),
      pf_brf AS (
        SELECT DISTINCT brf_id FROM extracted_finding
        WHERE finding_type='PROPERTY_FACTS_MENTION'
          AND proposed_fields->>'propertyDesignation' IS NOT NULL
          AND trim(proposed_fields->>'propertyDesignation') <> ''
      ),
      without_map AS (SELECT id FROM brf WHERE id NOT IN (SELECT brf_id FROM verified_brf))
      SELECT
        (SELECT count(*) FROM brf) AS total_brf,
        (SELECT count(*) FROM without_map) AS without_trusted_map,
        (SELECT count(*) FROM without_map w WHERE w.id NOT IN (SELECT brf_id FROM ar_brf)) AS group_a,
        (SELECT count(*) FROM without_map w WHERE w.id IN (SELECT brf_id FROM ar_brf) AND w.id NOT IN (SELECT brf_id FROM pf_brf)) AS group_b,
        (SELECT count(*) FROM without_map w WHERE w.id IN (SELECT brf_id FROM pf_brf)) AS group_c
    `;

    const groupARows = await prisma.$queryRaw<GroupARow[]>`
      SELECT
        b.id,
        b.correspondence_care_of AS "correspondenceCareOf",
        b.correspondence_street AS "correspondenceStreet",
        b.correspondence_postal_code AS "correspondencePostalCode",
        b.correspondence_postal_city AS "correspondencePostalCity",
        b.municipality,
        pa.status::text AS "paStatus",
        pa.notes AS "notes"
      FROM brf b
      LEFT JOIN brf_physical_address pa ON pa.brf_id = b.id
      WHERE b.id NOT IN (SELECT brf_id FROM brf_physical_address WHERE status='VERIFIED')
        AND b.id NOT IN (SELECT DISTINCT brf_id FROM document WHERE document_type='ANNUAL_REPORT')
    `;

    const classified = groupARows.map((row) => ({
      id: row.id,
      priorityReason: classifyBlockingReason(row),
    }));

    const countsByReason: Record<BlockingReason, number> = {
      BOX: 0,
      CARE_OF: 0,
      MANAGER_ADDRESS: 0,
      NO_LANTMATERIET_MATCH: 0,
      SOURCE_CONFLICT: 0,
      SHARED_ADDRESS_RISK: 0,
      PROPERTY_COLLISION: 0,
      OTHER: 0,
    };
    for (const c of classified) countsByReason[c.priorityReason]++;

    classified.sort(
      (a, b) =>
        PRIORITY_ORDER.indexOf(a.priorityReason) -
        PRIORITY_ORDER.indexOf(b.priorityReason),
    );

    const totalsRow = totals[0];
    const report = {
      generatedAt: new Date().toISOString(),
      totals: {
        totalBrf: Number(totalsRow.total_brf),
        withoutTrustedMap: Number(totalsRow.without_trusted_map),
        groupA_noAnnualReport: Number(totalsRow.group_a),
        groupB_hasAnnualReportNoUsablePropertyFact: Number(totalsRow.group_b),
        groupC_hasPropertyFact: Number(totalsRow.group_c),
      },
      groupACountsByReason: countsByReason,
      groupATargets: classified,
    };

    console.log('=== BRF-126 STEG 1-3: targetpopulation ===');
    console.log(JSON.stringify(report.totals, null, 2));
    console.log('--- Grupp A per blockeringsorsak ---');
    console.log(JSON.stringify(countsByReason, null, 2));
    console.log(`\nDB-writes: 0 (rent read-only).`);

    writeFileSync(outputArg, JSON.stringify(report, null, 2));
    console.log(`\nFullständig rapport skriven till ${outputArg}.`);
    console.log('\nRESULTAT: KLART');
  } finally {
    await prisma.$disconnect();
  }
}

void main();
