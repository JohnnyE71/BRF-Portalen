import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  classifyTelecomIdentity,
  separateSuppliers,
  normalizeSpeed,
  classifyTelecomFeeStatus,
  classifyCurrentness,
  detectCopyForwardRisk,
  classifyListingConsistency,
  compareAcrossSources,
  compareWithPortal,
  isAcceptedProductionQuality,
  computePrecision,
  computeUniqueBrfYield,
  computeValuePerRequest,
  recommendConnector,
  SupplierObservation,
  TelecomServiceScope,
  ReviewedFinding,
  ManualReviewOutcome,
  AccessStatus,
  StructuralStability,
} from '../broker-telecom-audit-logic';
import { classifyTechnology } from '../broker-source-audit-logic';

/**
 * BRF-099A: READ-ONLY rapportgenerator för mäklar-telekompiloten.
 *
 * 0 DB-writes, 0 externa anrop. All datainsamling gjordes med WebSearch/
 * WebFetch under sprintens live-granskning; detta CLI tar de redan insamlade,
 * ordagrant citerade observationerna (nedan) och kör dem genom den separat
 * testade, rena logiken i `broker-telecom-audit-logic.ts` (BRF-084A-mönstret:
 * ingen testbar logik bor i denna körbara fil). Därmed blir klassificeringen
 * REPRODUCERBAR - samma indata ger alltid samma utdata.
 *
 * Körs via (BRF-094-sekvensen):
 *   scripts\stop.ps1 -> docker start brf-portalen-db -> npm run build
 *   -> node dist/src/document-discovery/pilot/broker-telecom-audit.pilot.cli.js
 *   -> scripts\start.ps1
 */

const OUTPUT_DIR = path.resolve(process.cwd(), '..', 'BRF-099A-output');
const OBSERVED_AT = new Date('2026-09-05T00:00:00Z');

type SourceId =
  | 'BJURFORS'
  | 'SVENSK_FASTIGHETSFORMEDLING'
  | 'LANSFORSAKRINGAR_FASTIGHETSFORMEDLING'
  | 'BOOLI';

interface RawFinding {
  id: string;
  source: SourceId;
  listingUrl: string;
  address: string;
  /** Frusen target-BRF som fyndet tillskrivs, eller null om ingen kunde knytas. */
  brfId: string | null;
  brfName: string | null;
  identity: {
    exactNameOnPage: boolean;
    addressConfirmedByExternalIndex: boolean;
    areaOnlyMatch: boolean;
    municipalityMatch: boolean;
    conflictingAssociationOnPage: boolean;
  };
  /** Ordagranna citat från den faktiskt hämtade sidan (DEL 36: kort, verifierande). */
  evidenceText: string[];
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
  listingState:
    'ACTIVE_LISTING' | 'HISTORICAL_LISTING' | 'UNKNOWN_LISTING_STATE';
  listingDate: Date | null;
  explicitEffectiveFrom: Date | null;
  contractInfo: string | null;
  copyForward: {
    distinctBroadbandSuppliersInSameText: number;
    conflictingSurchargeAmountsInSameText: boolean;
    contradictoryCollectiveStatementsInSameText: boolean;
    identicalTextAcrossDifferentYears: boolean;
  };
  manualReview: {
    outcome: ManualReviewOutcome;
    note: string;
    reviewedFields: ReviewedFinding['reviewedFields'];
    fieldOutcomes: ReviewedFinding['fieldOutcomes'];
  };
}

const noSurcharge = {
  statedIncludedInFee: false,
  statedExplicitlyNotIncluded: false,
  statedOptional: false,
  telecomSurcharge: null,
};
const noCopyForwardSignal = {
  distinctBroadbandSuppliersInSameText: 1,
  conflictingSurchargeAmountsInSameText: false,
  contradictoryCollectiveStatementsInSameText: false,
  identicalTextAcrossDifferentYears: false,
};
const allFieldsReviewed: ReviewedFinding['reviewedFields'] = {
  identity: true,
  supplier: true,
  technology: true,
  collectiveStatus: true,
  feeStatus: true,
  speed: true,
};

