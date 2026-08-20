import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  SafeFetchError,
  SafeFetchOptions,
  SafeHttpClient,
} from '../safe-fetch/safe-http-client';
import { DocumentDiscoveryService } from '../document-discovery.service';
import { BrfWebsiteProvider } from '../providers/brf-website.provider';
import { SbcWebsiteProvider } from '../providers/sbc-website.provider';
import { PdfIdentityInspector } from '../providers/pdf-identity-inspector';
import { DiscoveryProvider } from '../providers/discovery-provider.interface';
import { DocumentsService } from '../../documents/documents.service';
import { DiscoveryMethod } from '../../../generated/prisma/client';

/**
 * BRF-020A3 DEL 12/13/14/17: kontrollerad persistenspilot. Kör den RIKTIGA,
 * oförändrade DocumentDiscoveryService.runDiscovery() (samma produktionskod
 * som providers.module.ts registrerar) - bygger INGEN parallell pipeline.
 * Skapar DocumentCandidate-rader ENDAST för Galeasen (det enda målet nedan) -
 * ALDRIG Document, ALDRIG auto-godkännande, ALDRIG ändring av Brf.
 *
 * VIKTIGT UNDANTAG (se BRF-020A3 DEL 6/9-fyndet i slutrapporten):
 * `PdfIdentityInspector` (BEFINTLIG, oförändrad produktionskod) hämtar
 * normalt själva PDF-bytes för upp till 20 kandidater per körning för att
 * leta identitetssignaler i dokumenttexten - UTAN egen robots.txt-kontroll
 * (den koden litar på att providerns egen crawl redan respekterat robots.txt
 * för den domän länken hittades på). SBC:s faktiska filvärd (`hemma.sbc.se`,
 * hämtat från config-API:ets `loginUrl` - se sbc-contract.ts) har en
 * robots.txt som uttryckligen INTE tillåter automatiserad hämtning av
 * nedladdningssökvägen (`Disallow: /*` med bara ett fåtal `Allow`-undantag).
 * Denna pilot blockerar DÄRFÖR explicit PdfIdentityInspector-hämtningar mot
 * den värden (se `RobotsRespectingPdfFetchClient` nedan) - en pilot-lokal
 * säkerhetsåtgärd, INTE en ändring av produktionskoden. DocumentCandidate-
 * raderna för Galeasen skapas ändå (med identitet byggd uteslutande från
 * SBC:s strukturerade config-API, se sbc-identity.ts) - bara den EXTRA
 * PDF-textinspektionen hoppas över för denna värd.
 */

const GALEASEN_BRF_ID = 'cmskwgk1m001270ohc9xj3k34';

// Enda kända SBC-filvärd hittad/verifierad i denna sprint (DEL 3/6) - se
// filkommentaren ovan för varför just denna blockeras i piloten.
const ROBOTS_DISALLOWED_FILE_HOSTS = new Set<string>(['hemma.sbc.se']);

class RobotsRespectingPdfFetchClient {
  constructor(private readonly real: SafeHttpClient) {}

  fetch(url: string, options?: SafeFetchOptions) {
    let hostname: string;
    try {
      hostname = new URL(url).hostname;
    } catch {
      return this.real.fetch(url, options);
    }
    if (ROBOTS_DISALLOWED_FILE_HOSTS.has(hostname)) {
      return Promise.reject(
        new SafeFetchError(
          'FORBIDDEN_URL',
          `Piloten blockerar PDF-textinspektion mot ${hostname}: robots.txt (Disallow: /*) tillåter inte automatiserad hämtning av nedladdningssökvägen - se BRF-020A3 DEL 6/9.`,
        ),
      );
    }
    return this.real.fetch(url, options);
  }
}

