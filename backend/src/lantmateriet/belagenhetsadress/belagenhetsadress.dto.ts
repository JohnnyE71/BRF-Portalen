/**
 * Externa svarstyper för Belägenhetsadress Direkt v4.2.
 *
 * Härledda ur Lantmäteriets EGEN publicerade JSON-schemadefinition:
 *   http://namespace.lantmateriet.se/distribution/produkter/
 *   belagenhetsadress/v4.2/belagenhetsadress-4.2.2.json
 *
 * Typerna är medvetet DEFENSIVA (allt utom det schemat markerar som
 * required är optional, och inget fält antas finnas bara för att det är
 * dokumenterat) - en capability probe ska kunna rapportera vad som FAKTISKT
 * kom tillbaka, även när det avviker från dokumentationen.
 */

/**
 * `BelagenhetsadressreferensResponse` - svaret från de "lätta"
 * referens-/autocomplete-operationerna. En JSON-array med adressreferenser:
 * etikett + stabil objektidentitet, INTE hela adressobjektet.
 */
export interface BelagenhetsadressReferens {
  /** Stabil Lantmäteriet-identitet (UUID). */
  objektidentitet: string;
  /** Adressbeteckningen som text, t.ex. "Göteborg Ahrenbergsgatan 7". */
  adress: string;
  /** Populeras endast när splitAdress=true angetts. */
  adressComponents?: BelagenhetsadressAdressComponents;
}

export interface BelagenhetsadressAdressComponents {
  kommun: string;
  kommundel: string;
  adressomrade: string;
  gardsadressomrade?: string;
  adressplatsnummer?: string;
  bokstavstillagg?: string;
  lagestillagg?: string;
  lagestillaggsnummer?: number;
  avvikandeAdressplatsbeteckning?: string;
  postnummer?: number;
  postort?: string;
}

export type BelagenhetsadressReferensResponse = BelagenhetsadressReferens[];

/** `HealthResponse` - endast JSON, ingen XML-variant enligt kontraktet. */
export interface BelagenhetsadressHealthResponse {
  up: boolean;
}

/**
 * BRF-117B: `GET /{id}?includeData=total` - det FULLA adressobjektet (till
 * skillnad från referens-/autocomplete-operationernas etikett+
 * objektidentitet).
 *
 * VIKTIGT, empiriskt bekräftat mot RIKTIGA Lantmäteriet-data (Dalen nr 26,
 * 2026-09-09) - inte antaget: (1) svaret är, precis som Byggnad Direkt, en
 * GeoJSON **FeatureCollection** med `features[]`, ALDRIG ett baraObjekt -
 * ett tidigare antagande om en bar `{geometry, properties}`-form gav tomma
 * `properties` för samtliga fält utom `objektidentitet`. (2) `includeData`
 * MÅSTE vara `total` - utan den returneras bara `objektidentitet`, inga
 * andra fält alls. (3) `adressomrade.faststalltNamn` är gatunamnet (INTE
 * `adressomrade.adressomrade` som tidigare antagits); kommunnamnet ligger
 * två nivåer djupare, under `adressomrade.kommundel.kommun.kommunnamn`.
 */
export interface BelagenhetsadressFullFeature {
  type: 'Feature';
  id?: string;
  /** GeoJSON Point i EPSG:3006 (eller det `srid` som begärdes) - null om ingen geometri finns. */
  geometry: { type: 'Point'; coordinates: [number, number] } | null;
  properties: {
    objektidentitet: string;
    registerenhetsreferens?: {
      objektidentitet: string;
      /** Fastighetens/registerenhetens beteckning, t.ex. "MÖLNDAL DALÉN 26". */
      beteckning?: string;
      typ?: string;
    };
    adressplatsattribut?: {
      postnummer?: number;
      postort?: string;
      adressplatsbeteckning?: {
        adressplatsnummer?: string;
        bokstavstillagg?: string;
      };
    };
    adressomrade?: {
      /** Gatunamnet, t.ex. "Växthusgatan". */
      faststalltNamn?: string;
      kommundel?: {
        faststalltNamn?: string;
        kommun?: { kommunkod?: string; kommunnamn?: string };
      };
    };
  };
}

export interface BelagenhetsadressFullResponse {
  type: 'FeatureCollection';
  features: BelagenhetsadressFullFeature[];
}