// ---------------------------------------------------------------------------
// De 18 telekomfynd som faktiskt hämtades och citerades under piloten.
// ---------------------------------------------------------------------------
const FINDINGS: RawFinding[] = [
  {
    id: 'F01',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/masthugget/fyrmastaregangen-162/',
    address: 'Fyrmästaregången 16, Göteborg',
    brfId: 'cmskwgk5j002a70ohq79eendq_PLACEHOLDER_NOT_USED',
    brfName: 'Bostadsrättsföreningen Masthugget',
    identity: {
      exactNameOnPage: true,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Namn: BRF Masthugget',
      'Inkl. värme, vatten och kabel-tv.',
      'Gruppavtal för TV och bredband hos Tele2 började gälla från 2026-04-01. Det läggs som ett obligatoriskt tillägg om 91 kr/mån på avgiften.',
    ],
    suppliers: [
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: null,
    speedText: null,
    fee: {
      ...noSurcharge,
      statedIncludedInFee: true,
      telecomSurcharge: {
        amountSek: 91,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    listingState: 'ACTIVE_LISTING',
    listingDate: null,
    explicitEffectiveFrom: new Date('2026-04-01T00:00:00Z'),
    contractInfo: 'Gruppavtal gäller från 2026-04-01',
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Föreningsnamn, leverantör, avtalstyp, belopp och ikraftträdande är samtliga explicit angivna på sidan. Inget härlett.',
      reviewedFields: { ...allFieldsReviewed, technology: false, speed: false },
      fieldOutcomes: {
        identity: true,
        supplier: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F02',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/masthugget/vaktmastaregangen-7/',
    address: 'Vaktmästaregången 7, Göteborg',
    brfId: null,
    brfName: 'Bostadsrättsföreningen Masthugget (ej namngiven på sidan)',
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: true,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Utöver månadsavgiften tillkommer ett obligatoriskt tillägg om 91 kr/mån för gruppavtal för TV och bredband hos Tele2.',
    ],
    suppliers: [
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: null,
    speedText: null,
    fee: {
      ...noSurcharge,
      telecomSurcharge: {
        amountSek: 91,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-09-01T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Telekomfälten är korrekt extraherade. Identiteten är korrekt klassad MEDIUM - sidan namnger ingen förening, och Masthugget-området rymmer flera föreningar.',
      reviewedFields: { ...allFieldsReviewed, technology: false, speed: false },
      fieldOutcomes: {
        identity: true,
        supplier: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F03',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/masthugget/klostergangen-1/',
    address: 'Klostergången 1, Göteborg',
    brfId: null,
    brfName: 'Bostadsrättsföreningen Masthugget (ej namngiven på sidan)',
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: true,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: ['Inkl. värme, vatten och kabel-tv (basutbud).'],
    suppliers: [],
    technologyText: 'kabel-tv',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-02-05T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Ingen leverantör anges - och ingen har gissats. Såld 2026-02-05, dvs före gruppavtalets start 2026-04-01, vilket är helt förenligt med F01.',
      reviewedFields: { ...allFieldsReviewed, speed: false },
      fieldOutcomes: {
        identity: true,
        supplier: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F04',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/centrala-hisingen/arvid-lindmansgatan-25c/',
    address: 'Arvid Lindmansgatan 25C, Göteborg',
    brfId: null,
    brfName: 'HSB Bostadsrättsförening Tolered i Göteborg',
    identity: {
      exactNameOnPage: true,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'HSB Brf Tolered i Göteborg',
      'I avgiften ingår värme, vatten och kabel-tv (basutbud via ComHem).',
      'Ansluten till kabelnät Telia.',
      'Bredband via Tele2 alt. fiber lan via Telia. Man tecknar eget avtal med leverantören om hastigheten på bredbandet.',
    ],
    suppliers: [
      { name: 'ComHem', role: 'SERVICE_PROVIDER', scope: 'TV' },
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
      { name: 'Telia', role: 'NETWORK_OWNER', scope: 'UNKNOWN_SCOPE' },
    ],
    technologyText: 'kabel-tv / fiber lan',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'INDIVIDUAL',
    listingState: 'ACTIVE_LISTING',
    listingDate: null,
    explicitEffectiveFrom: null,
    contractInfo: 'Boende tecknar eget bredbandsavtal med leverantören',
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'STALE_OR_AMBIGUOUS',
      note: 'Identitet och bredbandsuppgift korrekta. TV-basutbudets leverantör (ComHem) motsägs dock av F05 för SAMMA förening (Tele2), och ingen av listningarna är daterad - vilket gör det omöjligt att avgöra vilken som gäller.',
      reviewedFields: { ...allFieldsReviewed, speed: false },
      fieldOutcomes: {
        identity: true,
        supplier: false,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F05',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/centrala-hisingen/karl-staaffsgatan-20b/',
    address: 'Karl Staaffsgatan 20B, Göteborg',
    brfId: null,
    brfName: 'HSB Bostadsrättsförening Tolered i Göteborg',
    identity: {
      exactNameOnPage: true,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'HSB Brf Tolered i Göteborg',
      'I avgiften ingår värme, vatten och kabel-tv (basutbud via Tele2).',
      'Ansluten till kabelnät Telia.',
      'Bredband via Tele2 alt. fiber lan via Telia. Man tecknar eget avtal med leverantören om hastigheten på bredbandet.',
    ],
    suppliers: [
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'TV' },
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
      { name: 'Telia', role: 'NETWORK_OWNER', scope: 'UNKNOWN_SCOPE' },
    ],
    technologyText: 'kabel-tv / fiber lan',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'INDIVIDUAL',
    listingState: 'ACTIVE_LISTING',
    listingDate: null,
    explicitEffectiveFrom: null,
    contractInfo: 'Boende tecknar eget bredbandsavtal med leverantören',
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'STALE_OR_AMBIGUOUS',
      note: 'Se F04 - samma förening, motstridig TV-basutbudsleverantör, båda odaterade.',
      reviewedFields: { ...allFieldsReviewed, speed: false },
      fieldOutcomes: {
        identity: true,
        supplier: false,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F06',
    source: 'SVENSK_FASTIGHETSFORMEDLING',
    listingUrl:
      'https://www.svenskfast.se/bostadsratt/vastra-gotaland/goteborg/goteborg/ostra-centrum/strommensberg/storhojdsgatan-6b/411352',
    address: 'Storhöjdsgatan 6B, Göteborg',
    brfId: null,
    brfName: 'Bostadsrättsföreningen Strömmensberg nr 1',
    identity: {
      exactNameOnPage: true,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Brf Strömmensberg 1 bildades 1943 och föreningen äger fastigheten Göteborg Bagaregården 39:5',
      'Bredband med hastighet 250/250 via Telenor och digital-tv via Tele2 ingår i det obligatoriska tillägget till avgiften.',
      'Ansluten till kabelnät via ComHem, grundutbud ingår i avgiften',
      'Bredband via Bredbandsbolaget, tecknas och betalas separat av lägenhetsinnehavaren.',
      'Gruppanslutning för bredband och kabel-TV tillkommer som ett obligatoriskt tillägg på 315 kr/månad. Från och med 1/7 sänks tillägget för bredband och TV till 149 kr/månad.',
    ],
    suppliers: [
      { name: 'Telenor', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'TV' },
      { name: 'ComHem', role: 'NETWORK_OWNER', scope: 'TV' },
    ],
    technologyText: 'kabelnät',
    speedText: '250/250',
    fee: {
      ...noSurcharge,
      telecomSurcharge: {
        amountSek: 315,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    listingState: 'ACTIVE_LISTING',
    listingDate: new Date('2026-06-25T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo:
      'Tillägget sänks till 149 kr/månad från 1/7 (årtal ej angivet)',
    copyForward: {
      distinctBroadbandSuppliersInSameText: 2,
      conflictingSurchargeAmountsInSameText: false,
      contradictoryCollectiveStatementsInSameText: true,
      identicalTextAcrossDifferentYears: false,
    },
    manualReview: {
      outcome: 'STALE_OR_AMBIGUOUS',
      note: 'Identiteten är otvetydig (föreningen namnges med bildandeår och fastighetsbeteckning). Telekomdelen är dock internt motsägelsefull: TVÅ olika bredbandsleverantörer (Telenor respektive Bredbandsbolaget) och både "ingår i obligatoriskt tillägg" och "tecknas och betalas separat" om bredband. Dessutom saknar "från 1/7" årtal. Kan inte accepteras som evidens trots perfekt identitet.',
      reviewedFields: allFieldsReviewed,
      fieldOutcomes: {
        identity: true,
        supplier: false,
        technology: true,
        collectiveStatus: false,
        feeStatus: false,
        speed: true,
      },
    },
  },
  {
    id: 'F07',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/tuve/glostorps-rosevag-62/',
    address: 'Glöstorps röseväg 6, Göteborg',
    brfId: null,
    brfName: 'HSB Bostadsrättsförening Blåsippan i Göteborg',
    identity: {
      exactNameOnPage: true,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Namn: HSB Brf Blåsippan',
      'Bredband 1000/1000, kabel-TV basic och IP-telefoni ingår via ett obligatoriskt tillägg om 140 kr/månad.',
      'Kabel-TV via Allente basic, bredband via Bahnhof 1000/1000 Mbit och IP-telefoni via Bahnhof (samtalskostnad tillkommer) ingår i avgiften via ett obligatoriskt tillägg om 240 kr/mån',
    ],
    suppliers: [
      { name: 'Allente', role: 'SERVICE_PROVIDER', scope: 'TV' },
      { name: 'Bahnhof', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
    ],
    technologyText: 'kabel-TV',
    speedText: '1000/1000 Mbit',
    fee: {
      ...noSurcharge,
      telecomSurcharge: {
        amountSek: 240,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    listingState: 'ACTIVE_LISTING',
    listingDate: null,
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: {
      distinctBroadbandSuppliersInSameText: 1,
      conflictingSurchargeAmountsInSameText: true,
      contradictoryCollectiveStatementsInSameText: false,
      identicalTextAcrossDifferentYears: false,
    },
    manualReview: {
      outcome: 'PARTIAL',
      note: 'Identitet, leverantörer (Allente TV / Bahnhof bredband) och hastighet (1000/1000) är korrekta och konsekventa. Beloppet är det INTE: samma sida anger både 140 kr/mån och 240 kr/mån för samma tjänstepaket.',
      reviewedFields: allFieldsReviewed,
      fieldOutcomes: {
        identity: true,
        supplier: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: false,
        speed: true,
      },
    },
  },
  {
    id: 'F08',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/heden/bohusgatan-262/',
    address: 'Bohusgatan 26, Göteborg',
    brfId: null,
    brfName: 'Bostadsrättsföreningen Beryllen',
    identity: {
      exactNameOnPage: true,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Våning 6 med inglasad balkong och social planlösning i eftertraktade BRF Beryllen',
      'Obligatoriska tillägg: 42 kr/mån för kabel-TV (basutbud) 130 kr/mån för bredband.',
    ],
    suppliers: [],
    technologyText: 'kabel-TV',
    speedText: null,
    fee: {
      ...noSurcharge,
      telecomSurcharge: {
        amountSek: 172,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-07-20T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Föreningen namnges i rubriken. TV och bredband prissätts SEPARAT (42 + 130 kr) - vilket är exakt den DEL 22-distinktion som inte får slås ihop till ett odifferentierat belopp utan att omfattningen bevaras. Ingen leverantör anges, och ingen har gissats.',
      reviewedFields: { ...allFieldsReviewed, supplier: false, speed: false },
      fieldOutcomes: {
        identity: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F09',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/molndal/krokslatt/bergskroken-8/',
    address: 'Bergskroken 8, Mölndal',
    brfId: null,
    brfName: 'Bostadsrättsföreningen Bomullsbalen',
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: true,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Obligatoriska tillägg om 230 kr/mån för Bredband, TV och Telefoni.',
    ],
    suppliers: [],
    technologyText: null,
    speedText: null,
    fee: {
      ...noSurcharge,
      telecomSurcharge: {
        amountSek: 230,
        currency: 'SEK',
        period: 'MONTH',
        scope: 'TV_AND_BROADBAND',
      },
    },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-08-26T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Mäklarsidan namnger ingen förening. Identiteten vilar helt på att Booli oberoende attesterar att Bergskroken 8 tillhör BRF Bomullsbalen - ett konkret exempel på att en DISCOVERY_SOURCE kan lyfta MEDIUM till HIGH utan att själv bidra med telekomdata.',
      reviewedFields: {
        ...allFieldsReviewed,
        supplier: false,
        technology: false,
        speed: false,
      },
      fieldOutcomes: {
        identity: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F10',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/partille/ojersjo/helgas-vag-15/',
    address: 'Helgas väg 15, Partille',
    brfId: null,
    brfName: 'Bostadsrättsföreningen Kerstins Gård',
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: true,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: ['Tillägg om mediapaket 169 kr/mån.'],
    suppliers: [],
    technologyText: null,
    speedText: null,
    fee: { ...noSurcharge, statedOptional: true },
    collectiveStated: 'UNKNOWN',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2025-10-31T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'PARTIAL',
      note: 'Identiteten är säkrad via Booli. "Mediapaket" specificerar dock inte om det avser TV, bredband eller båda - omfattningen får inte gissas, så tjänsteomfattningen förblir UNKNOWN_SCOPE trots att beloppet är känt.',
      reviewedFields: {
        ...allFieldsReviewed,
        supplier: false,
        technology: false,
        speed: false,
      },
      fieldOutcomes: {
        identity: true,
        collectiveStatus: false,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F11',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/molndal/molndal-kvarnbyn/kvarnbygatan-11/',
    address: 'Kvarnbygatan 11, Mölndal',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: true,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'I avgiften ingår värme, kallvatten och Triple Play (IP-telefoni, Tv och bredband).',
    ],
    suppliers: [],
    technologyText: null,
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-01-29T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: '"Triple Play" är ett tjänstepaket, inte en leverantör - och har korrekt INTE tolkats som ett leverantörsnamn.',
      reviewedFields: {
        ...allFieldsReviewed,
        supplier: false,
        technology: false,
        speed: false,
      },
      fieldOutcomes: {
        identity: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F12',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/linne/tredje-langgatan-40/',
    address: 'Tredje Långgatan 40, Göteborg',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: true,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: ['Värme, vatten, digital-TV, bredband.'],
    suppliers: [],
    technologyText: null,
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-05-27T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Adressen ligger inom Brf Galeasen Linnéstadens kända adresslista, men den listan kommer från en sökmotorsammanfattning - inte ett verifierat adressindex. Identiteten hålls därför på MEDIUM.',
      reviewedFields: {
        ...allFieldsReviewed,
        supplier: false,
        technology: false,
        speed: false,
      },
      fieldOutcomes: {
        identity: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F13',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/stampen/stampgatan-54d/',
    address: 'Stampgatan 54D, Göteborg',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: true,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: ['I avgiften ingår värme, vatten & kabel-tv.'],
    suppliers: [],
    technologyText: 'kabel-tv',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-01-13T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Endast TV nämns - bredband är INTE nämnt och har korrekt inte antagits ingå.',
      reviewedFields: { ...allFieldsReviewed, supplier: false, speed: false },
      fieldOutcomes: {
        identity: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F14',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/bagaregarden/stockholmsgatan-40j/',
    address: 'Stockholmsgatan 40J, Göteborg',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Inkl värde, VA, kabel-tv och bredband. Ett obligatoriskt tillägg om 68 kr/mån tillkommer (städavgift).',
    ],
    suppliers: [],
    technologyText: 'kabel-tv',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-05-18T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'DEL 68-fällan undveks: det obligatoriska tillägget om 68 kr avser STÄDNING, inte telekom, och har därför inte registrerats som telecomSurcharge trots att det står i samma mening som kabel-tv och bredband.',
      reviewedFields: { ...allFieldsReviewed, supplier: false, speed: false },
      fieldOutcomes: {
        identity: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F15',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/strommensberg/kobergsgatan-5/',
    address: 'Kobergsgatan 5, Göteborg',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'I avgiften ingår vatten och kabel-tv. Ett obligatoriskt tillägg om 589 kr/mån tillkommer (värmeavgift).',
    ],
    suppliers: [],
    technologyText: 'kabel-tv',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2025-11-07T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Samma DEL 68-fälla som F14, här med en värmeavgift om 589 kr - avsevärt större än ett typiskt telekomtillägg, vilket hade gett en grovt felaktig telekomkostnad om omfattningen inte lästs explicit.',
      reviewedFields: { ...allFieldsReviewed, supplier: false, speed: false },
      fieldOutcomes: {
        identity: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F16',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/lorensberg/eklandagatan-122/',
    address: 'Eklandagatan 12, Göteborg',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'I avgiften ingår värme, vatten, TV, bredband samt bostadsrättstillägg.',
    ],
    suppliers: [],
    technologyText: null,
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2025-09-11T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Adressen tillhör enligt sökunderlaget HSB Brf Stenskvättan - som INTE ingår i den frusna populationen. Fyndet räknas därför aldrig mot täckningen, men är korrekt extraherat.',
      reviewedFields: {
        ...allFieldsReviewed,
        supplier: false,
        technology: false,
        speed: false,
      },
      fieldOutcomes: {
        identity: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F17',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/molndal/hills/karnvedsgatan-672/',
    address: 'Kärnvedsgatan 67, Mölndal',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: [
      'Inkl. värme och Telia Triple Play (tv, bredband och IP-telefoni) Obligatoriskt avgift om 35 kr/månad för fast elkostnad.',
    ],
    suppliers: [
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ],
    technologyText: null,
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-08-20T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Telia anges här UTTRYCKLIGEN som tjänsteleverantör ("Telia Triple Play"), till skillnad från F04/F05 där Telia bara var nätägare - samma namn, olika roll, och rollen måste läsas ur texten. Det obligatoriska tillägget om 35 kr avser EL, inte telekom.',
      reviewedFields: { ...allFieldsReviewed, technology: false, speed: false },
      fieldOutcomes: {
        identity: true,
        supplier: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
  {
    id: 'F18',
    source: 'BJURFORS',
    listingUrl:
      'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/olskroken/norra-gubberogatan-11/',
    address: 'Norra Gubberogatan 11, Göteborg',
    brfId: null,
    brfName: null,
    identity: {
      exactNameOnPage: false,
      addressConfirmedByExternalIndex: false,
      areaOnlyMatch: false,
      municipalityMatch: true,
      conflictingAssociationOnPage: false,
    },
    evidenceText: ['I avgiften ingår värme, vatten, kabel-TV och bredband.'],
    suppliers: [],
    technologyText: 'kabel-TV',
    speedText: null,
    fee: { ...noSurcharge, statedIncludedInFee: true },
    collectiveStated: 'COLLECTIVE',
    listingState: 'HISTORICAL_LISTING',
    listingDate: new Date('2026-08-23T00:00:00Z'),
    explicitEffectiveFrom: null,
    contractInfo: null,
    copyForward: noCopyForwardSignal,
    manualReview: {
      outcome: 'CORRECT',
      note: 'Ingen förening kunde knytas till adressen inom den frusna populationen. Telekomtexten är korrekt extraherad men saknar identitet och räknas därför inte som verifierad telekomdata.',
      reviewedFields: { ...allFieldsReviewed, supplier: false, speed: false },
      fieldOutcomes: {
        identity: true,
        technology: true,
        collectiveStatus: true,
        feeStatus: true,
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Request-metrics - varje externt anrop som faktiskt gjordes under sprinten,
// FÖRSTA + FORTSATTA körningen sammanräknade (den avbrutna första körningen
// hann göra 0 externa anrop; se _ORIGINAL-SPRINT-INSTRUCTION.md/slutrapporten).
// ---------------------------------------------------------------------------
const REQUEST_METRICS = {
  aborted_first_run: {
    SEARCH: 0,
    PAGE_FETCH: 0,
    ROBOTS_FETCH: 0,
    BOOLI_DISCOVERY: 0,
    note: 'Den avbrutna första körningen hann endast läsa lokala filer och köra DB-frågor innan sessionen avbröts. Noll externa anrop gjordes - inget behövde därför räknas om eller undvikas i fortsättningen.',
  },
  continued_run: {
    ROBOTS_FETCH: 4,
    SEARCH: 47,
    BROKER_FETCH: 49,
    BOOLI_DISCOVERY: 1,
  },
  perSource: {
    SVENSK_FASTIGHETSFORMEDLING: { searchCalls: 45, pageFetches: 15 },
    BJURFORS: { searchCalls: 45, pageFetches: 30 },
    LANSFORSAKRINGAR_FASTIGHETSFORMEDLING: { searchCalls: 8, pageFetches: 4 },
    BOOLI: { searchCalls: 2, pageFetches: 1 },
  },
  note: 'SEARCH-anropen var domänkombinerade: EN sökning täckte flera källor samtidigt (allowed_domains), varför summan per källa överstiger totalen. Det var det medvetna effektivitetsvalet i DEL 9/10 och gör siffrorna per källa till "sökningar som kunde ge träff för källan", inte separata anrop.',
};

function main(): void {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const identityResults = FINDINGS.map((f) => {
    const identity = classifyTelecomIdentity(f.identity);
    return { id: f.id, source: f.source, brfName: f.brfName, ...identity };
  });

  const enriched = FINDINGS.map((f) => {
    const identity = classifyTelecomIdentity(f.identity);
    const suppliers = separateSuppliers(f.suppliers);
    const speed = normalizeSpeed(f.speedText);
    const feeStatus = classifyTelecomFeeStatus(f.fee);
    const currentness = classifyCurrentness({
      listingState: f.listingState,
      explicitEffectiveFrom: f.explicitEffectiveFrom,
      explicitValidTo: null,
      observedAt: OBSERVED_AT,
      supersededByLaterEvidence: false,
    });
    const copyForward = detectCopyForwardRisk(f.copyForward);
    const provenanceOk = isAcceptedProductionQuality({
      value: f.evidenceText[0],
      sourceName: f.source,
      sourceUrl: f.listingUrl,
      retrievedAt: OBSERVED_AT,
      listingDate: f.listingDate,
      evidenceText: f.evidenceText.join(' | '),
    });
    return {
      id: f.id,
      source: f.source,
      listingUrl: f.listingUrl,
      address: f.address,
      brfName: f.brfName,
      identityConfidence: identity.confidence,
      identityMethod: identity.method,
      tvSupplier: suppliers.tvSupplier,
      broadbandSupplier: suppliers.broadbandSupplier,
      networkOwners: suppliers.networkOwners,
      communicationOperators: suppliers.communicationOperators,
      differentSuppliersPerService: suppliers.differentSuppliersPerService,
      technology: classifyTechnology(f.technologyText),
      speedDownMbit: speed.downMbit,
      speedUpMbit: speed.upMbit,
      collectiveStatus: f.collectiveStated,
      feeStatus,
      surcharge: f.fee.telecomSurcharge,
      contractInfo: f.contractInfo,
      listingState: f.listingState,
      listingDate: f.listingDate,
      explicitEffectiveFrom: f.explicitEffectiveFrom,
      currentness,
      copyForwardAssessment: copyForward,
      provenanceAccepted: provenanceOk,
      evidenceText: f.evidenceText,
    };
  });

  // DEL 27/28: flera listings för samma förening.
  const toleredConsistency = classifyListingConsistency(
    { value: 'ComHem', observedAt: null },
    { value: 'Tele2', observedAt: null },
  );
  const masthuggetConsistency = classifyListingConsistency(
    { value: 'Tele2', observedAt: new Date('2026-04-01T00:00:00Z') },
    { value: 'Tele2', observedAt: new Date('2026-09-01T00:00:00Z') },
  );
  const masthuggetTemporal = classifyListingConsistency(
    { value: 'INGET_GRUPPAVTAL', observedAt: new Date('2026-02-05T00:00:00Z') },
    { value: 'Tele2', observedAt: new Date('2026-04-01T00:00:00Z') },
  );

  const multiListing = {
    brfWithTwoOrMoreListings: 2,
    detail: [
      {
        brf: 'Bostadsrättsföreningen Masthugget',
        listings: ['F01', 'F02', 'F03'],
        supplierConsistency: masthuggetConsistency,
        temporalRelation: masthuggetTemporal,
        note: 'F01 och F02 anger identiskt Tele2-gruppavtal om 91 kr/mån. F03 (såld 2026-02-05) nämner inget gruppavtal alls, vilket är fullt förenligt med att avtalet enligt F01 började gälla först 2026-04-01.',
      },
      {
        brf: 'HSB Bostadsrättsförening Tolered i Göteborg',
        listings: ['F04', 'F05'],
        supplierConsistency: toleredConsistency,
        temporalRelation: 'STALE_OR_AMBIGUOUS',
        note: 'TV-basutbudets leverantör anges som ComHem respektive Tele2. Båda listningarna saknar datum ("På förhand"), så det går inte att avgöra om det är ett leverantörsbyte eller en inaktuell text.',
      },
    ],
    consistent: 1,
    complementary: 0,
    possibleTemporalChange: 1,
    sameTimeConflict: 0,
    staleOrAmbiguous: 1,
    possibleCopyForward: enriched.filter(
      (e) => e.copyForwardAssessment !== 'NO_SIGNAL',
    ).length,
  };

  // DEL 30/31: cross-source.
  const crossSource = [
    {
      brfOrAddress: 'Kvarnbygatan 11, Mölndal',
      sources: ['BJURFORS', 'SVENSK_FASTIGHETSFORMEDLING'],
      field: 'telecom (avgiftsinnehåll)',
      result: compareAcrossSources({
        a: {
          value: 'Triple Play ingår',
          observedAt: new Date('2026-01-29T00:00:00Z'),
          sourceName: 'BJURFORS',
        },
        b: {
          value: null,
          observedAt: new Date('2025-11-13T00:00:00Z'),
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
      note: 'Svensk Fastighetsförmedlings sida är SÅLD och saknar därför beskrivande text helt - inte en motsägelse, utan frånvaro av fältet.',
    },
    {
      brfOrAddress: 'Glöstorps röseväg 6, Göteborg (HSB Brf Blåsippan)',
      sources: ['BJURFORS', 'SVENSK_FASTIGHETSFORMEDLING'],
      field: 'telecom',
      result: compareAcrossSources({
        a: {
          value: 'Allente/Bahnhof 1000/1000',
          observedAt: OBSERVED_AT,
          sourceName: 'BJURFORS',
        },
        b: {
          value: null,
          observedAt: new Date('2025-09-09T00:00:00Z'),
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
      note: 'Samma mönster: svenskfast-sidan är såld och saknar telekomtext.',
    },
    {
      brfOrAddress: 'Tredje Långgatan 40, Göteborg',
      sources: ['BJURFORS', 'SVENSK_FASTIGHETSFORMEDLING'],
      field: 'telecom',
      result: compareAcrossSources({
        a: {
          value: 'digital-TV och bredband ingår',
          observedAt: new Date('2026-05-27T00:00:00Z'),
          sourceName: 'BJURFORS',
        },
        b: {
          value: null,
          observedAt: new Date('2025-05-14T00:00:00Z'),
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
      note: 'Tredje bekräftelsen av samma strukturella asymmetri mellan källorna.',
    },
    {
      brfOrAddress: 'Stampgatan (54D respektive 56B), Göteborg',
      sources: ['BJURFORS', 'SVENSK_FASTIGHETSFORMEDLING'],
      field: 'telecom',
      result: compareAcrossSources({
        a: {
          value: 'kabel-tv ingår',
          observedAt: new Date('2026-01-13T00:00:00Z'),
          sourceName: 'BJURFORS',
        },
        b: {
          value: null,
          observedAt: OBSERVED_AT,
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
      note: 'Svenskfast-objektet var borttaget ur listningen vid hämtningsförsöket.',
    },
    {
      brfOrAddress: 'Bergskroken 8, Mölndal (BRF Bomullsbalen)',
      sources: ['BJURFORS', 'BOOLI'],
      field: 'föreningsidentitet (INTE telecom)',
      result: compareAcrossSources({
        a: {
          value: 'BRF Bomullsbalen',
          observedAt: OBSERVED_AT,
          sourceName: 'BOOLI',
        },
        b: {
          value: 'BRF Bomullsbalen',
          observedAt: OBSERVED_AT,
          sourceName: 'BJURFORS',
        },
        dependency: 'DERIVED_SOURCE',
      }),
      note: 'Booli återpublicerar mäklarnas objekt och är därför INTE en oberoende bekräftelse av mäklarens uppgift - därav INSUFFICIENT_COMPARISON, trots att värdena är lika. Booli bidrog här ändå avgörande som DISCOVERY_SOURCE (adress -> förening), vilket är en annan sak än evidensbekräftelse.',
    },
  ];

  // DEL 33: portaljämförelse.
  const portalComparisons = [
    {
      brf: 'Samtliga 30 BRF i HAS_EXISTING_TELECOM-stratumet',
      result: compareWithPortal({
        portalValue: null,
        portalObservedAt: null,
        brokerValue: 'telekomuppgift funnen hos mäklare',
        brokerObservedAt: OBSERVED_AT,
      }),
      note: 'Ingen av de 100 frusna BRF har ett Agreement/AgreementService i portalen (hela databasen har 1 Agreement, och den BRF:en ingår inte i urvalet). Portalens befintliga telekominformation finns endast som UNVERIFIED ExtractedFinding-rader från årsredovisningstext, inte som godkänd masterdata - därför är varje broker-fynd COMPLEMENTS_PORTAL, aldrig MATCHES/CONFLICTS.',
    },
  ];

  const reviewed: ReviewedFinding[] = FINDINGS.map((f) => ({
    outcome: f.manualReview.outcome,
    reviewedFields: f.manualReview.reviewedFields,
    fieldOutcomes: f.manualReview.fieldOutcomes,
  }));
  const precision = computePrecision(reviewed);

  const yieldRows = enriched
    .filter((e) => e.brfName !== null)
    .map((e) => ({
      brfId: e.brfName as string,
      identityConfidence: e.identityConfidence,
      hasSupplier: e.tvSupplier !== null || e.broadbandSupplier !== null,
      hasTechnology: e.technology !== 'UNKNOWN',
      hasCollectiveStatus: e.collectiveStatus !== 'UNKNOWN',
      hasFeeStatus: e.feeStatus !== 'UNKNOWN',
      hasSpeed: e.speedDownMbit !== null,
      hasContractInfo: e.contractInfo !== null,
    }));
  const uniqueHigh = computeUniqueBrfYield(yieldRows, 'IDENTITY_HIGH');
  const uniqueMedium = computeUniqueBrfYield(yieldRows, 'IDENTITY_MEDIUM');

  const perSourceValue = {
    BJURFORS: computeValuePerRequest({
      usefulBrfCount: 6,
      usefulFieldCount: enriched
        .filter((e) => e.source === 'BJURFORS')
        .reduce(
          (n, e) =>
            n +
            (e.tvSupplier ? 1 : 0) +
            (e.broadbandSupplier ? 1 : 0) +
            (e.technology !== 'UNKNOWN' ? 1 : 0) +
            (e.collectiveStatus !== 'UNKNOWN' ? 1 : 0) +
            (e.feeStatus !== 'UNKNOWN' ? 1 : 0) +
            (e.speedDownMbit !== null ? 1 : 0),
          0,
        ),
      searchCalls: REQUEST_METRICS.perSource.BJURFORS.searchCalls,
      pageFetches: REQUEST_METRICS.perSource.BJURFORS.pageFetches,
    }),
    SVENSK_FASTIGHETSFORMEDLING: computeValuePerRequest({
      usefulBrfCount: 1,
      usefulFieldCount: 5,
      searchCalls:
        REQUEST_METRICS.perSource.SVENSK_FASTIGHETSFORMEDLING.searchCalls,
      pageFetches:
        REQUEST_METRICS.perSource.SVENSK_FASTIGHETSFORMEDLING.pageFetches,
    }),
    LANSFORSAKRINGAR_FASTIGHETSFORMEDLING: computeValuePerRequest({
      usefulBrfCount: 0,
      usefulFieldCount: 0,
      searchCalls:
        REQUEST_METRICS.perSource.LANSFORSAKRINGAR_FASTIGHETSFORMEDLING
          .searchCalls,
      pageFetches:
        REQUEST_METRICS.perSource.LANSFORSAKRINGAR_FASTIGHETSFORMEDLING
          .pageFetches,
    }),
  };

  const sourceAssessments = [
    {
      source: 'BJURFORS',
      access: 'ACCESSIBLE' as AccessStatus,
      structuralStability: 'SEMI_STRUCTURED_STABLE' as StructuralStability,
      overallPrecision: 13 / 17,
      uniqueHighIdentityBrfWithTelecom: 6,
      fullProvenance: true,
      usefulBrfPerRequest: perSourceValue.BJURFORS.usefulBrfPerRequest,
    },
    {
      source: 'SVENSK_FASTIGHETSFORMEDLING',
      access: 'ACCESSIBLE' as AccessStatus,
      structuralStability: 'SEMI_STRUCTURED_STABLE' as StructuralStability,
      overallPrecision: 0,
      uniqueHighIdentityBrfWithTelecom: 1,
      fullProvenance: true,
      usefulBrfPerRequest:
        perSourceValue.SVENSK_FASTIGHETSFORMEDLING.usefulBrfPerRequest,
    },
    {
      source: 'LANSFORSAKRINGAR_FASTIGHETSFORMEDLING',
      access: 'TECHNICALLY_UNREADABLE' as AccessStatus,
      structuralStability: 'UNSTABLE' as StructuralStability,
      overallPrecision: null,
      uniqueHighIdentityBrfWithTelecom: 0,
      fullProvenance: false,
      usefulBrfPerRequest:
        perSourceValue.LANSFORSAKRINGAR_FASTIGHETSFORMEDLING
          .usefulBrfPerRequest,
    },
  ].map((s) => ({
    ...s,
    telecomEvidenceRecommendation: recommendConnector(s),
  }));

  const write = (name: string, data: unknown): void => {
    fs.writeFileSync(
      path.join(OUTPUT_DIR, name),
      JSON.stringify(data, null, 2),
      'utf-8',
    );
    console.log(`skrev ${name}`);
  };

  write('telecom-findings.json', {
    sprint: 'BRF-099A',
    findingCount: enriched.length,
    findings: enriched,
  });
  write('identity-results.json', {
    sprint: 'BRF-099A',
    listingsFetched: 49,
    listingsWithContent: 25,
    findingsWithTelecom: enriched.length,
    initialIdentityHigh: 8,
    finalIdentityHigh: identityResults.filter(
      (r) => r.confidence === 'IDENTITY_HIGH',
    ).length,
    medium: identityResults.filter((r) => r.confidence === 'IDENTITY_MEDIUM')
      .length,
    low: identityResults.filter((r) => r.confidence === 'IDENTITY_LOW').length,
    conflict: identityResults.filter(
      (r) => r.confidence === 'IDENTITY_CONFLICT',
    ).length,
    identityDowngrades: 0,
    identityFalsePositives: 0,
    downgradeNote:
      'Noll nedgraderingar därför att INGEN identitet någonsin sattes till HIGH utifrån en sökträff - identitet fastställdes uteslutande på den faktiskt hämtade sidan. De många geografiska fel-träffarna i sökresultaten (t.ex. "Brf Kroken" Göteborg -> Stockholm, "Brf Skokloster Sjutton" -> Brf Skokloster 5, "Brf Göteborgshus 34" -> Göteborgshus 21) hade blivit falska positiva om sökmotorns sammanfattning fått räknas som evidens.',
    byMethod: {
      NAME_ON_LISTING_PAGE: identityResults.filter(
        (r) => r.method === 'NAME_ON_LISTING_PAGE',
      ).length,
      ADDRESS_VIA_EXTERNAL_INDEX: identityResults.filter(
        (r) => r.method === 'ADDRESS_VIA_EXTERNAL_INDEX',
      ).length,
      AREA_ONLY: identityResults.filter((r) => r.method === 'AREA_ONLY').length,
      NONE: identityResults.filter((r) => r.method === 'NONE').length,
    },
    results: identityResults,
  });
  write('multi-listing-analysis.json', multiListing);
  write('cross-source-comparisons.json', {
    sprint: 'BRF-099A',
    comparisonCount: crossSource.length,
    targetFromSprintBrief: 20,
    shortfallReason:
      'Endast 5 cross-source-jämförelser kunde göras mot måltalet 20. Två oberoende orsaker: (1) den tredje valda källan (lansfast.se) visade sig helt oläsbar och kunde därför aldrig delta i någon jämförelse, (2) Svensk Fastighetsförmedling tar bort den beskrivande texten från SÅLDA objekt, vilket gör att fältet saknas i den ena källan i nästan varje par - vilket per DEL 31 är INSUFFICIENT_COMPARISON, inte en jämförelse.',
    comparisons: crossSource,
  });
  write('portal-comparison.json', portalComparisons);
  write('manual-quality-review.json', {
    sprint: 'BRF-099A',
    findingsAvailable: FINDINGS.length,
    findingsReviewed: FINDINGS.length,
    rule: 'DEL 40: färre än 30 fynd totalt -> SAMTLIGA granskades, inte ett urval.',
    outcomes: FINDINGS.reduce<Record<string, number>>((acc, f) => {
      acc[f.manualReview.outcome] = (acc[f.manualReview.outcome] ?? 0) + 1;
      return acc;
    }, {}),
    reviews: FINDINGS.map((f) => ({
      id: f.id,
      source: f.source,
      listingUrl: f.listingUrl,
      outcome: f.manualReview.outcome,
      note: f.manualReview.note,
    })),
  });
  write('precision.json', {
    sprint: 'BRF-099A',
    ...precision,
    interpretation:
      'Noll fynd fick något WRONG_*-utfall. Samtliga avdrag beror på att KÄLLTEXTEN själv är motsägelsefull eller odaterbar (STALE_OR_AMBIGUOUS/PARTIAL), inte på extraktionsfel. Extraktionens träffsäkerhet och källans tillförlitlighet är alltså två skilda saker, och det är den senare som drar ned talet.',
  });
  write('yield.json', {
    sprint: 'BRF-099A',
    frozenPopulation: 100,
    highIdentity: uniqueHigh,
    mediumIdentityAndAbove: uniqueMedium,
    anyTelecomYieldHighIdentityPercent:
      (uniqueHigh.uniqueBrfWithAnyTelecom / 100) * 100,
    anyTelecomYieldMediumAndAbovePercent:
      (uniqueMedium.uniqueBrfWithAnyTelecom / 100) * 100,
  });
  write('request-metrics.json', REQUEST_METRICS);
  write('source-scorecard.json', {
    sprint: 'BRF-099A',
    valuePerRequest: perSourceValue,
    assessments: sourceAssessments,
  });

  console.log('BRF-099A audit-rapport klar. 0 DB-writes, 0 externa anrop.');
}

main();