function buildDiscoveryProviders(
  safeHttp: SafeHttpClient,
): DiscoveryProvider[] {
  const alwaysEmptyStub = (method: DiscoveryMethod): DiscoveryProvider => ({
    method,
    discover: () => Promise.resolve([]),
  });
  return [
    new BrfWebsiteProvider(safeHttp),
    new SbcWebsiteProvider(safeHttp),
    alwaysEmptyStub(DiscoveryMethod.HSB),
    alwaysEmptyStub(DiscoveryMethod.RIKSBYGGEN),
    alwaysEmptyStub(DiscoveryMethod.SEARCH),
    alwaysEmptyStub(DiscoveryMethod.BOLAGSVERKET),
  ];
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

async function snapshot(prisma: PrismaService) {
  return {
    brf: await prisma.brf.count(),
    document: await prisma.document.count(),
    documentCandidate: await prisma.documentCandidate.count(),
    externalSourceCandidate: await prisma.externalSourceCandidate.count(),
    agreement: await prisma.agreement.count(),
    agreementService: await prisma.agreementService.count(),
    brfHash: await computeBrfCanonicalHash(prisma),
  };
}

async function candidateSummary(prisma: PrismaService, brfId: string) {
  const rows = await prisma.documentCandidate.findMany({
    where: { brfId },
    include: { evidence: true },
    orderBy: { url: 'asc' },
  });
  return rows.map((c) => ({
    id: c.id,
    url: c.url,
    sourcePageUrl: c.sourcePageUrl,
    sourceDomain: c.sourceDomain,
    discoveredFileName: c.discoveredFileName,
    discoveryMethod: c.discoveryMethod,
    suggestedDocumentType: c.suggestedDocumentType,
    suggestedFiscalYear: c.suggestedFiscalYear,
    status: c.status,
    identityConfidence: c.identityConfidence,
    notes: c.notes,
    evidence: c.evidence.map((e) => ({ type: e.type, detail: e.detail })),
  }));
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const safeHttp = new SafeHttpClient();
  const pdfIdentityInspector = new PdfIdentityInspector(
    new RobotsRespectingPdfFetchClient(safeHttp),
  );
  const documentDiscovery = new DocumentDiscoveryService(
    prisma,
    {} as DocumentsService, // aldrig anropad av runDiscovery() - bara approveAndImport() gör det, vilket denna pilot aldrig anropar.
    safeHttp,
    pdfIdentityInspector,
    buildDiscoveryProviders(safeHttp),
  );

  console.log(
    '\n=== BRF-020A3: SBC-provider persistenspilot (ENDAST Galeasen) ===\n',
  );

  try {
    const galeasen = await prisma.brf.findUnique({
      where: { id: GALEASEN_BRF_ID },
      select: { id: true, name: true, website: true, organisationNumber: true },
    });
    if (!galeasen) {
      throw new Error(
        `Galeasen (${GALEASEN_BRF_ID}) hittades inte i databasen.`,
      );
    }
    console.log('Mål:', galeasen);

    const before = await snapshot(prisma);
    console.log('\nFöre-snapshot:', {
      ...before,
      brfHash: before.brfHash.slice(0, 16) + '…',
    });

    console.log(
      '\n--- Körning 1: DocumentDiscoveryService.runDiscovery(Galeasen) ---',
    );
    const run1 = await documentDiscovery.runDiscovery(GALEASEN_BRF_ID);
    console.log('DiscoveryRun 1:', {
      status: run1.status,
      candidatesFound: run1.candidatesFound,
      errorMessage: run1.errorMessage,
    });
    const candidatesAfterRun1 = await candidateSummary(prisma, GALEASEN_BRF_ID);
    console.log(`Kandidater efter körning 1: ${candidatesAfterRun1.length}`);
    console.log(JSON.stringify(candidatesAfterRun1, null, 2));

    console.log(
      '\n--- Körning 2 (idempotenskontroll): samma BRF körs igen ---',
    );
    const run2 = await documentDiscovery.runDiscovery(GALEASEN_BRF_ID);
    console.log('DiscoveryRun 2:', {
      status: run2.status,
      candidatesFound: run2.candidatesFound,
      errorMessage: run2.errorMessage,
    });
    const candidatesAfterRun2 = await candidateSummary(prisma, GALEASEN_BRF_ID);
    console.log(`Kandidater efter körning 2: ${candidatesAfterRun2.length}`);

    const idempotent =
      candidatesAfterRun1.length === candidatesAfterRun2.length &&
      JSON.stringify(candidatesAfterRun1.map((c) => c.url).sort()) ===
        JSON.stringify(candidatesAfterRun2.map((c) => c.url).sort()) &&
      candidatesAfterRun2.every((c) => c.id) &&
      new Set(candidatesAfterRun2.map((c) => c.id)).size ===
        candidatesAfterRun2.length &&
      // Samma primärnycklar båda gångerna - alltså UPPDATERADE rader, inte nya.
      JSON.stringify(candidatesAfterRun1.map((c) => c.id).sort()) ===
        JSON.stringify(candidatesAfterRun2.map((c) => c.id).sort());
    console.log(
      '\nIdempotent (samma kandidat-URL:er/id:n båda körningarna, inga dubbletter):',
      idempotent,
    );

    // DEL 12: "ENDAST för Galeasen" - verifiera att INGEN annan BRF fick nya
    // DocumentCandidate-rader av denna pilot (t.ex. kontrollfallet
    // Skintebodalens Brf, som medvetet ALDRIG kördes genom runDiscovery här).
    const otherBrfCandidateCount = await prisma.documentCandidate.count({
      where: { brfId: { not: GALEASEN_BRF_ID } },
    });

    const after = await snapshot(prisma);
    console.log('\nEfter-snapshot:', {
      ...after,
      brfHash: after.brfHash.slice(0, 16) + '…',
    });

    const onlyDocumentCandidateChanged =
      before.brf === after.brf &&
      before.document === after.document &&
      before.externalSourceCandidate === after.externalSourceCandidate &&
      before.agreement === after.agreement &&
      before.agreementService === after.agreementService &&
      before.brfHash === after.brfHash;
    console.log(
      '\nDataintegritet (Brf/Document/ExternalSourceCandidate/Agreement/AgreementService/Brf-hash OFÖRÄNDRADE):',
      onlyDocumentCandidateChanged,
    );
    console.log(
      'DocumentCandidate-rader för ANDRA BRF:er än Galeasen (ska vara 0):',
      otherBrfCandidateCount,
    );

    const report = {
      generatedAt: new Date().toISOString(),
      galeasen,
      before,
      after,
      run1: { status: run1.status, candidatesFound: run1.candidatesFound },
      run2: { status: run2.status, candidatesFound: run2.candidatesFound },
      candidates: candidatesAfterRun2,
      idempotent,
      onlyDocumentCandidateChanged,
      otherBrfCandidateCount,
    };

    const logDir = path.resolve(
      __dirname,
      '../../../../sbc-provider-pilot-logs',
    );
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(
      logDir,
      `brf-020a3-pilot-${report.generatedAt.replace(/[:.]/g, '-')}.json`,
    );
    fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`\nFullständig rapport (JSON) skriven till: ${logPath}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('BRF-020A3-piloten misslyckades:', err);
  process.exit(1);
});
