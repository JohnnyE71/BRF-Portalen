import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../../storage/local-filesystem-storage.provider';
import {
  classifyDigitalOriginal,
  PageExtractionMethod,
} from '../pdf/digital-original-classification';

/**
 * BRF-090 SPÅR B: HELT READ-ONLY analys av samtliga lokalt lagrade
 * årsredovisningar - klassificerar varje `Document` som DIGITAL_ORIGINAL/
 * SCANNED/MIXED/UNKNOWN via `classifyDigitalOriginal()` (ren, testad
 * klassificerare, DEL B2-B4: använder UTESLUTANDE redan lagrad
 * `DocumentText.extractionMethod` per sida - ALDRIG textinnehåll,
 * eftersom text kan komma från OCR). 0 externa anrop, 0 nedladdningar,
 * 0 skrivningar - läser ENDAST redan importerade original-PDF:er lokalt
 * (DEL B5/B6) för en REN, INFORMATIV PDF-metadata-komplettering
 * (Producer/Creator) som ALDRIG påverkar klassificeringen.
 */

interface PdfJsMetadataInfo {
  Producer?: unknown;
  Creator?: unknown;
}
interface PdfJsDocumentProxy {
  getMetadata(): Promise<{ info: PdfJsMetadataInfo }>;
  cleanup(): Promise<void>;
}
interface PdfJsLoadingTask {
  promise: Promise<PdfJsDocumentProxy>;
}
interface PdfJsLib {
  getDocument(params: Record<string, unknown>): PdfJsLoadingTask;
}

let cachedPdfjsLib: PdfJsLib | null = null;
async function loadPdfjs(): Promise<PdfJsLib> {
  if (!cachedPdfjsLib) {
    const mod: unknown = await import('pdfjs-dist/legacy/build/pdf.mjs');
    cachedPdfjsLib = mod as PdfJsLib;
  }
  return cachedPdfjsLib;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

async function readPdfMetadata(
  buffer: Buffer,
): Promise<{ producer: string | null; creator: string | null } | null> {
  try {
    const pdfjsLib = await loadPdfjs();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      isEvalSupported: false,
    });
    const pdf = await loadingTask.promise;
    try {
      const { info } = await pdf.getMetadata();
      return {
        producer: asString(info.Producer),
        creator: asString(info.Creator),
      };
    } finally {
      await pdf.cleanup();
    }
  } catch (err) {
    console.log(
      `  VARNING: kunde inte läsa PDF-metadata (${err instanceof Error ? err.message : String(err)}) - metadata utelämnad, klassificeringen påverkas INTE.`,
    );
    return null;
  }
}

interface DocRow {
  id: string;
  brfId: string;
  fiscalYear: number | null;
  storagePath: string;
}

