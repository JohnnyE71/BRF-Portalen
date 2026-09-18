import 'dotenv/config';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadBolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketClientService } from '../bolagsverket-client.service';
import { BolagsverketDocumentSourceService } from '../documents/bolagsverket-document-source.service';
import { partitionByActiveYears } from '../documents/bolagsverket-document-list.contract';
import { getActiveReportYears } from '../../documents/active-report-years';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';

/**
 * BRF-110 - kontrollerad capability-probe mot Bolagsverkets dokumentoperationer.
 *
 * Regler (sprintuppdraget):
 *   - Hårt anropstak (default 3): list positiv + EN hämtning + list negativ.
 *   - Fas A (dokumentlista) måste ge FOUND innan fas B (hämtning) körs.
 *   - Fas B hämtar EXAKT ett dokument och verifierar signatur, storlek,
 *     BRF-identitet och räkenskapsår ur PDF-texten - ingen OCR.
 *   - Fas C (negativ kontroll) körs bara efter A/B och gör ingen hämtning.
 *   - Skriver ALDRIG till databasen (ingen Prisma-import alls). En temporär
 *     kopia av PDF:en skrivs till scratchpad för inspektion och raderas
 *     exakt (ingen bred cleanup).
 *   - Skriver aldrig token/secret. Feature flaggan ändras inte - proben
 *     aktiverar källan LOKALT via override (sprintkrav 51).
 *
 * BRF-084A: ingen export, bara main(). All logik importeras.
 *
 * Kör (efter `npm run build`, med watch-instansen stoppad, se CLAUDE.md):
 *   node dist/src/bolagsverket/pilot/bolagsverket-document-capability.probe.pilot.cli.js \
 *     --positive=7164085370 --positive-name="Masthugget" --negative=7696211437 \
 *     --report-year=2025 --max-requests=3 --temp-dir=<scratchpad>
 */

interface Args {
  positive: string;
  positiveName: string;
  negative: string | null;
  reportYear: number;
  maxRequests: number;
  tempDir: string;
  skipFetch: boolean;
}

function parseArgs(): Args {
  const get = (k: string): string | undefined =>
    process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const positive = get('positive');
  if (!positive) throw new Error('--positive=<orgnr> krävs.');
  return {
    positive,
    positiveName: get('positive-name') ?? '',
    negative: get('negative') ?? null,
    reportYear: Number.parseInt(get('report-year') ?? '2025', 10),
    maxRequests: Number.parseInt(get('max-requests') ?? '3', 10),
    tempDir: get('temp-dir') ?? process.cwd(),
    skipFetch: process.argv.includes('--skip-fetch'),
  };
}

class RequestCap {
  used = 0;
  constructor(private readonly max: number) {}
  take(label: string): void {
    if (this.used >= this.max) {
      throw new Error(
        `STOPP: anropstaket (${this.max}) skulle överskridas av "${label}". Inget anrop gjort.`,
      );
    }
    this.used += 1;
  }
}

interface PdfJsLib {
  getDocument(params: Record<string, unknown>): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{
        getTextContent(): Promise<{ items: { str?: string }[] }>;
      }>;
      destroy(): Promise<void>;
    }>;
  };
}

/** Läser text ur de första sidorna - read-only, i minnet, ingen OCR. */
async function readPdfText(bytes: Buffer, maxPages: number): Promise<string> {
  const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const toUrl = (p: string) => p.split(path.sep).join('/') + '/';
  const mod =
    (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJsLib;
  const doc = await mod.getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: toUrl(path.join(pdfjsRoot, 'standard_fonts')),
    wasmUrl: toUrl(path.join(pdfjsRoot, 'wasm')),
    useWorkerFetch: false,
    isEvalSupported: false,
  }).promise;
  const parts: string[] = [];
  const pages = Math.min(doc.numPages, maxPages);
  for (let i = 1; i <= pages; i += 1) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    parts.push(tc.items.map((it) => it.str ?? '').join(' '));
  }
  await doc.destroy();
  return `${parts.join('\n')}\n[pages=${doc.numPages}]`;
}

function line(s = ''): void {
  process.stdout.write(`${s}\n`);
}

