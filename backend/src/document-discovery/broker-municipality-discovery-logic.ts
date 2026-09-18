/**
 * BRF-099B: REN, testbar logik för KOMMUNBASERAD mäklardiscovery.
 *
 * FÖRHÅLLANDE TILL TIDIGARE SPRINTAR (ingen duplicering):
 *   - `broker-source-audit-logic.ts` (BRF-098) äger identitetsNIVÅER, teknik,
 *     kollektivstatus och BRF-097:s sexårspolicy.
 *   - `broker-telecom-audit-logic.ts` (BRF-099A) äger leverantörsseparation/-roll,
 *     hastighetsnormalisering, avgiftsstatus, aktualitet, copy-forward,
 *     listing-konsistens, cross-source, fält-nivå-provenance och precision.
 * Denna fil ÅTERANVÄNDER båda via import och lägger ENDAST till det som är nytt
 * för den kommunbaserade modellen:
 *   - listing-dedup över flera discovery-frågor (DEL 5)
 *   - kommuntillhörighet för en hittad annons (DEL 8)
 *   - matchning annons -> befintlig Brf-rad, med adresskorroboration (DEL 7)
 *   - SOURCE_CONSISTENCY som ett begrepp SKILT från extraktionskorrekthet (DEL 10)
 *   - SAFE_TELECOM-grinden (DEL 18)
 *   - fullständig partitionering av kommunens BRF-register (DEL 14)
 *   - discovery-effektivitetsmått (DEL 16/17)
 *
 * INGEN databas- eller nätverksåtkomst, inget körbart toppnivå-anrop (BRF-084A).
 */

import { IdentityConfidenceAudit } from './broker-source-audit-logic';

// ---------------------------------------------------------------------------
// DEL 5 — listing-dedup över flera discovery-frågor.
// ---------------------------------------------------------------------------

export type ListingStatus =
  'ACTIVE' | 'PA_FORHAND' | 'SOLD_HISTORICAL' | 'UNKNOWN';

export interface DiscoveredListing {
  /** Kanonisk nyckel. Listing-URL är den enda stabila identiteten - adress räcker inte. */
  url: string;
  address: string;
  locality: string | null;
  status: ListingStatus;
  /** Föreningsnamn som mäklarsidan SJÄLV anger, eller null. */
  statedBrfName: string | null;
  retrievedAt: Date;
}

export interface DedupeResult<T> {
  unique: T[];
  duplicates: number;
}

/**
 * DEL 5. Kommun-discovery ställer flera frågor som medvetet överlappar (kommunindex,
 * bostadsrättsindex, underområdesindex). Samma annons dyker därför upp flera gånger
 * och FÅR INTE räknas flera gånger.
 *
 * Dedup sker på normaliserad URL, aldrig på adress: en och samma adress kan ha flera
 * separata annonser (olika lägenheter i samma hus), och de är genuint olika annonser.
 * Omvänt kan samma annons nås via olika områdesvägar med identisk slutlig URL.
 */
export function deduplicateListings(
  listings: readonly DiscoveredListing[],
): DedupeResult<DiscoveredListing> {
  const seen = new Set<string>();
  const unique: DiscoveredListing[] = [];
  let duplicates = 0;
  for (const listing of listings) {
    const key = normalizeListingUrl(listing.url);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    unique.push(listing);
  }
  return { unique, duplicates };
}

