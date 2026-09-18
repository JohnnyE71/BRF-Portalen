import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import {
  classifyProvenanceField,
  ProvenanceFieldMatchStatus,
} from '../document-provenance-resolver';

/**
 * BRF-091 DEL 3/5: HELT READ-ONLY preflight. Klassificerar, för VARJE
 * `Document`, om `sourceId` (DEL 3) respektive den nya `discoveryPageUrl`
 * (DEL 5) kan härledas DETERMINISTISKT ur redan lagrad
 * `DocumentCandidate`-data - eller om underlaget är tvetydigt/saknas.
 *
 * DEL 4/STOPPREGEL: "Ingen heuristisk mest sannolik source." Denna
 * preflight använder därför EN enda regel, konsekvent för båda fälten:
 * EXACT_MATCH kräver att SAMTLIGA `DocumentCandidate`-rader som pekar på
 * dokumentet (`importedDocumentId`) är EXAKT ÖVERENS OM VÄRDET (byte-
 * identisk sträng) - om två rader anger OLIKA `url` (resp. olika
 * `sourcePageUrl`) för SAMMA dokument är utfallet AMBIGUOUS, aldrig en
 * gissning om vilken som är "mest trolig". 0 rader/candidates som pekar
 * på dokumentet alls, eller endast `null`-värden, ger NO_MATCH.
 *
 * `direct URL` (DEL 2: url till SJÄLVA PDF-filen) och `discoveryPageUrl`
 * (sidan där länken hittades) klassificeras HELT OBEROENDE av varandra -
 * ett dokument kan t.ex. vara EXACT_MATCH för det ena och AMBIGUOUS/
 * NO_MATCH för det andra.
 */

interface DocPreflightResult {
  documentId: string;
  brfId: string;
  sourceIdStatus: ProvenanceFieldMatchStatus;
  resolvedUrl: string | null;
  discoveryUrlStatus: ProvenanceFieldMatchStatus;
  resolvedDiscoveryPageUrl: string | null;
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log(
    '=== BRF-091 DEL 3/5: PROVENANCE BACKFILL PREFLIGHT (READ-ONLY) ===',
  );

  const documents = await prisma.document.findMany({
    select: { id: true, brfId: true, sourceId: true, uploadedAt: true },
  });
  console.log('TOTAL_DOCUMENTS:', documents.length);

  const withSourceId = documents.filter((d) => d.sourceId !== null).length;
  console.log('DOCUMENT_WITH_SOURCE_ID:', withSourceId);
  console.log('DOCUMENT_WITHOUT_SOURCE_ID:', documents.length - withSourceId);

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

  const results: DocPreflightResult[] = [];
  let brfMismatch = 0;
  for (const doc of documents) {
    const docCandidates = candidatesByDoc.get(doc.id) ?? [];
    // DEL 26 punkt 17: säkerhetskontroll - en kandidat som pekar på detta
    // Document men har ett ANNAT brfId vore en dataanomali. Räknas och
    // exkluderas defensivt från underlaget (aldrig litat på), rör aldrig
    // klassificeringen tyst.
    const sameBrfCandidates = docCandidates.filter(
      (c) => c.brfId === doc.brfId,
    );
    if (sameBrfCandidates.length !== docCandidates.length) {
      brfMismatch += docCandidates.length - sameBrfCandidates.length;
    }

    const urlClass = classifyProvenanceField(
      sameBrfCandidates.map((c) => c.url),
    );
    const pageUrlClass = classifyProvenanceField(
      sameBrfCandidates.map((c) => c.sourcePageUrl),
    );

    results.push({
      documentId: doc.id,
      brfId: doc.brfId,
      sourceIdStatus: urlClass.status,
      resolvedUrl: urlClass.value,
      discoveryUrlStatus: pageUrlClass.status,
      resolvedDiscoveryPageUrl: pageUrlClass.value,
    });
  }

  console.log('\n=== DEL 3: SOURCEID PREFLIGHT (direct URL) ===');
  const sourceIdCounts = { EXACT_MATCH: 0, AMBIGUOUS: 0, NO_MATCH: 0 };
  for (const r of results) sourceIdCounts[r.sourceIdStatus] += 1;
  console.log(sourceIdCounts);

  console.log('\n=== DEL 5: DISCOVERY PAGE URL PREFLIGHT ===');
  const discoveryCounts = { EXACT_MATCH: 0, AMBIGUOUS: 0, NO_MATCH: 0 };
  for (const r of results) discoveryCounts[r.discoveryUrlStatus] += 1;
  console.log({
    EXACT_DISCOVERY_URL: discoveryCounts.EXACT_MATCH,
    AMBIGUOUS_DISCOVERY_URL: discoveryCounts.AMBIGUOUS,
    NO_DISCOVERY_URL: discoveryCounts.NO_MATCH,
  });

  console.log(
    '\n=== SÄKERHETSKONTROLL: brf-mismatch-kandidater (exkluderade, aldrig litade på) ===',
  );
  console.log(
    'Antal:',
    brfMismatch,
    brfMismatch > 0 ? '(GRANSKA - oväntat)' : '(förväntat: 0)',
  );

  console.log(
    '\n=== AMBIGUOUS-EXEMPEL (sourceId, upp till 10, för mänsklig granskning) ===',
  );
  for (const r of results
    .filter((x) => x.sourceIdStatus === 'AMBIGUOUS')
    .slice(0, 10)) {
    const cands = candidatesByDoc.get(r.documentId) ?? [];
    console.log(
      `  document=${r.documentId} brf=${r.brfId} urls=${JSON.stringify([...new Set(cands.map((c) => c.url))])}`,
    );
  }

  console.log(
    '\n=== KRYSSKONTROLL: sourceId EXACT_MATCH men discoveryUrl olika status (illustrerar oberoende klassificering) ===',
  );
  const crossTab = new Map<string, number>();
  for (const r of results) {
    const key = `sourceId=${r.sourceIdStatus} / discoveryUrl=${r.discoveryUrlStatus}`;
    crossTab.set(key, (crossTab.get(key) ?? 0) + 1);
  }
  console.log(Object.fromEntries(crossTab));

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-091 preflight misslyckades:', err);
  process.exit(1);
});
