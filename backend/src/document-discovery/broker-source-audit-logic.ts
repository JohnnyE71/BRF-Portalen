/**
 * BRF-098: REN, testbar klassificeringslogik för mäklar-/Booli-källaudit
 * (telecom-fynd, BRF-identitet, temporal semantik, dokument-ålder). INGEN
 * databas-/nätverksåtkomst i denna fil - samma separation BRF-084A kräver
 * för samtliga `.pilot.cli.ts`-relaterade moduler i denna kodbas.
 *
 * VIKTIGT (DEL 23/29/30): dessa funktioner GISSAR ALDRIG ett fält från ett
 * annat (leverantör från teknik, hastighet från leverantör, etc.) - de
 * klassificerar ENDAST utifrån redan explicit observerade signaler. Ingen
 * fritextparsning av rå HTML/mäklartext sker här (det hade varit en
 * produktionsconnector, se DEL 55 "No connector yet" - denna audit är
 * medvetet manuell/semi-automatisk, inte en NLP-pipeline).
 */

import { evaluateAnnualReportImportAge } from '../documents/annual-report-import-policy';

// ---------------------------------------------------------------------------
// DEL 14: BRF-identitet
// ---------------------------------------------------------------------------

export type IdentityConfidenceAudit =
  'IDENTITY_HIGH' | 'IDENTITY_MEDIUM' | 'IDENTITY_LOW' | 'IDENTITY_CONFLICT';

export interface IdentitySignals {
  organisationNumberMatch: boolean;
  exactBrfNameMatch: boolean;
  addressMatch: boolean;
  municipalityMatch: boolean;
  /** true om KÄLLAN uttryckligen anger ett ANNAT organisationsnummer än det kända för denna BRF. */
  organisationNumberConflict: boolean;
}

/**
 * DEL 14: endast organisationsnummer ELLER (exakt namn + adress) räknas som
 * HIGH. Ett enda svagt signal (bara kommun, eller bara ett ungefärligt
 * namn) räcker ALDRIG ensamt för HIGH - se sprintuppdragets "svag
 * namnlikhet"-varning, konkret bekräftad i BRF-098s egen live-granskning
 * (Västra Gunnesgärde 1-fyndet: adress+namn matchade, inget org.nr på
 * sidan -> nedgraderat till MEDIUM, inte HIGH).
 */
export function computeIdentityConfidence(
  signals: IdentitySignals,
): IdentityConfidenceAudit {
  if (signals.organisationNumberConflict) return 'IDENTITY_CONFLICT';
  if (signals.organisationNumberMatch) return 'IDENTITY_HIGH';
  if (signals.exactBrfNameMatch && signals.addressMatch) return 'IDENTITY_HIGH';
  if (signals.exactBrfNameMatch || signals.addressMatch)
    return 'IDENTITY_MEDIUM';
  if (signals.municipalityMatch) return 'IDENTITY_LOW';
  return 'IDENTITY_LOW';
}

// ---------------------------------------------------------------------------
// DEL 23/24: leverantör och teknik - ENDAST explicit angivna värden.
// ---------------------------------------------------------------------------

export const KNOWN_TELECOM_SUPPLIERS = [
  'Tele2',
  'Telia',
  'Bahnhof',
  'Bredband2',
  'Ownit',
  'Telenor',
  'Sappa',
  'GlobalConnect',
  'Zitius',
  'iTUX',
  'ComHem',
  'Bredbandsbolaget',
] as const;
export type KnownTelecomSupplier = (typeof KNOWN_TELECOM_SUPPLIERS)[number];

export interface SupplierClassificationResult {
  supplier: string;
  isKnownSupplier: boolean;
}

/** DEL 23: passthrough + kategorisering av ett REDAN explicit angivet namn - gissar ALDRIG ett nytt namn. */
export function classifySupplier(
  explicitSupplierName: string,
): SupplierClassificationResult {
  const trimmed = explicitSupplierName.trim();
  const known = KNOWN_TELECOM_SUPPLIERS.find(
    (s) => s.toLowerCase() === trimmed.toLowerCase(),
  );
  return {
    supplier: known ?? trimmed,
    isKnownSupplier: known !== undefined,
  };
}

export type TelecomTechnology =
  'FIBER' | 'COAX' | 'ETHERNET_LAN' | 'DSL' | 'WIRELESS' | 'OTHER' | 'UNKNOWN';

