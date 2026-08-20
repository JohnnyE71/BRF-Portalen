import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import {
  SafeHttpClient,
  SafeFetchError,
} from '../../document-discovery/safe-fetch/safe-http-client';
import { ExternalSourcesService } from '../external-sources.service';
import { DocumentDiscoveryService } from '../../document-discovery/document-discovery.service';
import { BrfWebsiteProvider } from '../../document-discovery/providers/brf-website.provider';
import { PdfIdentityInspector } from '../../document-discovery/providers/pdf-identity-inspector';
import { DiscoveryProvider } from '../../document-discovery/providers/discovery-provider.interface';
import { extractPdfText } from '../../documents/pdf/pdf-text-extractor';
import {
  validatePdfUpload,
  MAX_PDF_SIZE_BYTES,
} from '../../documents/pdf/pdf-validation';
import { shouldProceedToDocumentCrawl } from '../website-discovery-gate';
import { DocumentsService } from '../../documents/documents.service';
import {
  DiscoveryMethod,
  ExternalSourceKind,
} from '../../../generated/prisma/client';

/**
 * BRF-020A: READ-ONLY/kontrollerad pilot. Orkestrerar TVÅ redan befintliga,
 * oförändrade produktionstjänster i sekvens - bygger INGEN parallell
 * crawler-pipeline (§DEL 1 i sprintuppdraget):
 *
 *   ExternalSourcesService.runDiscovery()   (identitetsverifiering av en
 *                                             webbkälla - BRF-015/018)
 *        ↓
 *   shouldProceedToDocumentCrawl()          (NY, den gate som saknades -
 *                                             se website-discovery-gate.ts)
 *        ↓
 *   DocumentDiscoveryService.runDiscovery() (dokumentcrawl via
 *                                             BrfWebsiteProvider - BRF-004)
 *
 * Skapar ALDRIG en Document-rad, godkänner ALDRIG en kandidat automatiskt,
 * uppdaterar ALDRIG Brf. `DocumentsService` instansieras som en oanvänd
 * attrapp - `DocumentDiscoveryService.runDiscovery()` anropar den aldrig
 * (bara `approveAndImport()` gör det, vilket denna pilot medvetet aldrig
 * anropar).
 */

interface PilotBrfTarget {
  label: string;
  brfId: string;
  role: 'POSITIVE_CONTROL' | 'NEGATIVE_CONTROL' | 'WORKING_REFERENCE';
}

// BRF-020A DEL 6/10: tre konkreta, verkliga BRF:er - INGEN domän hårdkodas i
// produktionskoden (dessa id:n är bara pilotens EGET urval av vilka BRF:er
// som ska köras, inte en del av discovery-/identitetslogiken).
const PILOT_TARGETS: PilotBrfTarget[] = [
  {
    label:
      'Brf Galeasen Linnéstaden (positivt facit - känd webbplats/dokument)',
    brfId: 'cmskwgk1m001270ohc9xj3k34',
    role: 'POSITIVE_CONTROL',
  },
  {
    label:
      'Brf Antennen (negativt facit - ingen egen webbplats, endast en tredjepartskatalogsida)',
    brfId: 'cmskwgjya000870ohoip7hh6b',
    role: 'NEGATIVE_CONTROL',
  },
  {
    label:
      'Brf Gamlestadstorget (fungerande referens - bevisar att flödet fungerar generellt)',
    brfId: 'cmskwgk1s001470ohsz48p67m',
    role: 'WORKING_REFERENCE',
  },
];

