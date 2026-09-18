import 'dotenv/config';
import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { classifyProvenanceField } from '../document-provenance-resolver';

/**
 * BRF-091 DEL 8/9/10: HELT READ-ONLY. Fryser (live query, samma regel som
 * `provenance-backfill-preflight.pilot.cli.ts`: EXACT_MATCH kräver att
 * SAMTLIGA kandidater som pekar på dokumentet är exakt överens) den
 * DETERMINISTISKA target-populationen för sourceId-backfillen till en
 * JSON-fil (för stor för en TS-array-literal, se BRF-087B/089-mönstret) -
 * `provenance-backfill-run.pilot.cli.ts` läser SEDAN uteslutande från
 * DENNA fil med statisk `--start`/`--limit`-chunkning, ALDRIG en ny,
 * live-omhärledd "återstående utan sourceId"-fråga (BRF-083s permanenta
 * regel - en sådan fråga skulle krympa mellan varje chunk).
 *
 * discoveryPageUrl kan ENDAST skrivas för dokument som OCKSÅ får en
 * `Source`-rad skapad (dvs. sourceId EXACT_MATCH) - ett dokument med
 * AMBIGUOUS sourceId kan därför STRUKTURELLT inte få en discoveryPageUrl
 * denna sprint, oavsett hur entydig dess discovery-URL i sig är (45 sådana
 * dokument identifierade i preflighten). Detta är inte en gissning utan en
 * konsekvens av VAR fältet semantiskt lever (se schema.prisma).
 */

const OUTPUT_PATH = join(__dirname, 'data', 'brf-091-sourceid-target.json');

interface TargetRow {
  documentId: string;
  brfId: string;
  uploadedAt: string;
  resolvedUrl: string;
  resolvedDiscoveryPageUrl: string | null;
  descriptionDiscoveryMethod: string;
  descriptionSourceDomain: string;
  descriptionSourcePageUrl: string | null;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    '=== BRF-091 DEL 8/9/10: FREEZE SOURCEID/DISCOVERY-URL TARGET ===',
  );

  const documents = await prisma.document.findMany({
    where: { sourceId: null },
    select: { id: true, brfId: true, uploadedAt: true },
  });
  const documentIds = documents.map((d) => d.id);
  const candidates = await prisma.documentCandidate.findMany({
    where: { importedDocumentId: { in: documentIds } },
    select: {
      importedDocumentId: true,
      brfId: true,
      url: true,
      sourcePageUrl: true,
      discoveryMethod: true,
      sourceDomain: true,
      discoveredAt: true,
    },
  });
  const candidatesByDoc = new Map<string, typeof candidates>();
  for (const c of candidates) {
    if (!c.importedDocumentId) continue;
    const list = candidatesByDoc.get(c.importedDocumentId) ?? [];
    list.push(c);
    candidatesByDoc.set(c.importedDocumentId, list);
  }

  const target: TargetRow[] = [];
  let ambiguous = 0;
  let noMatch = 0;
  let withDiscoveryUrl = 0;

  for (const doc of documents) {
    const docCandidates = (candidatesByDoc.get(doc.id) ?? []).filter(
      (c) => c.brfId === doc.brfId,
    );
    const urlClass = classifyProvenanceField(docCandidates.map((c) => c.url));
    if (urlClass.status !== 'EXACT_MATCH') {
      if (urlClass.status === 'AMBIGUOUS') ambiguous += 1;
      else noMatch += 1;
      continue;
    }
    const pageUrlClass = classifyProvenanceField(
      docCandidates.map((c) => c.sourcePageUrl),
    );
    if (pageUrlClass.status === 'EXACT_MATCH') withDiscoveryUrl += 1;

    // Deterministisk tie-break för det FRIA beskrivningstextfältet ENDAST
    // (identitetsfälten url/discoveryPageUrl är redan bevisat entydiga
    // ovan, oavsett vilken kandidatrad som väljs här) - tidigast upptäckt.
    const sorted = [...docCandidates].sort(
      (a, b) => a.discoveredAt.getTime() - b.discoveredAt.getTime(),
    );
    const primary = sorted[0];

    target.push({
      documentId: doc.id,
      brfId: doc.brfId,
      uploadedAt: doc.uploadedAt.toISOString(),
      resolvedUrl: urlClass.value!,
      resolvedDiscoveryPageUrl:
        pageUrlClass.status === 'EXACT_MATCH' ? pageUrlClass.value : null,
      descriptionDiscoveryMethod: primary.discoveryMethod,
      descriptionSourceDomain: primary.sourceDomain,
      descriptionSourcePageUrl: primary.sourcePageUrl,
    });
  }

  const sorted = [...target].sort((a, b) =>
    a.documentId.localeCompare(b.documentId),
  );

  console.log('DOCUMENT_WITHOUT_SOURCE_ID (live):', documents.length);
  console.log('EXACT_MATCH (frusen target):', sorted.length);
  console.log('  - varav med EXACT discoveryPageUrl också:', withDiscoveryUrl);
  console.log(
    '  - varav utan discoveryPageUrl (NO_DISCOVERY_URL):',
    sorted.length - withDiscoveryUrl,
  );
  console.log('AMBIGUOUS (0 write, ej i target):', ambiguous);
  console.log('NO_MATCH (0 write, ej i target):', noMatch);
  console.log(
    'Kontroll:',
    sorted.length + ambiguous + noMatch,
    '===',
    documents.length,
    sorted.length + ambiguous + noMatch === documents.length
      ? 'OK'
      : 'AVVIKELSE',
  );

  mkdirSync(join(__dirname, 'data'), { recursive: true });
  writeFileSync(OUTPUT_PATH, JSON.stringify(sorted, null, 2), 'utf-8');
  console.log(
    `\nFrusen target skriven till ${OUTPUT_PATH} (${sorted.length} rader).`,
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-091 freeze misslyckades:', err);
  process.exit(1);
});
