/**
 * BRF-024E0 DEL 1: användarbegreppet "sökmetod" - hur en discovery-körning
 * (t.ex. /brfs/discovery/search) faktiskt letar upp webbplatser/dokument.
 * MEDVETET INTE ett Prisma-enum (undersökt och avvisat) - sökmetoden är ett
 * request-/UI-val som avgör VILKEN kod som körs (riktig SearchProvider,
 * ingen körning alls, eller en ren query-genererare), inte ett attribut som
 * lagras persistent på någon rad. Endast själva USAGE-loggen
 * (SearchProviderUsage, DEL 10/11) skriver en persistent rad, och bara för
 * BRAVE_API (se search-usage.service.ts).
 */
export const SEARCH_METHODS = [
  'BRAVE_API',
  'GOOGLE_MANUAL',
  'KNOWN_SOURCES_ONLY',
] as const;

export type SearchMethod = (typeof SEARCH_METHODS)[number];

export function isSearchMethod(value: unknown): value is SearchMethod {
  return (
    typeof value === 'string' &&
    (SEARCH_METHODS as readonly string[]).includes(value)
  );
}

/** DEL 22/23: endast BRAVE_API har en faktisk API-kostnad. */
export function searchMethodHasApiCost(method: SearchMethod): boolean {
  return method === 'BRAVE_API';
}

export const SEARCH_METHOD_LABELS: Record<SearchMethod, string> = {
  BRAVE_API: 'Brave Search API',
  GOOGLE_MANUAL: 'Google – manuell sökning',
  KNOWN_SOURCES_ONLY: 'Endast kända källor',
};

export const SEARCH_METHOD_DESCRIPTIONS: Record<SearchMethod, string> = {
  BRAVE_API: 'Automatisk · snabb · API-kostnad',
  GOOGLE_MANUAL: 'Ingen API-kostnad · kräver manuell hantering',
  KNOWN_SOURCES_ONLY: 'Ingen extern sökning',
};
