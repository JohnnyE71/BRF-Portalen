import 'dotenv/config';
import * as fs from 'node:fs';
import { PrismaService } from '../../prisma/prisma.service';
import { SafeHttpClient } from '../../document-discovery/safe-fetch/safe-http-client';
import { fetchRobotsRules } from '../../document-discovery/providers/robots-txt';
import { runWithRequestAccounting } from '../../document-discovery/safe-fetch/request-accounting';
import {
  getActiveReportYears,
  resolveCurrentReportYear,
} from '../../documents/active-report-years';
import { classifyDocumentSource } from '../document-source-kind';

/**
 * BRF-113 (§21) - READ-MOSTLY-pilot som gör inkorgen mätbar utan ny crawl.
 *
 * Tre steg, alla deterministiska och begränsade:
 *
 *  A. BACKFILL AV MÄKLARREFERENSER ur redan LAGRADE Deep Check-körningar.
 *     BRF-102/107 emitterade DOCUMENT_FOUND-händelser för Bjurfors-annonser
 *     men persisterade dem aldrig. Här läses de ur `brf_deep_check_run`
 *     (händelser + broker-sektionens analyserade annonser) och skrivs som
 *     DocumentCandidate(BROKER) - exakt vad den nya persistensen gör
 *     framåt. Inga externa anrop.
 *
 *  B. HÄMTNINGSSTATUS för befintliga öppna årsredovisningsreferenser inom
 *     de aktiva åren: ENBART robots.txt per värdnamn (ett anrop per host,
 *     cachat under körningen), aldrig själva PDF:en. Ger FETCH_ALLOWED /
 *     BLOCKED_BY_ROBOTS där status idag är UNKNOWN. Begränsat av --max-hosts.
 *
 *  C. MÄTNING: hämtar inkorgen via samma tjänstelogik som UI:t och skriver
 *     §21-siffrorna till JSON.
 *
 * Skriver ALDRIG Document, DocumentText eller Brf-fält. Uppdaterar bara
 * DocumentCandidate (fetchStatus/lastSeenAt) och skapar BROKER-kandidater.
 *
 * BRF-084A: ingen export, bara main().
 */

function arg(k: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
}
const line = (s = '') => process.stdout.write(`${s}\n`);

interface BrokerDocEvent {
  brfId: string;
  listingUrl: string | null;
  url: string;
  label: string;
  documentType: string;
  fiscalYear: number | null;
  access: string;
  reason: string;
  observedAt: Date;
}

