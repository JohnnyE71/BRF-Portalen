import { BrfPopulationSource } from '../../../generated/prisma/client';

/**
 * Normaliserat, källoberoende format för en population-post - kärnlogiken
 * (matcher/service) känner ALDRIG till en specifik källas råformat. Endast
 * fält som faktiskt kan levereras av en verklig källa ska fyllas i; hitta
 * inte på data en källa saknar (BRF-019B DEL C §8).
 */
export interface PopulationRecordInput {
  /** Normaliserat 10-siffrigt organisationsnummer, eller null om källan saknar/inte kunde ge ett tolkningsbart nummer för denna post. */
  organisationNumber: string | null;
  name: string;
  /** Källans egen klartext för organisationsform, t.ex. "Bostadsrättsförening". */
  organisationForm: string | null;
  municipality: string | null;
  municipalityCode: string | null;
  county: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  registrationDate: Date | null;
  sourceStatus: string | null;
  /** Källans egen unika identitet för posten (t.ex. dess URL) - för provenance/SourceReference.excerpt. */
  sourceRecordIdentity: string | null;
}

// BRF-019J DEL 6: deterministiska källkvalitetsräknare - ENDAST sådant som
// providern faktiskt kan mäta under en crawl, aldrig en gissning (§DEL 6:
// "Använd endast counters som går att mäta deterministiskt"). Delas av
// PREVIEW och DISCOVERY (samma provider-anrop, samma räknare).
export interface PopulationFetchQuality {
  catalogPagesFetched: number;
  catalogEntriesFound: number;
  detailPagesAttempted: number;
  detailPagesSucceeded: number;
  detailPagesFailed: number;
  timeouts: number;
  http404: number;
  redirectFailures: number;
  otherHttpErrors: number;
  parseErrors: number;
  duplicatesRemoved: number;
  hubLinksExcluded: number;
}

export function emptyPopulationFetchQuality(): PopulationFetchQuality {
  return {
    catalogPagesFetched: 0,
    catalogEntriesFound: 0,
    detailPagesAttempted: 0,
    detailPagesSucceeded: 0,
    detailPagesFailed: 0,
    timeouts: 0,
    http404: 0,
    redirectFailures: 0,
    otherHttpErrors: 0,
    parseErrors: 0,
    duplicatesRemoved: 0,
    hubLinksExcluded: 0,
  };
}

/** BRF-019J DEL 9: samma kategorier som brf_population_run_sample.error_category. */
export type PopulationErrorCategory =
  | 'TIMEOUT'
  | 'HTTP_404'
  | 'REDIRECT_FAILURE'
  | 'OTHER_HTTP_ERROR'
  | 'PARSE_ERROR';

export interface PopulationErrorSample {
  category: PopulationErrorCategory;
  url: string;
  message: string;
}

export interface PopulationFetchResult {
  /** Samtliga poster källan returnerade för scopet (§23 - "totalt antal källposter"). */
  records: PopulationRecordInput[];
  /** Källans egen "hämtningstidpunkt"/versionsmarkör om sådan finns (t.ex. sidans senaste-uppdaterad-datum) - annars null. */
  datasetVersion: string | null;
  quality: PopulationFetchQuality;
  /** Max 10 URL:er per kategori (§DEL 9 - "undvik enorma loggblobbar"). */
  errorSamples: PopulationErrorSample[];
  /** true om hämtningen avbröts via isCancelled() innan den slutförts naturligt (§DEL 13). */
  cancelled: boolean;
}

/**
 * BRF-019J DEL 5/13: kooperativ avbrytning + löpande progress för en
 * potentiellt lång crawl (Göteborg: >17 min). `isCancelled` pollas av
 * providern på naturliga brytpunkter (mellan katalogsidor, före varje
 * detaljsidehämtning) - samma "kolla ett fält, avbryt kooperativt"-mönster
 * som BulkDiscoveryService.cancelRequestedAt (BRF-017). `onProgress`
 * anropas periodiskt (inte per post - se providerns egen throttling) så
 * att en lång körnings status kan LÄSAS TILLBAKA innan den är klar
 * (§DEL 5/11), utan att om varje enskild post generera ett DB-skriv.
 */
export interface PopulationFetchOptions {
  isCancelled?: () => Promise<boolean> | boolean;
  onProgress?: (partial: PopulationFetchQuality) => Promise<void> | void;
}

/**
 * Population Discovery-providerns kontrakt (BRF-019B DEL J). Kärnlogiken
 * (ExistingBrfMatcher/BrfPopulationDiscoveryService) beror ENDAST på detta
 * interface, aldrig på en specifik källas HTML/JSON-format - så att fler
 * providers (t.ex. en framtida, riktig Bolagsverket/SCB-bulkfilsprovider,
 * se BRF-019B:s slutrapport) kan läggas till utan att kärnlogiken ändras.
 */
export interface PopulationProvider {
  readonly source: BrfPopulationSource;
  /** Hämtar samtliga kända föreningar (INTE förfiltrerat på organisationsform - se BRF-detektion i BrfPopulationDiscoveryService) för en kommun. */
  fetchMunicipality(
    municipality: string,
    options?: PopulationFetchOptions,
  ): Promise<PopulationFetchResult>;
}
