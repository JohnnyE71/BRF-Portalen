import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as cheerio from 'cheerio';
import { PrismaService } from '../../prisma/prisma.service';
import {
  SafeFetchError,
  SafeHttpClient,
} from '../../document-discovery/safe-fetch/safe-http-client';
import { fetchRobotsRules } from '../../document-discovery/providers/robots-txt';
import { parsePageContent } from '../page-content-parser';
import {
  buildExternalSourcePageEvidence,
  computeExternalSourceIdentityConfidence,
} from '../external-source-identity';
import { shouldProceedToDocumentCrawl } from '../website-discovery-gate';
import {
  classifyWebsite,
  detectJsRendering,
  ProbeOutcome,
  WebsiteClassification,
} from '../website-discovery-classification';
import { runWithConcurrency } from '../../bulk-discovery/concurrency-pool';
import { IdentityEvidenceType } from '../../../generated/prisma/client';

/**
 * BRF-020A2: READ-ONLY mätpilot. Svarar på "hur stor del av de redan kända
 * BRF-webbplatserna kan nuvarande HTTP-baserade lösning faktiskt läsa" -
 * ingen ny persistent datamodell, ingen ExternalSourceCandidate/
 * DocumentCandidate/Document skapas. Återanvänder BEFINTLIG produktionskod
 * (SafeHttpClient, robots.txt-hantering, page-content-parser.ts,
 * external-source-identity.ts, website-discovery-gate.ts) - bygger INGEN
 * parallell identitetsalgoritm och INGEN headless browser.
 */

// Samma gränser som redan etablerade i BrfWebsiteProvider/ExternalSourcesService
// (dokumentupptäckt/identitetskontroll) - ingen ny, egen policy uppfinns här.
const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;
// §DEL 10: låg concurrency + en liten paus per arbetare - artighet mot
// externa servrar, särskilt eftersom flera BRF:er delar samma värd
// (t.ex. hsb.se, se DEL 1-inventeringen).
const CONCURRENCY = 3;
const POLITE_DELAY_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizedHost(rawUrl: string): string | null {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h.startsWith('www.') ? h.slice(4) : h;
  } catch {
    return null;
  }
}

function extractMetaDescription(html: string): string | null {
  const $ = cheerio.load(html);
  const content = $('meta[name="description"]').attr('content');
  return content?.trim() || null;
}

interface BrfRow {
  id: string;
  name: string;
  organisationNumber: string | null;
  website: string;
  municipality: string | null;
  correspondenceStreet: string | null;
}

interface ProbeReportRow {
  brfId: string;
  brfName: string;
  originalUrl: string;
  finalUrl: string | null;
  httpStatus: number | null;
  redirectCount: number | null;
  contentType: string | null;
  htmlSizeBytes: number | null;
  title: string | null;
  metaDescription: string | null;
  hasVisibleText: boolean;
  orgNumberFound: boolean;
  brfNameFound: boolean;
  addressSignal: boolean;
  identityConfidence: string;
  classification: WebsiteClassification;
  wouldPassGate: boolean;
  gateReason: string;
  errorMessage: string | null;
  requestsForThisBrf: number;
}

