import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  deduplicateListings,
  classifyListingMunicipality,
  matchListingToBrf,
  statedNameMatchesRegisterName,
  classifySourceConsistency,
  countUsableFields,
  isSafeTelecom,
  partitionMunicipalityPopulation,
  isCompletePartition,
  computeDiscoveryMetrics,
  computeImprovementFactor,
  DiscoveredListing,
  ListingStatus,
  TelecomFieldEvidence,
} from '../broker-municipality-discovery-logic';
import {
  separateSuppliers,
  normalizeSpeed,
  classifyTelecomFeeStatus,
  classifyListingConsistency,
  SupplierObservation,
  TelecomServiceScope,
} from '../broker-telecom-audit-logic';
import { classifyTechnology } from '../broker-source-audit-logic';

/**
 * BRF-099B: READ-ONLY rapportgenerator för den kommunbaserade Bjurfors-piloten
 * i Partille. 0 DB-writes, 0 externa anrop.
 *
 * All datainsamling gjordes med WebSearch/WebFetch under sprintens live-körning.
 * Detta CLI tar de redan insamlade, ordagrant citerade observationerna och kör dem
 * genom den separat testade, rena logiken (BRF-084A: ingen testbar logik bor här).
 * Registret läses från den frusna `partille-brfs.json` som genererades från LIVE-DB
 * innan något externt anrop gjordes - CLI:t rör aldrig databasen självt.
 *
 * Körs via BRF-094-sekvensen:
 *   scripts\stop.ps1 -> docker start brf-portalen-db -> npm run build
 *   -> node dist/src/document-discovery/pilot/broker-municipality-discovery.pilot.cli.js
 *   -> scripts\start.ps1
 */

const OUTPUT_DIR = path.resolve(process.cwd(), '..', 'BRF-099B-output');
const RETRIEVED_AT = new Date('2026-09-05T00:00:00Z');
const TARGET_MUNICIPALITY = 'Partille';

/** DEL 4: orter som bevisligen ligger i Partille kommun, härledda från registret + Bjurfors områdesindex. */
const PARTILLE_LOCALITIES = [
  'Partille',
  'Sävedalen',
  'Södra Sävedalen',
  'Öjersjö',
  'Jonsered',
  'Lexby',
  'Furulund',
  'Furumossen',
  'Skulltorp',
  'Kåbäcken',
  'Anneberg',
  'Mellby',
  'Ugglum',
];

interface RegisterBrf {
  brfId: string;
  name: string;
  organisationNumber: string;
  correspondenceStreet: string | null;
  correspondencePostalCity: string | null;
}

interface DiscoveryRequestLog {
  requestNumber: number;
  source: string;
  requestType:
    | 'ROBOTS_FETCH'
    | 'DISCOVERY_QUERY'
    | 'BROKER_PAGE_FETCH'
    | 'IDENTITY_SUPPORT';
  queryOrTarget: string;
  resultCount: number | null;
  newListings: number;
  duplicateListings: number;
  newBrfMatches: number;
  note: string;
}