/** Normaliserar bort protokoll-, www-, trailing-slash- och skiftlägesskillnader. */
export function normalizeListingUrl(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// DEL 8 — kommuntillhörighet. En annons som discovery hittar ligger inte
// nödvändigtvis i målkommunen.
// ---------------------------------------------------------------------------

export type MunicipalityScope =
  'IN_MUNICIPALITY' | 'OUTSIDE_MUNICIPALITY' | 'UNKNOWN_MUNICIPALITY';

export interface MunicipalityClassificationInput {
  /** Kommun som mäklarsidan/indexet uttryckligen anger för annonsen. */
  statedMunicipality: string | null;
  targetMunicipality: string;
  /** Orter/områden som bevisligen ligger i målkommunen (härledda, aldrig gissade). */
  knownLocalitiesInMunicipality: readonly string[];
  locality: string | null;
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * DEL 8. Uttrycklig kommunangivelse vinner ALLTID över ortnamn - ett ortnamn kan
 * förekomma i flera kommuner. Saknas kommunangivelse används endast en ort som
 * bevisligen tillhör målkommunen; en okänd ort ger UNKNOWN, aldrig IN.
 *
 * Konkret pilotbakgrund: Bjurfors KONTORSSIDA för Partille listar även objekt i
 * Göteborg (Olofstorp-Knipared, Kortedala) och Lerum. Att en annons dyker upp i ett
 * "Partille"-sammanhang är alltså inget bevis för att den ligger i Partille.
 */
export function classifyListingMunicipality(
  input: MunicipalityClassificationInput,
): MunicipalityScope {
  if (input.statedMunicipality) {
    return norm(input.statedMunicipality) === norm(input.targetMunicipality)
      ? 'IN_MUNICIPALITY'
      : 'OUTSIDE_MUNICIPALITY';
  }
  if (!input.locality) return 'UNKNOWN_MUNICIPALITY';
  const known = input.knownLocalitiesInMunicipality.map(norm);
  return known.includes(norm(input.locality))
    ? 'IN_MUNICIPALITY'
    : 'UNKNOWN_MUNICIPALITY';
}

// ---------------------------------------------------------------------------
// DEL 7 — matchning annons -> befintlig Brf-rad.
// ---------------------------------------------------------------------------

export type BrfMatchLevel = 'HIGH' | 'MEDIUM' | 'LOW' | 'CONFLICT' | 'NO_MATCH';

export type BrfMatchMethod =
  | 'ORGANISATION_NUMBER'
  | 'STATED_NAME_WITH_ADDRESS_SUPPORT'
  | 'STATED_NAME_ONLY'
  | 'ADDRESS_VIA_EXTERNAL_INDEX'
  | 'NONE';

export interface BrfMatchInput {
  /** Organisationsnummer angivet på mäklarsidan (normaliserat, siffror). */
  statedOrganisationNumber: string | null;
  registerOrganisationNumber: string | null;
  /** Föreningsnamnet mäklarsidan anger matchar registerraden efter normalisering. */
  statedNameMatchesRegister: boolean;
  /** Annonsens adress är bekräftad tillhöra registerraden (portaladress eller externt index). */
  addressSupportsRegisterBrf: boolean;
  /**
   * Adressen är bevisligen INTE en av föreningens adresser, enligt en oberoende
   * källa. Detta är starkare än en namnmatchning och slår ut den.
   */
  addressContradictsRegisterBrf: boolean;
  municipalityScope: MunicipalityScope;
}

export interface BrfMatchResult {
  level: BrfMatchLevel;
  method: BrfMatchMethod;
}

/**
 * DEL 7/8. Ordningen är avgörande och härledd direkt ur ett verkligt pilotfall.
 *
 * En annons utanför målkommunen matchas ALDRIG, hur väl namnet än stämmer - det är
 * hela poängen med DEL 8.
 *
 * Viktigast: `addressContradictsRegisterBrf` slår ut även en perfekt namnmatchning
 * och ger CONFLICT. Piloten hittade ett Bjurfors-objekt på Parkvägen 6 vars eget
 * Förening-block angav "Namn: Göteborgsvägen 43" - ett namn som matchar en verklig
 * registerförening exakt. Två oberoende källor visade att den föreningen har EN enda
 * adress (Göteborgsvägen 43) och sex lägenheter, och att Parkvägen 6 inte är en av
 * dem. Ett namnfält på en mäklarsida är alltså INTE i sig ett identitetsbevis.
 *
 * Därför räcker ett namn utan adresstöd bara till MEDIUM, aldrig HIGH.
 */
export function matchListingToBrf(input: BrfMatchInput): BrfMatchResult {
  if (input.municipalityScope === 'OUTSIDE_MUNICIPALITY') {
    return { level: 'NO_MATCH', method: 'NONE' };
  }
  if (input.addressContradictsRegisterBrf) {
    return { level: 'CONFLICT', method: 'NONE' };
  }
  if (
    input.statedOrganisationNumber &&
    input.registerOrganisationNumber &&
    normalizeOrganisationNumber(input.statedOrganisationNumber) ===
      normalizeOrganisationNumber(input.registerOrganisationNumber)
  ) {
    return { level: 'HIGH', method: 'ORGANISATION_NUMBER' };
  }
  if (input.statedNameMatchesRegister && input.addressSupportsRegisterBrf) {
    return { level: 'HIGH', method: 'STATED_NAME_WITH_ADDRESS_SUPPORT' };
  }
  if (input.statedNameMatchesRegister) {
    return { level: 'MEDIUM', method: 'STATED_NAME_ONLY' };
  }
  if (input.addressSupportsRegisterBrf) {
    return { level: 'MEDIUM', method: 'ADDRESS_VIA_EXTERNAL_INDEX' };
  }
  return { level: 'NO_MATCH', method: 'NONE' };
}

/** Tar bort bindestreck/mellanslag så 769623-3084 och 7696233084 jämförs lika. */
export function normalizeOrganisationNumber(value: string): string {
  return value.replace(/[^0-9]/g, '');
}

/**
 * Normaliserar ett föreningsnamn för jämförelse: gemener, bort med juridiska
 * prefix/varianter och interpunktion. Normaliserar ALDRIG bort ett ordningstal
 * eller ett gatunummer - "Göteborgsvägen 43" och "Göteborgsvägen 45" är två
 * skilda föreningar, båda i Partilleregistret.
 */
export function normalizeBrfName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/\b(bostadsrättsföreningen|bostadsrättsförening|brf)\b/g, ' ')
      .replace(/\bhsb\b/g, ' ')
      .replace(/\briksbyggen\b/g, ' ')
      // BRF-115: "nr"/"nr." är ett rent skrivsätt ("Dalen nr 26" == "Dalen 26"),
      // aldrig särskiljande - ordningstalet självt behålls alltid.
      .replace(/\bnr\.?(?=\s|$)/g, ' ')
      .replace(/[.,]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

export function statedNameMatchesRegisterName(
  statedName: string | null,
  registerName: string,
): boolean {
  if (!statedName) return false;
  return normalizeBrfName(statedName) === normalizeBrfName(registerName);
}

// ---------------------------------------------------------------------------
// DEL 10 — källkonsistens, SKILT från extraktionskorrekthet.
// ---------------------------------------------------------------------------

export type SourceConsistency =
  | 'SOURCE_CONSISTENT'
  | 'SOURCE_PARTIAL'
  | 'SOURCE_CONTRADICTORY'
  | 'SOURCE_AMBIGUOUS';

export interface SourceConsistencyInput {
  /** Två meningar i underlaget anger OLIKA värden för samma fält. */
  conflictingValuesForSameField: boolean;
  /**
   * Underlaget öppnar för mer än en tolkning utan att motsäga sig direkt
   * (t.ex. "leverantören är X" följt av "efter uppgraderingen kan man även få Y").
   */
  multipleInterpretationsPossible: boolean;
  /** Vissa fält saknas helt, men det som finns är inbördes förenligt. */
  someFieldsMissing: boolean;
}

/**
 * DEL 10. Detta mäter KÄLLANS tillförlitlighet, aldrig parserns träffsäkerhet. En
 * felfri parser får inte göra en motsägelsefull annons till säker evidens - de två
 * bedömningarna måste kunna peka åt olika håll och rapporteras var för sig.
 *
 * CONTRADICTORY är strängast: två oförenliga värden för samma fält. AMBIGUOUS är
 * svagare men diskvalificerar ändå från SAFE_TELECOM: texten kan läsas på flera
 * sätt och vi vet inte vilket som gäller nu.
 */
export function classifySourceConsistency(
  input: SourceConsistencyInput,
): SourceConsistency {
  if (input.conflictingValuesForSameField) return 'SOURCE_CONTRADICTORY';
  if (input.multipleInterpretationsPossible) return 'SOURCE_AMBIGUOUS';
  if (input.someFieldsMissing) return 'SOURCE_PARTIAL';
  return 'SOURCE_CONSISTENT';
}

// ---------------------------------------------------------------------------
// DEL 11 — fält-nivå-evidens.
// ---------------------------------------------------------------------------

export type FieldConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface TelecomFieldEvidence<T> {
  value: T;
  evidence: string;
  confidence: FieldConfidence;
  sourceUrl: string;
  retrievedAt: Date;
}

/**
 * DEL 11/BRF-099A. Ett fält räknas som användbart först när det har ett värde OCH
 * en ordagrann evidenssträng OCH en källa. Ett fält utan evidens är en gissning,
 * oavsett hur rimligt värdet ser ut.
 */
export function isUsableFieldEvidence<T>(
  field: TelecomFieldEvidence<T> | null | undefined,
): boolean {
  if (!field) return false;
  if (field.value === null || field.value === undefined) return false;
  return field.evidence.trim().length > 0 && field.sourceUrl.trim().length > 0;
}

export function countUsableFields(
  fields: readonly (TelecomFieldEvidence<unknown> | null | undefined)[],
): number {
  return fields.filter(isUsableFieldEvidence).length;
}

// ---------------------------------------------------------------------------
// DEL 18 — SAFE_TELECOM-grinden.
// ---------------------------------------------------------------------------

export interface SafeTelecomInput {
  matchLevel: BrfMatchLevel;
  sourceConsistency: SourceConsistency;
  usableFieldCount: number;
  municipalityScope: MunicipalityScope;
}

/**
 * DEL 18. Frågan sprintuppdraget ställer är om HIGH identitet + SOURCE_CONSISTENT +
 * fält-nivå-evidens tillsammans kan utgöra en automatisk SAFE_TELECOM-delmängd.
 *
 * Samtliga fyra villkor krävs, och alla är nödvändiga av ett eget skäl:
 * kommunkontrollen hindrar en granne-kommuns annons från att smyga in;
 * matchningsnivån hindrar ett namn utan adresstöd; källkonsistensen hindrar att en
 * motsägelsefull annons blir "säker" bara för att identiteten är perfekt; och
 * fältkravet hindrar att en BRF räknas som täckt utan ett enda verifierbart fält.
 *
 * VIKTIG AVGRÄNSNING av källkonsistenskravet: grinden blockerar CONTRADICTORY och
 * AMBIGUOUS, men INTE PARTIAL. Skälet är att de tre betyder olika saker.
 * CONTRADICTORY och AMBIGUOUS säger att källan är opålitlig - det som står kan vara
 * fel eller kan inte tolkas entydigt. PARTIAL säger bara att källan är OFULLSTÄNDIG:
 * vissa fält saknas, men allt som faktiskt står är inbördes förenligt. Ofullständighet
 * hanteras redan av `usableFieldCount` och av att varje fält bär sin egen evidens -
 * ett fält som saknas blir helt enkelt inte en del av den säkra delmängden.
 *
 * Att även blockera PARTIAL vore fel: nästan ingen mäklarannons anger samtliga fält
 * (hastighet saknas ofta, teknik ännu oftare), så grinden hade i praktiken blivit
 * omöjlig att passera och därmed meningslös som produktionskriterium. Det upptäcktes
 * konkret i Partille-piloten, där den strängare varianten gav noll säkra fynd trots
 * fem otvetydigt identifierade föreningar med motsägelsefri telekomtext.
 */
export function isSafeTelecom(input: SafeTelecomInput): boolean {
  const sourceIsReliable =
    input.sourceConsistency === 'SOURCE_CONSISTENT' ||
    input.sourceConsistency === 'SOURCE_PARTIAL';
  return (
    input.municipalityScope === 'IN_MUNICIPALITY' &&
    input.matchLevel === 'HIGH' &&
    sourceIsReliable &&
    input.usableFieldCount > 0
  );
}

// ---------------------------------------------------------------------------
// DEL 14 — fullständig partitionering av kommunens BRF-register.
// ---------------------------------------------------------------------------

export type PopulationGroup =
  | 'MATCHED_HIGH'
  | 'MATCHED_MEDIUM'
  | 'MATCHED_LOW'
  | 'NO_BJURFORS_LISTING'
  | 'IDENTITY_CONFLICT';

export interface PopulationPartition {
  MATCHED_HIGH: string[];
  MATCHED_MEDIUM: string[];
  MATCHED_LOW: string[];
  NO_BJURFORS_LISTING: string[];
  IDENTITY_CONFLICT: string[];
  total: number;
}

/**
 * DEL 14. Varje BRF i kommunens register MÅSTE hamna i exakt en grupp, och summan
 * måste vara lika med registrets storlek. Poängen är att mäta KOMMUNTÄCKNING, inte
 * bara utbyte bland de annonser som råkade hittas - utan partitionen går det att
 * rapportera "6 föreningar med telekomdata" utan att någonsin visa att 50 saknar den.
 *
 * En BRF som förekommer i flera matchningar tilldelas sin STARKASTE nivå; en BRF med
 * en konflikt hamnar i IDENTITY_CONFLICT även om den också har en svagare match,
 * eftersom konflikten måste synas och utredas.
 */
export function partitionMunicipalityPopulation(
  registerBrfIds: readonly string[],
  matches: readonly { brfId: string; level: BrfMatchLevel }[],
): PopulationPartition {
  const byBrf = new Map<string, BrfMatchLevel[]>();
  for (const match of matches) {
    const existing = byBrf.get(match.brfId) ?? [];
    existing.push(match.level);
    byBrf.set(match.brfId, existing);
  }

  const partition: PopulationPartition = {
    MATCHED_HIGH: [],
    MATCHED_MEDIUM: [],
    MATCHED_LOW: [],
    NO_BJURFORS_LISTING: [],
    IDENTITY_CONFLICT: [],
    total: registerBrfIds.length,
  };

  for (const brfId of registerBrfIds) {
    const levels = byBrf.get(brfId);
    if (!levels || levels.length === 0) {
      partition.NO_BJURFORS_LISTING.push(brfId);
      continue;
    }
    if (levels.includes('CONFLICT')) {
      partition.IDENTITY_CONFLICT.push(brfId);
      continue;
    }
    if (levels.includes('HIGH')) partition.MATCHED_HIGH.push(brfId);
    else if (levels.includes('MEDIUM')) partition.MATCHED_MEDIUM.push(brfId);
    else if (levels.includes('LOW')) partition.MATCHED_LOW.push(brfId);
    else partition.NO_BJURFORS_LISTING.push(brfId);
  }
  return partition;
}

/** DEL 14: partitionen måste vara total och disjunkt. Används som en riktig invariant. */
export function isCompletePartition(partition: PopulationPartition): boolean {
  const sum =
    partition.MATCHED_HIGH.length +
    partition.MATCHED_MEDIUM.length +
    partition.MATCHED_LOW.length +
    partition.NO_BJURFORS_LISTING.length +
    partition.IDENTITY_CONFLICT.length;
  const all = [
    ...partition.MATCHED_HIGH,
    ...partition.MATCHED_MEDIUM,
    ...partition.MATCHED_LOW,
    ...partition.NO_BJURFORS_LISTING,
    ...partition.IDENTITY_CONFLICT,
  ];
  return sum === partition.total && new Set(all).size === partition.total;
}

// ---------------------------------------------------------------------------
// DEL 16/17 — discovery-effektivitet.
// ---------------------------------------------------------------------------

export interface DiscoveryMetricsInput {
  totalMunicipalityBrf: number;
  discoveryQueries: number;
  brokerPageFetches: number;
  identitySupportRequests: number;
  robotsFetches: number;
  uniqueListings: number;
  duplicateListings: number;
  uniqueBrfMatchedHigh: number;
  uniqueBrfMatchedMedium: number;
  uniqueBrfMatchedLow: number;
  brfWithAnyTelecom: number;
  brfWithSafeTelecom: number;
}

export interface DiscoveryMetrics {
  totalExternalRequests: number;
  listingsPerDiscoveryQuery: number | null;
  highMatchCoveragePercent: number;
  telecomCoveragePercent: number;
  safeTelecomCoveragePercent: number;
  requestsPerHighMatch: number | null;
  requestsPerSafeTelecomBrf: number | null;
  /** DEL 16:s viktigaste nya mått - skalbarheten hos kommunbaserad discovery. */
  highMatchesPerDiscoveryQuery: number | null;
}

export function computeDiscoveryMetrics(
  input: DiscoveryMetricsInput,
): DiscoveryMetrics {
  const totalExternalRequests =
    input.discoveryQueries +
    input.brokerPageFetches +
    input.identitySupportRequests +
    input.robotsFetches;
  const pct = (n: number): number =>
    input.totalMunicipalityBrf === 0
      ? 0
      : (n / input.totalMunicipalityBrf) * 100;
  return {
    totalExternalRequests,
    listingsPerDiscoveryQuery:
      input.discoveryQueries === 0
        ? null
        : input.uniqueListings / input.discoveryQueries,
    highMatchCoveragePercent: pct(input.uniqueBrfMatchedHigh),
    telecomCoveragePercent: pct(input.brfWithAnyTelecom),
    safeTelecomCoveragePercent: pct(input.brfWithSafeTelecom),
    requestsPerHighMatch:
      input.uniqueBrfMatchedHigh === 0
        ? null
        : totalExternalRequests / input.uniqueBrfMatchedHigh,
    requestsPerSafeTelecomBrf:
      input.brfWithSafeTelecom === 0
        ? null
        : totalExternalRequests / input.brfWithSafeTelecom,
    highMatchesPerDiscoveryQuery:
      input.discoveryQueries === 0
        ? null
        : input.uniqueBrfMatchedHigh / input.discoveryQueries,
  };
}

/**
 * DEL 17. Jämför kommunbaserad discovery med BRF-för-BRF-modellen. Faktorn beräknas
 * bara när båda nämnarna är meningsfulla - annars null i stället för ett vilseledande
 * tal (samma princip som `computeValuePerRequest()` i BRF-099A).
 */
export function computeImprovementFactor(
  municipalityModelValue: number | null,
  brfByBrfModelValue: number | null,
): number | null {
  if (
    municipalityModelValue === null ||
    brfByBrfModelValue === null ||
    brfByBrfModelValue === 0
  ) {
    return null;
  }
  return municipalityModelValue / brfByBrfModelValue;
}

// ---------------------------------------------------------------------------
// Återexport - konsumenten ska slippa importera identitetstypen från BRF-098
// separat. Ingen omimplementation.
// ---------------------------------------------------------------------------

export type { IdentityConfidenceAudit };