function buildDiscoveryProviders(
  safeHttp: SafeHttpClient,
): DiscoveryProvider[] {
  // Samma registreringsordning som providers.module.ts. HSB/Riksbyggen/
  // Search/Bolagsverket är redan medvetna, dokumenterade stubbar (se
  // respektive fil) - stubbas här utan att instansiera hela
  // Bolagsverket-DI-kedjan, som denna pilot aldrig behöver.
  const alwaysEmptyStub = (method: DiscoveryMethod): DiscoveryProvider => ({
    method,
    discover: () => Promise.resolve([]),
  });
  return [
    new BrfWebsiteProvider(safeHttp),
    alwaysEmptyStub(DiscoveryMethod.HSB),
    alwaysEmptyStub(DiscoveryMethod.RIKSBYGGEN),
    alwaysEmptyStub(DiscoveryMethod.SEARCH),
    alwaysEmptyStub(DiscoveryMethod.BOLAGSVERKET),
  ];
}

interface PdfMetadataCheck {
  url: string;
  httpStatus: number | null;
  contentType: string | null;
  fileSizeBytes: number | null;
  fileName: string | null;
  looksLikeValidPdf: boolean | null;
  hasMachineReadableText: boolean | null;
  error: string | null;
}

/**
 * DEL 8: READ-ONLY metadataanalys av EN årsredovisning. Hämtar bufferten via
 * samma SafeHttpClient som resten av pipelinen (ingen separat nedladdning
 * till disk), kontrollerar magic bytes (samma validator som en riktig
 * uppladdning) och om textlager finns - kastar bufferten när funktionen
 * returnerar. Skapar INGET Document, gör INGEN OCR, ingen ExtractedFinding.
 */
async function checkAnnualReportPdfMetadata(
  safeHttp: SafeHttpClient,
  url: string,
): Promise<PdfMetadataCheck> {
  const base: PdfMetadataCheck = {
    url,
    httpStatus: null,
    contentType: null,
    fileSizeBytes: null,
    fileName: null,
    looksLikeValidPdf: null,
    hasMachineReadableText: null,
    error: null,
  };
  try {
    const res = await safeHttp.fetch(url, {
      allowedContentTypePrefixes: ['application/pdf'],
      maxBytes: MAX_PDF_SIZE_BYTES,
      timeoutMs: 20_000,
    });
    const contentType = String(res.headers['content-type'] ?? '');
    const validation = validatePdfUpload(res.body, contentType);
    let hasMachineReadableText: boolean | null = null;
    if (validation.valid) {
      try {
        const extraction = await extractPdfText(res.body);
        hasMachineReadableText = extraction.hasExtractableText;
      } catch (err) {
        hasMachineReadableText = null;
        base.error = `Textextraktion misslyckades: ${(err as Error).message}`;
      }
    }
    return {
      ...base,
      httpStatus: res.statusCode,
      contentType,
      fileSizeBytes: res.body.length,
      fileName: new URL(url).pathname.split('/').pop() ?? null,
      looksLikeValidPdf: validation.valid,
      hasMachineReadableText,
    };
  } catch (err) {
    return {
      ...base,
      error:
        err instanceof SafeFetchError
          ? `${err.reason}: ${err.message}`
          : (err as Error).message,
    };
  }
}

