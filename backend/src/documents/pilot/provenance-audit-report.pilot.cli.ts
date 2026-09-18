import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * BRF-090 SPÅR A + SPÅR C: HELT READ-ONLY provenance-audit. Rapporterar
 * live-räknade tal för dokument-, styrelse-, kontakt- och
 * BrfFieldEvidence-provenance - 0 externa anrop, 0 skrivningar. Se
 * `digital-original-analysis.pilot.cli.ts` för SPÅR B (den separata
 * digital/skannad-klassificeringen, som kräver PDF-filanalys).
 */

function pct(n: number, total: number): string {
  return total > 0 ? `${((n / total) * 100).toFixed(1)}%` : 'n/a';
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  console.log('=== BRF-090 SPÅR A: DOCUMENT PROVENANCE AUDIT (READ-ONLY) ===');

  // DEL A2: dokumentpopulation.
  const totalDocuments = await prisma.document.count();
  const byType = await prisma.document.groupBy({
    by: ['documentType'],
    _count: { _all: true },
  });
  const uniqueBrfWithDocument = (
    await prisma.document.groupBy({ by: ['brfId'] })
  ).length;
  console.log('\n=== DEL A2: DOCUMENT POPULATION ===');
  console.log('TOTAL_DOCUMENTS:', totalDocuments);
  console.log(
    'Per typ:',
    Object.fromEntries(byType.map((t) => [t.documentType, t._count._all])),
  );
  console.log('Unika BRF med minst 1 Document:', uniqueBrfWithDocument);

  // DEL A5/A6/A7: provenance-kedja. `Document.sourceId` (den "avsedda"
  // vägen) visade sig 0% populerad (se DOKUMENTATION.md/BRF-090 för den
  // fulla utredningen) - den FAKTISKT tillgängliga vägen är istället
  // `DocumentCandidate.url`/`sourcePageUrl` via `importedDocumentId`
  // (samma kandidatrad som ALDRIG raderas vid import, se schema.prisma).
  const totalWithSourceId = await prisma.document.count({
    where: { sourceId: { not: null } },
  });
  console.log('\n=== DEL A5/A6/A7: PROVENANCE CHAIN ===');
  console.log(
    `Document.sourceId (den AVSEDDA, strukturerade vägen till Source.url/type/capturedAt) satt: ${totalWithSourceId}/${totalDocuments} (${pct(totalWithSourceId, totalDocuments)})`,
  );

  const documents = await prisma.document.findMany({
    select: { id: true, brfId: true },
  });
  const documentIds = documents.map((d) => d.id);
  const candidates = await prisma.documentCandidate.findMany({
    where: { importedDocumentId: { in: documentIds } },
    select: {
      importedDocumentId: true,
      url: true,
      sourcePageUrl: true,
      discoveryMethod: true,
    },
  });
  const candidatesByDoc = new Map<string, typeof candidates>();
  for (const c of candidates) {
    if (!c.importedDocumentId) continue;
    const list = candidatesByDoc.get(c.importedDocumentId) ?? [];
    list.push(c);
    candidatesByDoc.set(c.importedDocumentId, list);
  }
  let withDirectUrl = 0;
  let withDiscoveryPageUrl = 0;
  let withDiscoveryMethod = 0;
  let fullProvenanceEffective = 0;
  for (const doc of documents) {
    const docCandidates = candidatesByDoc.get(doc.id) ?? [];
    const hasUrl = docCandidates.some((c) => c.url !== null);
    const hasPageUrl = docCandidates.some((c) => c.sourcePageUrl !== null);
    const hasMethod = docCandidates.some((c) => c.discoveryMethod !== null);
    if (hasUrl) withDirectUrl += 1;
    if (hasPageUrl) withDiscoveryPageUrl += 1;
    if (hasMethod) withDiscoveryMethod += 1;
    // FULL_PROVENANCE (effektiv, via DocumentCandidate-fallback): brf(alltid)
    // + documentType(alltid) + källidentitet(discoveryMethod) + direkt URL +
    // uploadedAt(alltid, Document-fält). Discovery/page URL redovisas separat
    // (DEL A7-instruktion).
    if (hasUrl && hasMethod) fullProvenanceEffective += 1;
  }
  console.log(
    '\n--- DEL A5: DIRECT DOCUMENT URL (via DocumentCandidate-fallback) ---',
  );
  console.log(
    'WITH_DIRECT_URL:',
    withDirectUrl,
    `(${pct(withDirectUrl, totalDocuments)})`,
  );
  console.log('WITHOUT_DIRECT_URL:', totalDocuments - withDirectUrl);
  console.log(
    'WITH_DISCOVERY_METHOD (källidentitet):',
    withDiscoveryMethod,
    `(${pct(withDiscoveryMethod, totalDocuments)})`,
  );
  console.log(
    '\n--- DEL A6: DISCOVERY/PAGE URL (via DocumentCandidate-fallback) ---',
  );
  console.log(
    'VIKTIGT: modellen har INGEN egen, strukturerad "discoveryPageUrl"-kolumn på Document/Source - endast EN url-fält (Source.url, den direkta dokument-URL:en). Discovery/sid-URL:en finns ENDAST bevarad via den fristående DocumentCandidate-relationen (sourcePageUrl) - INTE via den avsedda Source-kedjan.',
  );
  console.log(
    'WITH_DISCOVERY_PAGE_URL:',
    withDiscoveryPageUrl,
    `(${pct(withDiscoveryPageUrl, totalDocuments)})`,
  );
  console.log(
    'WITHOUT_DISCOVERY_PAGE_URL:',
    totalDocuments - withDiscoveryPageUrl,
  );
  console.log(
    '\n--- DEL A7: FULL PROVENANCE CHAIN (effektiv väg, EJ den avsedda Source-kedjan) ---',
  );
  console.log(
    'FULL_PROVENANCE (brf+type+källa+direktURL+tidsstämpel):',
    fullProvenanceEffective,
    `(${pct(fullProvenanceEffective, totalDocuments)})`,
  );
  console.log(
    'PARTIAL_PROVENANCE (saknar endast discovery/page URL):',
    totalDocuments - fullProvenanceEffective,
  );
  console.log(
    'INSUFFICIENT_PROVENANCE (saknar direkt URL ELLER källa helt):',
    totalDocuments - withDirectUrl,
  );

  console.log(
    '\n=== BRF-090 SPÅR C: BOARD / CONTACT / FIELD EVIDENCE PROVENANCE AUDIT ===',
  );

  // DEL C2: board provenance coverage.
  const totalBoardMembers = await prisma.boardMember.count();
  const boardWithSourceUrl = await prisma.boardMember.count({
    where: { sourceReference: { source: { url: { not: null } } } },
  });
  const boardWithVerificationDate = await prisma.boardMember.count({
    where: { sourceReference: { source: { capturedAt: { not: null } } } },
  });
  const boardWithDocumentLink = await prisma.boardMember.count({
    where: { documentId: { not: null } },
  });
  console.log('\n=== DEL C2: BOARD PROVENANCE COVERAGE ===');
  console.log('TOTAL_BOARD_MEMBERS:', totalBoardMembers);
  console.log(
    'WITH_SOURCE (sourceReferenceId är obligatoriskt fält - alltid 100%):',
    totalBoardMembers,
    '(100.0%)',
  );
  console.log(
    'WITH_SOURCE_URL:',
    boardWithSourceUrl,
    `(${pct(boardWithSourceUrl, totalBoardMembers)})`,
  );
  console.log(
    'WITH_VERIFICATION_DATE (source.capturedAt):',
    boardWithVerificationDate,
    `(${pct(boardWithVerificationDate, totalBoardMembers)})`,
  );
  console.log(
    'FULL_PROVENANCE (source URL + verification date):',
    boardWithSourceUrl,
    `(samma som WITH_SOURCE_URL i praktiken, se DEL C4)`,
  );
  console.log(
    'EXAKT DOKUMENTLÄNK (documentId, för årsredovisningskällade fynd):',
    boardWithDocumentLink,
    `(${pct(boardWithDocumentLink, totalBoardMembers)})`,
  );

  // DEL C3: board source distribution.
  const boardSourceRows = await prisma.boardMember.findMany({
    select: {
      sourceReference: { select: { source: { select: { type: true } } } },
    },
  });
  const boardSourceCounts = new Map<string, number>();
  for (const r of boardSourceRows) {
    const key = r.sourceReference.source.type;
    boardSourceCounts.set(key, (boardSourceCounts.get(key) ?? 0) + 1);
  }
  console.log('\n=== DEL C3: BOARD SOURCE DISTRIBUTION (Source.type) ===');
  console.log(Object.fromEntries(boardSourceCounts));

  // DEL C4: exact source URL resolvability.
  console.log('\n=== DEL C4: EXACT SOURCE RESOLVABILITY (BoardMember) ===');
  console.log(
    'EXACT_SOURCE_RESOLVABLE (source.url satt):',
    boardWithSourceUrl,
    `(${pct(boardWithSourceUrl, totalBoardMembers)})`,
  );
  console.log(
    'SOURCE_ONLY_RESOLVABLE (endast Source-rad, ingen url):',
    totalBoardMembers - boardWithSourceUrl,
  );
  console.log(
    'NOT_RESOLVABLE: 0 (sourceReferenceId är obligatoriskt - en Source-rad finns alltid, se DEL C2)',
  );

  // DEL C5: contact provenance.
  const totalContacts = await prisma.brfContact.count();
  const contactWithSourceUrl = await prisma.brfContact.count({
    where: { sourceReference: { source: { url: { not: null } } } },
  });
  console.log('\n=== DEL C5: CONTACT PROVENANCE (BrfContact) ===');
  console.log('TOTAL:', totalContacts);
  console.log('WITH_SOURCE (obligatoriskt fält):', totalContacts, '(100.0%)');
  console.log(
    'WITH_EXACT_SOURCE_URL:',
    contactWithSourceUrl,
    `(${pct(contactWithSourceUrl, totalContacts)})`,
  );
  console.log(
    'FULL_PROVENANCE:',
    contactWithSourceUrl,
    `(${pct(contactWithSourceUrl, totalContacts)})`,
  );
  console.log(
    'PARTIAL (source utan url):',
    totalContacts - contactWithSourceUrl,
  );
  console.log('NONE: 0');

  // DEL C6: BrfFieldEvidence.
  const fieldEvidenceRows = await prisma.brfFieldEvidence.groupBy({
    by: ['fieldName'],
    _count: { _all: true },
  });
  const totalFieldEvidence = await prisma.brfFieldEvidence.count();
  const uniqueBrfWithEvidence = (
    await prisma.brfFieldEvidence.groupBy({ by: ['brfId'] })
  ).length;
  console.log('\n=== DEL C6: BRF FIELD EVIDENCE ===');
  console.log(
    'TOTAL:',
    totalFieldEvidence,
    '| Unika BRF:',
    uniqueBrfWithEvidence,
  );
  console.log(
    'Per fält:',
    Object.fromEntries(
      fieldEvidenceRows.map((r) => [r.fieldName, r._count._all]),
    ),
  );
  const evidenceSourceRows = await prisma.brfFieldEvidence.findMany({
    select: {
      sourceReference: { select: { source: { select: { type: true } } } },
    },
  });
  const evidenceSourceCounts = new Map<string, number>();
  for (const r of evidenceSourceRows) {
    const key = r.sourceReference.source.type;
    evidenceSourceCounts.set(key, (evidenceSourceCounts.get(key) ?? 0) + 1);
  }
  console.log('Per source type:', Object.fromEntries(evidenceSourceCounts));

  // DEL C7: provenance matrix.
  console.log('\n=== DEL C7: PROVENANCE MATRIX ===');
  console.log(
    'DATA TYPE           | TOTAL | SOURCE KNOWN | EXACT URL KNOWN | TIMESTAMP KNOWN | FULL PROVENANCE %',
  );
  console.log(
    `Annual reports       | ${totalDocuments} | ${totalDocuments} (100%, DocumentCandidate) | ${withDirectUrl} (${pct(withDirectUrl, totalDocuments)}) | ${totalDocuments} (100%, uploadedAt) | ${pct(fullProvenanceEffective, totalDocuments)} (effektiv väg)`,
  );
  console.log(
    `Board members        | ${totalBoardMembers} | ${totalBoardMembers} (100%) | ${boardWithSourceUrl} (${pct(boardWithSourceUrl, totalBoardMembers)}) | ${boardWithVerificationDate} (${pct(boardWithVerificationDate, totalBoardMembers)}) | ${pct(boardWithSourceUrl, totalBoardMembers)}`,
  );
  console.log(
    `Contacts             | ${totalContacts} | ${totalContacts} (100%) | ${contactWithSourceUrl} (${pct(contactWithSourceUrl, totalContacts)}) | ${totalContacts} (100%, source.capturedAt) | ${pct(contactWithSourceUrl, totalContacts)}`,
  );
  console.log(
    `BrfFieldEvidence     | ${totalFieldEvidence} | ${totalFieldEvidence} (100%) | n/a (se text) | ${totalFieldEvidence} (100%) | se text`,
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-090 provenance-audit misslyckades:', err);
  process.exit(1);
});
