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

export interface PopulationFetchResult {
  /** Samtliga poster källan returnerade för scopet (§23 - "totalt antal källposter"). */
  records: PopulationRecordInput[];
  /** Källans egen "hämtningstidpunkt"/versionsmarkör om sådan finns (t.ex. sidans senaste-uppdaterad-datum) - annars null. */
  datasetVersion: string | null;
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
  fetchMunicipality(municipality: string): Promise<PopulationFetchResult>;
}
