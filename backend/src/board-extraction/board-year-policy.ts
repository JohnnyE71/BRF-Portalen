/**
 * BRF-114 §4 - årspolicy för "Aktuellast verifierade styrelse".
 *
 *   boardPrimaryYear  = primaryYear (central policy, aldrig hårdkodat)
 *   boardFallbackYear = primaryYear - 1
 *
 * Fallbackåret används ENDAST när inget användbart primärårsdokument finns.
 * Äldre år är historisk evidens och får aldrig bli "aktuellast".
 * Dubbletter (samma hash) räknas som ETT dokument; två OLIKA dokument för
 * samma år med olika styrelser ger CONFLICT - aldrig ett tyst val.
 */

export interface BoardSourceDocumentInput {
  id: string;
  fiscalYear: number | null;
  fileHash: string;
  hasText: boolean;
  /** Antal BOARD-klassade observationer (0 = ingen användbar styrelsesektion ännu). */
  boardObservationCount: number;
  /** Fingeravtryck av styrelsen (sorterade namn|roll) - för konfliktdetektion mellan olika dokument. */
  boardFingerprint: string | null;
  /** Har dokumentet redan en godkänd (applicerad) styrelse? */
  appliedMemberCount: number;
  uploadedAt: Date;
}

export type BoardSourceSelectionState =
  | 'SELECTED_PRIMARY'
  | 'SELECTED_FALLBACK'
  | 'CONFLICT'
  | 'NEEDS_EXTRACTION'
  | 'NEEDS_TEXT_EXTRACTION'
  | 'NO_DOCUMENT';

export interface BoardSourceSelection {
  primaryYear: number;
  fallbackYear: number;
  state: BoardSourceSelectionState;
  selected: BoardSourceDocumentInput | null;
  selectedYear: number | null;
  /** Dokument som deltog i beslutet (deduplicerade per hash), med orsak. */
  considered: { id: string; fiscalYear: number | null; reason: string }[];
  /** Vid CONFLICT: de dokument som ger olika styrelser. */
  conflictingDocumentIds: string[];
  /** Dokument för äldre år - historisk evidens, aldrig fallback. */
  historicalOnlyDocumentIds: string[];
}

export function boardYearsFromPrimary(primaryYear: number): {
  primaryYear: number;
  fallbackYear: number;
} {
  return { primaryYear, fallbackYear: primaryYear - 1 };
}

function dedupeByHash(
  docs: BoardSourceDocumentInput[],
): BoardSourceDocumentInput[] {
  const byHash = new Map<string, BoardSourceDocumentInput>();
  for (const d of docs) {
    const existing = byHash.get(d.fileHash);
    // Föredra det dokument som redan har text/observationer/applicering, annars äldst importerat.
    const score = (x: BoardSourceDocumentInput) =>
      (x.appliedMemberCount > 0 ? 100 : 0) +
      (x.boardObservationCount > 0 ? 10 : 0) +
      (x.hasText ? 1 : 0);
    if (
      !existing ||
      score(d) > score(existing) ||
      (score(d) === score(existing) && d.uploadedAt < existing.uploadedAt)
    ) {
      byHash.set(d.fileHash, d);
    }
  }
  return [...byHash.values()];
}

