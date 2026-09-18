/**
 * BRF-091 DEL 17/18: EN gemensam, ren resolver för dokumentprovenance -
 * så att UI/API aldrig själva behöver känna till historiska fallback-
 * vägar. Prioritetsordning (DEL 18, uttrycklig):
 *   1. CANONICAL - `Document.sourceId` → `Source` (den nu härdade,
 *      permanenta vägen, se DEL 12-15).
 *   2. LEGACY_FALLBACK - `DocumentCandidate` (samma EXACT_MATCH-ENDA-regel
 *      som backfillen, DEL 3/4 - ALDRIG en gissning när kandidaterna är
 *      oense).
 *   3. UNKNOWN - inget av ovanstående kunde ge ett entydigt svar.
 * Legacy-vägen TAS INTE BORT ännu (DEL 18) - efter BRF-091s backfill
 * behövs den fortfarande för de 45 AMBIGUOUS-dokumenten (se
 * DOKUMENTATION.md/BRF-091).
 */

export type DocumentProvenanceOrigin =
  'CANONICAL' | 'LEGACY_FALLBACK' | 'UNKNOWN';

export interface DocumentProvenanceResult {
  sourceType: string | null;
  sourceName: string | null;
  directDocumentUrl: string | null;
  discoveryPageUrl: string | null;
  retrievedAt: string | null;
  origin: DocumentProvenanceOrigin;
}

export interface CanonicalSourceInput {
  type: string;
  url: string | null;
  discoveryPageUrl: string | null;
  capturedAt: Date | null;
}

export interface LegacyCandidateInput {
  url: string | null;
  sourcePageUrl: string | null;
  discoveryMethod: string;
  discoveredAt: Date;
}

function distinctNonNull(values: (string | null)[]): Set<string> {
  return new Set(values.filter((v): v is string => v !== null));
}

export type ProvenanceFieldMatchStatus =
  'EXACT_MATCH' | 'AMBIGUOUS' | 'NO_MATCH';

export interface ProvenanceFieldClassification {
  status: ProvenanceFieldMatchStatus;
  value: string | null;
}

/**
 * BRF-091 DEL 3/4/5/26: DEN enda regeln för att avgöra om ett fält
 * (direkt URL ELLER discoveryPageUrl) kan härledas deterministiskt ur
 * flera `DocumentCandidate`-rader - EXAKT EN distinkt, icke-null sträng
 * bland samtliga värden ger EXACT_MATCH. 0 kandidater/endast null ger
 * NO_MATCH. ≥2 OLIKA värden ger AMBIGUOUS - ALDRIG en gissning om vilket
 * som är "mest troligt" (STOPPREGEL). Delad av backfillens preflight/
 * freeze-skript OCH `resolveDocumentProvenance()`s legacy-fallback, så de
 * aldrig kan driva isär (samma princip som BRF-072A).
 */
export function classifyProvenanceField(
  values: readonly (string | null)[],
): ProvenanceFieldClassification {
  const distinct = distinctNonNull([...values]);
  if (distinct.size === 0) return { status: 'NO_MATCH', value: null };
  if (distinct.size === 1)
    return { status: 'EXACT_MATCH', value: [...distinct][0] };
  return { status: 'AMBIGUOUS', value: null };
}

export function resolveDocumentProvenance(
  canonicalSource: CanonicalSourceInput | null,
  legacyCandidates: readonly LegacyCandidateInput[],
  documentUploadedAt: Date,
): DocumentProvenanceResult {
  // 1. CANONICAL - alltid prioriterad framför legacy när den finns.
  if (canonicalSource) {
    return {
      sourceType: canonicalSource.type,
      sourceName: canonicalSource.type,
      directDocumentUrl: canonicalSource.url,
      discoveryPageUrl: canonicalSource.discoveryPageUrl,
      retrievedAt: (
        canonicalSource.capturedAt ?? documentUploadedAt
      ).toISOString(),
      origin: 'CANONICAL',
    };
  }

  // 2. LEGACY_FALLBACK - EXACT_MATCH-ENDA-regeln, samma som backfillen
  // (DEL 3/4) - ALDRIG en gissning bland flera oense kandidat-URL:er.
  const urlClass = classifyProvenanceField(legacyCandidates.map((c) => c.url));
  if (urlClass.status === 'EXACT_MATCH') {
    const pageUrlClass = classifyProvenanceField(
      legacyCandidates.map((c) => c.sourcePageUrl),
    );
    const primary = [...legacyCandidates].sort(
      (a, b) => a.discoveredAt.getTime() - b.discoveredAt.getTime(),
    )[0];
    return {
      sourceType: 'WEBSITE',
      sourceName: primary.discoveryMethod,
      directDocumentUrl: urlClass.value,
      discoveryPageUrl:
        pageUrlClass.status === 'EXACT_MATCH' ? pageUrlClass.value : null,
      retrievedAt: documentUploadedAt.toISOString(),
      origin: 'LEGACY_FALLBACK',
    };
  }

  // 3. UNKNOWN - varken canonical eller ett entydigt legacy-svar.
  // STOPPREGEL: "Om provenance inte kan bevisas från lagrad data: lämna NULL."
  return {
    sourceType: null,
    sourceName: null,
    directDocumentUrl: null,
    discoveryPageUrl: null,
    retrievedAt: null,
    origin: 'UNKNOWN',
  };
}
