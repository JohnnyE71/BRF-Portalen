/**
 * BRF-102 DEL 40/44/45/46/47 — översättning mellan mäklardiscoveryns
 * händelser/resultat och Deep Checks egen modell.
 *
 * Ligger i en egen, ren fil av två skäl: Deep Check-tjänsten ska inte växa med
 * ytterligare hundra rader mäklarspecifik logik, och reglerna nedan (särskilt
 * NO_LONGER_OBSERVED-spärren) behöver kunna testas utan nätverk eller databas.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

import { BrokerInventoryStatus } from '../../generated/prisma/client';
import {
  AnalyzedListing,
  BrokerDiscoveryEvent,
  BrokerDiscoveryEventType,
} from '../broker-discovery/bjurfors-municipality-discovery.service';
import { DeepCheckEventStatus, DeepCheckEventType } from './deep-check-events';

/**
 * DEL 40. Varje mäklarhändelse får en Deep Check-typ och en status.
 *
 * Mappningen är avsiktligt konservativ: bara det som verkligen ÄR ett externt
 * anrop blir SOURCE_REQUEST/SOURCE_RESULT, och bara det som verkligen ÄR ett
 * fynd blir FINDING. En återanvänd cache är INFO - inte ett anrop som aldrig
 * gjordes.
 */
export function mapBrokerEvent(event: BrokerDiscoveryEvent): {
  type: DeepCheckEventType;
  status: DeepCheckEventStatus;
} {
  const table: Record<
    BrokerDiscoveryEventType,
    { type: DeepCheckEventType; status: DeepCheckEventStatus }
  > = {
    DISCOVERY_STARTED: { type: 'SOURCE_REQUEST', status: 'RUNNING' },
    // Ett återanvänt index kostade inget anrop - därför aldrig SOURCE_RESULT.
    MUNICIPALITY_INVENTORY_REUSED: { type: 'SOURCE_RESULT', status: 'INFO' },
    MUNICIPALITY_INVENTORY_REFRESHED: {
      type: 'SOURCE_RESULT',
      status: 'SUCCESS',
    },
    LISTING_MATCH_CANDIDATE: { type: 'FINDING', status: 'INFO' },
    IDENTITY_VERIFIED: { type: 'FINDING', status: 'SUCCESS' },
    IDENTITY_CONFLICT: { type: 'COMPARISON', status: 'WARNING' },
    // BRF-115A: en analyserad annons är discovery-kontext, inte ett fynd -
    // fyndet är IDENTITY_VERIFIED/DOCUMENT_FOUND för en MATCHAD annons.
    LISTING_FOUND: { type: 'SOURCE_RESULT', status: 'INFO' },
    DOCUMENT_FOUND: { type: 'FINDING', status: 'SUCCESS' },
    FIELD_FOUND: { type: 'FINDING', status: 'SUCCESS' },
    SOURCE_UNAVAILABLE: { type: 'SOURCE_UNAVAILABLE', status: 'ERROR' },
    BUDGET_EXHAUSTED: { type: 'SOURCE_UNAVAILABLE', status: 'WARNING' },
  };
  return table[event.type];
}

export type BrokerListingComparison =
  /** Annonsen fanns inte bland föreningens kända mäklarkällor. */
  | 'NEW_BROKER_LISTING'
  /** Annonsen var redan känd - inget nytt fynd. */
  | 'SOURCE_RECONFIRMED';

/**
 * DEL 44/45. Jämför en analyserad annons mot vad portalen redan visste.
 *
 * Jämförelsen sker på URL, som är annonsens enda stabila identitet: samma
 * adress kan ha flera annonser (olika lägenheter i samma hus) och samma annons
 * kan nås via flera vägar med identisk slutlig URL.
 */
export function classifyListingAgainstKnown(
  listingUrl: string,
  knownBrokerUrls: readonly string[],
): BrokerListingComparison {
  const normalize = (url: string) =>
    url
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/+$/, '');
  const known = new Set(knownBrokerUrls.map(normalize));
  return known.has(normalize(listingUrl))
    ? 'SOURCE_RECONFIRMED'
    : 'NEW_BROKER_LISTING';
}

export interface NoLongerObservedInput {
  /** Kördes discoveryn mot SAMMA mäklare som den tidigare observationen? */
  sameSource: boolean;
  /** Samma kommun-scope? */
  sameMunicipalityScope: boolean;
  /** Utfallet av den kommunindexering som just gjordes. */
  discoveryStatus: BrokerInventoryStatus;
  /** Kunde hela den jämförbara annonspopulationen faktiskt observeras? */
  fullPopulationObserved: boolean;
}

/**
 * DEL 46. Får vi säga att en tidigare känd annons INTE LÄNGRE finns?
 *
 * Nästan aldrig. Frånvaro är bara ett bevis när observationen var fullständig
 * och jämförbar - annars säger den bara att vi inte tittade tillräckligt.
 * Samtliga fyra villkor krävs, och en PARTIAL eller FAILED discovery
 * diskvalificerar alltid: den kan per definition ha missat annonser.
 *
 * Att hellre säga "vet inte" än "borta" är det säkra felet här. En felaktig
 * NO_LONGER_OBSERVED ser ut som ett verkligt marknadsbesked och skulle kunna
 * få någon att tro att en förening avpublicerat en annons som i själva verket
 * ligger kvar.
 */
