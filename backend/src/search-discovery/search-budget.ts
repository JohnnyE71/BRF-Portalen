/**
 * BRF-024D DEL 10: centralt, testbart sökbudget-tak. Förhindrar okontrollerad
 * query-explosion (sprintkrav) - query-buildern (search-query-builder.ts) och
 * SearchDiscoveryService respekterar dessa tak istället för att varje
 * anropsplats hårdkodar egna siffror.
 */
export const SEARCH_BUDGET = {
  /** Max antal DISTINKTA queries som får skickas för EN BRF i EN preview-körning (över samtliga intents). */
  MAX_QUERIES_PER_BRF: 6,
  /** Max antal resultat en enskild query får be providern om. */
  MAX_RESULTS_PER_QUERY: 10,
  /** Max antal resultat (efter dedup) som sparas/visas per BRF i en preview, oavsett hur många queries/resultat som kom in. */
  MAX_TOTAL_RESULTS_PER_BRF: 30,
  /** Max antal SafeFetch/PdfIdentityInspector-anrop (dyra nätverksanrop) per BRF och intent i en enda preview-körning. */
  MAX_IDENTITY_INSPECTIONS_PER_BRF: 10,
  /** BRF-024D DEL 29: egen, från SafeFetch/SCB helt separat sökprovider-hastighetsgräns (konservativt förvalt värde tills en riktig provider dokumenterar sin egen gräns). */
  MAX_PROVIDER_REQUESTS_PER_MINUTE: 30,
} as const;