async function probeOne(
  safeHttp: SafeHttpClient,
  brf: BrfRow,
  requestCounter: { count: number },
): Promise<ProbeReportRow> {
  const base = {
    brfId: brf.id,
    brfName: brf.name,
    originalUrl: brf.website,
  };
  const originalHost = normalizedHost(brf.website);

  let parsedOriginUrl: URL;
  try {
    parsedOriginUrl = new URL(brf.website);
  } catch {
    const classification = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'NETWORK_ERROR',
      message: `"${brf.website}" är inte en giltig URL.`,
    });
    return {
      ...base,
      finalUrl: null,
      httpStatus: null,
      redirectCount: null,
      contentType: null,
      htmlSizeBytes: null,
      title: null,
      metaDescription: null,
      hasVisibleText: false,
      orgNumberFound: false,
      brfNameFound: false,
      addressSignal: false,
      identityConfidence: 'LOW',
      classification,
      wouldPassGate: false,
      gateReason: 'Ogiltig URL - aldrig hämtad.',
      errorMessage: `"${brf.website}" är inte en giltig URL.`,
      requestsForThisBrf: 0,
    };
  }

  // §DEL 10: respektera robots.txt INNAN sidan ens hämtas.
  requestCounter.count += 1; // robots.txt-anropet räknas som ett eget request
  const robots = await fetchRobotsRules(
    safeHttp,
    new URL(parsedOriginUrl.origin),
  );
  if (!robots.isAllowed(parsedOriginUrl.pathname)) {
    const classification = classifyWebsite({ kind: 'ROBOTS_DISALLOWED' });
    return {
      ...base,
      finalUrl: null,
      httpStatus: null,
      redirectCount: null,
      contentType: null,
      htmlSizeBytes: null,
      title: null,
      metaDescription: null,
      hasVisibleText: false,
      orgNumberFound: false,
      brfNameFound: false,
      addressSignal: false,
      identityConfidence: 'LOW',
      classification,
      wouldPassGate: false,
      gateReason:
        'robots.txt förbjuder hämtning - inget innehållsanrop gjordes.',
      errorMessage: null,
      requestsForThisBrf: 1,
    };
  }

  try {
    requestCounter.count += 1;
    const res = await safeHttp.fetch(brf.website, {
      allowedContentTypePrefixes: ['text/html'],
      maxBytes: PAGE_FETCH_MAX_BYTES,
      timeoutMs: PAGE_FETCH_TIMEOUT_MS,
    });
    const html = res.body.toString('utf-8');
    const parsed = parsePageContent(html, res.finalUrl);
    const jsSignals = detectJsRendering(html, parsed);
    const finalHost = normalizedHost(res.finalUrl);
    const isOwnBrfDomain = !!originalHost && originalHost === finalHost;

    const evidence = buildExternalSourcePageEvidence({
      brfName: brf.name,
      organisationNumber: brf.organisationNumber,
      correspondenceStreet: brf.correspondenceStreet,
      municipality: brf.municipality,
      pageText: parsed.pageText,
      isOwnBrfDomain,
    });
    const identityConfidence =
      computeExternalSourceIdentityConfidence(evidence);
    const has = (t: IdentityEvidenceType) => evidence.some((e) => e.type === t);

    const outcome: ProbeOutcome = {
      kind: 'FETCHED',
      originalUrl: brf.website,
      finalUrl: res.finalUrl,
      statusCode: res.statusCode,
      contentType: String(res.headers['content-type'] ?? ''),
      redirectCount: res.redirectCount,
      jsSignals,
    };
    const classification = classifyWebsite(outcome);
    const gate = shouldProceedToDocumentCrawl(identityConfidence);

    return {
      ...base,
      finalUrl: res.finalUrl,
      httpStatus: res.statusCode,
      redirectCount: res.redirectCount,
      contentType: String(res.headers['content-type'] ?? ''),
      htmlSizeBytes: res.body.length,
      title: parsed.title,
      metaDescription: extractMetaDescription(html),
      hasVisibleText: parsed.pageText.length > 0,
      orgNumberFound: has(IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE),
      brfNameFound: has(IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE),
      addressSignal: has(IdentityEvidenceType.ADDRESS_MATCH_ON_PAGE),
      identityConfidence,
      classification,
      wouldPassGate: gate.proceed,
      gateReason: gate.reason,
      errorMessage: null,
      requestsForThisBrf: 2,
    };
  } catch (err) {
    const reason = err instanceof SafeFetchError ? err.reason : 'NETWORK_ERROR';
    const httpStatus =
      err instanceof SafeFetchError ? err.httpStatus : undefined;
    const message = (err as Error).message;
    const classification = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason,
      httpStatus,
      message,
    });
    return {
      ...base,
      finalUrl: null,
      httpStatus: httpStatus ?? null,
      redirectCount: null,
      contentType: null,
      htmlSizeBytes: null,
      title: null,
      metaDescription: null,
      hasVisibleText: false,
      orgNumberFound: false,
      brfNameFound: false,
      addressSignal: false,
      identityConfidence: 'LOW',
      classification,
      wouldPassGate: false,
      gateReason: `Kunde inte hämta sidan (${reason}) - gate kan inte utvärderas.`,
      errorMessage: message,
      requestsForThisBrf: 2,
    };
  }
}

