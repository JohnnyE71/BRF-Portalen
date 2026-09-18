import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyBrfActivity } from '../../brf/brf-activity-classification';
import { classifyDocumentsBatch } from '../../documents/document-classification-batch';
import { resolveProvenanceForDocuments } from '../../documents/document-provenance-batch';
import { resolveContactProvenanceForRecords } from '../../external-sources/board-contact-provenance';
import { isBrowsableUrl } from '../../external-sources/board-contact-provenance';
import {
  AcquisitionTier,
  bucketFiscalYear,
  classifyDocumentDuplicates,
  classifyProvenanceGap,
  classifyReportRecency,
  classifySourceConfidence,
  classifyUnknownYearDocument,
  computeAcquisitionTier,
  computePriorityCoverage,
  computeYearCoverage,
  computeYearDistribution,
  extractPlausibleYearsFromText,
  GAP_GROUP_LABEL,
  LATEST_GROUP_LABEL,
  PRIORITY_YEARS,
  PriorityYear,
  RecencyGroup,
  simulateEarlyStopQueries,
  SourceConfidence,
} from '../annual-report-coverage-analysis';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * BRF-094: READ-ONLY audit/rapport-script för årsredovisningstäckning och
 * nästa acquisition-strategi. 0 DB-writes, 0 externa anrop (Bolagsverket/
 * SCB/Brave/SvenskBRF/crawl/OCR/extraction), 0 migrationer. All logik som
 * faktiskt KLASSIFICERAR/AGGREGERAR ligger i den separata, rena
 * `../annual-report-coverage-analysis.ts` (BRF-084A-regeln: en
 * `.pilot.cli.ts`-fil exporterar ALDRIG testbar logik för import - se den
 * filens header). Denna fil gör ENDAST: hämta data via Prisma, mappa den
 * till indataformerna de rena funktionerna förväntar, skriv ut rapporten.
 *
 * Körs via: npx ts-node -r tsconfig-paths/register src/document-discovery/pilot/annual-report-coverage-audit.pilot.cli.ts
 * (eller motsvarande redan etablerat sätt att köra .pilot.cli.ts-filer i detta projekt).
 */

function pct(part: number, total: number): string {
  if (total === 0) return 'N/A (0 i nämnare)';
  return `${(Math.round((part / total) * 1000) / 10).toFixed(1)}%`;
}

function printHeader(title: string) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

interface BrfRow {
  id: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  website: string | null;
  managingAgentId: string | null;
  status: string | null;
}

interface AnnualReportDoc {
  id: string;
  brfId: string;
  fiscalYear: number | null;
  fileHash: string;
  title: string;
  originalFileName: string;
  sourceId: string | null;
  source: {
    type: string;
    url: string | null;
    discoveryPageUrl: string | null;
    capturedAt: Date | null;
  } | null;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const scratchDir =
    process.env.BRF094_OUTPUT_DIR ??
    path.join(process.cwd(), '..', 'BRF-094-output');
  try {
    fs.mkdirSync(scratchDir, { recursive: true });
  } catch {
    /* best-effort - console-output är den auktoritativa rapporten */
  }

  console.log(
    '=== SPRINT BRF-094: ANNUAL REPORT COVERAGE AUDIT (READ-ONLY) ===',
  );
  console.log('Körningstidpunkt:', new Date().toISOString());

  // ---------------------------------------------------------------------
  // DEL 0: baseline-snapshot (räknas här, jämförs manuellt efter körning
  // om ett "efter"-snapshot behövs - detta script gör INGA writes, så en
  // andra körning av SAMMA script är i sig redan before/after-beviset).
  // ---------------------------------------------------------------------
  printHeader('DEL 0: BASELINE SNAPSHOT');
  const [
    brfCount,
    documentCount,
    documentTextCount,
    extractedFindingCount,
    sourceCount,
    sourceReferenceCount,
    brfFieldEvidenceCount,
    boardMemberCount,
    brfContactCount,
    agreementCount,
    agreementServiceCount,
    municipalityCount,
    ocrRunningCount,
  ] = await Promise.all([
    prisma.brf.count(),
    prisma.document.count(),
    prisma.documentText.count(),
    prisma.extractedFinding.count(),
    prisma.source.count(),
    prisma.sourceReference.count(),
    prisma.brfFieldEvidence.count(),
    prisma.boardMember.count(),
    prisma.brfContact.count(),
    prisma.agreement.count(),
    prisma.agreementService.count(),
    prisma.municipality.count(),
    prisma.document.count({ where: { status: 'OCR_RUNNING' } }),
  ]);
  console.log({
    Brf: brfCount,
    Document: documentCount,
    DocumentText: documentTextCount,
    ExtractedFinding: extractedFindingCount,
    Source: sourceCount,
    SourceReference: sourceReferenceCount,
    BrfFieldEvidence: brfFieldEvidenceCount,
    BoardMember: boardMemberCount,
    BrfContact: brfContactCount,
    Agreement: agreementCount,
    AgreementService: agreementServiceCount,
    Municipality: municipalityCount,
    OCR_RUNNING: ocrRunningCount,
  });

