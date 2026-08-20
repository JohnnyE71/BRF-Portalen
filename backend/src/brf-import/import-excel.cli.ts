import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client';
import { runBrfImport } from './import-excel.service';

const DEFAULT_FILE = path.resolve(
  __dirname,
  '../../../../Lista 200 BRFer Göteborg.xlsx',
);

function parseArgs() {
  const args = process.argv.slice(2);
  const dryRun = !args.includes('--apply');
  const fileArg = args.find((a) => a.startsWith('--file='));
  const filePath = fileArg
    ? fileArg.split('=').slice(1).join('=')
    : DEFAULT_FILE;
  return { dryRun, filePath };
}

async function main() {
  const { dryRun, filePath } = parseArgs();

  if (!fs.existsSync(filePath)) {
    console.error(`Hittar inte Excel-filen: ${filePath}`);
    process.exit(1);
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  console.log(
    `\n=== BRF-import (${dryRun ? 'DRY RUN - inga databasändringar' : 'APPLY'}) ===`,
  );
  console.log(`Källfil: ${filePath}\n`);

  try {
    const report = await runBrfImport(prisma, { filePath, dryRun });

    console.log('--- Sammanfattning ---');
    console.log(JSON.stringify(report.totals, null, 2));

    const reviewRows = report.rows.filter(
      (r) => r.flags.length > 0 || r.status === 'ERROR',
    );
    if (reviewRows.length > 0) {
      console.log(`\n--- Rader med flaggor/fel (${reviewRows.length}) ---`);
      for (const r of reviewRows) {
        console.log(
          `Rad ${r.rowNumber} | ${r.organisationNumber ?? '(inget org.nr)'} | ${r.name ?? '(inget namn)'} | ${r.status}`,
        );
        for (const f of r.flags) {
          console.log(
            `    [${f.code}] ${f.message}${f.rawValue ? ` (råvärde: "${f.rawValue}")` : ''}`,
          );
        }
        if (r.error) console.log(`    FEL: ${r.error}`);
      }
    }

    const logDir = path.resolve(__dirname, '../../../import-logs');
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const timestamp = report.startedAt.replace(/[:.]/g, '-');
    const logPath = path.join(
      logDir,
      `brf-import-${report.mode.toLowerCase()}-${timestamp}.json`,
    );
    fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`\nFullständig rapport skriven till: ${logPath}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Importen misslyckades:', err);
  process.exit(1);
});