export function mayReportNoLongerObserved(
  input: NoLongerObservedInput,
): boolean {
  return (
    input.sameSource &&
    input.sameMunicipalityScope &&
    input.discoveryStatus === BrokerInventoryStatus.SUCCESS &&
    input.fullPopulationObserved
  );
}

export interface BrokerStepSummary {
  listingsAnalyzed: number;
  newListings: number;
  reconfirmedListings: number;
  identityHigh: number;
  identityConflicts: number;
  safeTelecomFields: number;
  documentsFound: number;
  documentsBlocked: number;
}

/** DEL 42/57: sammanfattningen som mäklararbetsytan visar. */
export function summarizeBrokerStep(
  analyzed: readonly AnalyzedListing[],
  knownBrokerUrls: readonly string[],
): BrokerStepSummary {
  let newListings = 0;
  let reconfirmedListings = 0;
  let identityHigh = 0;
  let identityConflicts = 0;
  let safeTelecomFields = 0;
  let documentsFound = 0;
  let documentsBlocked = 0;

  for (const listing of analyzed) {
    if (
      classifyListingAgainstKnown(listing.url, knownBrokerUrls) ===
      'NEW_BROKER_LISTING'
    ) {
      newListings += 1;
    } else {
      reconfirmedListings += 1;
    }
    if (listing.primaryMatch?.level === 'HIGH') identityHigh += 1;
    if (listing.primaryMatch?.level === 'CONFLICT') identityConflicts += 1;
    // Endast fält från en annons som klarat SAFE_TELECOM-grinden räknas -
    // ett fält från en konfliktannons är aldrig ett användbart fynd.
    if (listing.safeTelecom) safeTelecomFields += listing.telecomFields.length;
    documentsFound += listing.documents.length;
    documentsBlocked += listing.documents.filter(
      (doc) => doc.access === 'DOCUMENT_FOUND_BUT_BLOCKED',
    ).length;
  }

  return {
    listingsAnalyzed: analyzed.length,
    newListings,
    reconfirmedListings,
    identityHigh,
    identityConflicts,
    safeTelecomFields,
    documentsFound,
    documentsBlocked,
  };
}

// ---------------------------------------------------------------------------
// BRF-115A — target-scoping: inventering ≠ fynd för mål-BRF
// ---------------------------------------------------------------------------

export interface TargetBrokerDocument {
  url: string;
  label: string;
  documentType: string;
  fiscalYear: number | null;
  access: string;
  blocked: boolean;
  sourcePageUrl: string;
  brfId: string;
}

export interface TargetScopedBrokerResult {
  /** Annonser vars identitetsbedömning gäller EXAKT targetBrfId (aldrig CONFLICT). */
  targetMatches: AnalyzedListing[];
  /** Dokumentreferenser från de matchade annonserna, dedup per URL. */
  documents: TargetBrokerDocument[];
  targetSummary: {
    matchedListings: number;
    documents: number;
    blockedDocuments: number;
    newListings: number;
    reconfirmedListings: number;
    safeTelecomFields: number;
  };
  inventorySummary: {
    analyzed: number;
    unmatchedListings: number;
    unmatchedDocuments: number;
  };
}

/**
 * Kommuninventariet är discovery-kontext, inte BRF-evidens. Endast annonser
 * som uttryckligen matchats mot mål-BRF:en får bli fynd, påverka target-
 * scopade räknare eller (via persistensen) skapa DocumentCandidate. Allt
 * annat är diagnostik som får finnas kvar som statistik.
 */
export function scopeBrokerResultToTarget(
  analyzed: readonly AnalyzedListing[],
  targetBrfId: string | null | undefined,
  knownBrokerUrls: readonly string[] = [],
): TargetScopedBrokerResult {
  const targetMatches = analyzed.filter(
    (l) =>
      !!targetBrfId &&
      !!l.primaryMatch &&
      l.primaryMatch.level !== 'CONFLICT' &&
      l.primaryMatch.brf.id === targetBrfId,
  );
  const seen = new Set<string>();
  const documents: TargetBrokerDocument[] = [];
  for (const listing of targetMatches) {
    for (const doc of listing.documents) {
      if (seen.has(doc.url)) continue;
      seen.add(doc.url);
      documents.push({
        url: doc.url,
        label: doc.label,
        documentType: doc.documentType,
        fiscalYear: doc.fiscalYear,
        access: doc.access,
        blocked: doc.access === 'DOCUMENT_FOUND_BUT_BLOCKED',
        sourcePageUrl: listing.url,
        brfId: targetBrfId!,
      });
    }
  }
  let newListings = 0;
  let reconfirmedListings = 0;
  let safeTelecomFields = 0;
  for (const l of targetMatches) {
    if (
      classifyListingAgainstKnown(l.url, knownBrokerUrls) ===
      'NEW_BROKER_LISTING'
    )
      newListings += 1;
    else reconfirmedListings += 1;
    if (l.safeTelecom) safeTelecomFields += l.telecomFields.length;
  }
  const unmatched = analyzed.filter((l) => !targetMatches.includes(l));
  return {
    targetMatches,
    documents,
    targetSummary: {
      matchedListings: targetMatches.length,
      documents: documents.length,
      blockedDocuments: documents.filter((d) => d.blocked).length,
      newListings,
      reconfirmedListings,
      safeTelecomFields,
    },
    inventorySummary: {
      analyzed: analyzed.length,
      unmatchedListings: unmatched.length,
      unmatchedDocuments: unmatched.reduce((n, l) => n + l.documents.length, 0),
    },
  };
}
