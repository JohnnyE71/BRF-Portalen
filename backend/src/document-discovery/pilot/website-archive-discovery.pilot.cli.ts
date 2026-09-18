import 'dotenv/config';
import * as fs from 'node:fs';
import { SafeHttpClient } from '../safe-fetch/safe-http-client';
import { BrfWebsiteProvider } from '../providers/brf-website.provider';
import { PdfIdentityInspector } from '../providers/pdf-identity-inspector';
import {
  aggregateMeasurements,
  measureWebsiteDiscovery,
  type BrfMeasurement,
} from '../website-discovery-measurement';
import { getActiveReportYears } from '../../documents/active-report-years';

/**
 * BRF-112 - DRY-RUN-pilot för WEBSITE-discovery mot en FRYST population.
 *
 * Kör exakt produktionens komponenter (SafeHttpClient -> BrfWebsiteProvider
 * -> PdfIdentityInspector -> identitetskonfidens) per förening och mäter:
 * faktiskt sända requests (AsyncLocalStorage-räkning), kandidater,
 * arkivsidor, verifierade årsredovisningar per aktivt år.
 *
 * Skriver ALDRIG till databasen - ingen Prisma-import. Ingen Deep Check.
 * Populationen läses från en JSON-fil (fryst före baslinjen) och får inte
 * ändras mellan före- och eftermätning.
 *
 * BRF-084A: ingen export, bara main(). All logik importeras.
 *
 * Kör (efter `npm run build`, watch stoppad):
 *   node dist/src/document-discovery/pilot/website-archive-discovery.pilot.cli.js \
 *     --population=<fil.json> --out=<resultat.json> --report-year=2025 [--max-inspections=6] [--label=baseline]
 */

interface PopulationRow {
  id: string;
  orgnr: string;
  name: string;
  website: string;
  municipality?: string;
  stratum?: string;
}

function arg(k: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
}

function line(s = ''): void {
  process.stdout.write(`${s}\n`);
}

async function main(): Promise<void> {
  const populationPath = arg('population');
  const outPath = arg('out');
  if (!populationPath || !outPath) {
    throw new Error('--population=<json> och --out=<json> krävs.');
  }
  const reportYear = Number.parseInt(arg('report-year') ?? '2025', 10);
  const maxInspections = Number.parseInt(arg('max-inspections') ?? '6', 10);
  const label = arg('label') ?? 'run';
  const activeYears = getActiveReportYears(reportYear);

  const population = JSON.parse(
    fs.readFileSync(populationPath, 'utf8'),
  ) as PopulationRow[];

  const http = new SafeHttpClient();
  const provider = new BrfWebsiteProvider(http);
  const inspector = new PdfIdentityInspector(http);

  line(`=== BRF-112 WEBSITE dry-run pilot [${label}] ===`);
  line(
    `population=${population.length} aktiva år=${activeYears.join(',')} maxInspections/BRF=${maxInspections}`,
  );

  const results: BrfMeasurement[] = [];
  for (let i = 0; i < population.length; i += 1) {
    const row = population[i];
    const m = await measureWebsiteDiscovery(
      {
        id: row.id,
        name: row.name,
        organisationNumber: row.orgnr,
        website: row.website,
        municipality: row.municipality ?? null,
      },
      { provider, inspector },
      { activeYears, maxInspections },
    );
    results.push(m);
    const yrs = m.years.map((y) => `${y.fiscalYear}:${y.status[0]}`).join(' ');
    line(
      `[${String(i + 1).padStart(2)}/${population.length}] ${row.name.slice(0, 34).padEnd(34)} req=${String(m.totalRequests.attempted).padStart(3)} (crawl ${m.crawlRequests.attempted}, insp ${m.inspectionRequests.attempted}) cand=${m.candidatesTotal} ar=${m.annualReportCandidates} arkiv=${m.archivePages.length} multi=${m.multiYearArchivePages.length} verif=${m.verifiedReports} ${yrs}${m.crawlError ? ' FEL:' + m.crawlError.slice(0, 40) : ''}${m.robotsBlocked ? ' robots=' + m.robotsBlocked : ''}`,
    );
  }

  const aggregate = aggregateMeasurements(results);
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        label,
        generatedAt: new Date().toISOString(),
        activeYears,
        aggregate,
        results,
      },
      null,
      1,
    ),
  );
  line();
  line('AGGREGATE ' + JSON.stringify(aggregate));
  line(`skrivet: ${outPath}`);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
