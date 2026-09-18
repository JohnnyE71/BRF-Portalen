/**
 * BRF-024D DEL 8: bygger sökkontexten UTESLUTANDE från redan verifierad
 * Brf-data (Bolagsverket/officiellt namn, org.nr, kommun, ev. adress) -
 * ALDRIG från ett osäkert kandidatnamn (BrfCandidate) eller ett tidigare,
 * ännu ej granskat sökfynd. Ren funktion, inget nätverk, lätt att testa
 * separat (se search-context.spec.ts).
 */
export interface BrfForSearchContext {
  id: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCity: string | null;
}

export interface SearchContext {
  brfId: string;
  /** Det officiella namnet (Brf.name - redan verifierat, se BrfCandidate→Brf-promotion). */
  officialName: string;
  organisationNumber: string | null;
  municipality: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCity: string | null;
}

export function buildSearchContext(brf: BrfForSearchContext): SearchContext {
  return {
    brfId: brf.id,
    officialName: brf.name.trim(),
    organisationNumber: brf.organisationNumber?.trim() || null,
    municipality: brf.municipality?.trim() || null,
    correspondenceStreet: brf.correspondenceStreet?.trim() || null,
    correspondencePostalCity: brf.correspondencePostalCity?.trim() || null,
  };
}
