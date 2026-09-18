import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { PrismaService } from '../../prisma/prisma.service';
import { AnnualReportExtractionService } from '../annual-report-extraction.service';

/**
 * BRF-128 STEG 16 — persisterar nya PROPERTY_FACTS_MENTION-fynd över HELA
 * det redan importerade årsredovisningsbeståndet, via den redan befintliga,
 * OFÖRÄNDRADE canonical vägen `AnnualReportExtractionService.analyzeAndPersist()`.
 * Ingen egen skrivlogik - append-only/dedup-semantiken är exakt densamma
 * som VARJE annan anrop av denna metod (t.ex. BRF-127:s extraction-gap-CLI).
 * Idempotent: dokument som redan körts med aktuell extraktor ger enbart
 * `skippedDuplicates`, 0 nya rader.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094,
 * endast Postgres igång):
 *
 *   node dist/src/annual-report-extraction/pilot/brf128-property-reextraction-persist.pilot.cli.js --output=report.json
 */
async function main(): Promise<void> {
  console.log(
    '=== BRF-128 STEG 16: persist av ny PROPERTY_FACTS-extraktion över hela beståndet ===',
  );
  const prisma = new PrismaService();
  await prisma.$connect();
  const service = new AnnualReportExtractionService(prisma);

  try {
    const documents = await prisma.document.findMany({
      where: { documentType: 'ANNUAL_REPORT', status: 'TEXT_EXTRACTED' },
      select: { id: true, brfId: true },
    });
    console.log(`${documents.length} dokument att köra (idempotent).`);

    const results: Array<{
      documentId: string;
      brfId: string;
      created: number;
      skippedDuplicates: number;
      newPropertyFactsCreated: number;
      error?: string;
    }> = [];

    for (const doc of documents) {
      try {
        const before = await prisma.extractedFinding.count({
          where: { brfId: doc.brfId, findingType: 'PROPERTY_FACTS_MENTION' },
        });
        const summary = await service.analyzeAndPersist(doc.id);
        const after = await prisma.extractedFinding.count({
          where: { brfId: doc.brfId, findingType: 'PROPERTY_FACTS_MENTION' },
        });
        if (summary.created > 0 || after - before > 0) {
          results.push({
            documentId: doc.id,
            brfId: doc.brfId,
            created: summary.created,
            skippedDuplicates: summary.skippedDuplicates,
            newPropertyFactsCreated: after - before,
          });
        }
      } catch (err) {
        results.push({
          documentId: doc.id,
          brfId: doc.brfId,
          created: 0,
          skippedDuplicates: 0,
          newPropertyFactsCreated: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const totalNew = results.reduce(
      (sum, r) => sum + r.newPropertyFactsCreated,
      0,
    );
    const brfWithNew = new Set(
      results.filter((r) => r.newPropertyFactsCreated > 0).map((r) => r.brfId),
    );
    const errors = results.filter((r) => r.error);

    console.log(`\n=== RESULTAT ===`);
    console.log(`Dokument med minst en förändring: ${results.length}`);
    console.log(`NYA PROPERTY_FACTS_MENTION-fynd totalt: ${totalNew}`);
    console.log(`BRF:er med minst ett nytt fynd: ${brfWithNew.size}`);
    console.log(`Fel: ${errors.length}`);
    for (const e of errors)
      console.log(`  ${e.brfId} / ${e.documentId}: ${e.error}`);

    const outputArg = process.argv.find((a) => a.startsWith('--output='));
    if (outputArg) {
      writeFileSync(
        outputArg.slice('--output='.length),
        JSON.stringify(
          { totalNew, brfWithNewCount: brfWithNew.size, results },
          null,
          2,
        ),
      );
    }
    console.log('\nRESULTAT: KLART');
  } finally {
    await prisma.$disconnect();
  }
}

void main();