  // ---------------------------------------------------------------------
  // DEL 1: document population.
  // ---------------------------------------------------------------------
  printHeader('DEL 1: DOCUMENT POPULATION');
  const byType = await prisma.document.groupBy({
    by: ['documentType'],
    _count: { _all: true },
  });
  console.log('TOTAL_DOCUMENTS:', documentCount);
  console.log('Fördelning per document type:');
  for (const row of byType) {
    console.log(`  ${row.documentType}: ${row._count._all}`);
  }
  const uniqueBrfWithAnyDocument = await prisma.document.findMany({
    distinct: ['brfId'],
    select: { brfId: true },
  });
  const uniqueBrfWithAnnualReport = await prisma.document.findMany({
    where: { documentType: 'ANNUAL_REPORT' },
    distinct: ['brfId'],
    select: { brfId: true },
  });
  console.log('UNIQUE_BRF_WITH_ANY_DOCUMENT:', uniqueBrfWithAnyDocument.length);
  console.log(
    'UNIQUE_BRF_WITH_ANNUAL_REPORT:',
    uniqueBrfWithAnnualReport.length,
  );

  // ---------------------------------------------------------------------
  // Grunddata: samtliga Brf + samtliga ANNUAL_REPORT-dokument (fullt
  // batchat - INGEN fråga per BRF/dokument nedanför).
  // ---------------------------------------------------------------------
  const [allBrf, bolagsverketSnapshots, annualReports] = await Promise.all([
    prisma.brf.findMany({
      select: {
        id: true,
        name: true,
        organisationNumber: true,
        municipality: true,
        website: true,
        managingAgentId: true,
        status: true,
      },
    }) as Promise<BrfRow[]>,
    prisma.bolagsverketOrganisation.findMany({
      select: { brfId: true, status: true },
    }),
    prisma.document.findMany({
      where: { documentType: 'ANNUAL_REPORT' },
      select: {
        id: true,
        brfId: true,
        fiscalYear: true,
        fileHash: true,
        title: true,
        originalFileName: true,
        sourceId: true,
        source: {
          select: {
            type: true,
            url: true,
            discoveryPageUrl: true,
            capturedAt: true,
          },
        },
      },
    }) as Promise<AnnualReportDoc[]>,
  ]);

  const activityByBrf = new Map<
    string,
    'VERIFIED_ACTIVE' | 'VERIFIED_INACTIVE' | 'UNKNOWN'
  >();
  {
    const snapshotByBrf = new Map(
      bolagsverketSnapshots.map((s) => [s.brfId, s]),
    );
    for (const brf of allBrf) {
      activityByBrf.set(
        brf.id,
        classifyBrfActivity({ snapshot: snapshotByBrf.get(brf.id) ?? null })
          .status,
      );
    }
  }
  // Primär "aktiv"-definition för DENNA sprints denominator/prioritering:
  // Brf.status===null (2150/2152 rader) - se pure-modulens header och
  // Slutrapport-DEL 3 för varför detta (INTE den striktare, Bolagsverket-
  // snapshot-baserade classifyBrfActivity() som bara täcker den delmängd
  // som faktiskt har en snapshot) valdes som huvudmått.
  const isActiveByStatusField = new Map(
    allBrf.map((b) => [b.id, b.status === null]),
  );
  const knownInactiveBrf = allBrf.filter((b) => b.status !== null);

  const reportsByBrf = new Map<string, AnnualReportDoc[]>();
  for (const doc of annualReports) {
    const list = reportsByBrf.get(doc.brfId) ?? [];
    list.push(doc);
    reportsByBrf.set(doc.brfId, list);
  }

  const recencyByBrf = new Map<string, RecencyGroup>();
  for (const brf of allBrf) {
    const reports = reportsByBrf.get(brf.id) ?? [];
    recencyByBrf.set(
      brf.id,
      classifyReportRecency(reports.map((r) => r.fiscalYear)),
    );
  }

  // ---------------------------------------------------------------------
  // DEL 2: year distribution.
  // ---------------------------------------------------------------------
  printHeader('DEL 2: ANNUAL REPORT YEAR DISTRIBUTION');
  const yearDist = computeYearDistribution(
    annualReports.map((d) => ({ brfId: d.brfId, fiscalYear: d.fiscalYear })),
  );
  for (const entry of yearDist) {
    console.log(
      `  ${entry.bucket}: documents=${entry.documents} uniqueBrfs=${entry.uniqueBrfs}`,
    );
  }

  // ---------------------------------------------------------------------
  // DEL 3: coverage mot HELA respektive AKTIVA BRF-registret.
  // ---------------------------------------------------------------------
  printHeader('DEL 3: COVERAGE MOT BRF-REGISTRET (2025/2024/2023/2022)');
  console.log(
    `Denominator-semantik: ALL = samtliga ${brfCount} Brf-rader (inkl. de ${knownInactiveBrf.length} kända avregistrerade). ACTIVE = Brf.status IS NULL (${[...isActiveByStatusField.values()].filter(Boolean).length} rader).`,
  );
  for (const year of PRIORITY_YEARS) {
    const brfIdsWithYear = new Set(
      annualReports.filter((d) => d.fiscalYear === year).map((d) => d.brfId),
    );
    const activeBrf = allBrf.filter((b) => isActiveByStatusField.get(b.id));
    const allResult = computeYearCoverage(
      year,
      allBrf.length,
      allBrf.filter((b) => brfIdsWithYear.has(b.id)).length,
    );
    const activeResult = computeYearCoverage(
      year,
      activeBrf.length,
      activeBrf.filter((b) => brfIdsWithYear.has(b.id)).length,
    );
    console.log(
      `  ${year}: ALL -> ${allResult.brfWithReport}/${allResult.totalBrf} (${allResult.coveragePercent}%) | ACTIVE -> ${activeResult.brfWithReport}/${activeResult.totalBrf} (${activeResult.coveragePercent}%)`,
    );
  }

