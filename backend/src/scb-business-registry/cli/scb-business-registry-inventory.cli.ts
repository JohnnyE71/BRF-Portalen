import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../generated/prisma/client';
import {
  describeScbBusinessRegistryConfigStatus,
  loadScbBusinessRegistryConfig,
} from '../config/scb-business-registry-config';
import { ScbBusinessRegistryClient } from '../scb-business-registry-client';
import { ScbBusinessRegistryError } from '../scb-business-registry.errors';

/**
 * BRF-023A: manuell, READ-ONLY inventeringskörning mot SCB Företagsregister.
 * Skriver ALDRIG till Brf/BrfCandidate/discovery-run/work item/
 * ExternalSourceCandidate - se DEL 9/10. Vägrar köra (utan ett enda
 * nätverksanrop) om certifikat/lösenord saknas i miljön.
 *
 * Körs via: npm run pilot:scb-business-registry -- <steg>
 * Steg (körs ETT i taget, kan upprepas/kombineras via kommaseparerad lista):
 *   categories   GET koptakategorier + kategoriermedkodtabeller
 *   variables    GET koptavariabler + variabler
 *   examples     GET de HTML-baserade hjälp-/exempelsidorna (för att läsa av verklig POST-body-form)
 *   juridiskform POST kodtabell för Juridisk form (kräver att "examples" redan visat rätt body-form)
 *   count        POST raknaforetag för Askersund + juridisk form 53 (kräver samma)
 *
 * INGEN av dessa skriver till databasen. "count" läser ENDAST Askersunds
 * kommunkod (read-only) ur det befintliga Municipality-registret.
 */

function parseArgs() {
  const args = process.argv.slice(2);
  const stepsArg = args.find((a) => !a.startsWith('--'));
  const steps = (stepsArg ?? 'categories,variables').split(',');
  return { steps };
}

function logResult(label: string, value: unknown) {
  console.log(`\n=== ${label} ===`);
  console.log(JSON.stringify(value, null, 2));
}