async function main(): Promise<void> {
  const args = parseArgs();
  const cap = new RequestCap(args.maxRequests);
  const activeYears = getActiveReportYears(args.reportYear);

  line('=== BRF-110 Bolagsverket document capability probe ===');
  line(`aktiva år: ${activeYears.join(', ')} | anropstak: ${args.maxRequests}`);

  const config = loadBolagsverketConfig();
  if (!config) {
    line(
      'STOP: Bolagsverket-konfiguration saknas (loadBolagsverketConfig() gav null).',
    );
    process.exit(1);
  }
  line(
    `miljö: ${config.environment} | bas: ${new URL(config.apiBaseUrl).host} | flagga BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED=${config.documentDiscoveryEnabled} (ändras INTE; proben använder lokal override)`,
  );

  const client = BolagsverketClientService.create(config);
  const source = new BolagsverketDocumentSourceService(client, config);
  const override = { enabled: true };
  const summary: Record<string, unknown> = { activeYears, requests: {} };

  // ------------------------------------------------------------------ FAS A
  line();
  line(`--- FAS A: POST /dokumentlista för positivt fall ${args.positive} ---`);
  cap.take('dokumentlista (positiv)');
  const list = await source.listAnnualReports(args.positive, override);
  line(
    `status=${list.status} http=${list.httpStatus ?? '-'} ms=${list.durationMs} anrop=${list.actualRequests}`,
  );
  line(`not: ${list.note}`);
  if (list.skippedEntries)
    line(`poster som inte kunde tolkas: ${list.skippedEntries}`);
  for (const d of list.documents) {
    line(
      `  dokumentId=${d.dokumentId} filformat=${d.fileFormat} periodTom=${d.fiscalPeriodEnd} registrerad=${d.registeredAt || '-'} -> räkenskapsår ${d.fiscalYear} (basis=${d.fiscalYearBasis})`,
    );
  }
  const parts = partitionByActiveYears(list.documents, activeYears);
  line(
    `aktiva år i listan: [${parts.active.map((d) => d.fiscalYear).join(', ')}] | historiska: [${parts.historical.map((d) => d.fiscalYear).join(', ')}]`,
  );
  (summary.requests as Record<string, number>).listPositive =
    list.actualRequests;
  summary.phaseA = {
    status: list.status,
    http: list.httpStatus,
    count: list.documents.length,
    years: list.documents.map((d) => d.fiscalYear),
  };

  if (list.status !== 'FOUND') {
    line();
    line(`STOP efter fas A: status ${list.status}.`);
    if (list.status === 'NOT_FOUND') {
      line(
        'Semantik: NOT_FOUND_AT_SOURCE - Bolagsverkets lista saknar en digital årsredovisning för denna organisation.',
      );
      line(
        'Detta säger INGET om huruvida årsredovisningen existerar. Inget annat testobjekt väljs automatiskt.',
      );
    }
    line(`Totala externa anrop: ${cap.used}`);
    return;
  }

  // ------------------------------------------------------------------ FAS B
  let fetchOutcome: Record<string, unknown> = { skipped: true };
  if (!args.skipFetch) {
    line();
    const pick =
      parts.active.find((d) => d.fiscalYear === args.reportYear) ??
      parts.active[0] ??
      list.documents[0];
    line(
      `--- FAS B: GET /dokument/{id} för EXAKT ett dokument: ${pick.dokumentId} (räkenskapsår ${pick.fiscalYear}) ---`,
    );
    cap.take('dokument (hämtning)');
    const f = await source.fetchAnnualReport(pick.dokumentId, override);
    line(
      `status=${f.status} http=${f.httpStatus ?? '-'} content-type=${f.contentType ?? '-'} ms=${f.durationMs} anrop=${f.actualRequests}`,
    );
    line(
      `arkiv: ${f.archiveSize} byte, zip-signatur=${f.zipMagicOk ? 'OK' : 'SAKNAS'}, poster=${f.entries.map((e) => `${e.name}(${e.uncompressedSize}B)`).join(', ') || '-'}`,
    );
    line(`not: ${f.note}`);
    (summary.requests as Record<string, number>).fetch = f.actualRequests;

    fetchOutcome = {
      status: f.status,
      http: f.httpStatus,
      contentType: f.contentType,
      archiveSize: f.archiveSize,
      zipMagicOk: f.zipMagicOk,
      entries: f.entries,
    };

    if (f.status === 'FOUND' && f.pdf) {
      const sha = crypto.createHash('sha256').update(f.pdf.bytes).digest('hex');
      line(
        `PDF: ${f.pdf.name} ${f.pdf.bytes.length} byte, signatur=${f.pdf.pdfMagicOk ? 'OK' : 'SAKNAS'}, sha256=${sha}`,
      );

      const tmp = path.join(
        args.tempDir,
        `brf110-probe-${pick.dokumentId.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`,
      );
      fs.writeFileSync(tmp, f.pdf.bytes);
      line(`temporär kopia: ${tmp}`);

      let text = '';
      try {
        text = await readPdfText(f.pdf.bytes, 4);
      } catch (err) {
        line(
          `textläsning misslyckades (ingen OCR görs): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const digits = normalizeOrgNumberDigits(args.positive);
      const dashed = `${digits.slice(0, 6)}-${digits.slice(6)}`;
      const compact = text.replace(/\s+/g, '');
      const orgnrHit = compact.includes(digits) || text.includes(dashed);
      const nameHit = args.positiveName
        ? text.toLowerCase().includes(args.positiveName.toLowerCase())
        : null;
      const yearHit = text.includes(String(pick.fiscalYear));
      const periodHit =
        text.includes(pick.fiscalPeriodEnd) ||
        text.includes(`${pick.fiscalYear}-12-31`);
      const brfHit = /bostadsr[äa]ttsf[öo]rening|brf\b/i.test(text);
      line(
        `identitet i PDF-text (första 4 sidor): orgnr=${orgnrHit} namn(${args.positiveName || '-'})=${nameHit ?? 'ej kontrollerat'} "bostadsrättsförening"=${brfHit}`,
      );
      line(
        `räkenskapsår i PDF-text: år ${pick.fiscalYear}=${yearHit} periodslut=${periodHit}`,
      );
      line(
        `textlängd: ${text.length} tecken${text.length < 200 ? ' (kort - kan vara skannad/bildbaserad; ingen OCR körs)' : ''}`,
      );

      fetchOutcome = {
        ...fetchOutcome,
        pdfName: f.pdf.name,
        pdfSize: f.pdf.bytes.length,
        pdfMagicOk: f.pdf.pdfMagicOk,
        sha256: sha,
        identity: { orgnr: orgnrHit, name: nameHit, brfWord: brfHit },
        fiscalYear: { year: yearHit, periodEnd: periodHit },
        textLength: text.length,
      };

      fs.unlinkSync(tmp);
      line(`temporär kopia raderad: ${tmp}`);
    }
  }
  summary.phaseB = fetchOutcome;

  // ------------------------------------------------------------------ FAS C
  if (args.negative) {
    line();
    line(
      `--- FAS C: negativ kontroll, POST /dokumentlista för ${args.negative} (ingen hämtning) ---`,
    );
    cap.take('dokumentlista (negativ)');
    const neg = await source.listAnnualReports(args.negative, override);
    line(
      `status=${neg.status} http=${neg.httpStatus ?? '-'} ms=${neg.durationMs} anrop=${neg.actualRequests}`,
    );
    for (const d of neg.documents) {
      line(
        `  dokumentId=${d.dokumentId} periodTom=${d.fiscalPeriodEnd} -> räkenskapsår ${d.fiscalYear}`,
      );
    }
    const negParts = partitionByActiveYears(neg.documents, activeYears);
    const hasReportYear = neg.documents.some(
      (d) => d.fiscalYear === args.reportYear,
    );
    line(
      `årsredovisning ${args.reportYear} i listan: ${hasReportYear ? 'JA' : 'NEJ -> NOT_FOUND_AT_SOURCE (inte MISSING_ANNUAL_REPORT)'}`,
    );
    line(
      `aktiva år i listan: [${negParts.active.map((d) => d.fiscalYear).join(', ')}]`,
    );
    (summary.requests as Record<string, number>).listNegative =
      neg.actualRequests;
    summary.phaseC = {
      status: neg.status,
      count: neg.documents.length,
      years: neg.documents.map((d) => d.fiscalYear),
      reportYearPresent: hasReportYear,
    };
  }

  line();
  line(`Totala externa anrop: ${cap.used} (tak ${args.maxRequests})`);
  line('SUMMARY_JSON ' + JSON.stringify(summary));
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
