import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../generated/prisma/client';
import {
  describeBolagsverketConfigStatus,
  loadBolagsverketConfig,
} from '../config/bolagsverket-config';
import { BolagsverketClientService } from '../bolagsverket-client.service';
import {
  formatPilotReportAsMarkdown,
  runBolagsverketPilot,
} from './bolagsverket-pilot.service';
import { DEFAULT_PILOT_ORGANISATION_NUMBERS } from './pilot-brf-list';

/**
 * BRF-004D-B: kör 10-BRF-piloten mot Bolagsverket. READ-ONLY - skriver
 * ALDRIG till Brf-tabellen (krav #14, #8). Vägrar köra helt (utan att göra
 * ett enda nätverksanrop) om riktiga credentials saknas i miljön, istället
 * för att krascha mitt i eller anropa en okonfigurerad URL.
 *
 * Körs via: npm run pilot:bolagsverket  (se package.json)
 * Valfritt: --orgNumbers=xxxxxx-xxxx,yyyyyy-yyyy för att köra mot andra BRF:er
 * än standardpiloten.
 */
function parseArgs() {
  const args = process.argv.slice(2);
  const orgArg = args.find((a) => a.startsWith('--orgNumbers='));
  const organisationNumbers = orgArg
    ? orgArg
        .slice('--orgNumbers='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_PILOT_ORGANISATION_NUMBERS;
  return { organisationNumbers };
}

async function main() {
  const { organisationNumbers } = parseArgs();
  const config = loadBolagsverketConfig();

  console.log('\n=== Bolagsverket-pilot (BRF-004D-B, READ-ONLY) ===');
  console.log(describeBolagsverketConfigStatus(config));

  if (!config) {
    // De exakta variabelnamnen (TEST_/PROD_, beroende på BOLAGSVERKET_ENVIRONMENT)
    // står redan i raden ovan (describeBolagsverketConfigStatus) - upprepas
    // inte här för att undvika att de två meddelandena kan hamna i otakt.
    console.log(
      '\nAvbryter - inga nätverksanrop görs. Sätt de saknade variablerna i ' +
        'backend/.env (se .env.example) och kör igen.\n',
    );
    process.exit(1);
  }

  console.log(`Antal BRF:er i denna körning: ${organisationNumbers.length}\n`);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const client = BolagsverketClientService.create(config);

  try {
    const report = await runBolagsverketPilot(
      prisma,
      client,
      organisationNumbers,
      config.environment,
    );

    console.log(formatPilotReportAsMarkdown(report));

    const logDir = path.resolve(
      __dirname,
      '../../../../bolagsverket-pilot-logs',
    );
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const timestamp = report.runAt.replace(/[:.]/g, '-');
    const logPath = path.join(logDir, `bolagsverket-pilot-${timestamp}.json`);
    fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`\nFullständig rapport (JSON) skriven till: ${logPath}`);
    console.log(
      '\nOBS: inga BRF-rader har uppdaterats. Detta var en jämförelse, ingen import.\n',
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Bolagsverket-piloten misslyckades:', err);
  process.exit(1);
});
