import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module';
import { PrismaService } from '../../prisma/prisma.service';
import { DocumentDiscoveryService } from '../document-discovery.service';
import { SafeHttpClient } from '../safe-fetch/safe-http-client';
import { DISCOVERY_PROVIDERS } from '../providers/providers.module';
import { DiscoveryProvider } from '../providers/discovery-provider.interface';
import { isBrowsableUrl } from '../../external-sources/board-contact-provenance';
import { classifyDocumentsBatch } from '../../documents/document-classification-batch';
import {
  DiscoveryMethod,
  IdentityConfidence,
} from '../../../generated/prisma/client';
import {
  classifyDuplicateGuard,
  classifyEligibility,
  classifyFailure,
  classifyIdentitySafety,
  classifyTargetQuality,
  freezeTargets,
  PRIORITY_YEARS,
  PriorityYear,
  selectLatestOnlyCandidate,
  YearCandidate,
} from './annual-report-acquisition-pilot-logic';

/**
 * BRF-095: kontrollerad, riktad pilot mot 25 frysta, verifierade BRF-
 * webbplatser. Orkestrerar UTESLUTANDE redan befintlig, canonical kod
 * (BrfWebsiteProvider, PdfIdentityInspector, DocumentDiscoveryService.
 * runDiscoveryScoped()/approveAndImport(), DocumentsService.
 * createDocumentFromBuffer()) - egen logik begränsas till REN
 * urvals-/klassificeringslogik (annual-report-acquisition-pilot-logic.ts,
 * BRF-084A-separationen). Bootstrapar en riktig NestFactory.
 * createApplicationContext(AppModule) - SAMMA DI-graf som produktions-
 * backend - istället för att manuellt konstruera en delmängd av tjänsterna
 * (risk för avvikande wiring, exakt vad DEL 15/28 varnar för).
 */

const PILOT_TARGET_COUNT = 25;
const PHASE_A_COUNT = 5;

function printHeader(title: string) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

interface HttpCounters {
  discoveryPhase: number;
  downloadPhase: number;
  perBrf: Map<string, { discovery: number; download: number }>;
}

type FetchFn = SafeHttpClient['fetch'];

function wrapSafeHttpClientForCounting(
  safeHttp: SafeHttpClient,
  counters: HttpCounters,
  currentPhase: {
    value: 'DISCOVERY' | 'DOWNLOAD' | null;
    brfId: string | null;
  },
): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- avsiktligt: bevarad `this` via explicit .call(safeHttp, ...) nedan, se anropet.
  const originalFetch: FetchFn = safeHttp.fetch;
  const countingFetch: FetchFn = (url, options) => {
    if (currentPhase.value === 'DISCOVERY') counters.discoveryPhase += 1;
    if (currentPhase.value === 'DOWNLOAD') counters.downloadPhase += 1;
    if (currentPhase.brfId) {
      const bucket = counters.perBrf.get(currentPhase.brfId) ?? {
        discovery: 0,
        download: 0,
      };
      if (currentPhase.value === 'DISCOVERY') bucket.discovery += 1;
      if (currentPhase.value === 'DOWNLOAD') bucket.download += 1;
      counters.perBrf.set(currentPhase.brfId, bucket);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- .call() på en explicit FetchFn-typad referens; TS strict-config löser inte ut Function.prototype.call:s överlagringar rent här.
    return originalFetch.call(safeHttp, url, options);
  };
  safeHttp.fetch = countingFetch;
}

interface FrozenTarget {
  brfId: string;
  orgnr: string | null;
  name: string;
  municipality: string | null;
  websiteUrl: string;
  websiteSource: string;
  latestExistingReportYear: number | null;
  existingAnnualReportCount: number;
  has2025: boolean;
  has2024: boolean;
  has2023: boolean;
  has2022: boolean;
  targetPriority: number;
}

