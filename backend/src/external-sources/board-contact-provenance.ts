import { PrismaService } from '../prisma/prisma.service';
import {
  resolveProvenanceForDocuments,
  DocumentForProvenance,
} from '../documents/document-provenance-batch';
import { friendlySourceName } from '../documents/document-provenance-display';

/**
 * BRF-093: canonical proveniens för `BoardMember`/`BrfContact` - återanvänder
 * BRF-091/092s redan etablerade byggstenar (`resolveProvenanceForDocuments()`,
 * `friendlySourceName()`) istället för ett parallellt system. Båda modellerna
 * delar EXAKT samma FK-form (`sourceReferenceId` obligatoriskt,
 * `documentId`/`externalSourceCandidateId` valfria) - EN gemensam resolver
 * täcker båda.
 *
 * DEL 4: tre möjliga utfall.
 *   EXACT_SOURCE - antingen (a) en webbcrawl-källa med en riktig, klickbar
 *     URL, eller (b) ett dokumentbaserat fynd - vi vet ALLTID EXAKT vilket
 *     Document+sida+utdrag uppgiften kom från, oavsett om den underliggande
 *     dokumentfilens EGEN url råkar vara klickbar just nu (BRF-091s 45
 *     AMBIGUOUS-fall).
 *   SOURCE_ONLY - vi vet KATEGORIN (t.ex. manuellt registrerad, eller en
 *     extern myndighetskälla vars "url" i själva verket är en intern
 *     cache-nyckel, se isBrowsableUrl nedan) men saknar en klickbar länk.
 *   UNKNOWN - i praktiken oåtkomligt idag (sourceReferenceId är ett
 *     obligatoriskt fält i schemat) men hanterat defensivt, aldrig antaget
 *     bort.
 *
 * DEL 9/STOPPREGEL: konstruerar ALDRIG en URL från t.ex. `Brf.website` -
 * `sourceUrl`/`sourcePageUrl` kommer uteslutande från faktisk, lagrad
 * provenance. Ett `Source.url`-värde som INTE är en riktig, klickbar
 * http(s)-adress (t.ex. SCB-importens interna `scb://...`-cachenyckel,
 * se BRF-023D) behandlas som "ingen klickbar länk", ALDRIG som en giltig
 * extern destination - annars hade "Visa källa" pekat på en trasig URL
 * ingen webbläsare kan öppna (en död knapp, exakt vad DEL 13 förbjuder).
 */

export type ContactProvenanceResolution =
  'EXACT_SOURCE' | 'SOURCE_ONLY' | 'UNKNOWN';

export interface ContactProvenanceApiShape {
  sourceType: string | null;
  /** Redan ett begripligt svenskt namn - null för dokumentbaserade fynd (UI:t komponerar "Årsredovisning ÅR" själv, se documentType/documentFiscalYear). */
  sourceName: string | null;
  sourceUrl: string | null;
  sourcePageUrl: string | null;
  documentId: string | null;
  documentType: string | null;
  documentFiscalYear: number | null;
  retrievedAt: string | null;
  verified: boolean;
  resolution: ContactProvenanceResolution;
}

export interface ProvenanceRecordInput {
  id: string;
  verificationStatus: string;
  documentId: string | null;
  sourceReference: {
    source: {
      type: string;
      url: string | null;
      capturedAt: Date | null;
    };
  };
}

export function isBrowsableUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface ResolvedDocumentInfo {
  documentType: string;
  fiscalYear: number | null;
  directDocumentUrl: string | null;
  discoveryPageUrl: string | null;
}

export async function resolveContactProvenanceForRecords(
  prisma: PrismaService,
  records: readonly ProvenanceRecordInput[],
): Promise<Map<string, ContactProvenanceApiShape>> {
  const documentIds = [
    ...new Set(
      records
        .map((r) => r.documentId)
        .filter((id): id is string => id !== null),
    ),
  ];

  const documentInfoById = new Map<string, ResolvedDocumentInfo>();
  if (documentIds.length > 0) {
    const documents = await prisma.document.findMany({
      where: { id: { in: documentIds } },
      select: {
        id: true,
        brfId: true,
        uploadedAt: true,
        documentType: true,
        fiscalYear: true,
        source: {
          select: {
            type: true,
            url: true,
            discoveryPageUrl: true,
            capturedAt: true,
          },
        },
      },
    });
    const documentsForProvenance: DocumentForProvenance[] = documents.map(
      (d) => ({
        id: d.id,
        brfId: d.brfId,
        uploadedAt: d.uploadedAt,
        source: d.source,
      }),
    );
    const resolved = await resolveProvenanceForDocuments(
      prisma,
      documentsForProvenance,
    );
    for (const d of documents) {
      const r = resolved.get(d.id);
      documentInfoById.set(d.id, {
        documentType: d.documentType,
        fiscalYear: d.fiscalYear,
        directDocumentUrl: isBrowsableUrl(r?.directDocumentUrl)
          ? r.directDocumentUrl
          : null,
        discoveryPageUrl: isBrowsableUrl(r?.discoveryPageUrl)
          ? r.discoveryPageUrl
          : null,
      });
    }
  }

  const result = new Map<string, ContactProvenanceApiShape>();
  for (const record of records) {
    const capturedAt = record.sourceReference?.source?.capturedAt ?? null;
    const retrievedAt = capturedAt ? capturedAt.toISOString() : null;
    const verified = record.verificationStatus === 'VERIFIED';

    if (record.documentId) {
      const info = documentInfoById.get(record.documentId);
      // DEL 4: dokumentbaserat -> alltid EXACT_SOURCE (vi känner exakt
      // Document+sida+utdrag), oavsett om dokumentets EGEN url råkar
      // resolvera till en klickbar länk just nu.
      result.set(record.id, {
        sourceType: 'DOCUMENT',
        sourceName: null,
        sourceUrl: info?.directDocumentUrl ?? null,
        sourcePageUrl: info?.discoveryPageUrl ?? null,
        documentId: record.documentId,
        documentType: info?.documentType ?? null,
        documentFiscalYear: info?.fiscalYear ?? null,
        retrievedAt,
        verified,
        resolution: 'EXACT_SOURCE',
      });
      continue;
    }

    const source = record.sourceReference?.source ?? null;
    if (!source) {
      // Defensivt - sourceReferenceId är obligatoriskt i schemat, denna
      // gren bör aldrig nås med dagens data.
      result.set(record.id, {
        sourceType: null,
        sourceName: null,
        sourceUrl: null,
        sourcePageUrl: null,
        documentId: null,
        documentType: null,
        documentFiscalYear: null,
        retrievedAt: null,
        verified,
        resolution: 'UNKNOWN',
      });
      continue;
    }

    const clickableUrl = isBrowsableUrl(source.url) ? source.url : null;
    result.set(record.id, {
      sourceType: source.type,
      sourceName: friendlySourceName('CANONICAL', source.type),
      sourceUrl: clickableUrl,
      sourcePageUrl: null,
      documentId: null,
      documentType: null,
      documentFiscalYear: null,
      retrievedAt,
      verified,
      resolution: clickableUrl ? 'EXACT_SOURCE' : 'SOURCE_ONLY',
    });
  }
  return result;
}