/** DEL 24: kräver en explicit, redan observerad teknikmarkör - annars UNKNOWN. Skiljer alltid access-teknik från leverantör (se classifySupplier). */
export function classifyTechnology(
  explicitTechnologyEvidence: string | null | undefined,
): TelecomTechnology {
  if (!explicitTechnologyEvidence) return 'UNKNOWN';
  const t = explicitTechnologyEvidence.toLowerCase();
  if (t.includes('fiber')) return 'FIBER';
  if (t.includes('kabel') || t.includes('coax')) return 'COAX';
  if (t.includes('lan') || t.includes('ethernet')) return 'ETHERNET_LAN';
  if (t.includes('dsl') || t.includes('adsl') || t.includes('vdsl'))
    return 'DSL';
  if (t.includes('radio') || t.includes('trådlös') || t.includes('wireless'))
    return 'WIRELESS';
  return 'OTHER';
}

// ---------------------------------------------------------------------------
// DEL 25: kollektiv vs individuell status.
// ---------------------------------------------------------------------------

export type CollectiveStatus =
  'COLLECTIVE' | 'INDIVIDUAL' | 'OPTIONAL' | 'UNKNOWN';

export interface CollectiveStatusSignals {
  /** T.ex. "ingår i avgiften", "gruppavtal ... ingår". */
  statedIncludedInFee: boolean;
  /** T.ex. "tecknar eget abonnemang", "boende ordnar själv". */
  statedIndividualContract: boolean;
  /** T.ex. "går att köpa för den som önskar" - tillval utöver en redan kollektiv bastjänst. */
  statedOptional: boolean;
}

export function classifyCollectiveStatus(
  signals: CollectiveStatusSignals,
): CollectiveStatus {
  if (signals.statedOptional) return 'OPTIONAL';
  if (signals.statedIncludedInFee && !signals.statedIndividualContract)
    return 'COLLECTIVE';
  if (signals.statedIndividualContract && !signals.statedIncludedInFee)
    return 'INDIVIDUAL';
  return 'UNKNOWN';
}

// ---------------------------------------------------------------------------
// DEL 26: avgift/tillägg.
// ---------------------------------------------------------------------------

export type FeeStatus =
  | 'INCLUDED_IN_MONTHLY_FEE'
  | 'MANDATORY_SURCHARGE'
  | 'OPTIONAL_COST'
  | 'UNKNOWN';

export interface FeeStatusSignals {
  includedInFee: boolean;
  mandatorySurchargeAmountSek: number | null;
  optionalCost: boolean;
}

export function classifyFeeStatus(signals: FeeStatusSignals): FeeStatus {
  if (signals.mandatorySurchargeAmountSek !== null)
    return 'MANDATORY_SURCHARGE';
  if (signals.includedInFee) return 'INCLUDED_IN_MONTHLY_FEE';
  if (signals.optionalCost) return 'OPTIONAL_COST';
  return 'UNKNOWN';
}

// ---------------------------------------------------------------------------
// DEL 27: hastighet - ENDAST explicit angivet mönster "X/Y" (Mbit/s).
// ---------------------------------------------------------------------------

export interface SpeedResult {
  down: number | null;
  up: number | null;
}

const SPEED_PATTERN = /(\d{1,5})\s*\/\s*(\d{1,5})/;

/** DEL 27: parsar ENDAST ett redan lokaliserat "X/Y"-hastighetsuttryck - gissar aldrig hastighet från leverantör/teknik. */
export function extractExplicitSpeed(
  explicitSpeedText: string | null | undefined,
): SpeedResult {
  if (!explicitSpeedText) return { down: null, up: null };
  const match = SPEED_PATTERN.exec(explicitSpeedText);
  if (!match) return { down: null, up: null };
  return { down: Number(match[1]), up: Number(match[2]) };
}

// ---------------------------------------------------------------------------
// DEL 12/37: aktiv vs historisk listing.
// ---------------------------------------------------------------------------

export type ListingState =
  'ACTIVE_LISTING' | 'HISTORICAL_LISTING' | 'UNKNOWN_LISTING_STATE';

export function classifyListingState(params: {
  statedActive: boolean;
  statedSoldOrHistorical: boolean;
}): ListingState {
  if (params.statedSoldOrHistorical) return 'HISTORICAL_LISTING';
  if (params.statedActive) return 'ACTIVE_LISTING';
  return 'UNKNOWN_LISTING_STATE';
}

// ---------------------------------------------------------------------------
// DEL 13/35: temporal semantik - två observationer av samma fält, olika tid.
// ---------------------------------------------------------------------------

export type TemporalComparisonResult =
  | 'NO_CONFLICT'
  | 'SAME_TIME_CONFLICT'
  | 'POSSIBLE_TEMPORAL_CHANGE'
  | 'SOURCE_AMBIGUITY'
  | 'IDENTITY_AMBIGUITY';