function yearBucket(year: number | null): string {
  if (year === null) return 'UNKNOWN_YEAR';
  if (year >= 2022 && year <= 2025) return String(year);
  return 'OLDER';
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const storage = new LocalFilesystemStorageProvider();

  console.log('=== BRF-090 SPÅR B: DIGITAL ORIGINAL ANALYSIS (READ-ONLY) ===');

  const documents: DocRow[] = await prisma.document.findMany({
    where: { documentType: 'ANNUAL_REPORT' },
    select: { id: true, brfId: true, fiscalYear: true, storagePath: true },
  });
  console.log('DEL B1: årsredovisningar att analysera:', documents.length);

  // DEL B5: filtillgänglighet - en fråga per dokument (lokal fs-access, snabbt).
  console.log('\n=== DEL B5: FILE AVAILABILITY ===');
  const fileAvailableById = new Map<string, boolean>();
  let fileAvailable = 0;
  for (const doc of documents) {
    const available = await storage.exists(doc.storagePath);
    fileAvailableById.set(doc.id, available);
    if (available) fileAvailable += 1;
  }
  console.log('FILE_AVAILABLE:', fileAvailable);
  console.log('FILE_MISSING:', documents.length - fileAvailable);

  // Sidextraktionsmetoder - EN batch-fråga för samtliga dokument.
  const documentIds = documents.map((d) => d.id);
  const textRows = await prisma.documentText.findMany({
    where: { documentId: { in: documentIds } },
    select: { documentId: true, extractionMethod: true },
  });
  const pageMethodsByDoc = new Map<string, PageExtractionMethod[]>();
  for (const row of textRows) {
    const list = pageMethodsByDoc.get(row.documentId) ?? [];
    list.push(row.extractionMethod);
    pageMethodsByDoc.set(row.documentId, list);
  }

  // Källa (discoveryMethod) - samma "tidigast upptäckta kandidat"-princip som SPÅR A.
  const candidates = await prisma.documentCandidate.findMany({
    where: { importedDocumentId: { in: documentIds } },
    select: {
      importedDocumentId: true,
      discoveryMethod: true,
      discoveredAt: true,
    },
    orderBy: { discoveredAt: 'asc' },
  });
  const discoveryMethodByDoc = new Map<string, string>();
  for (const c of candidates) {
    if (!c.importedDocumentId) continue;
    if (!discoveryMethodByDoc.has(c.importedDocumentId)) {
      discoveryMethodByDoc.set(c.importedDocumentId, c.discoveryMethod);
    }
  }

  // DEL B6: full analys, progress var 50:e dokument.
  console.log(
    `\n=== DEL B6: KLASSIFICERAR ${documents.length} ÅRSREDOVISNINGAR ===`,
  );
  interface AnalyzedDoc extends DocRow {
    classification: ReturnType<typeof classifyDigitalOriginal>;
    metadata: { producer: string | null; creator: string | null } | null;
    discoveryMethod: string;
  }
  const results: AnalyzedDoc[] = [];
  let processed = 0;
  for (const doc of documents) {
    processed += 1;
    const pageMethods = pageMethodsByDoc.get(doc.id) ?? [];
    const classification = classifyDigitalOriginal(pageMethods);

    // DEL B2: PDF-metadata (Producer/Creator) - ENDAST om filen finns lokalt,
    // ENDAST för de dokument där DocumentText-signalen inte redan är
    // entydig (DIGITAL_ORIGINAL/SCANNED med HIGH confidence) - undviker att
    // öppna samtliga 682 PDF-filer i onödan när svaret redan är känt.
    let metadata: { producer: string | null; creator: string | null } | null =
      null;
    const fileAvailableForDoc = fileAvailableById.get(doc.id) ?? false;
    if (fileAvailableForDoc && classification.confidence !== 'HIGH') {
      const buffer = await storage.read(doc.storagePath);
      metadata = await readPdfMetadata(buffer);
    }

    results.push({
      ...doc,
      classification,
      metadata,
      discoveryMethod: discoveryMethodByDoc.get(doc.id) ?? 'UNKNOWN',
    });

    if (processed % 50 === 0 || processed === documents.length) {
      console.log(
        `Analyserar årsredovisningar ${processed}/${documents.length}`,
      );
    }
  }

  // DEL B7: dokumentnivå.
  console.log('\n=== DEL B7: DOCUMENT-LEVEL RESULTS ===');
  const byClass = { DIGITAL_ORIGINAL: 0, SCANNED: 0, MIXED: 0, UNKNOWN: 0 };
  for (const r of results) byClass[r.classification.classification] += 1;
  for (const key of Object.keys(byClass) as (keyof typeof byClass)[]) {
    console.log(
      `${key}: ${byClass[key]} (${((byClass[key] / results.length) * 100).toFixed(1)}%)`,
    );
  }

  // DEL B8: BRF-nivå, ingen dubbelräkning.
  console.log('\n=== DEL B8: UNIQUE BRF RESULTS ===');
  const classSetByBrf = new Map<string, Set<string>>();
  for (const r of results) {
    const set = classSetByBrf.get(r.brfId) ?? new Set<string>();
    set.add(r.classification.classification);
    classSetByBrf.set(r.brfId, set);
  }
  let brfWithDigital = 0;
  let brfOnlyScanned = 0;
  let brfMixedTypes = 0;
  let brfOnlyUnknown = 0;
  for (const set of classSetByBrf.values()) {
    if (set.has('DIGITAL_ORIGINAL')) brfWithDigital += 1;
    if (set.size === 1 && set.has('SCANNED')) brfOnlyScanned += 1;
    if (set.size === 1 && set.has('UNKNOWN')) brfOnlyUnknown += 1;
    if (set.size > 1) brfMixedTypes += 1;
  }
  console.log('UNIQUE_BRF_WITH_ANNUAL_REPORT:', classSetByBrf.size);
  console.log('BRF_WITH_AT_LEAST_ONE_DIGITAL_ORIGINAL:', brfWithDigital);
  console.log('BRF_WITH_ONLY_SCANNED:', brfOnlyScanned);
  console.log(
    'BRF_WITH_MIXED_DOCUMENT_TYPES (flera olika klassificeringar bland sina dokument):',
    brfMixedTypes,
  );
  console.log('BRF_WITH_ONLY_UNKNOWN:', brfOnlyUnknown);

  // DEL B9: år 2022-2025 + äldre.
  console.log('\n=== DEL B9: YEAR DISTRIBUTION ===');
  const yearBuckets = ['2025', '2024', '2023', '2022', 'OLDER', 'UNKNOWN_YEAR'];
  for (const bucket of yearBuckets) {
    const rows = results.filter((r) => yearBucket(r.fiscalYear) === bucket);
    if (rows.length === 0) continue;
    const counts = { DIGITAL_ORIGINAL: 0, SCANNED: 0, MIXED: 0, UNKNOWN: 0 };
    for (const r of rows) counts[r.classification.classification] += 1;
    console.log(`${bucket}: n=${rows.length}`, counts);
  }

  // DEL B10: källa vs digital.
  console.log('\n=== DEL B10: SOURCE VS DIGITAL ===');
  const sourceGroups = new Map<string, typeof results>();
  for (const r of results) {
    const list = sourceGroups.get(r.discoveryMethod) ?? [];
    list.push(r);
    sourceGroups.set(r.discoveryMethod, list);
  }
  for (const [source, rows] of [...sourceGroups.entries()].sort(
    (a, b) => b[1].length - a[1].length,
  )) {
    const counts = { DIGITAL_ORIGINAL: 0, SCANNED: 0, MIXED: 0, UNKNOWN: 0 };
    for (const r of rows) counts[r.classification.classification] += 1;
    console.log(`${source}: n=${rows.length}`, counts);
  }
  if (Math.min(...[...sourceGroups.values()].map((r) => r.length)) < 20) {
    console.log(
      'OBS: minst en källgrupp har <20 dokument - dra INGA starka slutsatser om populationen är liten (per sprintuppdraget DEL B10).',
    );
  }

  // DEL B11: extraction quality-jämförelse (endast etablerade, objektiva mått).
  console.log(
    '\n=== DEL B11: EXTRACTION QUALITY (DIGITAL_ORIGINAL vs SCANNED) ===',
  );
  const findingCounts = await prisma.extractedFinding.groupBy({
    by: ['documentTextId'],
    where: { documentText: { documentId: { in: documentIds } } },
    _count: { _all: true },
  });
  const textIdToDoc = await prisma.documentText.findMany({
    where: { documentId: { in: documentIds } },
    select: { id: true, documentId: true },
  });
  const textIdToDocMap = new Map(textIdToDoc.map((t) => [t.id, t.documentId]));
  const findingCountByDoc = new Map<string, number>();
  for (const f of findingCounts) {
    const docId = textIdToDocMap.get(f.documentTextId);
    if (!docId) continue;
    findingCountByDoc.set(
      docId,
      (findingCountByDoc.get(docId) ?? 0) + f._count._all,
    );
  }
  for (const cls of ['DIGITAL_ORIGINAL', 'SCANNED'] as const) {
    const rows = results.filter((r) => r.classification.classification === cls);
    if (rows.length === 0) {
      console.log(`${cls}: 0 dokument - ingen jämförelse möjlig.`);
      continue;
    }
    const totalFindings = rows.reduce(
      (sum, r) => sum + (findingCountByDoc.get(r.id) ?? 0),
      0,
    );
    const avgFindings = totalFindings / rows.length;
    console.log(
      `${cls}: n=${rows.length}, ExtractedFinding totalt=${totalFindings}, snitt/dokument=${avgFindings.toFixed(2)}`,
    );
  }
  console.log(
    'OBS: DocumentText-extraktion lyckades per DEFINITION för samtliga DIGITAL_ORIGINAL/SCANNED-dokument (annars vore de UNKNOWN) - "extraction success rate" är därför INTE ett meningsfullt jämförelsemått mellan just dessa två kategorier. ExtractedFinding-antal ovan är det enda direkt jämförbara, redan etablerade objektiva måttet.',
  );

  // Metadata-sammanfattning (rent informativ, DEL B2).
  console.log(
    '\n=== PDF METADATA (informativt, påverkar ALDRIG klassificeringen) ===',
  );
  const withMetadata = results.filter((r) => r.metadata !== null);
  console.log(
    'Dokument där metadata faktiskt lästes (endast lågkonfidens + fil tillgänglig):',
    withMetadata.length,
  );
  const producerCounts = new Map<string, number>();
  for (const r of withMetadata) {
    const key = r.metadata!.producer ?? '(saknas)';
    producerCounts.set(key, (producerCounts.get(key) ?? 0) + 1);
  }
  console.log('Producer-fördelning:', Object.fromEntries(producerCounts));

  console.log('\n=== DEL B7 (forts): CONFIDENCE-FÖRDELNING ===');
  const confCounts = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const r of results) confCounts[r.classification.confidence] += 1;
  console.log(confCounts);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-090 SPÅR B-analys misslyckades:', err);
  process.exit(1);
});
