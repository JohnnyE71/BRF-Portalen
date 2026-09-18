import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { PrismaService } from '../../prisma/prisma.service';
import { AnnualReportExtractionService } from '../annual-report-extraction.service';

/**
 * BRF-127 STEG 22-29 — kör OM den (nu fixade) `AnnualReportExtractionService`
 * mot ALLA redan lokalt importerade och redan textextraherade
 * (`status='TEXT_EXTRACTED'`) årsredovisningar för BRF:er som saknar ett
 * användbart PROPERTY_FACTS_MENTION-fynd (STEG 18:s live, oskopade
 * population). INGEN ny extern datainsamling görs - detta skript gör
 * INGA HTTP-anrop, `analyzeAndPersist()` läser uteslutande redan lagrad
 * `DocumentText` (se dess klassdokumentation: "regel-/regexbaserad, INGEN
 * AI/gissning"). Idempotent: dedupliceras mot redan existerande fynd
 * (`existingKeys` i tjänsten självt), så en omkörning mot ett dokument som
 * redan analyserats en gång är säker och kan köras godtyckligt många
 * gånger - nya fynd tillkommer ENDAST om den uppdaterade regexlogiken
 * (BRF-127: fyra nya mallmönster) nu känner igen något den inte gjorde
 * förra gången.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094,
 * endast Postgres igång):
 *
 *   node dist/src/annual-report-extraction/pilot/brf127-extraction-gap.pilot.cli.js --output=report.json
 */
async function main(): Promise<void> {
  console.log(
    '=== BRF-127: omkörning av PROPERTY_FACTS-extraktion mot gap-populationen (0 externa anrop) ===',
  );
  const prisma = new PrismaService();
  await prisma.$connect();
  const service = new AnnualReportExtractionService(prisma);

  try {
    // STEG 18: samma live, oskopade fråga som redan användes för att
    // fastställa gap-populationen - BRF:er med minst en ANNUAL_REPORT men
    // UTAN ett PROPERTY_FACTS_MENTION-fynd.
    const gapBrfRows = await prisma.$queryRaw<{ brf_id: string }[]>`
      SELECT DISTINCT d.brf_id
      FROM document d
      WHERE d.document_type = 'ANNUAL_REPORT'
        AND d.status = 'TEXT_EXTRACTED'
        AND NOT EXISTS (
          SELECT 1 FROM extracted_finding ef
          WHERE ef.finding_type = 'PROPERTY_FACTS_MENTION' AND ef.brf_id = d.brf_id
        )
    `;
    const gapBrfIds = gapBrfRows.map((r) => r.brf_id);
    console.log(`Gap-population (live, STEG 18): ${gapBrfIds.length} BRF:er.`);

    const documents = await prisma.document.findMany({
      where: {
        brfId: { in: gapBrfIds },
        documentType: 'ANNUAL_REPORT',
        status: 'TEXT_EXTRACTED',
      },
      select: { id: true, brfId: true },
    });
    console.log(
      `${documents.length} redan textextraherade dokument att köra om.`,
    );

    const results: Array<{
      documentId: string;
      brfId: string;
      created: number;
      skippedDuplicates: number;
      pagesAnalyzed: number;
      newPropertyFactsCreated: number;
      error?: string;
    }> = [];

    for (const doc of documents) {
      try {
        const before = await prisma.extractedFinding.count({
          where: {
            brfId: doc.brfId,
            findingType: 'PROPERTY_FACTS_MENTION',
          },
        });
        const summary = await service.analyzeAndPersist(doc.id);
        const after = await prisma.extractedFinding.count({
          where: {
            brfId: doc.brfId,
            findingType: 'PROPERTY_FACTS_MENTION',
          },
        });
        results.push({
          documentId: doc.id,
          brfId: doc.brfId,
          created: summary.created,
          skippedDuplicates: summary.skippedDuplicates,
          pagesAnalyzed: summary.pagesAnalyzed,
          newPropertyFactsCreated: after - before,
        });
      } catch (err) {
        results.push({
          documentId: doc.id,
          brfId: doc.brfId,
          created: 0,
          skippedDuplicates: 0,
          pagesAnalyzed: 0,
          newPropertyFactsCreated: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const totalNewPropertyFacts = results.reduce(
      (sum, r) => sum + r.newPropertyFactsCreated,
      0,
    );
    const brfWithNewFact = new Set(
      results.filter((r) => r.newPropertyFactsCreated > 0).map((r) => r.brfId),
    );
    const errors = results.filter((r) => r.error);

    console.log(`\n=== RESULTAT ===`);
    console.log(`Dokument körda: ${results.length}`);
    console.log(
      `NYA PROPERTY_FACTS_MENTION-fynd totalt: ${totalNewPropertyFacts}`,
    );
    console.log(`BRF:er med minst ett nytt fynd: ${brfWithNewFact.size}`);
    console.log(`Fel: ${errors.length}`);
    for (const e of errors) {
      console.log(`  ${e.brfId} / ${e.documentId}: ${e.error}`);
    }

    const outputArg = process.argv.find((a) => a.startsWith('--output='));
    if (outputArg) {
      const outputPath = outputArg.slice('--output='.length);
      writeFileSync(
        outputPath,
        JSON.stringify(
          {
            gapBrfIds,
            results,
            totalNewPropertyFacts,
            brfWithNewFactCount: brfWithNewFact.size,
          },
          null,
          2,
        ),
      );
      console.log(`\nFullständig rapport skriven till ${outputPath}.`);
    }
    console.log('\nRESULTAT: KLART');
  } finally {
    await prisma.$disconnect();
  }
}

void main();
