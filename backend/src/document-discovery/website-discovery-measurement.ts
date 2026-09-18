import type {
  DocumentType,
  IdentityConfidence,
} from '../../generated/prisma/client';
import {
  currentRequestAccounting,
  diffAccounting,
  runWithRequestAccounting,
  snapshotAccounting,
  type RequestAccounting,
} from './safe-fetch/request-accounting';
import type {
  BrfForDiscovery,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './providers/discovery-provider.interface';
import {
  computeIdentityConfidence,
  dedupeEvidence,
  type IdentityEvidenceItem,
} from './providers/identity';
import type { PdfIdentityResult } from './providers/pdf-identity-inspector';
import {
  emptyWebsiteCrawlTelemetry,
  type WebsiteCrawlTelemetry,
} from './providers/brf-website.provider';

/**
 * BRF-112 - DRY-RUN-mätning av WEBSITE-discovery för EN förening.
 *
 * Kör exakt samma komponenter som produktionens `runDiscoveryScoped()`
 * (provider -> PDF-identitetsinspektion -> `computeIdentityConfidence()`),
 * men skriver INGENTING till databasen: inga DocumentCandidate-rader, ingen
 * DiscoveryRun, inget Document. Resultatet är ett mätprotokoll.
 *
 * "Verifierad årsredovisning" betyder här exakt det produktionen kräver för
 * att ett år ska räknas som löst i källkedjan (BRF-109/110):
 * dokumenttyp ANNUAL_REPORT, identitetskonfidens HIGH eller VERY_HIGH efter
 * PDF-inspektion, och ett räkenskapsår inom det aktiva fönstret.
 *
 * Räkenskapsåret tas i styrkeordning (sprintkrav 13): DOCUMENT_YEAR_MATCH ur
 * PDF-texten (period/rubrik) före kandidatens filnamns-/länktextår.
 *
 * Ren orkestrering över injicerade beroenden - ingen Nest, ingen Prisma.
 */

export interface MeasurementDeps {
  provider: Pick<DiscoveryProvider, 'discover'>;
  inspector: {
    inspect(
      url: string,
      brf: { name: string; organisationNumber: string | null },
      allowLoopbackForTests?: boolean,
      suggestedFiscalYear?: number,
    ): Promise<PdfIdentityResult>;
  };
}

export interface MeasurementOptions {
  activeYears: readonly number[];
  /** Tak för PDF-inspektioner per förening - varje inspektion kostar 2 requests (robots + PDF). */
  maxInspections?: number;
}

export interface CandidateOutcome {
  url: string;
  sourcePageUrl: string | null;
  suggestedDocumentType: DocumentType | null;
  suggestedFiscalYear: number | null;
  relevanceScore: number;
  inspected: boolean;
  inspectionFailure: string | null;
  identityConfidence: IdentityConfidence | null;
  /** Årtal efter inspektion (DOCUMENT_YEAR_MATCH vinner över filnamn). */
  resolvedFiscalYear: number | null;
  yearBasis: 'PDF_TEXT' | 'LINK_OR_FILENAME' | 'NONE';
  verifiedAnnualReport: boolean;
  robotsBlocked: boolean;
}

export interface YearOutcome {
  fiscalYear: number;
  status: 'VERIFIED' | 'CANDIDATE_ONLY' | 'NOT_FOUND';
  verifiedUrl: string | null;
  candidateCount: number;
}

export interface BrfMeasurement {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  website: string | null;
  activeYears: number[];
  /** Requests under providerns crawl (robots + sidor + ev. PDF-peeks). */
  crawlRequests: Omit<RequestAccounting, 'byHost'>;
  /** Requests under PDF-inspektionerna (robots + PDF per inspektion). */
  inspectionRequests: Omit<RequestAccounting, 'byHost'>;
  totalRequests: RequestAccounting;
  candidatesTotal: number;
  annualReportCandidates: number;
  /** Distinkta källsidor (discovery pages) som gav minst en AR-kandidat. */
  archivePages: string[];
  /** Källsidor som gav AR-kandidater för >= 2 olika aktiva år. */
  multiYearArchivePages: string[];
  duplicateUrlsSkipped: number;
  years: YearOutcome[];
  verifiedReports: number;
  verifiedActiveYears: number[];
  inspections: number;
  inspectionFailures: Record<string, number>;
  robotsBlocked: number;
  crawlError: string | null;
  durationMs: number;
  candidates: CandidateOutcome[];
  /** Providerns egen sidtelemetri (BRF-112): besökta sidor, prioritet, early-stop. */
  crawlTelemetry: WebsiteCrawlTelemetry;
}

function pickYearFromEvidence(evidence: IdentityEvidenceItem[]): number | null {
  const y = evidence.find((e) => e.type === 'DOCUMENT_YEAR_MATCH');
  if (!y?.detail) return null;
  const n = Number.parseInt(y.detail, 10);
  return Number.isFinite(n) ? n : null;
}

/** Prioritering av vilka AR-kandidater som får en inspektion inom taket. */
function inspectionPriority(
  c: DiscoveryCandidateInput,
  activeYears: readonly number[],
): number {
  let p = 0;
  if (c.suggestedFiscalYear && activeYears.includes(c.suggestedFiscalYear)) {
    // Nyast aktivt år först.
    p += 1000 + c.suggestedFiscalYear;
  } else if (!c.suggestedFiscalYear) {
    p += 500; // Okänt år - kan vara ett aktivt år, värt att titta på.
  }
  p += Math.min(c.relevanceScore, 99) / 100;
  return p;
}

export async function measureWebsiteDiscovery(
  brf: BrfForDiscovery,
  deps: MeasurementDeps,
  options: MeasurementOptions,
): Promise<BrfMeasurement> {
  const started = Date.now();
  const activeYears = [...options.activeYears].sort((a, b) => b - a);
  const maxInspections = options.maxInspections ?? activeYears.length * 2;

  const { result, accounting } = await runWithRequestAccounting(async () => {
    // ---- Fas 1: crawl (providern) ----
    let candidates: DiscoveryCandidateInput[] = [];
    let crawlError: string | null = null;
    const crawlTelemetry = emptyWebsiteCrawlTelemetry();
    try {
      candidates = await deps.provider.discover(brf, {
        activeFiscalYears: activeYears,
        websiteTelemetry: crawlTelemetry,
      });
    } catch (err) {
      crawlError = err instanceof Error ? err.message : String(err);
    }
    const afterCrawl = snapshotAccounting(currentRequestAccounting());

    // Dedup på normaliserad URL (providern gör redan detta, men vi mäter
    // vad som når oss).
    const seen = new Set<string>();
    let duplicateUrlsSkipped = 0;
    const unique: DiscoveryCandidateInput[] = [];
    for (const c of candidates) {
      const key = c.url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
      if (seen.has(key)) {
        duplicateUrlsSkipped += 1;
        continue;
      }
      seen.add(key);
      unique.push(c);
    }

    const arCandidates = unique.filter(
      (c) => c.suggestedDocumentType === 'ANNUAL_REPORT',
    );

    // ---- Fas 2: inspektion (verifiering), prioriterad + early-stop per år ----
    const outcomes = new Map<string, CandidateOutcome>();
    for (const c of unique) {
      outcomes.set(c.url, {
        url: c.url,
        sourcePageUrl: c.sourcePageUrl ?? null,
        suggestedDocumentType: c.suggestedDocumentType ?? null,
        suggestedFiscalYear: c.suggestedFiscalYear ?? null,
        relevanceScore: c.relevanceScore,
        inspected: false,
        inspectionFailure: null,
        identityConfidence: null,
        resolvedFiscalYear: c.suggestedFiscalYear ?? null,
        yearBasis: c.suggestedFiscalYear ? 'LINK_OR_FILENAME' : 'NONE',
        verifiedAnnualReport: false,
        robotsBlocked: false,
      });
    }

    const verifiedByYear = new Map<number, string>();
    const inspectionFailures: Record<string, number> = {};
    let inspections = 0;
    let robotsBlocked = 0;

    const queue = [...arCandidates].sort(
      (a, b) =>
        inspectionPriority(b, activeYears) - inspectionPriority(a, activeYears),
    );

    for (const c of queue) {
      if (inspections >= maxInspections) break;
      const allSatisfied = activeYears.every((y) => verifiedByYear.has(y));
      if (allSatisfied) break; // early-stop: alla aktiva år lösta
      // Hoppa över kandidater vars kända år redan är löst - ingen fetch.
      if (c.suggestedFiscalYear && verifiedByYear.has(c.suggestedFiscalYear)) {
        continue;
      }
      // Hoppa över kända år utanför fönstret - sparar en inspektion.
      if (
        c.suggestedFiscalYear &&
        !activeYears.includes(c.suggestedFiscalYear)
      ) {
        continue;
      }

      inspections += 1;
      const o = outcomes.get(c.url)!;
      const inspection = await deps.inspector.inspect(
        c.url,
        { name: brf.name, organisationNumber: brf.organisationNumber },
        false,
        c.suggestedFiscalYear,
      );
      o.inspected = inspection.inspected;
      if (!inspection.inspected) {
        const reason = inspection.failureReason ?? 'UNKNOWN';
        o.inspectionFailure = reason;
        inspectionFailures[reason] = (inspectionFailures[reason] ?? 0) + 1;
        if (reason === 'FORBIDDEN_URL') {
          o.robotsBlocked = true;
          robotsBlocked += 1;
        }
        continue;
      }
      const evidence = dedupeEvidence([
        ...(c.evidence ?? []),
        ...inspection.evidence,
      ]);
      const confidence = computeIdentityConfidence(evidence);
      o.identityConfidence = confidence;
      const pdfYear = pickYearFromEvidence(inspection.evidence);
      if (pdfYear !== null) {
        o.resolvedFiscalYear = pdfYear;
        o.yearBasis = 'PDF_TEXT';
      }
      const year = o.resolvedFiscalYear;
      const strong = confidence === 'HIGH' || confidence === 'VERY_HIGH';
      if (strong && year !== null && activeYears.includes(year)) {
        o.verifiedAnnualReport = true;
        if (!verifiedByYear.has(year)) verifiedByYear.set(year, c.url);
      }
    }

    const afterAll = snapshotAccounting(currentRequestAccounting());

    // ---- Sammanställning ----
    const pageToYears = new Map<string, Set<number>>();
    for (const c of arCandidates) {
      const page = c.sourcePageUrl ?? '(okänd)';
      const y =
        outcomes.get(c.url)?.resolvedFiscalYear ??
        c.suggestedFiscalYear ??
        null;
      if (!pageToYears.has(page)) pageToYears.set(page, new Set());
      if (y !== null && activeYears.includes(y)) pageToYears.get(page)!.add(y);
    }
    const archivePages = [...pageToYears.keys()];
    const multiYearArchivePages = [...pageToYears.entries()]
      .filter(([, ys]) => ys.size >= 2)
      .map(([p]) => p);

    const years: YearOutcome[] = activeYears.map((fy) => {
      const cands = arCandidates.filter(
        (c) =>
          (outcomes.get(c.url)?.resolvedFiscalYear ?? c.suggestedFiscalYear) ===
          fy,
      );
      return {
        fiscalYear: fy,
        status: verifiedByYear.has(fy)
          ? 'VERIFIED'
          : cands.length > 0
            ? 'CANDIDATE_ONLY'
            : 'NOT_FOUND',
        verifiedUrl: verifiedByYear.get(fy) ?? null,
        candidateCount: cands.length,
      };
    });

    return {
      afterCrawl,
      afterAll,
      candidates: [...outcomes.values()],
      candidatesTotal: unique.length,
      annualReportCandidates: arCandidates.length,
      archivePages,
      multiYearArchivePages,
      duplicateUrlsSkipped,
      years,
      verifiedByYear,
      inspections,
      inspectionFailures,
      robotsBlocked,
      crawlError,
      crawlTelemetry,
    };
  });

  const zero = { attempted: 0, completed: 0, redirects: 0, byHost: {} };
  return {
    brfId: brf.id,
    name: brf.name,
    organisationNumber: brf.organisationNumber,
    website: brf.website,
    activeYears,
    crawlRequests: diffAccounting(zero, result.afterCrawl),
    inspectionRequests: diffAccounting(result.afterCrawl, result.afterAll),
    totalRequests: accounting,
    candidatesTotal: result.candidatesTotal,
    annualReportCandidates: result.annualReportCandidates,
    archivePages: result.archivePages,
    multiYearArchivePages: result.multiYearArchivePages,
    duplicateUrlsSkipped: result.duplicateUrlsSkipped,
    years: result.years,
    verifiedReports: result.verifiedByYear.size,
    verifiedActiveYears: [...result.verifiedByYear.keys()].sort(
      (a, b) => b - a,
    ),
    inspections: result.inspections,
    inspectionFailures: result.inspectionFailures,
    robotsBlocked: result.robotsBlocked,
    crawlError: result.crawlError,
    durationMs: Date.now() - started,
    candidates: result.candidates,
    crawlTelemetry: result.crawlTelemetry,
  };
}

/** Aggregat över en pilotpopulation - sprintkrav 39/41. */
export function aggregateMeasurements(rows: readonly BrfMeasurement[]) {
  const sum = (f: (r: BrfMeasurement) => number) =>
    rows.reduce((n, r) => n + f(r), 0);
  const requests = sum((r) => r.totalRequests.attempted);
  const verified = sum((r) => r.verifiedReports);
  const years = [...new Set(rows.flatMap((r) => r.activeYears))].sort(
    (a, b) => b - a,
  );
  const verifiedPerYear = Object.fromEntries(
    years.map((y) => [
      y,
      rows.filter((r) => r.verifiedActiveYears.includes(y)).length,
    ]),
  );
  return {
    brfsAttempted: rows.length,
    externalRequests: requests,
    crawlRequests: sum((r) => r.crawlRequests.attempted),
    inspectionRequests: sum((r) => r.inspectionRequests.attempted),
    redirects: sum((r) => r.totalRequests.redirects),
    inspections: sum((r) => r.inspections),
    robotsBlocked: sum((r) => r.robotsBlocked),
    crawlErrors: rows.filter((r) => r.crawlError).length,
    timeouts: sum((r) => r.inspectionFailures['TIMEOUT'] ?? 0),
    archivePagesDiscovered: sum((r) => r.archivePages.length),
    multiYearArchiveHits: sum((r) => r.multiYearArchivePages.length),
    documentLinksDiscovered: sum((r) => r.candidatesTotal),
    annualReportCandidates: sum((r) => r.annualReportCandidates),
    duplicateUrlsSkipped: sum((r) => r.duplicateUrlsSkipped),
    pagesFetched: sum((r) => r.crawlTelemetry.pagesFetched),
    earlyStopBrfs: rows.filter((r) => r.crawlTelemetry.earlyStop.triggered)
      .length,
    earlyStopYears: sum((r) => r.crawlTelemetry.earlyStop.yearsCovered.length),
    linksLeftInQueue: sum((r) => r.crawlTelemetry.linksLeftInQueue),
    verifiedReports: verified,
    verifiedPerYear,
    brfsWithAtLeastOneVerified: rows.filter((r) => r.verifiedReports > 0)
      .length,
    brfsWithAllActiveYears: rows.filter(
      (r) => r.verifiedActiveYears.length === r.activeYears.length,
    ).length,
    verifiedReportsPerRequest: requests > 0 ? verified / requests : 0,
    yearsSatisfiedPerRequest: requests > 0 ? verified / requests : 0,
  };
}