  // ---------------------------------------------------------------------
  // DEL 4: latest report coverage.
  // ---------------------------------------------------------------------
  printHeader('DEL 4: LATEST REPORT COVERAGE');
  const latestGroupCounts = new Map<string, number>();
  for (const group of recencyByBrf.values()) {
    const label = LATEST_GROUP_LABEL[group];
    latestGroupCounts.set(label, (latestGroupCounts.get(label) ?? 0) + 1);
  }
  for (const [label, count] of latestGroupCounts) {
    console.log(`  ${label}: ${count} (${pct(count, allBrf.length)})`);
  }

  // ---------------------------------------------------------------------
  // DEL 5: priority coverage.
  // ---------------------------------------------------------------------
  printHeader('DEL 5: PRIORITY COVERAGE (2022-2025)');
  const priorityCoverage = computePriorityCoverage([...recencyByBrf.values()]);
  console.log(priorityCoverage);

  // ---------------------------------------------------------------------
  // DEL 9-11 förberedelse: provenance + discoveryMethod per dokument.
  // ---------------------------------------------------------------------
  const documentsForProvenance = annualReports.map((d) => ({
    id: d.id,
    brfId: d.brfId,
    uploadedAt: d.source?.capturedAt ?? new Date(0),
    source: d.source,
  }));
  const provenanceByDoc = await resolveProvenanceForDocuments(
    prisma,
    documentsForProvenance,
  );
  const allCandidates = await prisma.documentCandidate.findMany({
    select: {
      importedDocumentId: true,
      brfId: true,
      url: true,
      sourcePageUrl: true,
      discoveryMethod: true,
      discoveredAt: true,
      suggestedFiscalYear: true,
      status: true,
    },
    orderBy: { discoveredAt: 'asc' },
  });
  const discoveryMethodByDoc = new Map<string, string>();
  const suggestedYearsByDoc = new Map<string, Set<number>>();
  for (const c of allCandidates) {
    if (!c.importedDocumentId) continue;
    if (!discoveryMethodByDoc.has(c.importedDocumentId)) {
      discoveryMethodByDoc.set(c.importedDocumentId, c.discoveryMethod);
    }
    if (c.suggestedFiscalYear !== null) {
      const set = suggestedYearsByDoc.get(c.importedDocumentId) ?? new Set();
      set.add(c.suggestedFiscalYear);
      suggestedYearsByDoc.set(c.importedDocumentId, set);
    }
  }

  const digitalClassByDoc = await classifyDocumentsBatch(
    prisma,
    annualReports.map((d) => d.id),
  );

  // ---------------------------------------------------------------------
  // DEL 6: coverage matrix per BRF (skrivs till lokal fil, INGEN DB-write).
  // ---------------------------------------------------------------------
  printHeader('DEL 6: COVERAGE MATRIX PER BRF (skrivs till lokal fil)');

  // ExternalSourceCandidate (verifierad webbplats, DEL 12) + BoardMember/
  // BrfContact-provenance (DEL 14) + MANAGING_AGENT-kontakt-URL (DEL 15).
  const websiteCandidates = await prisma.externalSourceCandidate.findMany({
    where: { kind: 'BRF_WEBSITE' },
    select: { brfId: true, status: true },
  });
  const verifiedWebsiteBrfIds = new Set(
    websiteCandidates
      .filter((c) => c.status === 'APPROVED' || c.status === 'SAME_AS_CURRENT')
      .map((c) => c.brfId),
  );

  const [boardMembers, brfContacts] = await Promise.all([
    prisma.boardMember.findMany({
      select: {
        id: true,
        brfId: true,
        verificationStatus: true,
        documentId: true,
        sourceReference: {
          select: {
            source: { select: { type: true, url: true, capturedAt: true } },
          },
        },
      },
    }),
    prisma.brfContact.findMany({
      select: {
        id: true,
        brfId: true,
        category: true,
        contactUrl: true,
        managingAgentId: true,
        verificationStatus: true,
        documentId: true,
        sourceReference: {
          select: {
            source: { select: { type: true, url: true, capturedAt: true } },
          },
        },
      },
    }),
  ]);
  const boardProvenance = await resolveContactProvenanceForRecords(
    prisma,
    boardMembers,
  );
  const contactProvenance = await resolveContactProvenanceForRecords(
    prisma,
    brfContacts,
  );

  const boardWebsiteSourceBrfIds = new Set<string>();
  for (const bm of boardMembers) {
    const prov = boardProvenance.get(bm.id);
    if (
      prov?.resolution === 'EXACT_SOURCE' &&
      prov.sourceType === 'WEBSITE' &&
      bm.documentId === null
    ) {
      boardWebsiteSourceBrfIds.add(bm.brfId);
    }
  }
  const contactWebsiteSourceBrfIds = new Set<string>();
  const managingAgentUrlBrfIds = new Set<string>();
  const managingAgentKnownBrfIds = new Set<string>();
  for (const bc of brfContacts) {
    const prov = contactProvenance.get(bc.id);
    if (
      prov?.resolution === 'EXACT_SOURCE' &&
      prov.sourceType === 'WEBSITE' &&
      bc.documentId === null
    ) {
      contactWebsiteSourceBrfIds.add(bc.brfId);
    }
    if (bc.category === 'MANAGING_AGENT') {
      managingAgentKnownBrfIds.add(bc.brfId);
      if (isBrowsableUrl(bc.contactUrl)) {
        managingAgentUrlBrfIds.add(bc.brfId);
      }
    }
  }
  for (const brf of allBrf) {
    if (brf.managingAgentId !== null) managingAgentKnownBrfIds.add(brf.id);
  }
  const managementMentionRows = await prisma.extractedFinding.findMany({
    where: { findingType: 'MANAGEMENT_COMPANY_MENTION' },
    select: { brfId: true },
    distinct: ['brfId'],
  });
  for (const r of managementMentionRows) managingAgentKnownBrfIds.add(r.brfId);