async function main() {
  const { steps } = parseArgs();
  const config = loadScbBusinessRegistryConfig();

  console.log(
    '\n=== SCB Företagsregister - inventering (BRF-023A, READ-ONLY) ===',
  );
  console.log(describeScbBusinessRegistryConfigStatus(config));

  if (!config) {
    console.log(
      '\nAvbryter - inga nätverksanrop görs. Sätt SCB_FORETAGSREGISTER_CERT_PATH ' +
        'och SCB_FORETAGSREGISTER_CERT_PASSWORD i backend/.env och kör igen.\n',
    );
    process.exit(1);
  }

  const client = new ScbBusinessRegistryClient(config);
  const results: Record<string, unknown> = {};

  try {
    if (steps.includes('categories')) {
      const purchased = await client.getPurchasedCategories();
      logResult('GET /api/je/koptakategorier (köpta kategorier)', purchased);
      results.purchasedCategories = purchased;

      const withCodeTables = await client.getCategoriesWithCodeTables();
      logResult(
        'GET /api/je/kategoriermedkodtabeller (samtliga kategorier + kodtabeller)',
        withCodeTables,
      );
      results.categoriesWithCodeTables = withCodeTables;
    }

    if (steps.includes('variables')) {
      const purchasedVars = await client.getPurchasedVariables();
      logResult('GET /api/je/koptavariabler (köpta variabler)', purchasedVars);
      results.purchasedVariables = purchasedVars;

      const allVars = await client.getVariables();
      logResult('GET /api/je/variabler (samtliga variabler)', allVars);
      results.variables = allVars;
    }

    if (steps.includes('examples')) {
      const examplePage = await client.rawGet('/help/exampleJe');
      console.log(
        `\n=== GET /help/exampleJe (HTML, status ${examplePage.statusCode}) ===`,
      );
      console.log(examplePage.body);
      results.exampleJePage = examplePage.body;

      const kodtabellHelp = await client.rawGet(
        '/Help/Api/POST-api-Je-Kodtabell',
      );
      console.log(
        `\n=== GET /Help/Api/POST-api-Je-Kodtabell (HTML, status ${kodtabellHelp.statusCode}) ===`,
      );
      console.log(kodtabellHelp.body);
      results.kodtabellHelpPage = kodtabellHelp.body;

      const raknaHelp = await client.rawGet(
        '/Help/Api/POST-api-JeRaknaForetag',
      );
      console.log(
        `\n=== GET /Help/Api/POST-api-JeRaknaForetag (HTML, status ${raknaHelp.statusCode}) ===`,
      );
      console.log(raknaHelp.body);
      results.raknaForetagHelpPage = raknaHelp.body;
    }

    if (steps.includes('juridiskform')) {
      // BRF-023A DEL 7: body-formen nedan bygger på vad "examples"-steget
      // visade - körs separat/senare i denna sprint efter att den formen
      // bekräftats, inte gissad i förväg.
      const bodyRaw = process.argv.find((a) => a.startsWith('--body='));
      const body = bodyRaw
        ? (JSON.parse(bodyRaw.slice('--body='.length)) as Record<
            string,
            unknown
          >)
        : {};
      const codeTable = await client.getCodeTable(body);
      logResult('POST /api/je/kodtabell (Juridisk form)', codeTable);
      results.juridiskFormCodeTable = codeTable;
    }

    if (steps.includes('count')) {
      const prisma = new PrismaClient({
        adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
      });
      let askersundCode: string | null = null;
      try {
        const municipality = await prisma.municipality.findFirst({
          where: { name: 'Askersund' },
          select: { code: true, name: true },
        });
        askersundCode = municipality?.code ?? null;
        console.log(
          `\nAskersunds kommunkod (från Municipality-registret, read-only): ${askersundCode ?? 'HITTADES INTE'}`,
        );
      } finally {
        await prisma.$disconnect();
      }

      if (!askersundCode) {
        console.log(
          '\nAvbryter count-steget - Askersunds kommunkod hittades inte i Municipality-registret.\n',
        );
      } else {
        const bodyRaw = process.argv.find((a) => a.startsWith('--body='));
        const body = bodyRaw
          ? (JSON.parse(bodyRaw.slice('--body='.length)) as Record<
              string,
              unknown
            >)
          : {};
        const count = await client.countCompanies(body);
        logResult(
          `POST /api/je/raknaforetag (Juridisk form=53, kommun=${askersundCode})`,
          count,
        );
        results.askersundCount = count;
        results.askersundMunicipalityCode = askersundCode;
      }
    }

    console.log('\nCERTIFIKATANSLUTNING: OK\n');
  } catch (err) {
    console.log('\nCERTIFIKATANSLUTNING: FAIL\n');
    if (err instanceof ScbBusinessRegistryError) {
      console.error(`Orsak: ${err.reason}`);
      console.error(`Meddelande: ${err.message}`);
      if (err.httpStatus) console.error(`HTTP-status: ${err.httpStatus}`);
    } else {
      console.error('Oväntat fel:', err);
    }
    results.error =
      err instanceof Error
        ? { name: err.name, message: err.message }
        : String(err);
  }

  const logDir = path.resolve(
    __dirname,
    '../../../../scb-business-registry-inventory-logs',
  );
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(
    logDir,
    `scb-business-registry-inventory-${timestamp}.json`,
  );
  fs.writeFileSync(logPath, JSON.stringify(results, null, 2), 'utf-8');
  console.log(`\nFullständig rapport (JSON) skriven till: ${logPath}`);
  console.log(
    '\nOBS: read-only. Ingen Brf/BrfCandidate/discovery-run/work item/ExternalSourceCandidate skapades.\n',
  );
}

main().catch((err) => {
  console.error('SCB Företagsregister-inventeringen misslyckades:', err);
  process.exit(1);
});