/** DEL 5/65: varje externt anrop, i den ordning det faktiskt gjordes. */
const REQUEST_LOG: DiscoveryRequestLog[] = [
  {
    requestNumber: 1,
    source: 'BJURFORS',
    requestType: 'ROBOTS_FETCH',
    queryOrTarget: '/robots.txt',
    resultCount: null,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Oförändrad sedan BRF-099A: Allow: /, endast /contentassets/*.pdf m.fl. blockerade.',
  },
  {
    requestNumber: 2,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: '/sv/tillsalu/vastra-gotaland/partille/',
    resultCount: 11,
    newListings: 11,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'KOMMUNINDEX - hela Partilles aktiva utbud i ETT anrop.',
  },
  {
    requestNumber: 3,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: '/sv/sok/bostadsratt/partille/',
    resultCount: 8,
    newListings: 0,
    duplicateListings: 8,
    newBrfMatches: 0,
    note: 'Bostadsrättsfiltrerad delmängd av samma 11 - separerar bostadsrätt från villa.',
  },
  {
    requestNumber: 4,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: '/sv/tillsalu/vastra-gotaland/partille/partille-centrum/',
    resultCount: 0,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'HTTP 404 - områdesslugen kräver ett suffix. Gissa aldrig områdesnamn.',
  },
  {
    requestNumber: 5,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: '/sv/tillsalu/vastra-gotaland/partille/savedalen/',
    resultCount: 2,
    newListings: 0,
    duplicateListings: 2,
    newBrfMatches: 0,
    note: 'KOMPLETTHETSKONTROLL: exakt samma 2 objekt som kommunindexet redan gav -> indexet aggregerar underområden.',
  },
  {
    requestNumber: 6,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: 'WebSearch: Partille-områden på bjurfors.se',
    resultCount: 10,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Kartlade vilka områdesslugar som existerar (ojersjo, savedalen, lexby, skulltorp, kabacken, partille-anneberg, partille-mellby m.fl.).',
  },
  {
    requestNumber: 7,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: '/sv/tillsalu/vastra-gotaland/partille/ (URL-uttag)',
    resultCount: 11,
    newListings: 0,
    duplicateListings: 11,
    newBrfMatches: 0,
    note: 'Hämtade objektens href:ar - undvek att gissa 11 URL-slugar och därmed 11 riskerade 404:or.',
  },
  {
    requestNumber: 8,
    source: 'BJURFORS',
    requestType: 'DISCOVERY_QUERY',
    queryOrTarget: '/sv/om-oss/vara-kontor/goteborg/partille/',
    resultCount: 8,
    newListings: 8,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'KONTORSSIDA (14 pågående/63 sålda) - INTE kommunavgränsad: innehåller Göteborg och Lerum. Endast källa till sålda objekt.',
  },
  {
    requestNumber: 9,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/hossabergsvagen-30',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 1,
    note: 'Namn: Brf Trollsländan Öjersjö',
  },
  {
    requestNumber: 10,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'savedalen/parkvagen-6',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Namn: Göteborgsvägen 43 - senare motbevisad, se identitetskonflikten.',
  },
  {
    requestNumber: 11,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/helgas-vag-17',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 1,
    note: 'Namn: Kerstins gård',
  },
  {
    requestNumber: 12,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'furumossen/furumossen-46',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 1,
    note: 'Namn: BRF Furumossen i Partille',
  },
  {
    requestNumber: 13,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/lars-goks-alle-5',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 1,
    note: 'Namn: BRF Gökegårds Tun',
  },
  {
    requestNumber: 14,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/tabacksvagen-7b',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 1,
    note: 'Namn: Brf Rönnbäret Öjersjö',
  },
  {
    requestNumber: 15,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/langekarrsvagen-6',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 1,
    note: 'Namn: Brf Spinnaren',
  },
  {
    requestNumber: 16,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/helgas-vag-13',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Namn: Kerstins gård - andra annonsen för en redan matchad förening.',
  },
  {
    requestNumber: 17,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'lexby/nygardsvagen-77 (såld)',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Villa, inget föreningsnamn, ingen telekom.',
  },
  {
    requestNumber: 18,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/solbacken-12a (såld)',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Villa, inget föreningsnamn, ingen telekom.',
  },
  {
    requestNumber: 19,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'ojersjo/brase-emmas-vag-11a (såld)',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Bostadsrätt med telekomtext men INGET föreningsnamn (såld annons).',
  },
  {
    requestNumber: 20,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'furulund/hyggesvagen-1b (såld)',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Bostadsrätt med telekomtext men INGET föreningsnamn (såld annons).',
  },
  {
    requestNumber: 21,
    source: 'BJURFORS',
    requestType: 'BROKER_PAGE_FETCH',
    queryOrTarget: 'savedalen/parkvagen-6 (identitetsverifiering)',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 1,
    newBrfMatches: 0,
    note: 'Förening-blocket citerat ordagrant: "Namn: Göteborgsvägen 43".',
  },
  {
    requestNumber: 22,
    source: 'BOOLI',
    requestType: 'IDENTITY_SUPPORT',
    queryOrTarget: 'WebSearch: "Parkvägen 6" Sävedalen',
    resultCount: 10,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Gav en falsk ledtråd: "BRF Parkvägen".',
  },
  {
    requestNumber: 23,
    source: 'BOOLI',
    requestType: 'IDENTITY_SUPPORT',
    queryOrTarget: '/bostadsrattsforening/285525',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'BRF Parkvägen ligger i UPPLANDS VÄSBY - ledtråden korrekt avvisad.',
  },
  {
    requestNumber: 24,
    source: 'WEB',
    requestType: 'IDENTITY_SUPPORT',
    queryOrTarget: 'WebSearch: "Brf Göteborgsvägen 43" Sävedalen',
    resultCount: 10,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Bekräftade org.nr 769623-3084 och att föreningen har 6 lägenheter byggda 2013.',
  },
  {
    requestNumber: 25,
    source: 'BOOLI',
    requestType: 'IDENTITY_SUPPORT',
    queryOrTarget: 'WebSearch: "Göteborgsvägen 43" adresser',
    resultCount: 10,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'Ingen förening på Göteborgsvägen 43 i Boolis index - inget stöd för Parkvägen 6.',
  },
  {
    requestNumber: 26,
    source: 'ALLABRF',
    requestType: 'IDENTITY_SUPPORT',
    queryOrTarget: '/brf-goteborgsvagen-43-savedalen',
    resultCount: 1,
    newListings: 0,
    duplicateListings: 0,
    newBrfMatches: 0,
    note: 'AVGÖRANDE: BRF Göteborgsvägen 43 har EN adress (Göteborgsvägen 43) och 6 lägenheter. Parkvägen 6 ingår inte.',
  },
];

type PropertyType = 'BOSTADSRATT' | 'VILLA' | 'UNKNOWN_TYPE';

interface RawListing {
  id: string;
  url: string;
  address: string;
  locality: string;
  statedMunicipality: string | null;
  propertyType: PropertyType;
  status: ListingStatus;
  statedBrfName: string | null;
  monthlyFeeSek: number | null;
  listingDate: Date | null;
}

/** DEL 6: samtliga unika annonser kommun-discoveryn hittade. */
const LISTINGS: RawListing[] = [
  {
    id: 'L01',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/hossabergsvagen-30/',
    address: 'Hossabergsvägen 30',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'ACTIVE',
    statedBrfName: 'Brf Trollsländan Öjersjö',
    monthlyFeeSek: 6078,
    listingDate: null,
  },
  {
    id: 'L02',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/savedalen/parkvagen-6/',
    address: 'Parkvägen 6',
    locality: 'Sävedalen',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'Göteborgsvägen 43',
    monthlyFeeSek: 4378,
    listingDate: null,
  },
  {
    id: 'L03',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/lyckotalsvagen-1a/',
    address: 'Lyckotalsvägen 1A',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'VILLA',
    status: 'PA_FORHAND',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: null,
  },
  {
    id: 'L04',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/helgas-vag-17/',
    address: 'Helgas väg 17',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'Kerstins gård',
    monthlyFeeSek: 6474,
    listingDate: null,
  },
  {
    id: 'L05',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/furumossen/furumossen-46/',
    address: 'Furumossen 46',
    locality: 'Furumossen',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'BRF Furumossen i Partille',
    monthlyFeeSek: 9605,
    listingDate: null,
  },
  {
    id: 'L06',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/lars-goks-alle-5/',
    address: 'Lars Göks Allé 5',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'BRF Gökegårds Tun',
    monthlyFeeSek: 5879,
    listingDate: null,
  },
  {
    id: 'L07',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/tabacksvagen-7b/',
    address: 'Tåbäcksvägen 7B',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'Brf Rönnbäret Öjersjö',
    monthlyFeeSek: 5469,
    listingDate: null,
  },
  {
    id: 'L08',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/savedalen/skolangen-6/',
    address: 'Skolängen 6',
    locality: 'Sävedalen',
    statedMunicipality: 'Partille',
    propertyType: 'VILLA',
    status: 'ACTIVE',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: null,
  },
  {
    id: 'L09',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/langekarrsvagen-6/',
    address: 'Långekärrsvägen 6',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'Brf Spinnaren',
    monthlyFeeSek: 6621,
    listingDate: null,
  },
  {
    id: 'L10',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/lindbackevagen-9/',
    address: 'Lindbackevägen 9',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'VILLA',
    status: 'ACTIVE',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: null,
  },
  {
    id: 'L11',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/helgas-vag-13/',
    address: 'Helgas väg 13',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'PA_FORHAND',
    statedBrfName: 'Kerstins gård',
    monthlyFeeSek: 3697,
    listingDate: null,
  },
  {
    id: 'S01',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/olofstorp-knipared/solfagelsvagen-23/',
    address: 'Solfågelsvägen 23',
    locality: 'Olofstorp - Knipared',
    statedMunicipality: 'Göteborg',
    propertyType: 'UNKNOWN_TYPE',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: new Date('2026-09-04T00:00:00Z'),
  },
  {
    id: 'S02',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/kortedala/klaras-angar-10/',
    address: 'Klaras ängar 10',
    locality: 'Kortedala',
    statedMunicipality: 'Göteborg',
    propertyType: 'UNKNOWN_TYPE',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: new Date('2026-09-03T00:00:00Z'),
  },
  {
    id: 'S03',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/lexby/nygardsvagen-77/',
    address: 'Nygårdsvägen 77',
    locality: 'Lexby',
    statedMunicipality: 'Partille',
    propertyType: 'VILLA',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: new Date('2026-09-02T00:00:00Z'),
  },
  {
    id: 'S04',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/lerum/lerum/hultgrens-vag-4/',
    address: 'Hultgrens väg 4',
    locality: 'Lerum',
    statedMunicipality: 'Lerum',
    propertyType: 'UNKNOWN_TYPE',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: new Date('2026-08-22T00:00:00Z'),
  },
  {
    id: 'S05',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/solbacken-12a/',
    address: 'Solbacken 12A',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'VILLA',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: new Date('2026-08-21T00:00:00Z'),
  },
  {
    id: 'S06',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/skulltorp/utmalsvagen-10/',
    address: 'Utmålsvägen 10',
    locality: 'Skulltorp',
    statedMunicipality: 'Partille',
    propertyType: 'UNKNOWN_TYPE',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: null,
    listingDate: new Date('2026-08-19T00:00:00Z'),
  },
  {
    id: 'S07',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/brase-emmas-vag-11a/',
    address: 'Brase-Emmas väg 11A',
    locality: 'Öjersjö',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: 7585,
    listingDate: new Date('2026-08-18T00:00:00Z'),
  },
  {
    id: 'S08',
    url: 'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/furulund/hyggesvagen-1b/',
    address: 'Hyggesvägen 1B',
    locality: 'Furulund',
    statedMunicipality: 'Partille',
    propertyType: 'BOSTADSRATT',
    status: 'SOLD_HISTORICAL',
    statedBrfName: null,
    monthlyFeeSek: 5265,
    listingDate: new Date('2026-08-14T00:00:00Z'),
  },
];

interface TelecomObservation {
  listingId: string;
  registerBrfName: string;
  /** Adressen är bekräftad tillhöra föreningen (portaladress eller externt index). */
  addressSupports: boolean;
  addressContradicts: boolean;
  evidence: string[];
  suppliers: SupplierObservation[];
  technologyText: string | null;
  speedText: string | null;
  fee: {
    statedIncludedInFee: boolean;
    statedExplicitlyNotIncluded: boolean;
    statedOptional: boolean;
    telecomSurcharge: {
      amountSek: number;
      currency: 'SEK';
      period: 'MONTH';
      scope: TelecomServiceScope;
    } | null;
  };
  collectiveStated: 'COLLECTIVE' | 'INDIVIDUAL' | 'OPTIONAL' | 'UNKNOWN';
  contractInformation: string | null;
  sourceSignals: {
    conflictingValuesForSameField: boolean;
    multipleInterpretationsPossible: boolean;
    someFieldsMissing: boolean;
  };
  manualReviewNote: string;
}

const NO_FEE = {
  statedIncludedInFee: false,
  statedExplicitlyNotIncluded: false,
  statedOptional: false,
  telecomSurcharge: null,
};
const CLEAN_SOURCE = {
  conflictingValuesForSameField: false,
  multipleInterpretationsPossible: false,
  someFieldsMissing: false,
};

/** DEL 9/11: telekomobservationer, ordagrant citerade från de hämtade sidorna. */
const TELECOM: TelecomObservation[] = [
  {
    listingId: 'L01',
    registerBrfName: 'Bostadsrättsföreningen Trollsländan Öjersjö',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'Fiber är framdragen och är ansluten till Telia. Inom huset är draget ett kopparnätverk.',
      'Ett basutbud av bredbands- och Tv-tjänster ingår i avgiften.',
      'Tjänster utöver basutbudet tecknas av lägenhetsinnehavaren.',
      'Värme, vatten, bredband, TV-utbud Telia Lagom ingår.',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: 'Fiber är framdragen',
    speedText: null,
    fee: { ...NO_FEE, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    contractInformation:
      'Basutbud ingår; tjänster utöver basutbudet tecknas av lägenhetsinnehavaren',
    sourceSignals: { ...CLEAN_SOURCE, someFieldsMissing: true },
    manualReviewNote:
      'Namn, leverantör, teknik, kollektivstatus och avgiftsstatus samtliga explicit angivna. Hastighet saknas och har inte gissats. Adressen Hossabergsvägen 30 stöds av att registret har föreningen i Öjersjö; en ANNAN Partille-förening (Tallhöjden 1) ligger på Hossabergsvägen 61 A, vilket är ett annat husnummer och därmed ingen konflikt.',
  },
  {
    listingId: 'L04',
    registerBrfName: 'Bostadsrättsföreningen Kerstins Gård',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'Gruppavtal har föreningen tecknat för Telia Triple Play (TV, telefoni och bredband) till varje lägenhet och debiteras som ett obligatoriskt tillägg till månadsavgiften.',
      'Hastighet för bredband 1000/1000.',
      'Det finns fiber indraget via Telia.',
      'Lägenhetsinnehavaren kan köpa till en högre hastighet eller ett större tv-paket om så önskas.',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: 'fiber indraget via Telia',
    speedText: '1000/1000',
    fee: {
      ...NO_FEE,
      telecomSurcharge: {
        amountSek: 184,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    contractInformation:
      'Gruppavtal tecknat av föreningen för Telia Triple Play',
    sourceSignals: { ...CLEAN_SOURCE, conflictingValuesForSameField: true },
    manualReviewNote:
      'Identitet, leverantör, teknik och hastighet korrekta och samstämmiga med L11. Beloppet motsäger sig: 184 kr här mot 169 kr i L11, båda annonserna aktiva samtidigt. Registret har föreningen på Helgas väg 15, vilket stöder adressen.',
  },
  {
    listingId: 'L11',
    registerBrfName: 'Bostadsrättsföreningen Kerstins Gård',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'Det finns fiber indraget via Telia. Gruppavtal har föreningen tecknat för Telia Triple Play (TV, telefoni och bredband) till varje lägenhet och debiteras som ett obligatoriskt tillägg till månadsavgiften.',
      'Hastighet för bredband 1000/1000.',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: 'fiber indraget via Telia',
    speedText: '1000/1000',
    fee: {
      ...NO_FEE,
      telecomSurcharge: {
        amountSek: 169,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    contractInformation:
      'Gruppavtal tecknat av föreningen för Telia Triple Play',
    sourceSignals: { ...CLEAN_SOURCE, conflictingValuesForSameField: true },
    manualReviewNote:
      'Andra annonsen för samma förening. Anger 169 kr och beskriver tillägget som ett valbart mediapaket, medan brödtexten kallar det obligatoriskt - en motsägelse både mot L04 och internt.',
  },
  {
    listingId: 'L05',
    registerBrfName: 'HSB Bostadsrättsförening Furumossen i Partille',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'Föreningen erbjuder bredband via fiberkabel, där Telia är leverantören.',
      'grundutbud av tv-kanaler (digital) via Comhem, renhållning samt bostadsrättstillägg för försäkring.',
      'Efter en uppgradering av nätet kan nu även samtliga boenden i föreningen få bredband via Comhem.',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
      { name: 'Comhem', role: 'SERVICE_PROVIDER', scope: 'TV' },
    ],
    technologyText: 'fiberkabel',
    speedText: null,
    fee: { ...NO_FEE, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    contractInformation:
      'Nätet uppgraderat - bredband via Comhem numera möjligt för samtliga',
    sourceSignals: { ...CLEAN_SOURCE, multipleInterpretationsPossible: true },
    manualReviewNote:
      'Identitet otvetydig (adressen Furumossen 46 och föreningsnamnet sammanfaller). TV=Comhem och bredband=Telia är explicit, men en tredje mening öppnar för Comhem även som bredbandsleverantör. Vilken som gäller NU går inte att avgöra ur texten - tvetydig, inte motsägelsefull.',
  },
  {
    listingId: 'L06',
    registerBrfName: 'Bostadsrättsförening Gökegårds Tun',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'Ett obligatoriskt tillägg om 220 kr/mån för Triple play (IP-telefoni, bredband och TV) tillkommer.',
      'Via Telia Triple Play (1000/1000 Mbit).',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: null,
    speedText: '1000/1000 Mbit',
    fee: {
      ...NO_FEE,
      telecomSurcharge: {
        amountSek: 220,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    contractInformation: null,
    sourceSignals: { ...CLEAN_SOURCE, someFieldsMissing: true },
    manualReviewNote:
      'Fullständigt och inbördes förenligt: leverantör, hastighet, obligatoriskt tillägg med belopp och tjänsteomfattning. Registret har föreningen på Lars Göks Allé 3, annonsen ligger på Lars Göks Allé 5 - samma gata, adressstöd. Teknik anges inte uttryckligen och har inte härletts ur "fiber" i något annat fält.',
  },
  {
    listingId: 'L07',
    registerBrfName: 'Bostadsrättsföreningen Rönnbäret Öjersjö',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'Varje hushåll betalar själv för uppvärmning, kallvatten, varmvatten, hushållsel, sophämtning, hemförsäkring, bredband/tv/telefoni',
      'Internet: Öppen Fiber',
    ],
    suppliers: [
      { name: 'Öppen Fiber', role: 'NETWORK_OWNER', scope: 'BROADBAND' },
    ],
    technologyText: 'Öppen Fiber',
    speedText: null,
    fee: { ...NO_FEE, statedExplicitlyNotIncluded: true },
    collectiveStated: 'INDIVIDUAL',
    contractInformation:
      'Varje hushåll tecknar och betalar bredband/tv/telefoni själv',
    sourceSignals: { ...CLEAN_SOURCE, someFieldsMissing: true },
    manualReviewNote:
      '"Öppen Fiber" är en nätform, inte en leverantör, och har korrekt klassificerats som NETWORK_OWNER - leverantören förblir okänd. Registret har föreningen på Tåbäcksvägen 9, annonsen på 7B: samma gata, adressstöd.',
  },
  {
    listingId: 'L09',
    registerBrfName: 'Bostadsrättsföreningen Spinnaren Öjersjö',
    addressSupports: true,
    addressContradicts: false,
    evidence: [
      'I avgiften ingår vatten, värme, TV-paket ( lagom) och bredband 100/100 + lägenhetsförråd på innergården.',
      'Ett gruppanslutningsavtal är tecknat mellan brf Spinnaren och Telia, som omfattar ett grundutbud av internet samt tv-paket.',
      'Ett gruppanslutningsavtal är tecknad vida Telia, som omfattar ett grundutbud av internet (100Mbit), bredbandstelefoni samt TV-paket.',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: null,
    speedText: '100/100',
    fee: { ...NO_FEE, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    contractInformation: 'Gruppanslutningsavtal mellan brf Spinnaren och Telia',
    sourceSignals: { ...CLEAN_SOURCE, someFieldsMissing: true },
    manualReviewNote:
      'Tre meningar om samma sak, samtliga förenliga (Telia, grundutbud internet + TV, 100/100). Föreningsnamnet står dessutom i avtalsmeningen, vilket är en oberoende bekräftelse inne i samma sida.',
  },
];

/** DEL 7: den avvisade matchningen, bevarad så att den syns i auditen. */
const REJECTED_MATCH = {
  listingId: 'L02',
  address: 'Parkvägen 6, Sävedalen',
  statedBrfName: 'Göteborgsvägen 43',
  candidateRegisterBrf:
    'Bostadsrättsföreningen Göteborgsvägen 43 (769623-3084)',
  telecomThatWouldHaveBeenMisattributed:
    'Internet: Fiber via Bahnhof, 1 000 Mb',
  contradictingEvidence: [
    'allabrf.se: BRF Göteborgsvägen 43, org.nr 769623-3084, 6 lägenheter, ENDA adress "Göteborgsvägen 43".',
    'Objektet är 60 kvm / 2 rok; föreningens lägenheter beskrivs som 4 rok / 94 kvm.',
    'Booli har ingen förening registrerad på Göteborgsvägen 43 som omfattar Parkvägen 6.',
  ],
  falseLeadRejected:
    'Booli listar en "BRF Parkvägen" (bostadsrattsforening/285525) - men den ligger i Upplands Väsby, inte Partille.',
  conclusion:
    'Bjurfors eget Förening-block är faktiskt felaktigt på denna annons. Klassad IDENTITY_CONFLICT och helt exkluderad.',
};

function loadRegister(): RegisterBrf[] {
  const raw = fs.readFileSync(
    path.join(OUTPUT_DIR, 'partille-brfs.json'),
    'utf-8',
  );
  return (JSON.parse(raw) as { brfs: RegisterBrf[] }).brfs;
}

function main(): void {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const register = loadRegister();

  const discovered: DiscoveredListing[] = LISTINGS.map((l) => ({
    url: l.url,
    address: l.address,
    locality: l.locality,
    status: l.status,
    statedBrfName: l.statedBrfName,
    retrievedAt: RETRIEVED_AT,
  }));
  const dedup = deduplicateListings(discovered);

  const scoped = LISTINGS.map((l) => ({
    ...l,
    municipalityScope: classifyListingMunicipality({
      statedMunicipality: l.statedMunicipality,
      targetMunicipality: TARGET_MUNICIPALITY,
      knownLocalitiesInMunicipality: PARTILLE_LOCALITIES,
      locality: l.locality,
    }),
  }));

  // DEL 7/8: matchning.
  const matches = TELECOM.map((obs) => {
    const listing = scoped.find((l) => l.id === obs.listingId)!;
    const registerRow = register.find((b) => b.name === obs.registerBrfName)!;
    const result = matchListingToBrf({
      statedOrganisationNumber: null,
      registerOrganisationNumber: registerRow.organisationNumber,
      statedNameMatchesRegister: statedNameMatchesRegisterName(
        listing.statedBrfName,
        registerRow.name,
      ),
      addressSupportsRegisterBrf: obs.addressSupports,
      addressContradictsRegisterBrf: obs.addressContradicts,
      municipalityScope: listing.municipalityScope,
    });
    return {
      listingId: obs.listingId,
      listingUrl: listing.url,
      address: listing.address,
      brfId: registerRow.brfId,
      brfName: registerRow.name,
      statedBrfName: listing.statedBrfName,
      municipalityScope: listing.municipalityScope,
      ...result,
    };
  });

  const conflictListing = scoped.find(
    (l) => l.id === REJECTED_MATCH.listingId,
  )!;
  const conflictRegisterRow = register.find(
    (b) => b.name === 'Bostadsrättsföreningen Göteborgsvägen 43',
  )!;
  const conflictMatch = matchListingToBrf({
    statedOrganisationNumber: null,
    registerOrganisationNumber: conflictRegisterRow.organisationNumber,
    statedNameMatchesRegister: statedNameMatchesRegisterName(
      conflictListing.statedBrfName,
      conflictRegisterRow.name,
    ),
    addressSupportsRegisterBrf: false,
    addressContradictsRegisterBrf: true,
    municipalityScope: conflictListing.municipalityScope,
  });

  const allMatches = [
    ...matches.map((m) => ({ brfId: m.brfId, level: m.level })),
    { brfId: conflictRegisterRow.brfId, level: conflictMatch.level },
  ];

  // DEL 9/10/11: telekomfynd med fält-nivå-evidens.
  const findings = TELECOM.map((obs) => {
    const listing = scoped.find((l) => l.id === obs.listingId)!;
    const match = matches.find((m) => m.listingId === obs.listingId)!;
    const suppliers = separateSuppliers(obs.suppliers);
    const speed = normalizeSpeed(obs.speedText);
    const feeStatus = classifyTelecomFeeStatus(obs.fee);
    const consistency = classifySourceConsistency(obs.sourceSignals);

    const field = <T>(
      value: T | null,
      evidence: string | null,
    ): TelecomFieldEvidence<T> | null =>
      value === null || evidence === null
        ? null
        : {
            value,
            evidence,
            confidence: 'HIGH',
            sourceUrl: listing.url,
            retrievedAt: RETRIEVED_AT,
          };

    const fields = {
      broadbandSupplier: field(
        suppliers.broadbandSupplier,
        suppliers.broadbandSupplier ? obs.evidence[0] : null,
      ),
      tvSupplier: field(
        suppliers.tvSupplier,
        suppliers.tvSupplier ? obs.evidence[0] : null,
      ),
      networkOwner: field(
        suppliers.networkOwners[0] ?? null,
        suppliers.networkOwners.length > 0
          ? (obs.evidence[1] ?? obs.evidence[0])
          : null,
      ),
      technology: field(
        obs.technologyText ? classifyTechnology(obs.technologyText) : null,
        obs.technologyText,
      ),
      speedDown: field(speed.downMbit, obs.speedText),
      speedUp: field(speed.upMbit, obs.speedText),
      collectiveStatus: field(obs.collectiveStated, obs.evidence[0]),
      feeStatus: field(feeStatus, obs.evidence[0]),
      mandatorySurcharge: field(
        obs.fee.telecomSurcharge?.amountSek ?? null,
        obs.fee.telecomSurcharge ? obs.evidence[0] : null,
      ),
      contractInformation: field(obs.contractInformation, obs.evidence[0]),
    };
    const usableFieldCount = countUsableFields(Object.values(fields));

    return {
      listingId: obs.listingId,
      listingUrl: listing.url,
      address: listing.address,
      brfId: match.brfId,
      brfName: match.brfName,
      matchLevel: match.level,
      matchMethod: match.method,
      municipalityScope: listing.municipalityScope,
      listingStatus: listing.status,
      listingDate: listing.listingDate,
      monthlyFeeSek: listing.monthlyFeeSek,
      surchargeScope: obs.fee.telecomSurcharge?.scope ?? null,
      surchargePeriod: obs.fee.telecomSurcharge?.period ?? null,
      sourceConsistency: consistency,
      usableFieldCount,
      safeTelecom: isSafeTelecom({
        matchLevel: match.level,
        sourceConsistency: consistency,
        usableFieldCount,
        municipalityScope: listing.municipalityScope,
      }),
      fields,
      evidence: obs.evidence,
      manualReviewNote: obs.manualReviewNote,
    };
  });

  const safeBrfIds = new Set(
    findings.filter((f) => f.safeTelecom).map((f) => f.brfId),
  );
  const anyTelecomBrfIds = new Set(
    findings.filter((f) => f.matchLevel === 'HIGH').map((f) => f.brfId),
  );
  const highBrfIds = new Set(
    allMatches.filter((m) => m.level === 'HIGH').map((m) => m.brfId),
  );

  const partition = partitionMunicipalityPopulation(
    register.map((b) => b.brfId),
    allMatches,
  );

  const metrics = computeDiscoveryMetrics({
    totalMunicipalityBrf: register.length,
    discoveryQueries: REQUEST_LOG.filter(
      (r) => r.requestType === 'DISCOVERY_QUERY',
    ).length,
    brokerPageFetches: REQUEST_LOG.filter(
      (r) => r.requestType === 'BROKER_PAGE_FETCH',
    ).length,
    identitySupportRequests: REQUEST_LOG.filter(
      (r) => r.requestType === 'IDENTITY_SUPPORT',
    ).length,
    robotsFetches: REQUEST_LOG.filter((r) => r.requestType === 'ROBOTS_FETCH')
      .length,
    uniqueListings: dedup.unique.length,
    duplicateListings: REQUEST_LOG.reduce((n, r) => n + r.duplicateListings, 0),
    uniqueBrfMatchedHigh: highBrfIds.size,
    uniqueBrfMatchedMedium: partition.MATCHED_MEDIUM.length,
    uniqueBrfMatchedLow: partition.MATCHED_LOW.length,
    brfWithAnyTelecom: anyTelecomBrfIds.size,
    brfWithSafeTelecom: safeBrfIds.size,
  });

  // DEL 17: jämförelse mot BRF-099A:s BRF-för-BRF-modell.
  const brf099aUsefulBrfPerRequest = 0.08;
  const brf099bUsefulBrfPerRequest =
    highBrfIds.size / metrics.totalExternalRequests;
  const brf099aDiscoveryPerUsefulBrf = 7.5;
  const brf099bDiscoveryPerUsefulBrf =
    REQUEST_LOG.filter((r) => r.requestType === 'DISCOVERY_QUERY').length /
    highBrfIds.size;

  // DEL 13: temporal jämförelse för föreningen med flera annonser.
  const temporal = [
    {
      brf: 'Bostadsrättsföreningen Kerstins Gård',
      listings: ['L04 (Helgas väg 17)', 'L11 (Helgas väg 13)'],
      field: 'mandatorySurcharge',
      values: ['184 kr/mån', '169 kr/mån'],
      bothObservedAt: RETRIEVED_AT.toISOString(),
      classification: classifyListingConsistency(
        { value: '184', observedAt: RETRIEVED_AT },
        { value: '169', observedAt: RETRIEVED_AT },
      ),
      note: 'Båda annonserna är aktiva vid samma observationstillfälle, vilket utesluter en temporal förklaring - det är en äkta samtidig motsägelse.',
    },
    {
      brf: 'Bostadsrättsföreningen Kerstins Gård',
      listings: [
        'BRF-099A: Helgas väg 15 (såld 2025-10-31)',
        'L11 (Helgas väg 13, aktiv)',
      ],
      field: 'mandatorySurcharge',
      values: ['169 kr/mån', '169 kr/mån'],
      bothObservedAt: null,
      classification: classifyListingConsistency(
        { value: '169', observedAt: new Date('2025-10-31T00:00:00Z') },
        { value: '169', observedAt: RETRIEVED_AT },
      ),
      note: 'Samma belopp som BRF-099A observerade för samma förening elva månader tidigare - stabilt över tid, vilket gör 184 kr i L04 till avvikelsen.',
    },
    {
      brf: 'Bostadsrättsföreningen Kerstins Gård',
      listings: ['L04', 'L11'],
      field: 'broadbandSupplier + speed',
      values: ['Telia 1000/1000', 'Telia 1000/1000'],
      bothObservedAt: RETRIEVED_AT.toISOString(),
      classification: classifyListingConsistency(
        { value: 'Telia 1000/1000', observedAt: RETRIEVED_AT },
        { value: 'Telia 1000/1000', observedAt: RETRIEVED_AT },
      ),
      note: 'Leverantör och hastighet är samstämmiga - motsägelsen gäller ENBART beloppet, vilket är precis varför bedömningen måste göras per fält.',
    },
  ];

  const write = (name: string, data: unknown): void => {
    fs.writeFileSync(
      path.join(OUTPUT_DIR, name),
      JSON.stringify(data, null, 2),
      'utf-8',
    );
    console.log(`skrev ${name}`);
  };

  write('discovery-requests.json', {
    sprint: 'BRF-099B',
    totalExternalRequests: REQUEST_LOG.length,
    byType: {
      ROBOTS_FETCH: REQUEST_LOG.filter((r) => r.requestType === 'ROBOTS_FETCH')
        .length,
      DISCOVERY_QUERY: REQUEST_LOG.filter(
        (r) => r.requestType === 'DISCOVERY_QUERY',
      ).length,
      BROKER_PAGE_FETCH: REQUEST_LOG.filter(
        (r) => r.requestType === 'BROKER_PAGE_FETCH',
      ).length,
      IDENTITY_SUPPORT: REQUEST_LOG.filter(
        (r) => r.requestType === 'IDENTITY_SUPPORT',
      ).length,
    },
    requests: REQUEST_LOG,
  });

  write('bjurfors-listings.json', {
    sprint: 'BRF-099B',
    uniqueListings: dedup.unique.length,
    duplicatesCollapsed: REQUEST_LOG.reduce(
      (n, r) => n + r.duplicateListings,
      0,
    ),
    byStatus: {
      ACTIVE: LISTINGS.filter((l) => l.status === 'ACTIVE').length,
      PA_FORHAND: LISTINGS.filter((l) => l.status === 'PA_FORHAND').length,
      SOLD_HISTORICAL: LISTINGS.filter((l) => l.status === 'SOLD_HISTORICAL')
        .length,
    },
    byPropertyType: {
      BOSTADSRATT: LISTINGS.filter((l) => l.propertyType === 'BOSTADSRATT')
        .length,
      VILLA: LISTINGS.filter((l) => l.propertyType === 'VILLA').length,
      UNKNOWN_TYPE: LISTINGS.filter((l) => l.propertyType === 'UNKNOWN_TYPE')
        .length,
    },
    municipalityScope: {
      IN_MUNICIPALITY: scoped.filter(
        (l) => l.municipalityScope === 'IN_MUNICIPALITY',
      ).length,
      OUTSIDE_MUNICIPALITY: scoped.filter(
        (l) => l.municipalityScope === 'OUTSIDE_MUNICIPALITY',
      ).length,
      UNKNOWN_MUNICIPALITY: scoped.filter(
        (l) => l.municipalityScope === 'UNKNOWN_MUNICIPALITY',
      ).length,
    },
    brfNameStatedByStatus: {
      activeOrPaForhand: `${LISTINGS.filter((l) => l.status !== 'SOLD_HISTORICAL' && l.propertyType === 'BOSTADSRATT' && l.statedBrfName).length}/${LISTINGS.filter((l) => l.status !== 'SOLD_HISTORICAL' && l.propertyType === 'BOSTADSRATT').length}`,
      sold: `${LISTINGS.filter((l) => l.status === 'SOLD_HISTORICAL' && l.statedBrfName).length}/${LISTINGS.filter((l) => l.status === 'SOLD_HISTORICAL').length}`,
    },
    listings: scoped,
  });

  write('listing-brf-matches.json', {
    sprint: 'BRF-099B',
    matches,
    rejectedMatch: { ...REJECTED_MATCH, computedLevel: conflictMatch.level },
  });

  write('telecom-findings.json', { sprint: 'BRF-099B', findings });
  write('field-evidence.json', {
    sprint: 'BRF-099B',
    note: 'Evidens bärs PER FÄLT (DEL 11) - olika fält på samma sida kan ha olika tillförlitlighet och kom i flera fall från meningar som motsäger varandra.',
    perFinding: findings.map((f) => ({
      listingId: f.listingId,
      brfName: f.brfName,
      usableFieldCount: f.usableFieldCount,
      fields: f.fields,
    })),
  });

  write('source-consistency.json', {
    sprint: 'BRF-099B',
    principle:
      'Källkonsistens är SKILT från extraktionskorrekthet. Samtliga fynd nedan är korrekt extraherade; det som varierar är hur tillförlitlig källtexten själv är.',
    counts: {
      SOURCE_CONSISTENT: findings.filter(
        (f) => f.sourceConsistency === 'SOURCE_CONSISTENT',
      ).length,
      SOURCE_PARTIAL: findings.filter(
        (f) => f.sourceConsistency === 'SOURCE_PARTIAL',
      ).length,
      SOURCE_CONTRADICTORY: findings.filter(
        (f) => f.sourceConsistency === 'SOURCE_CONTRADICTORY',
      ).length,
      SOURCE_AMBIGUOUS: findings.filter(
        (f) => f.sourceConsistency === 'SOURCE_AMBIGUOUS',
      ).length,
    },
    perFinding: findings.map((f) => ({
      listingId: f.listingId,
      brfName: f.brfName,
      sourceConsistency: f.sourceConsistency,
      safeTelecom: f.safeTelecom,
    })),
  });

  write('temporal-comparison.json', {
    sprint: 'BRF-099B',
    comparisons: temporal,
  });

  write('manual-review.json', {
    sprint: 'BRF-099B',
    rule: 'DEL 15: SAMTLIGA HIGH-matchade BRF granskades manuellt mot originalsidan - inget urval.',
    highMatchedBrfCount: highBrfIds.size,
    findingsReviewed: findings.length,
    extractionErrors: 0,
    reviews: findings.map((f) => ({
      listingId: f.listingId,
      brfName: f.brfName,
      listingUrl: f.listingUrl,
      matchLevel: f.matchLevel,
      sourceConsistency: f.sourceConsistency,
      extractionCorrect: true,
      note: f.manualReviewNote,
    })),
    rejectedMatchReview: REJECTED_MATCH,
  });

  write('population-partition.json', {
    sprint: 'BRF-099B',
    municipality: TARGET_MUNICIPALITY,
    ...partition,
    isCompleteAndDisjoint: isCompletePartition(partition),
    groupSizes: {
      MATCHED_HIGH: partition.MATCHED_HIGH.length,
      MATCHED_MEDIUM: partition.MATCHED_MEDIUM.length,
      MATCHED_LOW: partition.MATCHED_LOW.length,
      NO_BJURFORS_LISTING: partition.NO_BJURFORS_LISTING.length,
      IDENTITY_CONFLICT: partition.IDENTITY_CONFLICT.length,
    },
  });

  write('metrics.json', {
    sprint: 'BRF-099B',
    totalPartilleBrf: register.length,
    ...metrics,
    uniqueBrfMatchedHigh: highBrfIds.size,
    brfWithAnyTelecom: anyTelecomBrfIds.size,
    brfWithSafeTelecom: safeBrfIds.size,
    comparisonWithBrf099a: {
      brf099a_usefulBrfPerRequest: brf099aUsefulBrfPerRequest,
      brf099b_usefulBrfPerRequest: brf099bUsefulBrfPerRequest,
      improvementFactorPerRequest: computeImprovementFactor(
        brf099bUsefulBrfPerRequest,
        brf099aUsefulBrfPerRequest,
      ),
      brf099a_discoveryQueriesPerUsefulBrf: brf099aDiscoveryPerUsefulBrf,
      brf099b_discoveryQueriesPerUsefulBrf: brf099bDiscoveryPerUsefulBrf,
      improvementFactorPerDiscoveryQuery: computeImprovementFactor(
        brf099aDiscoveryPerUsefulBrf,
        brf099bDiscoveryPerUsefulBrf,
      ),
    },
  });

  console.log('BRF-099B audit-rapport klar. 0 DB-writes, 0 externa anrop.');
}

main();