  // "Exakt tidigare dokumentkälla" (DEL 13) - minst ETT ANNUAL_REPORT-
  // dokument vars resolvade proveniens ger en klickbar URL (direkt eller
  // discovery-sida), oavsett om det dokumentet redan täcker ett
  // prioriterat år eller ej.
  const exactDocumentSourceBrfIds = new Set<string>();
  for (const doc of annualReports) {
    const prov = provenanceByDoc.get(doc.id);
    if (
      isBrowsableUrl(prov?.directDocumentUrl) ||
      isBrowsableUrl(prov?.discoveryPageUrl)
    ) {
      exactDocumentSourceBrfIds.add(doc.brfId);
    }
  }

  interface MatrixRow {
    brfId: string;
    name: string;
    orgnr: string | null;
    municipality: string | null;
    activityStatus: string;
    has2025: boolean;
    has2024: boolean;
    has2023: boolean;
    has2022: boolean;
    latestReportYear: number | null;
    annualReportCount: number;
    hasOlderReport: boolean;
    hasUnknownYearReport: boolean;
    websiteKnown: boolean;
    websiteVerified: boolean;
    documentSourceKnown: boolean;
    managementAgentKnown: boolean;
    boardSourceKnown: boolean;
    contactSourceKnown: boolean;
    sourceConfidence: SourceConfidence;
    acquisitionTier: AcquisitionTier | null;
    excludedReason: 'INACTIVE' | 'COMPLETE' | null;
  }

  const matrix: MatrixRow[] = allBrf.map((brf) => {
    const reports = reportsByBrf.get(brf.id) ?? [];
    const years = reports.map((r) => r.fiscalYear);
    const has = (y: PriorityYear) => years.includes(y);
    const knownYears = years.filter((y): y is number => y !== null);
    const latestReportYear =
      knownYears.length > 0 ? Math.max(...knownYears) : null;
    const hasOlderReport = knownYears.some((y) => y < 2022);
    const hasUnknownYearReport = years.some((y) => y === null);

    const sourceConf = classifySourceConfidence({
      hasExactPriorDocumentSource: exactDocumentSourceBrfIds.has(brf.id),
      hasVerifiedOfficialWebsite: verifiedWebsiteBrfIds.has(brf.id),
      hasBoardOrContactWebsiteSource:
        boardWebsiteSourceBrfIds.has(brf.id) ||
        contactWebsiteSourceBrfIds.has(brf.id),
      hasManagingAgentUrlSource: managingAgentUrlBrfIds.has(brf.id),
      hasAnyOtherStoredUrl: brf.website !== null,
    });
    const tierResult = computeAcquisitionTier({
      isActive: isActiveByStatusField.get(brf.id) ?? true,
      missing2025: !has(2025),
      missing2024: !has(2024),
      missing2023: !has(2023),
      missing2022: !has(2022),
      sourceConfidence: sourceConf,
    });

    return {
      brfId: brf.id,
      name: brf.name,
      orgnr: brf.organisationNumber,
      municipality: brf.municipality,
      activityStatus: activityByBrf.get(brf.id) ?? 'UNKNOWN',
      has2025: has(2025),
      has2024: has(2024),
      has2023: has(2023),
      has2022: has(2022),
      latestReportYear,
      annualReportCount: reports.length,
      hasOlderReport,
      hasUnknownYearReport,
      websiteKnown: brf.website !== null,
      websiteVerified: verifiedWebsiteBrfIds.has(brf.id),
      documentSourceKnown: exactDocumentSourceBrfIds.has(brf.id),
      managementAgentKnown: managingAgentKnownBrfIds.has(brf.id),
      boardSourceKnown: boardWebsiteSourceBrfIds.has(brf.id),
      contactSourceKnown: contactWebsiteSourceBrfIds.has(brf.id),
      sourceConfidence: sourceConf,
      acquisitionTier: tierResult.tier,
      excludedReason: tierResult.excludedReason,
    };
  });
  const matrixPath = path.join(scratchDir, 'brf-094-coverage-matrix.json');
  try {
    fs.writeFileSync(matrixPath, JSON.stringify(matrix, null, 2), 'utf-8');
    console.log(
      `Fullständig matris (${matrix.length} BRF) skriven till: ${matrixPath}`,
    );
  } catch (err) {
    console.log(
      `VARNING: kunde inte skriva matrisfilen (${err instanceof Error ? err.message : String(err)}) - ingen DB-påverkan, endast lokal filskrivning misslyckades.`,
    );
  }

  // ---------------------------------------------------------------------
  // DEL 7: gap patterns (samma partition som DEL 4, andra etiketter).
  // ---------------------------------------------------------------------
  printHeader('DEL 7: GAP PATTERNS');
  const gapGroupCounts = new Map<string, number>();
  for (const group of recencyByBrf.values()) {
    const label = GAP_GROUP_LABEL[group];
    gapGroupCounts.set(label, (gapGroupCounts.get(label) ?? 0) + 1);
  }
  for (const [label, count] of gapGroupCounts) {
    console.log(`  ${label}: ${count}`);
  }

