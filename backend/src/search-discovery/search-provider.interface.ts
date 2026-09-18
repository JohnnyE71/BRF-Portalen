/**
 * BRF-024D: det generella, leverantörsoberoende sökkontraktet. Motsvarigheten
 * till document-discovery/providers/discovery-provider.interface.ts, men för
 * en EXTERN sökmotor-API istället för en känd webbplats/dokumentkälla.
 *
 * VIKTIGT (sprintkrav): en `SearchProvider` returnerar bara OBSERVATIONER
 * (titel/URL/utdrag från en sökmotor) - aldrig sanning. Den skriver ALDRIG
 * till Brf/ExternalSourceCandidate/DocumentCandidate/Document själv - det
 * ansvaret ligger uteslutande hos SearchDiscoveryService (som i sin tur
 * återanvänder ExternalSourcesService/DocumentDiscoveryServices befintliga
 * kandidat-/identitetsflöden, se search-discovery.service.ts).
 *
 * Leverantörsspecifika fält (t.ex. ett API:s egna ranknings- eller
 * cache-metadata) får ALDRIG läcka ut ur denna modul - all nedströms-logik
 * (query builder, klassificering, identitetskontroll, kandidatgenerering)
 * känner bara till typerna nedan, aldrig ett specifikt providers svarsformat.
 */

/**
 * Sökavsikterna denna pipeline stödjer. `MANAGEMENT_REPORT` tillkom i
 * BRF-026A (DEL 9) - en förvaltningsberättelse SOM EGEN, FRISTÅENDE resurs,
 * INTE bara en sektion inuti en redan hittad årsredovisning (se
 * document-resource-verification.ts/candidate-scoring.ts för den
 * konservativa disambigueringsordningen). `MANAGER_PAGE`/`BROKER_SITE`
 * tillkom i BRF-026B - riktade `site:`-sökningar mot HSB/Riksbyggens
 * regionala webbplatser respektive mäklarsajter (Hemnet m.fl.), se
 * `buildManagerPageQueries()`/`buildBrokerSiteQuery()` i
 * search-query-builder.ts. Fler kan läggas till senare utan att kontraktet
 * ändras.
 */
export type SearchIntent =
  | 'OFFICIAL_WEBSITE'
  | 'ANNUAL_REPORT'
  | 'MANAGEMENT_REPORT'
  | 'MANAGER_PAGE'
  | 'BROKER_SITE';

export interface SearchQuery {
  /** Den färdigbyggda, deterministiska söksträngen (se search-query-builder.ts). */
  query: string;
  intent: SearchIntent;
  maxResults: number;
  language?: string;
  country?: string;
  /** T.ex. "pdf" - motsvarar ett providers "filetype:"-stöd om sådant finns. */
  fileType?: string;
  /** Begränsa till en specifik domän (t.ex. en redan känd BRF-webbplats). */
  domain?: string;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  /** 1-baserad position i providerns svar - ENDAST för provenance/sortering, aldrig en sanningssignal i sig. */
  rank: number;
  mimeType?: string;
}

export interface SearchResponse {
  /** Providerns namn (t.ex. "disabled") - ENDAST för provenance/loggar, aldrig leverantörsspecifika råfält. */
  provider: string;
  results: SearchResultItem[];
  searchedAt: Date;
  /** Fri, ofarlig metadata för felsökning (ALDRIG API-nycklar/hemligheter). */
  requestMeta?: Record<string, string | number | boolean>;
}

export type SearchProviderErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_TIMEOUT'
  // BRF-064 DEL 4/H/I: HTTP 402 (Payment Required) är ETT konto-/
  // betalningsproblem hos leverantören, permanent tills abonnemanget
  // åtgärdas - skiljs medvetet från övriga, potentiellt övergående
  // PROVIDER_ERROR-fall (se BraveCircuitBreaker, som räknar just denna
  // kod specifikt).
  | 'PROVIDER_PAYMENT_REQUIRED'
  | 'PROVIDER_ERROR';

/**
 * OBS: 0 träffar är INTE ett fel (DEL 31) - det representeras av en tom
 * `SearchResponse.results`, inte av att detta kastas.
 */
export class SearchProviderError extends Error {
  constructor(
    public readonly code: SearchProviderErrorCode,
    message: string,
    /** Endast satt för PROVIDER_RATE_LIMITED när providern angav hur länge man bör vänta. */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'SearchProviderError';
  }
}

export interface SearchProvider {
  /** Kort, ofarligt namn (aldrig ett API-nyckelfragment) - används i provenance/loggar. */
  readonly name: string;
  /** Sant endast om providern faktiskt har giltig konfiguration (credentials m.m.). */
  isConfigured(): boolean;
  /**
   * Kastar SearchProviderError vid PROVIDER_NOT_CONFIGURED/RATE_LIMITED/
   * TIMEOUT/PROVIDER_ERROR. Kastar ALDRIG för "0 träffar" - det är ett giltigt,
   * lyckat svar med en tom `results`-lista.
   */
  search(query: SearchQuery): Promise<SearchResponse>;
}

export const SEARCH_PROVIDER = 'SEARCH_PROVIDER';