async function computeBrfCanonicalHash(prisma: PrismaService): Promise<string> {
  const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(`
    SELECT id, organisation_number, name, municipality, county,
           correspondence_care_of, correspondence_street, correspondence_postal_code,
           correspondence_postal_city, apartment_count, build_year, renovation_year,
           building_type, website, email, registered_at, organisation_form, status,
           business_description, managing_agent_id, source_reference_id
    FROM brf
    ORDER BY id ASC
  `);
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const safeHttp = new SafeHttpClient();

  console.log(
    '\n=== BRF-020A2: Website Rendering Coverage Pilot (READ-ONLY) ===\n',
  );

  try {
    const before = {
      brf: await prisma.brf.count(),
      externalSourceCandidate: await prisma.externalSourceCandidate.count(),
      documentCandidate: await prisma.documentCandidate.count(),
      document: await prisma.document.count(),
      agreement: await prisma.agreement.count(),
      agreementService: await prisma.agreementService.count(),
      brfHash: await computeBrfCanonicalHash(prisma),
    };
    console.log('Före-snapshot:', {
      ...before,
      brfHash: before.brfHash.slice(0, 16) + '…',
    });

    const brfs = (await prisma.brf.findMany({
      where: { website: { not: null } },
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        website: true,
        municipality: true,
        correspondenceStreet: true,
      },
    })) as BrfRow[];
    const withRealWebsite = brfs.filter(
      (b) => b.website && b.website.trim().length > 0,
    );
    console.log(
      `\nPopulation: ${withRealWebsite.length} BRF:er med Brf.website satt.\n`,
    );

    const startedAt = Date.now();
    const requestCounter = { count: 0 };
    const rows: ProbeReportRow[] = [];
    let done = 0;

    await runWithConcurrency(withRealWebsite, CONCURRENCY, async (brf) => {
      const row = await probeOne(safeHttp, brf, requestCounter);
      rows.push(row);
      done += 1;
      if (done % 10 === 0 || done === withRealWebsite.length) {
        console.log(
          `  [${done}/${withRealWebsite.length}] senast: ${row.classification.primaryCategory} (${brf.name})`,
        );
      }
      await sleep(POLITE_DELAY_MS);
    });

    const totalDurationMs = Date.now() - startedAt;

    // BRF-020A2: en ~10 minuter lång crawl-fas gör INGA databasanrop alls
    // (probeOne() är rent HTTP + i-minnet) - Postgres-anslutningen stod
    // därför helt inaktiv under hela crawlen och kunde (bekräftat i en
    // tidigare körning) hinna stängas av en idle-timeout innan
    // efter-snapshoten hann köras. Rå-resultaten sparas därför till disk
    // HÄR, innan ännu ett databasanrop görs - annars går hela crawlens
    // resultat förlorat om just det anropet skulle misslyckas.
    const logDir = path.resolve(
      __dirname,
      '../../../../website-coverage-pilot-logs',
    );
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const rawBackupPath = path.join(
      logDir,
      `brf-020a2-raw-rows-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
    );
    fs.writeFileSync(
      rawBackupPath,
      JSON.stringify({ before, rows }, null, 2),
      'utf-8',
    );
    console.log(
      `\n(Säkerhetskopia av rå-resultaten skriven till: ${rawBackupPath})`,
    );

    // Tvinga en FÄRSK databasanslutning innan efter-snapshoten - se
    // kommentaren ovan (en ~10 minuter inaktiv anslutning riskerar att
    // redan vara stängd av en idle-timeout).
    await prisma.$disconnect();
    await prisma.$connect();

    // ---- Sammanställning ----
    const categoryCounts: Record<string, number> = {};
    const hostingCounts: Record<string, number> = {};
    const renderingCounts: Record<string, number> = {};
    const identityCounts: Record<string, number> = {};
    let passesGate = 0;
    let blockedByGate = 0;
    const blockReasons: Record<string, number> = {
      JS_RENDERING: 0,
      NO_ORG_NUMBER: 0,
      NO_NAME_MATCH: 0,
      REDIRECT_HOSTED: 0,
      TECHNICAL_ERROR: 0,
      CONFLICT: 0,
      OTHER: 0,
    };
    const hostGroups = new Map<string, ProbeReportRow[]>();
    let timeoutOrBlockedCount = 0;

    for (const row of rows) {
      categoryCounts[row.classification.primaryCategory] =
        (categoryCounts[row.classification.primaryCategory] ?? 0) + 1;
      hostingCounts[row.classification.hostingType] =
        (hostingCounts[row.classification.hostingType] ?? 0) + 1;
      renderingCounts[row.classification.renderingType] =
        (renderingCounts[row.classification.renderingType] ?? 0) + 1;
      identityCounts[row.identityConfidence] =
        (identityCounts[row.identityConfidence] ?? 0) + 1;

      if (row.wouldPassGate) passesGate += 1;
      else {
        blockedByGate += 1;
        if (row.classification.primaryCategory === 'JS_RENDERED')
          blockReasons.JS_RENDERING += 1;
        else if (row.identityConfidence === 'CONFLICT')
          blockReasons.CONFLICT += 1;
        else if (
          row.classification.primaryCategory === 'UNREACHABLE' ||
          row.classification.primaryCategory === 'BLOCKED'
        )
          blockReasons.TECHNICAL_ERROR += 1;
        else if (row.classification.primaryCategory === 'REDIRECTED_HOSTED')
          blockReasons.REDIRECT_HOSTED += 1;
        else if (!row.orgNumberFound && !row.brfNameFound)
          blockReasons.NO_NAME_MATCH += 1;
        else if (!row.orgNumberFound) blockReasons.NO_ORG_NUMBER += 1;
        else blockReasons.OTHER += 1;
      }

      const key = row.finalUrl
        ? (normalizedHost(row.finalUrl) ?? row.originalUrl)
        : (normalizedHost(row.originalUrl) ?? row.originalUrl);
      if (!hostGroups.has(key)) hostGroups.set(key, []);
      hostGroups.get(key)!.push(row);

      if (
        row.classification.primaryCategory === 'BLOCKED' ||
        row.classification.primaryCategory === 'UNREACHABLE'
      ) {
        timeoutOrBlockedCount += 1;
      }
    }

    const platforms = [...hostGroups.entries()]
      .map(([host, rowsForHost]) => ({
        host,
        count: rowsForHost.length,
        renderingTypes: [
          ...new Set(rowsForHost.map((r) => r.classification.renderingType)),
        ],
        primaryCategories: [
          ...new Set(rowsForHost.map((r) => r.classification.primaryCategory)),
        ],
        gatePass: rowsForHost.filter((r) => r.wouldPassGate).length,
        gateFail: rowsForHost.filter((r) => !r.wouldPassGate).length,
      }))
      .sort((a, b) => b.count - a.count);

    let after: typeof before | null = null;
    let dataIntegrityOk: boolean | 'COULD_NOT_VERIFY' = 'COULD_NOT_VERIFY';
    try {
      after = {
        brf: await prisma.brf.count(),
        externalSourceCandidate: await prisma.externalSourceCandidate.count(),
        documentCandidate: await prisma.documentCandidate.count(),
        document: await prisma.document.count(),
        agreement: await prisma.agreement.count(),
        agreementService: await prisma.agreementService.count(),
        brfHash: await computeBrfCanonicalHash(prisma),
      };
      dataIntegrityOk =
        before.brf === after.brf &&
        before.externalSourceCandidate === after.externalSourceCandidate &&
        before.documentCandidate === after.documentCandidate &&
        before.document === after.document &&
        before.agreement === after.agreement &&
        before.agreementService === after.agreementService &&
        before.brfHash === after.brfHash;
    } catch (err) {
      // De rå resultaten är redan säkrade på disk (rawBackupPath ovan) -
      // ett fel HÄR ska inte kosta bort hela crawlens resultat. Rapporteras
      // tydligt istället för att gissa att allt är oförändrat.
      console.error(
        `Kunde inte köra efter-snapshoten: ${(err as Error).message}`,
      );
    }

    const summary = {
      population: {
        totalBrf: after?.brf ?? before.brf,
        brfWithWebsite: withRealWebsite.length,
        uniqueFinalHosts: hostGroups.size,
      },
      technicalCoverage: categoryCounts,
      hostingDimension: hostingCounts,
      renderingDimension: renderingCounts,
      identityCoverage: identityCounts,
      gate: { passesGate, blockedByGate, blockReasons },
      platforms: platforms.slice(0, 20),
      performance: {
        totalRequests: requestCounter.count,
        totalDurationMs,
        timeoutOrBlockedCount,
      },
      dataIntegrity: { before, after, dataIntegrityOk },
    };

    console.log('\n=== Sammanfattning ===');
    console.log(JSON.stringify(summary, null, 2));

    const report = { generatedAt: new Date().toISOString(), summary, rows };
    const logPath = path.join(
      logDir,
      `brf-020a2-coverage-${report.generatedAt.replace(/[:.]/g, '-')}.json`,
    );
    fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`\nFullständig rapport (JSON) skriven till: ${logPath}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('BRF-020A2-piloten misslyckades:', err);
  process.exit(1);
});