  // ---------------------------------------------------------------------
  // DEL 8: municipality distribution.
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 8: MUNICIPALITY DISTRIBUTION (topp 15 efter population, topp 15 efter gap)',
  );
  interface MuniAgg {
    municipality: string;
    total: number;
    withAny: number;
    with2025: number;
    with2024: number;
    with2023: number;
    with2022: number;
    withPriority: number;
    noReport: number;
  }
  const muniMap = new Map<string, MuniAgg>();
  for (const row of matrix) {
    const key = row.municipality ?? '(okänd kommun)';
    const agg = muniMap.get(key) ?? {
      municipality: key,
      total: 0,
      withAny: 0,
      with2025: 0,
      with2024: 0,
      with2023: 0,
      with2022: 0,
      withPriority: 0,
      noReport: 0,
    };
    agg.total += 1;
    if (row.annualReportCount > 0) agg.withAny += 1;
    if (row.has2025) agg.with2025 += 1;
    if (row.has2024) agg.with2024 += 1;
    if (row.has2023) agg.with2023 += 1;
    if (row.has2022) agg.with2022 += 1;
    if (row.has2025 || row.has2024 || row.has2023 || row.has2022)
      agg.withPriority += 1;
    if (row.annualReportCount === 0) agg.noReport += 1;
    muniMap.set(key, agg);
  }
  const muniList = [...muniMap.values()];
  console.log('-- Störst population --');
  for (const m of [...muniList]
    .sort((a, b) => b.total - a.total)
    .slice(0, 15)) {
    console.log(
      `  ${m.municipality}: total=${m.total} withPriority=${m.withPriority} (${pct(m.withPriority, m.total)}) noReport=${m.noReport}`,
    );
  }
  console.log('-- Störst absolut gap (noReport) --');
  for (const m of [...muniList]
    .sort((a, b) => b.noReport - a.noReport)
    .slice(0, 15)) {
    console.log(
      `  ${m.municipality}: noReport=${m.noReport} av total=${m.total} (${pct(m.noReport, m.total)})`,
    );
  }

  // ---------------------------------------------------------------------
  // DEL 9-11: source performance / quality / recency.
  // ---------------------------------------------------------------------
  printHeader('DEL 9-11: SOURCE PERFORMANCE / QUALITY / RECENCY');
  interface SourceAgg {
    source: string;
    documents: number;
    brfIds: Set<string>;
    y2025: number;
    y2024: number;
    y2023: number;
    y2022: number;
    older: number;
    unknown: number;
    digital: number;
    scanned: number;
    mixed: number;
    unknownClass: number;
  }
  const sourceMap = new Map<string, SourceAgg>();
  for (const doc of annualReports) {
    const source = discoveryMethodByDoc.get(doc.id) ?? 'UNKNOWN';
    const agg = sourceMap.get(source) ?? {
      source,
      documents: 0,
      brfIds: new Set<string>(),
      y2025: 0,
      y2024: 0,
      y2023: 0,
      y2022: 0,
      older: 0,
      unknown: 0,
      digital: 0,
      scanned: 0,
      mixed: 0,
      unknownClass: 0,
    };
    agg.documents += 1;
    agg.brfIds.add(doc.brfId);
    const bucket = bucketFiscalYear(doc.fiscalYear);
    if (bucket === '2025') agg.y2025 += 1;
    else if (bucket === '2024') agg.y2024 += 1;
    else if (bucket === '2023') agg.y2023 += 1;
    else if (bucket === '2022') agg.y2022 += 1;
    else if (bucket === 'UNKNOWN') agg.unknown += 1;
    else agg.older += 1;
    const cls = digitalClassByDoc.get(doc.id)?.classification ?? 'UNKNOWN';
    if (cls === 'DIGITAL_ORIGINAL') agg.digital += 1;
    else if (cls === 'SCANNED') agg.scanned += 1;
    else if (cls === 'MIXED') agg.mixed += 1;
    else agg.unknownClass += 1;
    sourceMap.set(source, agg);
  }
  for (const agg of [...sourceMap.values()].sort(
    (a, b) => b.documents - a.documents,
  )) {
    const recentPct = pct(agg.y2025 + agg.y2024, agg.documents);
    const priorityPct = pct(
      agg.y2025 + agg.y2024 + agg.y2023 + agg.y2022,
      agg.documents,
    );
    const digitalPct = pct(agg.digital, agg.documents);
    console.log(
      `  ${agg.source}: documents=${agg.documents} uniqueBrfs=${agg.brfIds.size} | 2025=${agg.y2025} 2024=${agg.y2024} 2023=${agg.y2023} 2022=${agg.y2022} older=${agg.older} unknown=${agg.unknown} | 2025_2024%=${recentPct} 2022_2025%=${priorityPct} | DIGITAL=${agg.digital}(${digitalPct}) SCANNED=${agg.scanned} MIXED=${agg.mixed} UNKNOWN_CLASS=${agg.unknownClass}`,
    );
  }
  console.log(
    'OBS (DEL 10): en källa med FÅ dokument men hög digital-andel är INTE automatiskt en bättre acquisition-källa - se yield (documents/uniqueBrfs) separat ovan.',
  );

  // ---------------------------------------------------------------------
  // DEL 12: verified website opportunity.
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 12: VERIFIED WEBSITE OPPORTUNITY (missing priority year + verifierad webbplats)',
  );
  const websiteOpportunity = {
    MISSING_2025_WITH_VERIFIED_WEBSITE: matrix.filter(
      (r) => !r.has2025 && r.websiteVerified,
    ).length,
    MISSING_2024_WITH_VERIFIED_WEBSITE: matrix.filter(
      (r) => !r.has2024 && r.websiteVerified,
    ).length,
    MISSING_2023_WITH_VERIFIED_WEBSITE: matrix.filter(
      (r) => !r.has2023 && r.websiteVerified,
    ).length,
    MISSING_2022_WITH_VERIFIED_WEBSITE: matrix.filter(
      (r) => !r.has2022 && r.websiteVerified,
    ).length,
    NO_2022_2025_REPORT_WITH_VERIFIED_WEBSITE: matrix.filter(
      (r) =>
        !r.has2025 &&
        !r.has2024 &&
        !r.has2023 &&
        !r.has2022 &&
        r.websiteVerified,
    ).length,
  };
  console.log(websiteOpportunity);

  // ---------------------------------------------------------------------
  // DEL 13: known document source opportunity.
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 13: KNOWN DOCUMENT SOURCE OPPORTUNITY (äldre rapport finns + återanvändbar källa)',
  );
  const olderPlusReusable = matrix.filter(
    (r) =>
      r.annualReportCount > 0 &&
      !r.has2025 &&
      !r.has2024 &&
      !r.has2023 &&
      !r.has2022 &&
      r.documentSourceKnown,
  );
  console.log(
    'BRF_WITH_OLDER_REPORT_AND_REUSABLE_SOURCE:',
    olderPlusReusable.length,
  );
  const bySourceForOlder = new Map<string, number>();
  for (const row of olderPlusReusable) {
    const reports = reportsByBrf.get(row.brfId) ?? [];
    const primaryDoc = reports.sort(
      (a, b) => (b.fiscalYear ?? 0) - (a.fiscalYear ?? 0),
    )[0];
    const source = primaryDoc
      ? (discoveryMethodByDoc.get(primaryDoc.id) ?? 'UNKNOWN')
      : 'UNKNOWN';
    bySourceForOlder.set(source, (bySourceForOlder.get(source) ?? 0) + 1);
  }
  console.log('Fördelning per källa:', Object.fromEntries(bySourceForOlder));

  // ---------------------------------------------------------------------
  // DEL 14: board/contact source opportunity.
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 14: BOARD/CONTACT SOURCE OPPORTUNITY (gap-BRF med webbkälla via styrelse/kontakt)',
  );
  const gapBrfIds = new Set(
    matrix
      .filter((r) => !r.has2025 && !r.has2024 && !r.has2023 && !r.has2022)
      .map((r) => r.brfId),
  );
  const gapWithBoardWebsite = [...boardWebsiteSourceBrfIds].filter((id) =>
    gapBrfIds.has(id),
  );
  const gapWithContactWebsite = [...contactWebsiteSourceBrfIds].filter((id) =>
    gapBrfIds.has(id),
  );
  console.log('GAP_BRF_WITH_BOARD_WEBSITE_SOURCE:', gapWithBoardWebsite.length);
  console.log(
    'GAP_BRF_WITH_CONTACT_WEBSITE_SOURCE:',
    gapWithContactWebsite.length,
  );
  console.log(
    'Union (deduplicerat, minst en av de två):',
    new Set([...gapWithBoardWebsite, ...gapWithContactWebsite]).size,
  );

  // ---------------------------------------------------------------------
  // DEL 15: management agent opportunity.
  // ---------------------------------------------------------------------
  printHeader('DEL 15: MANAGEMENT AGENT OPPORTUNITY');
  const gapWithManagingAgent = [...gapBrfIds].filter((id) =>
    managingAgentKnownBrfIds.has(id),
  );
  const gapWithManagingAgentUrl = [...gapBrfIds].filter((id) =>
    managingAgentUrlBrfIds.has(id),
  );
  console.log(
    'GAP_BRF_WITH_IDENTIFIABLE_MANAGEMENT_AGENT:',
    gapWithManagingAgent.length,
  );
  console.log(
    'GAP_BRF_WITH_MANAGEMENT_AGENT_URL:',
    gapWithManagingAgentUrl.length,
  );

  // ---------------------------------------------------------------------
  // DEL 16-17: zero-cost target pool + confidence.
  // ---------------------------------------------------------------------
  printHeader('DEL 16-17: ZERO-COST TARGET POOL + SOURCE CONFIDENCE');
  const confidenceCounts = {
    HIGH_CONFIDENCE_SOURCE: 0,
    MEDIUM_CONFIDENCE_SOURCE: 0,
    LOW_CONFIDENCE_SOURCE: 0,
    UNKNOWN_SOURCE: 0,
  };
  for (const row of matrix) confidenceCounts[row.sourceConfidence] += 1;
  console.log('Källkonfidens (samtliga BRF, ej bara gap):', confidenceCounts);
  const zeroCostTargets = matrix.filter(
    (r) =>
      r.sourceConfidence === 'HIGH_CONFIDENCE_SOURCE' ||
      r.sourceConfidence === 'MEDIUM_CONFIDENCE_SOURCE',
  );
  console.log(
    'ZERO_COST_TARGET_BRF (HIGH eller MEDIUM confidence):',
    zeroCostTargets.length,
  );
  console.log(
    '  saknar 2025:',
    zeroCostTargets.filter((r) => !r.has2025).length,
  );
  console.log(
    '  saknar 2024:',
    zeroCostTargets.filter((r) => !r.has2024).length,
  );
  console.log(
    '  saknar 2023:',
    zeroCostTargets.filter((r) => !r.has2023).length,
  );
  console.log(
    '  saknar 2022:',
    zeroCostTargets.filter((r) => !r.has2022).length,
  );

  // ---------------------------------------------------------------------
  // DEL 18: acquisition priority score.
  // ---------------------------------------------------------------------
  printHeader('DEL 18: ACQUISITION PRIORITY SCORE (P1-P6)');
  const tierCounts = new Map<string, number>();
  for (const row of matrix) {
    const key = row.acquisitionTier ?? `EXCLUDED_${row.excludedReason}`;
    tierCounts.set(key, (tierCounts.get(key) ?? 0) + 1);
  }
  for (const [tier, count] of tierCounts) {
    console.log(`  ${tier}: ${count}`);
  }

  // ---------------------------------------------------------------------
  // DEL 19: early-stop-strategi.
  // ---------------------------------------------------------------------
  printHeader('DEL 19: EARLY-STOP-SIMULERING (LATEST_ONLY vs MULTI_YEAR)');
  const earlyStop = simulateEarlyStopQueries([...recencyByBrf.values()]);
  console.log(earlyStop);

  // ---------------------------------------------------------------------
  // DEL 20: management report / förvaltningsberättelse.
  // ---------------------------------------------------------------------
  printHeader('DEL 20: MANAGEMENT_REPORT / FÖRVALTNINGSBERÄTTELSE');
  const managementReportDocCount =
    byType.find((t) => t.documentType === 'MANAGEMENT_REPORT')?._count._all ??
    0;
  console.log(
    'MANAGEMENT_REPORT_DOCUMENTS (egen Document-rad):',
    managementReportDocCount,
  );
  const managementMentionPages: { documentId: string }[] =
    await prisma.$queryRaw`
    SELECT DISTINCT dt.document_id AS "documentId"
    FROM document_text dt
    JOIN document d ON d.id = dt.document_id
    WHERE d.document_type = 'ANNUAL_REPORT'
      AND dt.raw_text ILIKE '%förvaltningsberättelse%'
  `;
  console.log(
    'Årsredovisningar med identifierbar "förvaltningsberättelse"-textträff (befintlig DocumentText, ingen ny extraction):',
    managementMentionPages.length,
    `av ${annualReports.length} (${pct(managementMentionPages.length, annualReports.length)})`,
  );

  // ---------------------------------------------------------------------
  // DEL 21: document duplication audit.
  // ---------------------------------------------------------------------
  printHeader('DEL 21: DOCUMENT DUPLICATION AUDIT');
  const dupClassification = classifyDocumentDuplicates(
    annualReports.map((d) => ({
      documentId: d.id,
      brfId: d.brfId,
      fiscalYear: d.fiscalYear,
      fileHash: d.fileHash,
    })),
  );
  const dupCounts = {
    CONFIRMED_DUPLICATE: 0,
    POSSIBLE_DUPLICATE: 0,
    UNIQUE: 0,
  };
  for (const cls of dupClassification.values()) dupCounts[cls] += 1;
  console.log(dupCounts);

  // ---------------------------------------------------------------------
  // DEL 22: unknown year audit.
  // ---------------------------------------------------------------------
  printHeader('DEL 22: UNKNOWN YEAR AUDIT');
  const unknownYearDocs = annualReports.filter((d) => d.fiscalYear === null);
  const unknownYearResults = {
    YEAR_DETERMINISTIC: 0,
    YEAR_POSSIBLE: 0,
    YEAR_UNKNOWN: 0,
  };
  for (const doc of unknownYearDocs) {
    const suggested = [...(suggestedYearsByDoc.get(doc.id) ?? [])];
    const titleMatches = extractPlausibleYearsFromText(
      `${doc.title} ${doc.originalFileName}`,
    );
    const result = classifyUnknownYearDocument({
      suggestedFiscalYears: suggested,
      titleYearMatches: titleMatches,
    });
    unknownYearResults[result] += 1;
  }
  console.log('UNKNOWN_YEAR totalt:', unknownYearDocs.length);
  console.log(unknownYearResults);

  // ---------------------------------------------------------------------
  // DEL 23: provenance gap impact.
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 23: PROVENANCE GAP IMPACT (bland dokument tillhörande gap-BRF:er)',
  );
  const gapDocs = annualReports.filter((d) => gapBrfIds.has(d.brfId));
  const provenanceGapCounts = {
    BROWSABLE: 0,
    SOURCE_KNOWN_BUT_NOT_BROWSABLE: 0,
    SOURCE_UNKNOWN: 0,
  };
  for (const doc of gapDocs) {
    const prov = provenanceByDoc.get(doc.id);
    const cls = classifyProvenanceGap({
      origin: prov?.provenanceMode ?? 'UNKNOWN',
      hasBrowsableUrl:
        isBrowsableUrl(prov?.directDocumentUrl) ||
        isBrowsableUrl(prov?.discoveryPageUrl),
    });
    provenanceGapCounts[cls] += 1;
  }
  console.log(
    '(dessa dokument tillhör redan gap-BRF:er - ingen NY källa krävs, det är REDAN kända dokument)',
  );
  console.log(provenanceGapCounts);

  // ---------------------------------------------------------------------
  // DEL 24: search-required population.
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 24: SEARCH-REQUIRED POPULATION (LOW/UNKNOWN confidence, ACTIVE, saknar året)',
  );
  const searchRequired = {
    REQUIRES_SEARCH_FOR_2025: matrix.filter(
      (r) =>
        !r.has2025 &&
        (r.sourceConfidence === 'LOW_CONFIDENCE_SOURCE' ||
          r.sourceConfidence === 'UNKNOWN_SOURCE'),
    ).length,
    REQUIRES_SEARCH_FOR_2024: matrix.filter(
      (r) =>
        !r.has2024 &&
        (r.sourceConfidence === 'LOW_CONFIDENCE_SOURCE' ||
          r.sourceConfidence === 'UNKNOWN_SOURCE'),
    ).length,
    REQUIRES_SEARCH_FOR_2023: matrix.filter(
      (r) =>
        !r.has2023 &&
        (r.sourceConfidence === 'LOW_CONFIDENCE_SOURCE' ||
          r.sourceConfidence === 'UNKNOWN_SOURCE'),
    ).length,
    REQUIRES_SEARCH_FOR_2022: matrix.filter(
      (r) =>
        !r.has2022 &&
        (r.sourceConfidence === 'LOW_CONFIDENCE_SOURCE' ||
          r.sourceConfidence === 'UNKNOWN_SOURCE'),
    ).length,
    REQUIRES_ANY_SEARCH: matrix.filter(
      (r) =>
        (!r.has2025 || !r.has2024 || !r.has2023 || !r.has2022) &&
        (r.sourceConfidence === 'LOW_CONFIDENCE_SOURCE' ||
          r.sourceConfidence === 'UNKNOWN_SOURCE'),
    ).length,
  };
  console.log(searchRequired);

  // ---------------------------------------------------------------------
  // DEL 25: search cost preflight (INGA nya anrop - endast redan dokumenterad kostnad/config).
  // ---------------------------------------------------------------------
  printHeader(
    'DEL 25: SEARCH COST PREFLIGHT (baserat på redan dokumenterad kostnad, 0 nya anrop)',
  );
  const configuredCostPer1000 = Number(
    process.env.SEARCH_COST_PER_1000_REQUESTS_SEK ?? '50',
  );
  const costPerRequest = configuredCostPer1000 / 1000;
  console.log(
    `Konfigurerad kostnad (search-cost-config.ts, env-driven): ${configuredCostPer1000} kr/1000 anrop = ${costPerRequest} kr/anrop.`,
  );
  const targetsRequiringSearch = searchRequired.REQUIRES_ANY_SEARCH;
  const latestOnlyEstimate = targetsRequiringSearch * 1; // early-stop: minsta möjliga, 1 lyckat försök/BRF
  const multiYearEstimate = targetsRequiringSearch * PRIORITY_YEARS.length;
  console.log(
    `Search-required targets: ${targetsRequiringSearch}. LATEST_ONLY uppskattad querypopulation (bästa fall, 1/BRF): ${latestOnlyEstimate}. MULTI_YEAR (samtliga 4/BRF): ${multiYearEstimate}.`,
  );
  console.log(
    `Grov kostnadsuppskattning vid konfigurerad kr/anrop (${costPerRequest} kr) - EJ en garanti, verklig yield/anrop varierar per tidigare pilot (se DOKUMENTATION.md, historiskt 0,125-0,30 kr per körd BRF beroende på pilot): LATEST_ONLY ≈ ${(latestOnlyEstimate * costPerRequest).toFixed(2)} kr, MULTI_YEAR ≈ ${(multiYearEstimate * costPerRequest).toFixed(2)} kr (per query, exkl. ev. flera queries/BRF för samma år).`,
  );

  // ---------------------------------------------------------------------
  // DEL 28: control panel preflight.
  // ---------------------------------------------------------------------
  printHeader('DEL 28: CONTROL PANEL PREFLIGHT (DocumentDiscoverySettings)');
  const settingsRow = await prisma.documentDiscoverySettings.findFirst();
  console.log('Befintlig inställningsrad finns:', settingsRow !== null);
  if (settingsRow) {
    console.log({
      annualReportEnabled: settingsRow.annualReportEnabled,
      managementReportEnabled: settingsRow.managementReportEnabled,
      priorityYears: settingsRow.priorityYears,
      primaryYear: settingsRow.primaryYear,
      localCrawlEnabled: settingsRow.localCrawlEnabled,
      externalSearchEnabled: settingsRow.externalSearchEnabled,
      queriesPerBrf: settingsRow.queriesPerBrf,
      earlyStopEnabled: settingsRow.earlyStopEnabled,
    });
  }
  console.log(`
  document types:            EXISTS  (annualReportEnabled/managementReportEnabled)
  year priority:              EXISTS  (priorityYears/primaryYear - redan [2025,2024,2023,2022])
  LATEST_ONLY / MULTI_YEAR:   MISSING (finns bara en generell earlyStopEnabled, ingen explicit läges-toggle)
  Brave/Search budget:        PARTIAL (queriesPerBrf + hårt SEARCH_BUDGET.MAX_QUERIES_PER_BRF-tak finns, men inget SEK-budgettak i UI/settings)
  local/direct crawl:         EXISTS  (localCrawlEnabled)
  fallback search:            EXISTS  (externalSearchEnabled)
  early-stop:                 PARTIAL (earlyStopEnabled finns men är PER DOKUMENTMÅL, inte PER BRF/LATEST_ONLY-semantik)
  pilot size:                 MISSING (pilotstorlek är idag ett CLI-argument, inget UI-fält)`);

  console.log('\n=== BRF-094 AUDIT KLAR ===');
  console.log('Fullständig matris:', matrixPath);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-094 audit misslyckades:', err);
  process.exit(1);
});