function selectForYear(
  year: number,
  docs: BoardSourceDocumentInput[],
  considered: BoardSourceSelection['considered'],
): {
  state: BoardSourceSelectionState;
  selected: BoardSourceDocumentInput | null;
  conflicting: string[];
} {
  const ofYear = dedupeByHash(docs.filter((d) => d.fiscalYear === year));
  if (ofYear.length === 0)
    return { state: 'NO_DOCUMENT', selected: null, conflicting: [] };

  const usable = ofYear.filter(
    (d) => d.boardObservationCount > 0 || d.appliedMemberCount > 0,
  );
  if (usable.length > 1) {
    const fingerprints = new Set(
      usable.map((d) => d.boardFingerprint ?? `applied:${d.id}`),
    );
    if (fingerprints.size > 1) {
      for (const d of usable)
        considered.push({
          id: d.id,
          fiscalYear: d.fiscalYear,
          reason: 'Olika styrelser i olika dokument för samma år',
        });
      return {
        state: 'CONFLICT',
        selected: null,
        conflicting: usable.map((d) => d.id),
      };
    }
  }
  if (usable.length >= 1) {
    // Redan applicerat dokument vinner; annars det med flest observationer.
    const pick = [...usable].sort(
      (a, b) =>
        b.appliedMemberCount - a.appliedMemberCount ||
        b.boardObservationCount - a.boardObservationCount ||
        a.uploadedAt.getTime() - b.uploadedAt.getTime(),
    )[0];
    considered.push({
      id: pick.id,
      fiscalYear: pick.fiscalYear,
      reason: 'Användbar styrelsesektion',
    });
    return { state: 'SELECTED_PRIMARY', selected: pick, conflicting: [] };
  }
  const withText = ofYear.filter((d) => d.hasText);
  if (withText.length > 0) {
    for (const d of withText)
      considered.push({
        id: d.id,
        fiscalYear: d.fiscalYear,
        reason: 'Text finns men styrelseextraktion är inte körd/gav inget',
      });
    return {
      state: 'NEEDS_EXTRACTION',
      selected: withText[0],
      conflicting: [],
    };
  }
  for (const d of ofYear)
    considered.push({
      id: d.id,
      fiscalYear: d.fiscalYear,
      reason: 'Ingen extraherad text',
    });
  return {
    state: 'NEEDS_TEXT_EXTRACTION',
    selected: ofYear[0],
    conflicting: [],
  };
}

export function selectBoardSourceDocument(
  docs: BoardSourceDocumentInput[],
  primaryYear: number,
): BoardSourceSelection {
  const { fallbackYear } = boardYearsFromPrimary(primaryYear);
  const considered: BoardSourceSelection['considered'] = [];
  const historicalOnlyDocumentIds = docs
    .filter((d) => d.fiscalYear !== null && d.fiscalYear < fallbackYear)
    .map((d) => d.id);

  const primary = selectForYear(primaryYear, docs, considered);
  if (primary.state === 'SELECTED_PRIMARY' || primary.state === 'CONFLICT') {
    return {
      primaryYear,
      fallbackYear,
      state: primary.state,
      selected: primary.selected,
      selectedYear: primary.selected ? primaryYear : null,
      considered,
      conflictingDocumentIds: primary.conflicting,
      historicalOnlyDocumentIds,
    };
  }

  // Primäråret saknar användbar styrelse (inget dokument, ingen text, eller
  // ingen sektion) -> fallback ENDAST till primaryYear-1.
  const fallback = selectForYear(fallbackYear, docs, considered);
  if (fallback.state === 'SELECTED_PRIMARY') {
    return {
      primaryYear,
      fallbackYear,
      state: 'SELECTED_FALLBACK',
      selected: fallback.selected,
      selectedYear: fallbackYear,
      considered,
      conflictingDocumentIds: [],
      historicalOnlyDocumentIds,
    };
  }
  if (fallback.state === 'CONFLICT') {
    return {
      primaryYear,
      fallbackYear,
      state: 'CONFLICT',
      selected: null,
      selectedYear: null,
      considered,
      conflictingDocumentIds: fallback.conflicting,
      historicalOnlyDocumentIds,
    };
  }

  // Ingen användbar styrelse i något av de två åren: rapportera det MEST
  // åtgärdbara läget (primäråret först).
  const pending =
    [primary, fallback].find((s) => s.state === 'NEEDS_EXTRACTION') ??
    [primary, fallback].find((s) => s.state === 'NEEDS_TEXT_EXTRACTION');
  return {
    primaryYear,
    fallbackYear,
    state: pending ? pending.state : 'NO_DOCUMENT',
    selected: pending?.selected ?? null,
    selectedYear: pending?.selected?.fiscalYear ?? null,
    considered,
    conflictingDocumentIds: [],
    historicalOnlyDocumentIds,
  };
}