export interface TemporalObservation {
  value: string;
  observedAt: Date | null;
  identityConfidence: IdentityConfidenceAudit;
}

/**
 * DEL 13/35: två olika värden för SAMMA fält (t.ex. leverantör) är INTE
 * automatiskt en konflikt - se sprintuppdragets Tele2(2023)->Bahnhof(2026)-
 * exempel. Endast två observationer med KÄND tidpunkt som pekar på SAMMA
 * tidpunkt men olika värde är en riktig SAME_TIME_CONFLICT.
 */
export function classifyTemporalComparison(
  a: TemporalObservation,
  b: TemporalObservation,
): TemporalComparisonResult {
  if (a.value === b.value) return 'NO_CONFLICT';
  if (
    a.identityConfidence === 'IDENTITY_LOW' ||
    b.identityConfidence === 'IDENTITY_LOW' ||
    a.identityConfidence === 'IDENTITY_CONFLICT' ||
    b.identityConfidence === 'IDENTITY_CONFLICT'
  ) {
    return 'IDENTITY_AMBIGUITY';
  }
  if (a.observedAt === null || b.observedAt === null) return 'SOURCE_AMBIGUITY';
  const sameDay = a.observedAt.toDateString() === b.observedAt.toDateString();
  return sameDay ? 'SAME_TIME_CONFLICT' : 'POSSIBLE_TEMPORAL_CHANGE';
}

// ---------------------------------------------------------------------------
// DEL 18/20: sexårspolicyn (BRF-097) + duplicate-klassificering. Återanvänd,
// aldrig omimplementerad (sprintuppdragets uttryckliga DEL 18-krav).
// ---------------------------------------------------------------------------

export type DocumentOpportunityOutcome =
  | 'NEW_DOCUMENT_OPPORTUNITY'
  | 'ALREADY_IMPORTED'
  | 'EXISTING_CANDIDATE'
  | 'TOO_OLD'
  | 'UNKNOWN_YEAR'
  | 'IDENTITY_UNCERTAIN';

export function classifyDocumentOpportunity(params: {
  fiscalYear: number | null | undefined;
  currentYear: number;
  identityConfidence: IdentityConfidenceAudit;
  alreadyImportedFileHashMatch: boolean;
  existingCandidateUrlMatch: boolean;
}): DocumentOpportunityOutcome {
  if (params.alreadyImportedFileHashMatch) return 'ALREADY_IMPORTED';
  if (params.existingCandidateUrlMatch) return 'EXISTING_CANDIDATE';
  if (
    params.identityConfidence === 'IDENTITY_LOW' ||
    params.identityConfidence === 'IDENTITY_CONFLICT'
  ) {
    return 'IDENTITY_UNCERTAIN';
  }
  const ageOutcome = evaluateAnnualReportImportAge({
    fiscalYear: params.fiscalYear,
    currentYear: params.currentYear,
  });
  if (ageOutcome === 'TOO_OLD') return 'TOO_OLD';
  if (ageOutcome === 'UNKNOWN_YEAR') return 'UNKNOWN_YEAR';
  return 'NEW_DOCUMENT_OPPORTUNITY';
}

// ---------------------------------------------------------------------------
// DEL 36: flera listings som länkar SAMMA dokument ska inte räknas flera
// gånger - deduplicera på en redan känd, stabil nyckel (t.ex. dokument-URL
// eller filhash om känd), aldrig på listing-URL (som alltid är unik).
// ---------------------------------------------------------------------------

export function deduplicateDocumentFindings<T extends { documentKey: string }>(
  findings: readonly T[],
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const finding of findings) {
    if (seen.has(finding.documentKey)) continue;
    seen.add(finding.documentKey);
    result.push(finding);
  }
  return result;
}

// ---------------------------------------------------------------------------
// DEL 38: provenance - minimikrav för varje accepterat audit-fynd.
// ---------------------------------------------------------------------------

export interface AuditEvidenceProvenance {
  sourceName: string;
  sourceUrl: string;
  retrievedAt: Date;
  listingDate: Date | null;
  evidenceText: string;
}

/** DEL 38: minsta obligatoriska provenance - sourceName/sourceUrl/retrievedAt. Returnerar vilka fält som saknas, tomt = giltigt. */
export function validateEvidenceProvenance(
  provenance: Partial<AuditEvidenceProvenance>,
): string[] {
  const missing: string[] = [];
  if (!provenance.sourceName) missing.push('sourceName');
  if (!provenance.sourceUrl) missing.push('sourceUrl');
  if (!provenance.retrievedAt) missing.push('retrievedAt');
  return missing;
}