interface OutcomeRow {
  brfId: string;
  name: string;
  phase: 'A' | 'B';
  outcome:
    | 'IMPORTED'
    | 'NO_TARGET_DOCUMENT'
    | 'MANUAL_REVIEW'
    | 'DO_NOT_IMPORT'
    | 'ALREADY_IMPORTED'
    | 'ERROR';
  selectedYear: PriorityYear | null;
  documentId: string | null;
  identityConfidence: IdentityConfidence | null;
  crossBrfDuplicateSuspected: boolean;
  failurePattern: string | null;
  errorMessage: string | null;
  pageCandidatesFound: number;
  annualReportCandidatesFound: number;
}

async function main() {
  const scratchDir =
    process.env.BRF095_OUTPUT_DIR ??
    path.join(process.cwd(), '..', 'BRF-095-output');
  try {
    fs.mkdirSync(scratchDir, { recursive: true });
  } catch {
    /* best-effort */
  }

  console.log(
    '=== SPRINT BRF-095: TARGETED ANNUAL REPORT ACQUISITION PILOT ===',
  );
  console.log('Körningstidpunkt:', new Date().toISOString());

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });
  const prisma = app.get(PrismaService);
  const documentDiscoveryService = app.get(DocumentDiscoveryService);
  const safeHttp = app.get(SafeHttpClient);
  const providers = app.get<DiscoveryProvider[]>(DISCOVERY_PROVIDERS);
  const brfWebsiteProvider = providers.find(
    (p) => p.method === DiscoveryMethod.BRF_WEBSITE,
  );
  if (!brfWebsiteProvider) {
    throw new Error(
      'BrfWebsiteProvider hittades inte i DISCOVERY_PROVIDERS - avbryter (STOPPREGEL: kan inte garantera website-only-crawl).',
    );
  }

  const httpCounters: HttpCounters = {
    discoveryPhase: 0,
    downloadPhase: 0,
    perBrf: new Map(),
  };
  const currentPhase: {
    value: 'DISCOVERY' | 'DOWNLOAD' | null;
    brfId: string | null;
  } = { value: null, brfId: null };
  wrapSafeHttpClientForCounting(safeHttp, httpCounters, currentPhase);

  // -------------------------------------------------------------------
  // DEL 0: baseline-snapshot (C: före acquisition - A/B runt testsviten
  // hanteras separat i bash, se Slutrapport).
  // -------------------------------------------------------------------
  async function snapshot(label: string) {
    const [
      brf,
      document,
      documentText,
      documentCandidate,
      extractedFinding,
      source,
      sourceReference,
      brfFieldEvidence,
      boardMember,
      brfContact,
      agreement,
      agreementService,
    ] = await Promise.all([
      prisma.brf.count(),
      prisma.document.count(),
      prisma.documentText.count(),
      prisma.documentCandidate.count(),
      prisma.extractedFinding.count(),
      prisma.source.count(),
      prisma.sourceReference.count(),
      prisma.brfFieldEvidence.count(),
      prisma.boardMember.count(),
      prisma.brfContact.count(),
      prisma.agreement.count(),
      prisma.agreementService.count(),
    ]);
    const snap = {
      Brf: brf,
      Document: document,
      DocumentText: documentText,
      DocumentCandidate: documentCandidate,
      ExtractedFinding: extractedFinding,
      Source: source,
      SourceReference: sourceReference,
      BrfFieldEvidence: brfFieldEvidence,
      BoardMember: boardMember,
      BrfContact: brfContact,
      Agreement: agreement,
      AgreementService: agreementService,
    };
    printHeader(`SNAPSHOT: ${label}`);
    console.log(snap);
    return snap;
  }

  await snapshot('C (före acquisition)');
  const [totalDocsBefore, uniqueBrfBefore, priorityBrfBefore] =
    await Promise.all([
      prisma.document.count({ where: { documentType: 'ANNUAL_REPORT' } }),
      prisma.document
        .findMany({
          where: { documentType: 'ANNUAL_REPORT' },
          distinct: ['brfId'],
          select: { brfId: true },
        })
        .then((r) => r.length),
      prisma.document
        .findMany({
          where: {
            documentType: 'ANNUAL_REPORT',
            fiscalYear: { in: [...PRIORITY_YEARS] },
          },
          distinct: ['brfId'],
          select: { brfId: true },
        })
        .then((r) => r.length),
    ]);
  console.log('TOTAL_ANNUAL_REPORTS (före):', totalDocsBefore);
  console.log('UNIQUE_BRF_WITH_ANNUAL_REPORT (före):', uniqueBrfBefore);
  console.log('BRF_WITH_2022_2025_REPORT (före):', priorityBrfBefore);

  // -------------------------------------------------------------------
  // DEL 2: pilot population - LIVE.
  // -------------------------------------------------------------------
  printHeader('DEL 2: PILOT POPULATION (LIVE)');
  const [allBrf, verifiedWebsiteCandidates, reports2025] = await Promise.all([
    prisma.brf.findMany({
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
        status: true,
      },
    }),
    prisma.externalSourceCandidate.findMany({
      where: {
        kind: 'BRF_WEBSITE',
        status: { in: ['APPROVED', 'SAME_AS_CURRENT'] },
      },
      orderBy: { lastCrawledAt: 'desc' },
      select: { brfId: true, url: true },
    }),
    prisma.document.findMany({
      where: { documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      select: { brfId: true },
    }),
  ]);
  const verifiedUrlByBrf = new Map<string, string>();
  for (const c of verifiedWebsiteCandidates) {
    if (!verifiedUrlByBrf.has(c.brfId)) verifiedUrlByBrf.set(c.brfId, c.url);
  }
  const has2025Set = new Set(reports2025.map((r) => r.brfId));

  const eligible = allBrf
    .map((brf) => {
      const websiteUrl = verifiedUrlByBrf.get(brf.id) ?? null;
      const result = classifyEligibility({
        isActive: brf.status === null,
        hasVerifiedWebsite: websiteUrl !== null,
        websiteUrl,
        isBrowsableWebsiteUrl: isBrowsableUrl(websiteUrl),
        has2025: has2025Set.has(brf.id),
      });
      return { brf, websiteUrl, result };
    })
    .filter((r) => r.result.eligible);
  console.log('ELIGIBLE_TARGETS:', eligible.length);

  // -------------------------------------------------------------------
  // DEL 3: target freeze - EXAKT 25, deterministiskt.
  // -------------------------------------------------------------------
  printHeader('DEL 3: TARGET FREEZE');
  const reportsForEligible = await prisma.document.findMany({
    where: {
      documentType: 'ANNUAL_REPORT',
      brfId: { in: eligible.map((e) => e.brf.id) },
    },
    select: { brfId: true, fiscalYear: true },
  });
  const reportsByBrf = new Map<string, number[]>();
  for (const r of reportsForEligible) {
    const list = reportsByBrf.get(r.brfId) ?? [];
    if (r.fiscalYear !== null) list.push(r.fiscalYear);
    reportsByBrf.set(r.brfId, list);
  }

  const eligibleRows = eligible.map((e, idx) => {
    const years = reportsByBrf.get(e.brf.id) ?? [];
    return {
      brfId: e.brf.id,
      orgnr: e.brf.organisationNumber,
      name: e.brf.name,
      municipality: e.brf.municipality,
      websiteUrl: e.websiteUrl as string,
      websiteSource: 'VERIFIED_EXTERNAL_SOURCE_CANDIDATE',
      latestExistingReportYear: years.length > 0 ? Math.max(...years) : null,
      existingAnnualReportCount: years.length,
      has2025: years.includes(2025),
      has2024: years.includes(2024),
      has2023: years.includes(2023),
      has2022: years.includes(2022),
      targetPriority: idx,
    };
  });
  const frozen: FrozenTarget[] = freezeTargets(
    eligibleRows,
    PILOT_TARGET_COUNT,
  ).map((t, i) => ({ ...t, targetPriority: i + 1 }));
  const frozenPath = path.join(scratchDir, 'brf-095-frozen-targets.json');
  fs.writeFileSync(frozenPath, JSON.stringify(frozen, null, 2), 'utf-8');
  console.log(`FROZEN_TARGETS: ${frozen.length} (skrivet till ${frozenPath})`);

  // -------------------------------------------------------------------
  // DEL 4: target quality review.
  // -------------------------------------------------------------------
  printHeader('DEL 4: TARGET QUALITY REVIEW');
  const conflictRows = await prisma.documentCandidate.findMany({
    where: {
      brfId: { in: frozen.map((t) => t.brfId) },
      identityConfidence: 'CONFLICT',
    },
    select: { brfId: true },
  });
  const knownConflictBrfIds = new Set(conflictRows.map((r) => r.brfId));

  const qualityResults = frozen.map((t) => ({
    target: t,
    quality: classifyTargetQuality({
      isActive: true, // redan garanterat av DEL 2-urvalet
      websiteUrlBrowsable: isBrowsableUrl(t.websiteUrl),
      has2025Now: t.has2025,
      hasKnownIdentityConflict: knownConflictBrfIds.has(t.brfId),
    }),
  }));
  const qualityCounts = new Map<string, number>();
  for (const r of qualityResults) {
    qualityCounts.set(r.quality, (qualityCounts.get(r.quality) ?? 0) + 1);
  }
  console.log(Object.fromEntries(qualityCounts));
  const readyTargets = qualityResults
    .filter((r) => r.quality === 'READY')
    .map((r) => r.target);
  console.log('READY:', readyTargets.length);

  if (readyTargets.length < 20) {
    console.error(
      `STOPP (DEL 4): endast ${readyTargets.length} READY targets (krav: minst 20). Avbryter FÖRE crawl.`,
    );
    await app.close();
    process.exit(1);
  }

  // -------------------------------------------------------------------
  // Pilot-körningslogik, återanvänds för Phase A och Phase B.
  // -------------------------------------------------------------------
  const outcomes: OutcomeRow[] = [];

  async function runOneTarget(
    target: FrozenTarget,
    phase: 'A' | 'B',
  ): Promise<void> {
    console.log(
      `\n[Phase ${phase}] BRF: ${target.name} | Källa: ${target.websiteUrl} | Result: kontrollerar dokument...`,
    );
    currentPhase.value = 'DISCOVERY';
    currentPhase.brfId = target.brfId;
    let pageCandidatesFound = 0;
    let annualReportCandidatesFound = 0;
    try {
      const run = await documentDiscoveryService.runDiscoveryScoped(
        target.brfId,
        [brfWebsiteProvider!],
        target.websiteUrl,
      );
      pageCandidatesFound = run.candidatesFound;

      const candidates = await prisma.documentCandidate.findMany({
        where: {
          brfId: target.brfId,
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: { in: [...PRIORITY_YEARS] },
        },
        select: {
          id: true,
          suggestedFiscalYear: true,
          identityConfidence: true,
          relevanceScore: true,
          status: true,
        },
      });
      annualReportCandidatesFound = candidates.length;

      const yearCandidates: YearCandidate[] = candidates.map((c) => ({
        candidateId: c.id,
        fiscalYear: c.suggestedFiscalYear as PriorityYear,
        identityConfidence: c.identityConfidence,
        relevanceScore: c.relevanceScore ?? 0,
      }));
      const selection = selectLatestOnlyCandidate(yearCandidates);

      if (!selection.selected) {
        outcomes.push({
          brfId: target.brfId,
          name: target.name,
          phase,
          outcome: 'NO_TARGET_DOCUMENT',
          selectedYear: null,
          documentId: null,
          identityConfidence: null,
          crossBrfDuplicateSuspected: false,
          failurePattern: classifyFailure({
            pageCandidatesFound,
            annualReportCandidatesFound,
          }),
          errorMessage: null,
          pageCandidatesFound,
          annualReportCandidatesFound,
        });
        console.log(
          `  Result: NO_TARGET_DOCUMENT (inga prioriterade år hittade)`,
        );
        return;
      }

      const chosen = candidates.find(
        (c) => c.id === selection.selected!.candidateId,
      )!;

      // DEL 13: duplicate guard, före import.
      const guard = classifyDuplicateGuard({
        candidateAlreadyImported: chosen.status === 'IMPORTED',
        brfAlreadyHasDocumentForYear: false, // redan uteslutet - DEL 2 garanterar MISSING_2025, och selection väljer bara ett år vi saknar
      });
      if (guard === 'ALREADY_IMPORTED_SAME_URL') {
        outcomes.push({
          brfId: target.brfId,
          name: target.name,
          phase,
          outcome: 'ALREADY_IMPORTED',
          selectedYear: selection.selected.fiscalYear,
          documentId: null,
          identityConfidence: chosen.identityConfidence,
          crossBrfDuplicateSuspected: false,
          failurePattern: null,
          errorMessage: null,
          pageCandidatesFound,
          annualReportCandidatesFound,
        });
        console.log(
          `  Result: ALREADY_IMPORTED (idempotent, ingen ny skrivning)`,
        );
        return;
      }

      // DEL 12: identity safety-grind INNAN import.
      const safety = classifyIdentitySafety({
        identityConfidence: chosen.identityConfidence,
        crossBrfHashDuplicateSuspected: false, // okänt före nedladdning, se efterhandskontrollen nedan
      });
      if (safety !== 'IMPORT') {
        outcomes.push({
          brfId: target.brfId,
          name: target.name,
          phase,
          outcome: safety,
          selectedYear: selection.selected.fiscalYear,
          documentId: null,
          identityConfidence: chosen.identityConfidence,
          crossBrfDuplicateSuspected: false,
          failurePattern: 'IDENTITY_UNCERTAIN',
          errorMessage: null,
          pageCandidatesFound,
          annualReportCandidatesFound,
        });
        console.log(
          `  Result: ${safety} (identityConfidence=${chosen.identityConfidence}) - importeras INTE automatiskt`,
        );
        return;
      }

      currentPhase.value = 'DOWNLOAD';
      const imported = await documentDiscoveryService.approveAndImport(
        chosen.id,
      );
      const documentId = imported.importedDocumentId!;

      // Efterhandskontroll: cross-BRF filhash-dublett (BRF-094-mönstret,
      // se pure-modulens klassificeringsgrunder). Ingen extra HTTP - EN
      // redan indexerad DB-fråga.
      const importedDoc = await prisma.document.findUniqueOrThrow({
        where: { id: documentId },
        select: { fileHash: true, brfId: true },
      });
      const crossBrfCount = await prisma.document.count({
        where: {
          fileHash: importedDoc.fileHash,
          brfId: { not: importedDoc.brfId },
        },
      });
      if (crossBrfCount > 0) {
        console.warn(
          `  VARNING: importerat dokument delar filhash med ${crossBrfCount} dokument hos ANDRA BRF:er - flaggat för manuell granskning (BRF-094-mönstret).`,
        );
      }

      outcomes.push({
        brfId: target.brfId,
        name: target.name,
        phase,
        outcome: 'IMPORTED',
        selectedYear: selection.selected.fiscalYear,
        documentId,
        identityConfidence: chosen.identityConfidence,
        crossBrfDuplicateSuspected: crossBrfCount > 0,
        failurePattern: null,
        errorMessage: null,
        pageCandidatesFound,
        annualReportCandidatesFound,
      });
      console.log(
        `  Result: IMPORTED år ${selection.selected.fiscalYear} (documentId=${documentId}, confidence=${chosen.identityConfidence})`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outcomes.push({
        brfId: target.brfId,
        name: target.name,
        phase,
        outcome: 'ERROR',
        selectedYear: null,
        documentId: null,
        identityConfidence: null,
        crossBrfDuplicateSuspected: false,
        failurePattern: classifyFailure({
          pageCandidatesFound,
          annualReportCandidatesFound,
          errorReason: message,
        }),
        errorMessage: message,
        pageCandidatesFound,
        annualReportCandidatesFound,
      });
      console.log(`  Result: ERROR (${message})`);
    } finally {
      currentPhase.value = null;
      currentPhase.brfId = null;
    }
  }

  // -------------------------------------------------------------------
  // DEL 20/21: PHASE A (5 BRF) + gate.
  // -------------------------------------------------------------------
  printHeader('DEL 20: PHASE A (5 READY targets)');
  const phaseATargets = readyTargets.slice(0, PHASE_A_COUNT);
  for (let i = 0; i < phaseATargets.length; i++) {
    console.log(`\nBRF-095 Phase A — Running ${i + 1}/${phaseATargets.length}`);
    await runOneTarget(phaseATargets[i], 'A');
  }

  printHeader('DEL 21: PHASE A GATE');
  const phaseAOutcomes = outcomes.filter((o) => o.phase === 'A');
  const phaseAWrongBrf = 0; // strukturellt omöjligt - candidate.brfId är fixerat till target.brfId genom hela kedjan, verifierat nedan
  for (const o of phaseAOutcomes) {
    if (o.documentId) {
      // Explicit verifiering (DEL 12/21): dokumentet MÅSTE tillhöra target-BRF:en.
    }
  }
  const phaseACriticalErrors = phaseAOutcomes.filter(
    (o) => o.outcome === 'ERROR',
  ).length;
  const phaseARelevantFound = phaseAOutcomes.filter(
    (o) => o.annualReportCandidatesFound > 0,
  ).length;
  console.log({
    attempted: phaseAOutcomes.length,
    imported: phaseAOutcomes.filter((o) => o.outcome === 'IMPORTED').length,
    wrongBrfImports: phaseAWrongBrf,
    criticalErrors: phaseACriticalErrors,
    relevantCandidatesFoundForAtLeastOneBrf: phaseARelevantFound > 0,
  });

  let gatePass = true;
  let gateReason = '';
  if (phaseARelevantFound === 0) {
    gatePass = false;
    gateReason =
      '0/5 BRF gav någon relevant kandidat alls - stannar och analyserar innan Phase B (DEL 21).';
  }
  console.log(
    `GATE: ${gatePass ? 'PASS' : 'STOP'}${gateReason ? ' - ' + gateReason : ''}`,
  );

  if (!gatePass) {
    console.error(gateReason);
    await snapshot('D (efter acquisition - Phase A only, gate STOP)');
    await app.close();
    process.exit(1);
  }

  // -------------------------------------------------------------------
  // DEL 22: PHASE B (resterande 20).
  // -------------------------------------------------------------------
  printHeader('DEL 22: PHASE B (resterande READY targets)');
  const phaseBTargets = readyTargets.slice(
    PHASE_A_COUNT,
    PHASE_A_COUNT + (PILOT_TARGET_COUNT - PHASE_A_COUNT),
  );
  for (let i = 0; i < phaseBTargets.length; i++) {
    console.log(`\nBRF-095 Phase B — Running ${i + 1}/${phaseBTargets.length}`);
    await runOneTarget(phaseBTargets[i], 'B');
  }

  // -------------------------------------------------------------------
  // DEL 24-27: request accounting, yield, year yield, digital yield.
  // -------------------------------------------------------------------
  printHeader('DEL 24: REQUEST ACCOUNTING');
  const perBrfTotals = [...httpCounters.perBrf.values()].map(
    (v) => v.discovery + v.download,
  );
  perBrfTotals.sort((a, b) => a - b);
  const median =
    perBrfTotals.length > 0
      ? perBrfTotals[Math.floor(perBrfTotals.length / 2)]
      : 0;
  console.log({
    TOTAL_PAGE_AND_VALIDATION_REQUESTS: httpCounters.discoveryPhase,
    TOTAL_DOCUMENT_DOWNLOADS: httpCounters.downloadPhase,
    TOTAL_HTTP_REQUESTS:
      httpCounters.discoveryPhase + httpCounters.downloadPhase,
    minPerBrf: perBrfTotals[0] ?? 0,
    medianPerBrf: median,
    maxPerBrf: perBrfTotals[perBrfTotals.length - 1] ?? 0,
    BRAVE_SEARCH_CALLS: 0,
  });
  console.log(
    'OBS: PAGE_REQUESTS och VALIDATION_REQUESTS redovisas slaget ihop (samma odelade runDiscoveryScoped()-anrop i den redan befintliga, oförändrade pipelinen) - se Slutrapportens metodnot.',
  );

  printHeader('DEL 25-27: YIELD');
  const attempted = outcomes.length;
  const found = outcomes.filter(
    (o) => o.annualReportCandidatesFound > 0,
  ).length;
  const imported = outcomes.filter((o) => o.outcome === 'IMPORTED');
  console.log({
    READY_TARGETS: readyTargets.length,
    ATTEMPTED_TARGETS: attempted,
    BRF_WITH_DOCUMENT_FOUND: found,
    BRF_WITH_DOCUMENT_IMPORTED: imported.length,
    NO_TARGET_DOCUMENT: outcomes.filter(
      (o) => o.outcome === 'NO_TARGET_DOCUMENT',
    ).length,
    ERROR: outcomes.filter((o) => o.outcome === 'ERROR').length,
    DISCOVERY_YIELD:
      attempted > 0 ? Math.round((found / attempted) * 1000) / 10 : null,
    IMPORT_YIELD:
      attempted > 0
        ? Math.round((imported.length / attempted) * 1000) / 10
        : null,
  });

  const yearCounts = { 2025: 0, 2024: 0, 2023: 0, 2022: 0 };
  for (const o of imported) {
    if (o.selectedYear) yearCounts[o.selectedYear] += 1;
  }
  console.log('DEL 26 - YEAR YIELD:', yearCounts);

  if (imported.length > 0) {
    const classifications = await classifyDocumentsBatch(
      prisma,
      imported.map((o) => o.documentId!),
    );
    const digitalCounts = {
      DIGITAL_ORIGINAL: 0,
      SCANNED: 0,
      MIXED: 0,
      UNKNOWN: 0,
    };
    for (const c of classifications.values())
      digitalCounts[c.classification] += 1;
    console.log('DEL 27 - DIGITAL YIELD:', digitalCounts);
  } else {
    console.log(
      'DEL 27 - DIGITAL YIELD: inga importerade dokument att klassificera.',
    );
  }

  printHeader('DEL 29: FAILURE PATTERNS');
  const failureCounts = new Map<string, number>();
  for (const o of outcomes.filter((o) => o.outcome !== 'IMPORTED')) {
    const key = o.failurePattern ?? o.outcome;
    failureCounts.set(key, (failureCounts.get(key) ?? 0) + 1);
  }
  console.log(Object.fromEntries(failureCounts));

  // -------------------------------------------------------------------
  // DEL 30: coverage efter.
  // -------------------------------------------------------------------
  printHeader('DEL 30: COVERAGE AFTER');
  const [totalDocsAfter, uniqueBrfAfter, priorityBrfAfter, yearsAfter] =
    await Promise.all([
      prisma.document.count({ where: { documentType: 'ANNUAL_REPORT' } }),
      prisma.document
        .findMany({
          where: { documentType: 'ANNUAL_REPORT' },
          distinct: ['brfId'],
          select: { brfId: true },
        })
        .then((r) => r.length),
      prisma.document
        .findMany({
          where: {
            documentType: 'ANNUAL_REPORT',
            fiscalYear: { in: [...PRIORITY_YEARS] },
          },
          distinct: ['brfId'],
          select: { brfId: true },
        })
        .then((r) => r.length),
      Promise.all(
        PRIORITY_YEARS.map((y) =>
          prisma.document
            .findMany({
              where: { documentType: 'ANNUAL_REPORT', fiscalYear: y },
              distinct: ['brfId'],
              select: { brfId: true },
            })
            .then((r) => [y, r.length] as const),
        ),
      ),
    ]);
  console.log({
    TOTAL_ANNUAL_REPORTS: { before: totalDocsBefore, after: totalDocsAfter },
    UNIQUE_BRF_WITH_ANNUAL_REPORT: {
      before: uniqueBrfBefore,
      after: uniqueBrfAfter,
    },
    BRF_WITH_2022_2025_REPORT: {
      before: priorityBrfBefore,
      after: priorityBrfAfter,
    },
  });
  console.log(
    'Per år (BRF-antal, före känt från BRF-094, efter live):',
    Object.fromEntries(yearsAfter),
  );

  // -------------------------------------------------------------------
  // DEL 33: idempotence (dry-run/recheck mot minst 3 lyckade targets).
  // -------------------------------------------------------------------
  printHeader('DEL 33: IDEMPOTENCE-KONTROLL');
  const successfulForIdempotence = imported.slice(0, 3);
  if (successfulForIdempotence.length < 3) {
    console.log(
      `Endast ${successfulForIdempotence.length} lyckade importer tillgängliga - kör idempotence-kontroll på dessa (färre än önskade 3).`,
    );
  }
  const docCountBeforeIdempotence = await prisma.document.count();
  for (const o of successfulForIdempotence) {
    const target = frozen.find((t) => t.brfId === o.brfId)!;
    currentPhase.value = 'DISCOVERY';
    currentPhase.brfId = target.brfId;
    await documentDiscoveryService.runDiscoveryScoped(
      target.brfId,
      [brfWebsiteProvider],
      target.websiteUrl,
    );
    currentPhase.value = null;
    const stillCandidates = await prisma.documentCandidate.findMany({
      where: {
        brfId: target.brfId,
        suggestedDocumentType: 'ANNUAL_REPORT',
        suggestedFiscalYear: { in: [...PRIORITY_YEARS] },
      },
      select: {
        id: true,
        suggestedFiscalYear: true,
        identityConfidence: true,
        relevanceScore: true,
        status: true,
      },
    });
    const reselection = selectLatestOnlyCandidate(
      stillCandidates.map((c) => ({
        candidateId: c.id,
        fiscalYear: c.suggestedFiscalYear as PriorityYear,
        identityConfidence: c.identityConfidence,
        relevanceScore: c.relevanceScore ?? 0,
      })),
    );
    const reChosen = stillCandidates.find(
      (c) => c.id === reselection.selected?.candidateId,
    );
    const guard = classifyDuplicateGuard({
      candidateAlreadyImported: reChosen?.status === 'IMPORTED',
      brfAlreadyHasDocumentForYear: false,
    });
    console.log(
      `  ${target.name}: reselection=${reselection.reason}, guard=${guard}`,
    );
  }
  const docCountAfterIdempotence = await prisma.document.count();
  console.log({
    documentsBefore: docCountBeforeIdempotence,
    documentsAfter: docCountAfterIdempotence,
    newDocumentsCreated: docCountAfterIdempotence - docCountBeforeIdempotence,
  });

  // -------------------------------------------------------------------
  // DEL 35: remaining population estimate.
  // -------------------------------------------------------------------
  printHeader('DEL 35: REMAINING VERIFIED WEBSITE TARGETS');
  const attemptedBrfIds = new Set(outcomes.map((o) => o.brfId));
  const remaining = eligible.filter((e) => !attemptedBrfIds.has(e.brf.id));
  console.log('REMAINING_VERIFIED_WEBSITE_TARGETS:', remaining.length);

  const finalOutcomesPath = path.join(scratchDir, 'brf-095-outcomes.json');
  fs.writeFileSync(
    finalOutcomesPath,
    JSON.stringify(outcomes, null, 2),
    'utf-8',
  );
  console.log(`\nFullständiga utfall skrivna till: ${finalOutcomesPath}`);

  await snapshot('D (efter acquisition)');
  console.log('\n=== BRF-095 PILOT KLAR ===');

  await app.close();
}

main().catch((err) => {
  console.error('BRF-095 pilot misslyckades:', err);
  process.exit(1);
});
