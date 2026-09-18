import { PrismaService } from '../prisma/prisma.service';
import {
  resolveDocumentProvenance,
  DocumentProvenanceOrigin,
} from './document-provenance-resolver';
import { friendlySourceName } from './document-provenance-display';

/**
 * BRF-092 DEL 1/2: batchad (0 N+1, samma mönster som redan etablerade
 * `fetchManagementCompaniesByDocumentId()` i documents.service.ts) väg från
 * ett gäng `Document`-rader till en färdig, per-dokument API-proveniens -
 * byggd på den redan testade `resolveDocumentProvenance()` (BRF-091).
 * ENDA nya I/O:t är EN `DocumentCandidate`-fråga för de dokument som
 * saknar `sourceId` (LEGACY_FALLBACK-kandidater) - dokument med redan satt
 * `sourceId` behöver ingen extra fråga alls (CANONICAL löses direkt från
 * den redan hämtade `document.source`).
 */

export interface DocumentProvenanceApiShape {
  sourceType: string | null;
  sourceName: string | null;
  directDocumentUrl: string | null;
  discoveryPageUrl: string | null;
  retrievedAt: string | null;
  provenanceMode: DocumentProvenanceOrigin;
}

export interface DocumentForProvenance {
  id: string;
  brfId: string;
  uploadedAt: Date;
  source: {
    type: string;
    url: string | null;
    discoveryPageUrl: string | null;
    capturedAt: Date | null;
  } | null;
}

export async function resolveProvenanceForDocuments(
  prisma: PrismaService,
  documents: readonly DocumentForProvenance[],
): Promise<Map<string, DocumentProvenanceApiShape>> {
  const needsFallback = documents.filter((d) => d.source === null);
  const candidatesByDocId = new Map<
    string,
    {
      url: string;
      sourcePageUrl: string | null;
      discoveryMethod: string;
      discoveredAt: Date;
    }[]
  >();

  if (needsFallback.length > 0) {
    const documentIds = needsFallback.map((d) => d.id);
    const candidates = await prisma.documentCandidate.findMany({
      where: { importedDocumentId: { in: documentIds } },
      select: {
        importedDocumentId: true,
        brfId: true,
        url: true,
        sourcePageUrl: true,
        discoveryMethod: true,
        discoveredAt: true,
      },
    });
    const brfIdByDocId = new Map(needsFallback.map((d) => [d.id, d.brfId]));
    for (const c of candidates) {
      if (!c.importedDocumentId) continue;
      // Samma säkerhetskontroll som BRF-091s preflight/backfill - en
      // kandidat vars brfId inte matchar dokumentets EGET brfId litas
      // aldrig på, oavsett hur entydig den annars ser ut.
      if (brfIdByDocId.get(c.importedDocumentId) !== c.brfId) continue;
      const list = candidatesByDocId.get(c.importedDocumentId) ?? [];
      list.push({
        url: c.url,
        sourcePageUrl: c.sourcePageUrl,
        discoveryMethod: c.discoveryMethod,
        discoveredAt: c.discoveredAt,
      });
      candidatesByDocId.set(c.importedDocumentId, list);
    }
  }

  const result = new Map<string, DocumentProvenanceApiShape>();
  for (const doc of documents) {
    const resolved = resolveDocumentProvenance(
      doc.source,
      candidatesByDocId.get(doc.id) ?? [],
      doc.uploadedAt,
    );
    result.set(doc.id, {
      sourceType: resolved.sourceType,
      sourceName: friendlySourceName(resolved.origin, resolved.sourceName),
      directDocumentUrl: resolved.directDocumentUrl,
      discoveryPageUrl: resolved.discoveryPageUrl,
      retrievedAt: resolved.retrievedAt,
      provenanceMode: resolved.origin,
    });
  }
  return result;
}
