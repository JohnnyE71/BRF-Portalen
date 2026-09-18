import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import {
  getMinimumAnnualReportImportFiscalYear,
  evaluateAnnualReportImportAge,
} from '../../documents/annual-report-import-policy';
import {
  summarizeCandidateAgeAudit,
  summarizeExistingAnnualReportAges,
} from '../annual-report-import-audit-logic';

/**
 * BRF-097 DEL 16/32/33: READ-ONLY audit av hur den redan importerade
 * Document-populationen (och, som en valfri DEL 33-utökning, den redan
 * kända, lokala DocumentCandidate-populationen) skulle klassificeras av
 * BRF-097s nya sexårs-importpolicy. 0 DB-writes, 0 externa anrop, 0 OCR,
 * 0 migrationer - ren rapportering. All klassificerings-/aggregeringslogik
 * ligger i den separata, rena `../annual-report-import-audit-logic.ts`
 * (BRF-084A-regeln: en `.pilot.cli.ts`-fil exporterar aldrig testbar logik
 * för import). Denna fil gör ENDAST: hämta data via Prisma, mappa den till
 * indataformerna de rena funktionerna förväntar, skriv ut rapporten.
 *
 * Körs mot en kompilerad build (se CLAUDE.md/BRF-094 för varför ts-node inte
 * fungerar mot denna kodbas Prisma 7-klient): stoppa nest start --watch
 * (scripts\stop.ps1), `npm run build`, `node dist/src/document-discovery/
 * pilot/annual-report-import-age-audit.pilot.cli.js`, återstarta
 * (scripts\restart.ps1).
 */

function printHeader(title: string) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    '=== SPRINT BRF-097: ANNUAL REPORT IMPORT AGE AUDIT (READ-ONLY) ===',
  );
  console.log('Körningstidpunkt:', new Date().toISOString());

  const currentYear = new Date().getFullYear();
  const minimumFiscalYear = getMinimumAnnualReportImportFiscalYear(currentYear);

  printHeader('POLICY');
  console.log('CURRENT_YEAR:', currentYear);
  console.log('MIN_IMPORT_FISCAL_YEAR (currentYear - 6):', minimumFiscalYear);

  // ---------------------------------------------------------------------
  // DEL 16: existing document audit (redan importerade ANNUAL_REPORT).
  // ---------------------------------------------------------------------
  printHeader('DEL 16: BEFINTLIGA ANNUAL_REPORT-DOKUMENT (endast läsning)');
  const existingDocs = await prisma.document.findMany({
    where: { documentType: 'ANNUAL_REPORT' },
    select: { fiscalYear: true },
  });
  const existingSummary = summarizeExistingAnnualReportAges(
    existingDocs,
    currentYear,
  );
  console.log('TOTAL_ANNUAL_REPORTS:', existingSummary.totalAnnualReports);
  console.log('ELIGIBLE_EXISTING:', existingSummary.eligibleExisting);
  console.log('TOO_OLD_EXISTING:', existingSummary.tooOldExisting);
  console.log('UNKNOWN_YEAR_EXISTING:', existingSummary.unknownYearExisting);
  console.log('\nÅrsfördelning (samtliga faktiskt förekommande år):');
  const sortedYears = Object.keys(existingSummary.yearDistribution).sort();
  for (const year of sortedYears) {
    console.log(`  ${year}: ${existingSummary.yearDistribution[year]}`);
  }

  // Explicit sanity-check: `evaluateAnnualReportImportAge` återanvänds
  // direkt (inte omimplementerad) - bekräftar boundary-semantiken live mot
  // detta kalenderår, utan att förlita sig enbart på enhetstesterna.
  printHeader('POLICY-SANITY (gränsårets faktiska klassificering just nu)');
  console.log(
    `${minimumFiscalYear} (gränsåret) ->`,
    evaluateAnnualReportImportAge({
      fiscalYear: minimumFiscalYear,
      currentYear,
    }),
  );
  console.log(
    `${minimumFiscalYear - 1} (ett år för gammalt) ->`,
    evaluateAnnualReportImportAge({
      fiscalYear: minimumFiscalYear - 1,
      currentYear,
    }),
  );

  // ---------------------------------------------------------------------
  // DEL 33: valfri dry-run över den redan kända, LOKALA DocumentCandidate-
  // populationen - 0 externa anrop, ingen ny discovery.
  // ---------------------------------------------------------------------
  printHeader('DEL 33: DOKUMENTKANDIDATER (dry-run, endast lokal data)');
  const candidates = await prisma.documentCandidate.findMany({
    select: {
      status: true,
      suggestedDocumentType: true,
      suggestedFiscalYear: true,
    },
  });
  const candidateSummary = summarizeCandidateAgeAudit(candidates, currentYear);
  console.log('TOTAL_CANDIDATES:', candidateSummary.totalCandidates);
  console.log('ELIGIBLE (PENDING+ANNUAL_REPORT):', candidateSummary.eligible);
  console.log('TOO_OLD (PENDING+ANNUAL_REPORT):', candidateSummary.tooOld);
  console.log(
    'UNKNOWN_YEAR (PENDING+ANNUAL_REPORT):',
    candidateSummary.unknownYear,
  );
  console.log(
    'OTHER (annan status/dokumenttyp, ej klassificerad mot policyn):',
    candidateSummary.other,
  );

  console.log('\n=== BRF-097 AUDIT KLAR (0 writes, 0 externa anrop) ===');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-097 audit misslyckades:', err);
  process.exit(1);
});