async function runOnce(
  prisma: PrismaService,
  externalSources: ExternalSourcesService,
  documentDiscovery: DocumentDiscoveryService,
  safeHttp: SafeHttpClient,
  target: PilotBrfTarget,
) {
  const brf = await prisma.brf.findUnique({
    where: { id: target.brfId },
    select: {
      id: true,
      name: true,
      organisationNumber: true,
      website: true,
      municipality: true,
    },
  });
  if (!brf) {
    return { target, error: `BRF med id ${target.brfId} hittades inte.` };
  }

  const result: Record<string, unknown> = {
    target: target.label,
    role: target.role,
    brf: { id: brf.id, name: brf.name, website: brf.website },
  };

  // DEL 2: "om den inte finns: använd befintlig discoverymetod" - den enda
  // AUTOMATISKA discoverymetoden i arkitekturen (utöver ett redan känt
  // Brf.website) är SearchProvider, en medveten, obudgeterad STUB (se
  // search.provider.ts) - så en BRF utan känd webbplats kan i denna sprint
  // uppriktigt inte få en webbplats upptäckt automatiskt. Detta rapporteras
  // ÄRLIGT istället för att gissa fram en URL.
  if (!brf.website) {
    result.websiteDiscovery = {
      knownWebsite: false,
      outcome: 'NO_WEBSITE_DISCOVERABLE',
      reason:
        'Brf.website saknas och SearchProvider är en medveten, obudgeterad STUB (search.provider.ts) - ingen automatisk webbplatsupptäckt är möjlig i denna sprint. Ingen URL gissas.',
    };
    return result;
  }
  result.websiteDiscovery = { knownWebsite: true, url: brf.website };

  // ExternalSourcesService.runDiscovery() (OFÖRÄNDRAD produktionskod):
  // identitetskontrollerar brf.website och upserterar en ExternalSourceCandidate
  // (kind=BRF_WEBSITE). Körs ÄVEN om en kandidat redan finns (§DEL 2 i
  // uppdraget: "kör ändå identity verification").
  await externalSources.runDiscovery(brf.id);
  const candidate = await prisma.externalSourceCandidate.findUnique({
    where: { brfId_url: { brfId: brf.id, url: brf.website } },
    include: { evidence: true },
  });
  if (!candidate || candidate.kind !== ExternalSourceKind.BRF_WEBSITE) {
    result.identity = {
      verified: false,
      reason: 'Ingen BRF_WEBSITE-kandidat kunde skapas/hittas.',
    };
    return result;
  }
  result.identity = {
    identityConfidence: candidate.identityConfidence,
    evidence: candidate.evidence.map((e) => ({
      type: e.type,
      detail: e.detail,
    })),
  };

  const gate = shouldProceedToDocumentCrawl(candidate.identityConfidence);
  result.gate = gate;
  if (!gate.proceed) {
    return result; // DEL 3: STOPPA dokumentcrawl, rapportera varför (redan gjort ovan).
  }

  // DocumentDiscoveryService.runDiscovery() (OFÖRÄNDRAD produktionskod):
  // crawlar SAMMA verifierade origin (Brf.website) efter dokumentlänkar via
  // BrfWebsiteProvider och upserterar DocumentCandidate-rader.
  const run = await documentDiscovery.runDiscovery(brf.id);
  const documents = await prisma.documentCandidate.findMany({
    where: { brfId: brf.id },
    orderBy: { discoveredAt: 'desc' },
  });
  result.documentDiscoveryRun = {
    status: run.status,
    candidatesFound: run.candidatesFound,
    errorMessage: run.errorMessage,
  };
  result.documents = documents.map((d) => ({
    url: d.url,
    sourcePageUrl: d.sourcePageUrl,
    fileName: d.discoveredFileName,
    suggestedDocumentType: d.suggestedDocumentType,
    suggestedFiscalYear: d.suggestedFiscalYear,
    fineCategoryNote: d.notes,
    status: d.status,
    identityConfidence: d.identityConfidence,
  }));

  const annualReports = documents.filter(
    (d) => d.suggestedDocumentType === 'ANNUAL_REPORT',
  );
  result.annualReportsFound = {
    count: annualReports.length,
    years: annualReports
      .map((d) => d.suggestedFiscalYear)
      .filter((y) => y != null),
  };

  // DEL 8: read-only PDF-metadatakontroll för HÖGST EN årsredovisning.
  if (annualReports.length > 0) {
    result.pdfMetadataCheck = await checkAnnualReportPdfMetadata(
      safeHttp,
      annualReports[0].url,
    );
  }

  return result;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const safeHttp = new SafeHttpClient();
  const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
  const externalSources = new ExternalSourcesService(prisma, safeHttp);
  const documentDiscovery = new DocumentDiscoveryService(
    prisma,
    {} as DocumentsService, // aldrig anropad av runDiscovery() - se filkommentaren.
    safeHttp,
    pdfIdentityInspector,
    buildDiscoveryProviders(safeHttp),
  );

  console.log(
    '\n=== BRF-020A: Website & Document Discovery (kontrollerad pilot) ===\n',
  );

  try {
    // Före-snapshot (§DEL 12): endast räkningar av tabeller som ALDRIG får
    // ändras av denna pilot.
    const before = {
      brf: await prisma.brf.count(),
      document: await prisma.document.count(),
      agreement: await prisma.agreement.count(),
      agreementService: await prisma.agreementService.count(),
    };
    console.log('Före-snapshot:', before);

    const firstRun: Record<string, unknown>[] = [];
    for (const target of PILOT_TARGETS) {
      console.log(`\n--- Körning 1: ${target.label} ---`);
      const result = await runOnce(
        prisma,
        externalSources,
        documentDiscovery,
        safeHttp,
        target,
      );
      firstRun.push(result);
      console.log(JSON.stringify(result, null, 2));
    }

    // DEL 7/11: idempotens - kör EXAKT samma orkestrering en gång till för
    // samtliga mål och jämför radantal (INGEN ny data får uppstå).
    console.log(
      '\n=== Idempotenskontroll: kör om samtliga mål en andra gång ===',
    );
    const countsBeforeSecondRun = await Promise.all(
      PILOT_TARGETS.map((t) =>
        Promise.all([
          prisma.externalSourceCandidate.count({ where: { brfId: t.brfId } }),
          prisma.documentCandidate.count({ where: { brfId: t.brfId } }),
        ]),
      ),
    );
    for (const target of PILOT_TARGETS) {
      await runOnce(
        prisma,
        externalSources,
        documentDiscovery,
        safeHttp,
        target,
      );
    }
    const countsAfterSecondRun = await Promise.all(
      PILOT_TARGETS.map((t) =>
        Promise.all([
          prisma.externalSourceCandidate.count({ where: { brfId: t.brfId } }),
          prisma.documentCandidate.count({ where: { brfId: t.brfId } }),
        ]),
      ),
    );
    const idempotencyResults = PILOT_TARGETS.map((t, i) => ({
      target: t.label,
      externalSourceCandidateCountBefore: countsBeforeSecondRun[i][0],
      externalSourceCandidateCountAfter: countsAfterSecondRun[i][0],
      documentCandidateCountBefore: countsBeforeSecondRun[i][1],
      documentCandidateCountAfter: countsAfterSecondRun[i][1],
      stable:
        countsBeforeSecondRun[i][0] === countsAfterSecondRun[i][0] &&
        countsBeforeSecondRun[i][1] === countsAfterSecondRun[i][1],
    }));
    console.log(JSON.stringify(idempotencyResults, null, 2));

    const after = {
      brf: await prisma.brf.count(),
      document: await prisma.document.count(),
      agreement: await prisma.agreement.count(),
      agreementService: await prisma.agreementService.count(),
    };
    console.log('\nEfter-snapshot:', after);
    const dataIntegrityOk =
      before.brf === after.brf &&
      before.document === after.document &&
      before.agreement === after.agreement &&
      before.agreementService === after.agreementService;
    console.log(
      'Dataintegritet (Brf/Document/Agreement/AgreementService oförändrade):',
      dataIntegrityOk,
    );

    const report = {
      generatedAt: new Date().toISOString(),
      before,
      after,
      dataIntegrityOk,
      firstRun,
      idempotencyResults,
    };

    const logDir = path.resolve(
      __dirname,
      '../../../../website-document-discovery-pilot-logs',
    );
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(
      logDir,
      `brf-020a-pilot-${report.generatedAt.replace(/[:.]/g, '-')}.json`,
    );
    fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`\nFullständig rapport (JSON) skriven till: ${logPath}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('BRF-020A-piloten misslyckades:', err);
  process.exit(1);
});
