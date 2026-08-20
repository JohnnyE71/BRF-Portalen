import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { SafeHttpClient } from '../safe-fetch/safe-http-client';
import { DocumentDiscoveryService } from '../document-discovery.service';
import { PdfIdentityInspector } from '../providers/pdf-identity-inspector';
import { isUrlAllowedByRobots } from '../providers/robots-txt';
import { DiscoveryProvider } from '../providers/discovery-provider.interface';
import { DocumentsService } from '../../documents/documents.service';

/**
 * BRF-020A4 DEL 7/8: LIVE, read-only-ish (ett enda avsiktligt MISSLYCKAT
 * importförsök, ingen fil sparas) verifiering av att den nya robots-policyn
 * (DEL 3/4/5) fungerar mot RIKTIGA SBC-URL:er - inte bara mockade tester.
 *
 * Kör INGEN ny discovery (varken för Galeasen eller Skintebodalen) - rör
 * ENDAST redan existerande DocumentCandidate-rader från BRF-020A3.
 * Skapar ALDRIG en Document-rad.
 */

const GALEASEN_CANDIDATE_ID = 'cmt0aaemz001higohjm7enl5o'; // Årsredovisning 2023.pdf, BRF-020A3
const GALEASEN_DOWNLOAD_URL =
  'https://hemma.sbc.se/scripts/php/download.php?file=a217be15779ec5a297aa105025191139ed28d968f147c92983206779b1a45e703a8ab737&id=12942585';
const SKINTEBODALEN_DOWNLOAD_URL =
  'https://hemma.sbc.se/scripts/php/download.php?id=12882276&file=3ec6085dec866ea9a38ff137e31780ca5b4f3ec6c977bc58e305ce1ba9cf067e8d4475da';
const HEMSIDA_CONFIG_URL =
  'https://hemsida.sbc.se/api/public/website/configs/brf-galeasen-linnestaden';
const HEMSIDA_DOCUMENTS_URL =
  'https://hemsida.sbc.se/api/public/website/documents-with-folders/5158';

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const safeHttp = new SafeHttpClient();

  console.log(
    '\n=== BRF-020A4 DEL 7/8: SBC-importpolicy - LIVE-verifiering ===\n',
  );

  try {
    console.log('--- DEL 1: robots.txt-klassificering mot riktiga URL:er ---');
    const checks: Array<{ label: string; url: string; expected: boolean }> = [
      {
        label: 'Galeasen dokumentnedladdning (hemma.sbc.se)',
        url: GALEASEN_DOWNLOAD_URL,
        expected: false,
      },
      {
        label: 'Skintebodalen dokumentnedladdning (hemma.sbc.se, kontrollfall)',
        url: SKINTEBODALEN_DOWNLOAD_URL,
        expected: false,
      },
      {
        label: 'Galeasen config-API (hemsida.sbc.se)',
        url: HEMSIDA_CONFIG_URL,
        expected: true,
      },
      {
        label: 'Galeasen documents-with-folders (hemsida.sbc.se)',
        url: HEMSIDA_DOCUMENTS_URL,
        expected: true,
      },
    ];
    const robotsResults: Record<string, unknown>[] = [];
    for (const check of checks) {
      const allowed = await isUrlAllowedByRobots(safeHttp, check.url);
      const ok = allowed === check.expected;
      console.log(
        `${ok ? '✓' : '✗ AVVIKELSE'} ${check.label}: allowed=${allowed} (förväntat ${check.expected})`,
      );
      robotsResults.push({ ...check, allowed, ok });
    }

    console.log(
      '\n--- DEL 7: approveAndImport() mot en RIKTIG Galeasen-kandidat ---',
    );
    const beforeDocumentCount = await prisma.document.count();
    const beforeCandidate = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: GALEASEN_CANDIDATE_ID },
      select: { id: true, status: true, url: true, discoveredFileName: true },
    });
    console.log('Kandidat före:', beforeCandidate);

    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    const documentDiscovery = new DocumentDiscoveryService(
      prisma,
      {} as DocumentsService, // approveAndImport anropar denna EFTER robots-kontrollen - men kontrollen ska stoppa innan dess.
      safeHttp,
      pdfIdentityInspector,
      [] as DiscoveryProvider[], // ingen ny discovery körs - se filkommentaren.
    );

    let importOutcome: { blocked: boolean; message: string };
    try {
      await documentDiscovery.approveAndImport(GALEASEN_CANDIDATE_ID);
      importOutcome = {
        blocked: false,
        message: 'OFÖRVÄNTAT: importen lyckades.',
      };
    } catch (err) {
      importOutcome = { blocked: true, message: (err as Error).message };
    }
    console.log('Importförsök:', importOutcome);

    const afterCandidate = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: GALEASEN_CANDIDATE_ID },
      select: { id: true, status: true, importedDocumentId: true, notes: true },
    });
    console.log('Kandidat efter:', afterCandidate);

    const afterDocumentCount = await prisma.document.count();
    console.log(
      `\nDocument-radantal: före=${beforeDocumentCount}, efter=${afterDocumentCount} (ska vara identiska)`,
    );

    const summary = {
      generatedAt: new Date().toISOString(),
      robotsResults,
      allRobotsChecksAsExpected: robotsResults.every((r) => r.ok),
      importBlockedAsExpected:
        importOutcome.blocked &&
        importOutcome.message.includes('ROBOTS_DISALLOWED') &&
        afterCandidate.status === 'FAILED' &&
        afterCandidate.importedDocumentId === null,
      documentCountUnchanged: beforeDocumentCount === afterDocumentCount,
    };
    console.log('\n=== SAMMANFATTNING ===');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('BRF-020A4 DEL 7/8-verifieringen misslyckades:', err);
  process.exit(1);
});