async function backfillBrokerReferences(
  prisma: PrismaService,
  dryRun: boolean,
) {
  const runs = await prisma.brfDeepCheckRun.findMany({
    where: { status: { in: ['COMPLETED', 'PARTIAL'] } },
    select: { id: true, brfId: true, startedAt: true, result: true },
    orderBy: { startedAt: 'asc' },
  });
  const events: BrokerDocEvent[] = [];
  for (const run of runs) {
    if (!run.brfId) continue;
    const result = run.result as {
      broker?: {
        analyzed?: {
          url?: string;
          primaryMatch?: { level?: string; brf?: { id?: string } } | null;
          documents?: {
            url?: string;
            label?: string;
            documentType?: string;
            fiscalYear?: number | null;
            access?: string;
            reason?: string;
          }[];
        }[];
      };
    } | null;
    for (const listing of result?.broker?.analyzed ?? []) {
      const level = listing.primaryMatch?.level;
      const matchedBrf = listing.primaryMatch?.brf?.id;
      // Samma tröskel som den nya persistensen: HIGH, eller MEDIUM när
      // körningen var riktad mot just denna förening.
      const ok =
        matchedBrf === run.brfId && (level === 'HIGH' || level === 'MEDIUM');
      if (!ok) continue;
      for (const d of listing.documents ?? []) {
        if (!d.url) continue;
        events.push({
          brfId: run.brfId,
          listingUrl: listing.url ?? null,
          url: d.url,
          label: d.label ?? '',
          documentType: d.documentType ?? 'OTHER',
          fiscalYear: d.fiscalYear ?? null,
          access: d.access ?? 'UNKNOWN',
          reason: d.reason ?? '',
          observedAt: run.startedAt ?? new Date(),
        });
      }
    }
  }

  let created = 0;
  let updated = 0;
  const seen = new Set<string>();
  for (const e of events) {
    const key = `${e.brfId}|${e.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const documentType =
      e.documentType === 'ANNUAL_REPORT'
        ? 'ANNUAL_REPORT'
        : e.documentType === 'BYLAWS'
          ? 'BYLAWS'
          : null;
    const fetchStatus =
      e.access === 'DOCUMENT_FOUND_BUT_BLOCKED'
        ? 'BLOCKED_BY_ROBOTS'
        : e.access === 'DOCUMENT_FOUND_ACCESSIBLE'
          ? 'ALLOWED'
          : 'UNKNOWN';
    let sourceDomain: string;
    try {
      sourceDomain = new URL(e.url).hostname;
    } catch {
      continue;
    }
    if (dryRun) {
      created += 1;
      continue;
    }
    const existing = await prisma.documentCandidate.findUnique({
      where: { brfId_url: { brfId: e.brfId, url: e.url } },
      select: { id: true },
    });
    await prisma.documentCandidate.upsert({
      where: { brfId_url: { brfId: e.brfId, url: e.url } },
      create: {
        brfId: e.brfId,
        url: e.url,
        sourcePageUrl: e.listingUrl,
        sourceDomain,
        suggestedDocumentType: documentType,
        suggestedFiscalYear: e.fiscalYear,
        fiscalYearBasis: e.fiscalYear !== null ? 'LISTING' : null,
        title: e.label,
        discoveryMethod: 'BROKER',
        provider: 'BJURFORS',
        relevanceScore: 60,
        notes: `Backfill BRF-113 från lagrad Deep Check-körning: ${e.reason}`,
        identityConfidence: 'HIGH',
        fetchStatus,
        fetchStatusCheckedAt: e.observedAt,
        discoveredAt: e.observedAt,
        lastSeenAt: e.observedAt,
      },
      update: {
        lastSeenAt: e.observedAt,
        sourcePageUrl: e.listingUrl ?? undefined,
        ...(fetchStatus !== 'UNKNOWN'
          ? { fetchStatus, fetchStatusCheckedAt: e.observedAt }
          : {}),
      },
    });
    if (existing) updated += 1;
    else created += 1;
  }
  return {
    runsScanned: runs.length,
    eventsFound: events.length,
    uniqueRefs: seen.size,
    created,
    updated,
  };
}

async function classifyFetchStatusByRobots(
  prisma: PrismaService,
  activeYears: number[],
  maxHosts: number,
  dryRun: boolean,
) {
  const open = await prisma.documentCandidate.findMany({
    where: {
      status: { in: ['PENDING', 'APPROVED', 'FAILED'] },
      suggestedDocumentType: 'ANNUAL_REPORT',
      suggestedFiscalYear: { in: activeYears },
      fetchStatus: 'UNKNOWN',
    },
    select: { id: true, url: true },
    orderBy: { discoveredAt: 'asc' },
  });
  const http = new SafeHttpClient();
  const rulesByOrigin = new Map<
    string,
    Awaited<ReturnType<typeof fetchRobotsRules>>
  >();
  let hostsFetched = 0;
  let allowed = 0;
  let blocked = 0;
  let skippedHostCap = 0;
  const { accounting } = await runWithRequestAccounting(async () => {
    for (const c of open) {
      let u: URL;
      try {
        u = new URL(c.url);
      } catch {
        continue;
      }
      let rules = rulesByOrigin.get(u.origin);
      if (!rules) {
        if (hostsFetched >= maxHosts) {
          skippedHostCap += 1;
          continue;
        }
        hostsFetched += 1;
        rules = await fetchRobotsRules(http, new URL(u.origin));
        rulesByOrigin.set(u.origin, rules);
      }
      const ok = rules.isAllowed(u.pathname);
      if (ok) allowed += 1;
      else blocked += 1;
      if (!dryRun) {
        await prisma.documentCandidate.update({
          where: { id: c.id },
          data: {
            fetchStatus: ok ? 'ALLOWED' : 'BLOCKED_BY_ROBOTS',
            fetchStatusCheckedAt: new Date(),
          },
        });
      }
    }
  });
  return {
    candidatesChecked: open.length - skippedHostCap,
    candidatesSkippedHostCap: skippedHostCap,
    hostsFetched,
    robotsRequests: accounting.attempted,
    allowed,
    blocked,
  };
}

async function measureInbox(prisma: PrismaService, activeYears: number[]) {
  const rows = await prisma.documentCandidate.findMany({
    where: {
      suggestedDocumentType: 'ANNUAL_REPORT',
      status: { in: ['PENDING', 'APPROVED', 'FAILED', 'REJECTED', 'IMPORTED'] },
    },
    include: { brf: { select: { id: true } } },
  });
  const docs = await prisma.document.findMany({
    where: { documentType: 'ANNUAL_REPORT' },
    select: { brfId: true, fiscalYear: true },
  });
  const existing = new Set(
    docs.map((d) => `${d.brfId}:${d.fiscalYear ?? 'u'}`),
  );
  const openRows = rows.filter(
    (r) => r.status !== 'IMPORTED' && r.status !== 'REJECTED',
  );
  const tasks = new Map<string, typeof openRows>();
  for (const r of openRows) {
    const k = `${r.brfId}:${r.suggestedFiscalYear ?? 'u'}`;
    if (!tasks.has(k)) tasks.set(k, []);
    tasks.get(k)!.push(r);
  }
  const count = <T>(xs: T[], f: (x: T) => string) =>
    xs.reduce<Record<string, number>>(
      (acc, x) => ((acc[f(x)] = (acc[f(x)] ?? 0) + 1), acc),
      {},
    );
  const kindOf = (r: (typeof openRows)[number]) =>
    classifyDocumentSource({
      discoveryMethod: r.discoveryMethod,
      sourceDomain: r.sourceDomain,
      storedProvider: r.provider,
    });
  return {
    sourceObservationsOpen: openRows.length,
    uniqueBrfs: new Set(openRows.map((r) => r.brfId)).size,
    reviewTasks: tasks.size,
    reviewTasksActiveYears: [...tasks.keys()].filter((k) =>
      activeYears.includes(Number(k.split(':')[1])),
    ).length,
    byYear: count(openRows, (r) => String(r.suggestedFiscalYear ?? 'okänt')),
    bySourceKind: count(openRows, (r) => kindOf(r).sourceKind),
    byProvider: count(openRows, (r) => kindOf(r).provider ?? '(egen domän)'),
    byFetchStatus: count(openRows, (r) => r.fetchStatus),
    alreadyExistsTasks: [...tasks.keys()].filter((k) => existing.has(k)).length,
    conflicts: openRows.filter((r) => r.identityConfidence === 'CONFLICT')
      .length,
    multiSourceTasks: [...tasks.values()].filter((v) => v.length > 1).length,
    multiSourceTasksDistinctKinds: [...tasks.values()].filter(
      (v) => new Set(v.map((r) => kindOf(r).sourceKind)).size > 1,
    ).length,
    rejected: rows.filter((r) => r.status === 'REJECTED').length,
    imported: rows.filter((r) => r.status === 'IMPORTED').length,
  };
}

async function main(): Promise<void> {
  const out = arg('out');
  if (!out) throw new Error('--out=<json> krävs.');
  const dryRun = process.argv.includes('--dry-run');
  const maxHosts = Number.parseInt(arg('max-hosts') ?? '40', 10);
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const settings = await prisma.documentDiscoverySettings.findFirst({
      select: { primaryYear: true },
    });
    const { currentReportYear } = resolveCurrentReportYear({
      configuredPrimaryYear: settings?.primaryYear ?? null,
      calendarYear: new Date().getFullYear(),
    });
    const activeYears = getActiveReportYears(currentReportYear);
    line(
      `=== BRF-113 inkorgspilot ${dryRun ? '(DRY-RUN)' : ''} aktiva år ${activeYears.join(',')} ===`,
    );

    const before = await measureInbox(prisma, activeYears);
    line(
      `FÖRE: obs=${before.sourceObservationsOpen} tasks=${before.reviewTasks} kinds=${JSON.stringify(before.bySourceKind)} fetch=${JSON.stringify(before.byFetchStatus)}`,
    );

    const backfill = await backfillBrokerReferences(prisma, dryRun);
    line(
      `A. Broker-backfill: körningar=${backfill.runsScanned} händelser=${backfill.eventsFound} unika=${backfill.uniqueRefs} skapade=${backfill.created} uppdaterade=${backfill.updated} (0 externa anrop)`,
    );

    const robots = await classifyFetchStatusByRobots(
      prisma,
      activeYears,
      maxHosts,
      dryRun,
    );
    line(
      `B. Robots-klassning: kandidater=${robots.candidatesChecked} hostar=${robots.hostsFetched} robots-anrop=${robots.robotsRequests} tillåtna=${robots.allowed} blockerade=${robots.blocked} hoppade(host-tak)=${robots.candidatesSkippedHostCap}`,
    );

    const after = await measureInbox(prisma, activeYears);
    line(
      `EFTER: obs=${after.sourceObservationsOpen} brf=${after.uniqueBrfs} tasks=${after.reviewTasks} aktiva=${after.reviewTasksActiveYears}`,
    );
    line(`  år: ${JSON.stringify(after.byYear)}`);
    line(`  källslag: ${JSON.stringify(after.bySourceKind)}`);
    line(`  provider: ${JSON.stringify(after.byProvider)}`);
    line(`  fetch: ${JSON.stringify(after.byFetchStatus)}`);
    line(
      `  ALREADY_EXISTS=${after.alreadyExistsTasks} CONFLICT=${after.conflicts} multi-source=${after.multiSourceTasks} (olika källslag: ${after.multiSourceTasksDistinctKinds})`,
    );

    fs.writeFileSync(
      out,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          dryRun,
          activeYears,
          before,
          backfill,
          robots,
          after,
        },
        null,
        1,
      ),
    );
    line(`skrivet: ${out}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
