/**
 * BRF-099A: REN, testbar klassificeringslogik för mäklarbaserad TELEKOM-audit.
 *
 * FÖRHÅLLANDE TILL BRF-098 (viktigt - ingen duplicering):
 * `broker-source-audit-logic.ts` (BRF-098) äger fortsatt identitet, teknik,
 * kollektivstatus, grundläggande avgiftsstatus, hastighetsparsning, temporal
 * jämförelse, dokumentmöjlighet (BRF-097-policyn) och provenance-minimikrav.
 * Denna fil ÅTERANVÄNDER dessa via import och lägger ENDAST till det BRF-099A
 * faktiskt behövde utöver dem:
 *   - TV- kontra bredbandsleverantör som SKILDA fält (DEL 17)
 *   - leverantörsROLL: tjänsteleverantör / nätägare / kommunikationsoperatör (DEL 18)
 *   - Gbit->Mbit-normalisering (DEL 23)
 *   - NOT_INCLUDED som eget avgiftsutfall + tilläggets TJÄNSTEOMFATTNING (DEL 21/22/68)
 *   - aktualitet (currentness) som egen, deterministisk klassificering (DEL 32/70)
 *   - copy-forward/mallresidual-detektering (DEL 29)
 *   - konsistens mellan flera listings för samma BRF (DEL 28)
 *   - cross-source-jämförelse och källberoende (DEL 30/31)
 *   - jämförelse mot befintlig portaldata (DEL 33/34)
 *   - fält-nivå-provenance (DEL 35/59)
 *   - precisionsberäkning från manuell granskning (DEL 42)
 *
 * INGEN databas- eller nätverksåtkomst i denna fil, och den innehåller inget
 * körbart toppnivå-anrop - BRF-084A-regeln. All faktisk datainsamling gjordes
 * med WebSearch/WebFetch under sprintens live-granskning.
 *
 * GENOMGÅENDE PRINCIP (DEL 16/19/23): ingenting härleds från något annat.
 * Leverantör gissas aldrig från teknik, nätägare, kommunikationsoperatör,
 * adress eller portalens egen historik. Hastighet gissas aldrig från
 * leverantör. Uppladdningshastighet gissas aldrig från nedladdning.
 */

import {
  IdentityConfidenceAudit,
  TelecomTechnology,
  CollectiveStatus,
} from './broker-source-audit-logic';

// ---------------------------------------------------------------------------
// DEL 12/13 — identitet: HUR identiteten fastställdes, inte bara hur säker den är.
// ---------------------------------------------------------------------------

/**
 * BRF-099A-tillägg till BRF-098:s `IdentityConfidenceAudit`. BRF-098 mätte bara
 * NIVÅN. Piloten visade att METODEN är minst lika viktig för ett connectorbeslut:
 * en mäklarsida som SJÄLV namnger föreningen (Bjurfors "Namn:"-fält) är en helt
 * annan implementationssituation än en sida där identiteten bara kan härledas
 * genom att slå upp adressen i en EXTERN källa (Booli).
 */
export type IdentityMethod =
  /** Föreningens namn står på den hämtade mäklarsidan (starkast, kräver ingen extern källa). */
  | 'NAME_ON_LISTING_PAGE'
  /** Namnet saknas; adressen matchar en adress vi oberoende vet tillhör BRF:en (t.ex. via Booli). */
  | 'ADDRESS_VIA_EXTERNAL_INDEX'
  /** Namnet saknas; endast adressens gata/område sammanfaller - INTE en bekräftelse. */
  | 'AREA_ONLY'
  /** Ingen användbar identitetssignal alls. */
  | 'NONE';

export interface TelecomIdentityInput {
  /** Föreningens namn står ordagrant på den hämtade sidan och matchar den kända BRF:en. */
  exactNameOnPage: boolean;
  /** Objektets adress är oberoende bekräftad att tillhöra BRF:en (extern adressindex, t.ex. Booli). */
  addressConfirmedByExternalIndex: boolean;
  /** Endast gatan/området sammanfaller - ingen adressbekräftelse. */
  areaOnlyMatch: boolean;
  municipalityMatch: boolean;
  /** Sidan anger uttryckligen en ANNAN förening/organisationsnummer än den kända. */
  conflictingAssociationOnPage: boolean;
}

export interface TelecomIdentityResult {
  confidence: IdentityConfidenceAudit;
  method: IdentityMethod;
}

/**
 * DEL 12/13. Nivåerna följer BRF-098:s semantik, men HIGH kan här nås på TVÅ
 * sätt - och vilket sätt det var registreras alltid separat, så att
 * "hur många HIGH klarade sig UTAN en extra extern uppslagning" kan mätas
 * (det är den siffra som avgör en connectors verkliga komplexitet).
 *
 * Enbart kommunmatchning är ALDRIG mer än LOW - en mäklarsida ligger per
 * definition i rätt kommun så fort sökningen var kommunavgränsad, så
 * signalen bär ingen egentlig information (konkret bekräftat i piloten:
 * namnbaserade sökningar returnerade genomgående objekt i rätt stadsdel
 * men fel förening).
 */
export function classifyTelecomIdentity(
  input: TelecomIdentityInput,
): TelecomIdentityResult {
  if (input.conflictingAssociationOnPage) {
    return { confidence: 'IDENTITY_CONFLICT', method: 'NONE' };
  }
  if (input.exactNameOnPage) {
    return { confidence: 'IDENTITY_HIGH', method: 'NAME_ON_LISTING_PAGE' };
  }
  if (input.addressConfirmedByExternalIndex) {
    return {
      confidence: 'IDENTITY_HIGH',
      method: 'ADDRESS_VIA_EXTERNAL_INDEX',
    };
  }
  if (input.areaOnlyMatch) {
    return { confidence: 'IDENTITY_MEDIUM', method: 'AREA_ONLY' };
  }
  if (input.municipalityMatch) {
    return { confidence: 'IDENTITY_LOW', method: 'NONE' };
  }
  return { confidence: 'IDENTITY_LOW', method: 'NONE' };
}

/**
 * DEL 13: mät nedgraderingar. En initial bedömning (t.ex. från en sökträffs
 * titel/snippet) jämförs med den slutliga bedömningen efter att originalsidan
 * faktiskt hämtats. Endast en rörelse NEDÅT räknas som nedgradering.
 */
const IDENTITY_RANK: Record<IdentityConfidenceAudit, number> = {
  IDENTITY_HIGH: 3,
  IDENTITY_MEDIUM: 2,
  IDENTITY_LOW: 1,
  IDENTITY_CONFLICT: 0,
};

export function isIdentityDowngrade(
  initial: IdentityConfidenceAudit,
  final: IdentityConfidenceAudit,
): boolean {
  return IDENTITY_RANK[final] < IDENTITY_RANK[initial];
}

// ---------------------------------------------------------------------------
// DEL 17/18 — leverantör: TV kontra bredband, och leverantörens ROLL.
// ---------------------------------------------------------------------------

export type SupplierRole =
  /** Levererar tjänsten till slutkunden - det enda som får kallas "leverantör". */
  | 'SERVICE_PROVIDER'
  /** Äger/driver det fysiska nätet. Säger INGENTING om vem som säljer tjänsten. */
  | 'NETWORK_OWNER'
  /** Kommunikationsoperatör som upplåter nätet åt flera tjänsteleverantörer. */
  | 'COMMUNICATION_OPERATOR'
  | 'UNKNOWN_ROLE';

export type TelecomServiceScope =
  'TV' | 'BROADBAND' | 'TV_AND_BROADBAND' | 'TELEPHONY' | 'UNKNOWN_SCOPE';

export interface SupplierObservation {
  /** Namnet EXAKT som det stod i källtexten - aldrig normaliserat bort. */
  name: string;
  role: SupplierRole;
  scope: TelecomServiceScope;
}

export interface SeparatedSuppliers {
  tvSupplier: string | null;
  broadbandSupplier: string | null;
  networkOwners: string[];
  communicationOperators: string[];
  /** true när TV och bredband bevisligen har OLIKA tjänsteleverantörer. */
  differentSuppliersPerService: boolean;
}

/**
 * DEL 17/18. Reducerar ALDRIG "TV via Tele2, bredband via Bahnhof" till en
 * enda generell leverantör, och låter ALDRIG en nätägare eller
 * kommunikationsoperatör hamna i ett tjänsteleverantörsfält.
 *
 * Konkret pilotexempel som motiverar detta: "Kabel-TV via Allente basic,
 * bredband via Bahnhof 1000/1000 Mbit" (två olika tjänsteleverantörer) och
 * "bredband via Bredband2 via IP-Only" (Bredband2 = tjänsteleverantör,
 * IP-Only = kommunikationsoperatör - att slå ihop dem hade gett fel svar på
 * frågan "vem är föreningens leverantör?").
 */
export function separateSuppliers(
  observations: readonly SupplierObservation[],
): SeparatedSuppliers {
  const serviceProviders = observations.filter(
    (o) => o.role === 'SERVICE_PROVIDER',
  );
  const pickScoped = (scope: 'TV' | 'BROADBAND'): string | null => {
    const exact = serviceProviders.find((o) => o.scope === scope);
    if (exact) return exact.name;
    const both = serviceProviders.find((o) => o.scope === 'TV_AND_BROADBAND');
    return both ? both.name : null;
  };
  const tvSupplier = pickScoped('TV');
  const broadbandSupplier = pickScoped('BROADBAND');
  return {
    tvSupplier,
    broadbandSupplier,
    networkOwners: observations
      .filter((o) => o.role === 'NETWORK_OWNER')
      .map((o) => o.name),
    communicationOperators: observations
      .filter((o) => o.role === 'COMMUNICATION_OPERATOR')
      .map((o) => o.name),
    differentSuppliersPerService:
      tvSupplier !== null &&
      broadbandSupplier !== null &&
      tvSupplier !== broadbandSupplier,
  };
}

// ---------------------------------------------------------------------------
// DEL 23 — hastighet: Gbit->Mbit endast när semantiken är entydig.
// ---------------------------------------------------------------------------

export interface NormalizedSpeed {
  downMbit: number | null;
  upMbit: number | null;
  /** true endast när BÅDA riktningarna faktiskt angavs i källtexten. */
  symmetricStated: boolean;
}

const SPEED_PAIR =
  /(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(gbit|gb|mbit|mb)?/i;
const SPEED_SINGLE = /(\d+(?:[.,]\d+)?)\s*(gbit|gb|mbit|mb)/i;

function toMbit(value: number, unit: string | undefined): number {
  if (!unit) return value;
  return /^g/i.test(unit) ? value * 1000 : value;
}

/**
 * DEL 23. Normaliserar "1 Gbit/s" till 1000 Mbit/s, men ENDAST när enheten
 * faktiskt står i texten. "250/250" utan enhet tolkas som Mbit/s (det är den
 * entydiga branschkonventionen för ett sådant par) medan ett ENSAMT tal utan
 * enhet ALDRIG tolkas som en hastighet alls - det kan lika gärna vara ett
 * belopp, ett lägenhetsnummer eller ett årtal.
 *
 * Uppladdning gissas ALDRIG från nedladdning: "bredband 1000 Mbit" ger
 * downMbit=1000, upMbit=null - inte 1000/1000.
 */
export function normalizeSpeed(
  explicitSpeedText: string | null | undefined,
): NormalizedSpeed {
  if (!explicitSpeedText) {
    return { downMbit: null, upMbit: null, symmetricStated: false };
  }
  const pair = SPEED_PAIR.exec(explicitSpeedText);
  if (pair) {
    const down = Number(pair[1].replace(',', '.'));
    const up = Number(pair[2].replace(',', '.'));
    const unit = pair[3];
    return {
      downMbit: toMbit(down, unit),
      upMbit: toMbit(up, unit),
      symmetricStated: true,
    };
  }
  const single = SPEED_SINGLE.exec(explicitSpeedText);
  if (single) {
    return {
      downMbit: toMbit(Number(single[1].replace(',', '.')), single[2]),
      upMbit: null,
      symmetricStated: false,
    };
  }
  return { downMbit: null, upMbit: null, symmetricStated: false };
}

// ---------------------------------------------------------------------------
// DEL 21/22/68 — avgiftsstatus och tilläggets TJÄNSTEOMFATTNING.
// ---------------------------------------------------------------------------

export type TelecomFeeStatus =
  | 'INCLUDED_IN_MONTHLY_FEE'
  | 'MANDATORY_SURCHARGE'
  | 'OPTIONAL_COST'
  | 'NOT_INCLUDED'
  | 'UNKNOWN';

export interface SurchargeObservation {
  amountSek: number;
  currency: 'SEK';
  period: 'MONTH' | 'QUARTER' | 'YEAR';
  /** VAD tillägget faktiskt avser enligt källtexten. */
  scope: TelecomServiceScope;
}

export interface TelecomFeeInput {
  statedIncludedInFee: boolean;
  statedExplicitlyNotIncluded: boolean;
  statedOptional: boolean;
  /**
   * Endast tillägg vars text UTTRYCKLIGEN avser telekom. Ett obligatoriskt
   * tillägg för städ, värme eller el får ALDRIG in här (DEL 68) - piloten
   * hittade tre konkreta sådana fall där ett icke-telekom-tillägg stod i
   * exakt samma stycke som en telekomformulering.
   */
  telecomSurcharge: SurchargeObservation | null;
}

export function classifyTelecomFeeStatus(
  input: TelecomFeeInput,
): TelecomFeeStatus {
  if (input.telecomSurcharge !== null) return 'MANDATORY_SURCHARGE';
  if (input.statedIncludedInFee) return 'INCLUDED_IN_MONTHLY_FEE';
  if (input.statedOptional) return 'OPTIONAL_COST';
  if (input.statedExplicitlyNotIncluded) return 'NOT_INCLUDED';
  return 'UNKNOWN';
}

/**
 * DEL 68. Ett obligatoriskt medlemstillägg är medlemmens kostnad - det får
 * ALDRIG räknas om till föreningens kostnad mot leverantören. Funktionen
 * finns för att göra den regeln explicit och testbar i stället för att bara
 * vara en kommentar: den svarar alltid nej.
 */
export function mayDeriveAssociationCostFromMemberSurcharge(): false {
  return false;
}

// ---------------------------------------------------------------------------
// DEL 32/70 — aktualitet. Deterministiska regler, ingen godtycklig månadsgräns.
// ---------------------------------------------------------------------------

export type Currentness =
  'CURRENT_CONFIRMED' | 'LIKELY_CURRENT' | 'HISTORICAL' | 'UNKNOWN_CURRENTNESS';

export interface CurrentnessInput {
  listingState:
    'ACTIVE_LISTING' | 'HISTORICAL_LISTING' | 'UNKNOWN_LISTING_STATE';
  /** Uttryckligt ikraftträdandedatum i källtexten (t.ex. "gäller från 2026-04-01"). */
  explicitEffectiveFrom: Date | null;
  /** Uttryckligt slutdatum i källtexten. */
  explicitValidTo: Date | null;
  observedAt: Date;
  /** Finns en SENARE observation som motsäger denna? */
  supersededByLaterEvidence: boolean;
}

/**
 * DEL 32/70. Definierar ALDRIG "yngre än X månader" som aktuellt. Aktualitet
 * kommer bara från listningsstatus, uttryckliga datum och senare evidens.
 *
 * CURRENT_CONFIRMED kräver ett UTTRYCKLIGT ikraftträdandedatum som redan
 * passerat och som inte motsägs - att en annons ligger uppe räcker bara till
 * LIKELY_CURRENT, eftersom annonstexten kan vara kopierad från ett äldre
 * underlag (se `detectCopyForwardRisk`).
 */
export function classifyCurrentness(input: CurrentnessInput): Currentness {
  if (input.supersededByLaterEvidence) return 'HISTORICAL';
  if (input.explicitValidTo && input.explicitValidTo < input.observedAt) {
    return 'HISTORICAL';
  }
  if (
    input.explicitEffectiveFrom &&
    input.explicitEffectiveFrom <= input.observedAt
  ) {
    return 'CURRENT_CONFIRMED';
  }
  if (input.listingState === 'ACTIVE_LISTING') return 'LIKELY_CURRENT';
  if (input.listingState === 'HISTORICAL_LISTING') return 'HISTORICAL';
  return 'UNKNOWN_CURRENTNESS';
}

// ---------------------------------------------------------------------------
// DEL 29 — copy-forward / mallresidual.
// ---------------------------------------------------------------------------

export type CopyForwardAssessment =
  'NO_SIGNAL' | 'POSSIBLE_COPY_FORWARD' | 'INTERNALLY_CONTRADICTORY';

export interface CopyForwardInput {
  /** Antal SKILDA bredbandsleverantörer som nämns i EN OCH SAMMA text. */
  distinctBroadbandSuppliersInSameText: number;
  /** Samma tjänstepaket anges med två olika belopp i samma text. */
  conflictingSurchargeAmountsInSameText: boolean;
  /** Texten säger både "ingår/obligatoriskt" och "tecknas separat" om samma tjänst. */
  contradictoryCollectiveStatementsInSameText: boolean;
  /** Identisk telekomformulering återfinns i listings från olika år. */
  identicalTextAcrossDifferentYears: boolean;
}

/**
 * DEL 29. Spekulerar inte - kräver en FAKTISK signal.
 *
 * INTERNALLY_CONTRADICTORY är strängare än POSSIBLE_COPY_FORWARD: texten
 * motsäger sig själv inom ett och samma dokument och kan därför inte vara
 * korrekt i sin helhet, oavsett förklaring. Piloten hittade två sådana fall
 * (tre olika bredbandsleverantörer på en sida; 140 kr och 240 kr för samma
 * paket på en sida) - båda hade annars sett ut som förstklassiga fynd.
 */
export function detectCopyForwardRisk(
  input: CopyForwardInput,
): CopyForwardAssessment {
  if (
    input.distinctBroadbandSuppliersInSameText > 1 ||
    input.conflictingSurchargeAmountsInSameText ||
    input.contradictoryCollectiveStatementsInSameText
  ) {
    return 'INTERNALLY_CONTRADICTORY';
  }
  if (input.identicalTextAcrossDifferentYears) return 'POSSIBLE_COPY_FORWARD';
  return 'NO_SIGNAL';
}

// ---------------------------------------------------------------------------
// DEL 27/28 — flera listings för SAMMA BRF.
// ---------------------------------------------------------------------------

export type ListingConsistency =
  | 'CONSISTENT'
  | 'COMPLEMENTARY'
  | 'POSSIBLE_TEMPORAL_CHANGE'
  | 'SAME_TIME_CONFLICT'
  | 'STALE_OR_AMBIGUOUS';

export interface ListingFieldObservation {
  value: string | null;
  /** Observationens tidpunkt. null = listningen saknar datum helt. */
  observedAt: Date | null;
}

/**
 * DEL 28. Två listings för samma BRF med olika värden är INTE automatiskt en
 * konflikt (BRF-098:s Tele2->Bahnhof-princip). Ordningen är avgörande:
 *
 *  - ett saknat värde är COMPLEMENTARY, aldrig en konflikt
 *  - lika värden är CONSISTENT
 *  - olika värden UTAN datum kan inte tidsordnas -> STALE_OR_AMBIGUOUS
 *  - olika värden med SAMMA datum -> SAME_TIME_CONFLICT
 *  - olika värden med olika datum -> POSSIBLE_TEMPORAL_CHANGE
 *
 * Piloten gav ett konkret STALE_OR_AMBIGUOUS-fall: två Bjurfors-listings för
 * HSB Brf Tolered angav basutbud via ComHem respektive via Tele2, båda utan
 * datum ("På förhand"). Utan datum går det inte att avgöra om föreningen bytt
 * leverantör eller om en av texterna är inaktuell - och då får ingen av dem
 * presenteras som den aktuella.
 */
export function classifyListingConsistency(
  a: ListingFieldObservation,
  b: ListingFieldObservation,
): ListingConsistency {
  if (a.value === null || b.value === null) return 'COMPLEMENTARY';
  if (a.value === b.value) return 'CONSISTENT';
  if (a.observedAt === null || b.observedAt === null) {
    return 'STALE_OR_AMBIGUOUS';
  }
  if (a.observedAt.getTime() === b.observedAt.getTime()) {
    return 'SAME_TIME_CONFLICT';
  }
  return 'POSSIBLE_TEMPORAL_CHANGE';
}

// ---------------------------------------------------------------------------
// DEL 30/31 — cross-source och källberoende.
// ---------------------------------------------------------------------------

export type SourceDependency =
  'INDEPENDENT_SOURCE' | 'DERIVED_SOURCE' | 'UNKNOWN_DEPENDENCY';

export type CrossSourceResult =
  | 'CROSS_SOURCE_MATCH'
  | 'CROSS_SOURCE_COMPLEMENTARY'
  | 'CROSS_SOURCE_TEMPORAL_CHANGE'
  | 'CROSS_SOURCE_CONFLICT'
  | 'INSUFFICIENT_COMPARISON';

export interface CrossSourceInput {
  a: ListingFieldObservation & { sourceName: string };
  b: ListingFieldObservation & { sourceName: string };
  dependency: SourceDependency;
}

/**
 * DEL 30/31. Två sidor är inte automatiskt två oberoende källor. En
 * DERIVED_SOURCE som återpublicerar originalmäklarens text får ALDRIG räknas
 * som en andra, oberoende bekräftelse - den kan bara ge INSUFFICIENT_COMPARISON
 * eller COMPLEMENTARY, aldrig MATCH.
 *
 * Om en av källorna helt saknar fältet är det INSUFFICIENT_COMPARISON, inte
 * en motsägelse: piloten visade att Svensk Fastighetsförmedlings SÅLDA
 * annonser saknar telekomtext helt, vilket inte säger något om sakförhållandet.
 */
export function compareAcrossSources(
  input: CrossSourceInput,
): CrossSourceResult {
  if (input.a.value === null || input.b.value === null) {
    return 'INSUFFICIENT_COMPARISON';
  }
  if (input.dependency === 'DERIVED_SOURCE') {
    return input.a.value === input.b.value
      ? 'INSUFFICIENT_COMPARISON'
      : 'CROSS_SOURCE_COMPLEMENTARY';
  }
  if (input.a.value === input.b.value) return 'CROSS_SOURCE_MATCH';
  if (
    input.a.observedAt !== null &&
    input.b.observedAt !== null &&
    input.a.observedAt.getTime() !== input.b.observedAt.getTime()
  ) {
    return 'CROSS_SOURCE_TEMPORAL_CHANGE';
  }
  return 'CROSS_SOURCE_CONFLICT';
}

// ---------------------------------------------------------------------------
// DEL 33/34 — jämförelse mot befintlig portaldata. READ-ONLY, ingen skrivning.
// ---------------------------------------------------------------------------

export type PortalComparison =
  | 'MATCHES_PORTAL'
  | 'COMPLEMENTS_PORTAL'
  | 'POSSIBLE_NEWER_THAN_PORTAL'
  | 'POSSIBLE_OLDER_THAN_PORTAL'
  | 'CONFLICTS_WITH_SAME_PERIOD'
  | 'NOT_COMPARABLE';

export interface PortalComparisonInput {
  portalValue: string | null;
  portalObservedAt: Date | null;
  brokerValue: string | null;
  brokerObservedAt: Date | null;
}

/**
 * DEL 33/34. Portaldata är jämförelseunderlag, inte automatiskt facit - därför
 * finns POSSIBLE_NEWER_THAN_PORTAL som ett fullvärdigt utfall och inte som ett
 * fel. Ingen skrivning sker någonstans i BRF-099A.
 */
export function compareWithPortal(
  input: PortalComparisonInput,
): PortalComparison {
  if (input.portalValue === null && input.brokerValue === null) {
    return 'NOT_COMPARABLE';
  }
  if (input.portalValue === null) return 'COMPLEMENTS_PORTAL';
  if (input.brokerValue === null) return 'NOT_COMPARABLE';
  if (input.portalValue === input.brokerValue) return 'MATCHES_PORTAL';
  if (input.portalObservedAt === null || input.brokerObservedAt === null) {
    return 'NOT_COMPARABLE';
  }
  if (input.brokerObservedAt > input.portalObservedAt) {
    return 'POSSIBLE_NEWER_THAN_PORTAL';
  }
  if (input.brokerObservedAt < input.portalObservedAt) {
    return 'POSSIBLE_OLDER_THAN_PORTAL';
  }
  return 'CONFLICTS_WITH_SAME_PERIOD';
}

// ---------------------------------------------------------------------------
// DEL 35/59 — fält-nivå-provenance.
// ---------------------------------------------------------------------------

export interface FieldEvidence<T> {
  value: T;
  sourceName: string;
  sourceUrl: string;
  retrievedAt: Date;
  listingDate: Date | null;
  /** Den KORTA text som krävs för att verifiera just detta fält (DEL 36). */
  evidenceText: string;
}

/**
 * DEL 35/59. Olika fält på samma fynd kan komma från olika meningar - och i
 * piloten kom de ibland från meningar som motsade varandra. Provenance måste
 * därför bäras per FÄLT, inte per fynd. Ett fält utan fullständig provenance
 * får aldrig räknas som accepterad evidens av produktionskvalitet.
 */
export function isAcceptedProductionQuality<T>(
  evidence: Partial<FieldEvidence<T>> | null | undefined,
): boolean {
  if (!evidence) return false;
  return (
    evidence.value !== undefined &&
    evidence.value !== null &&
    typeof evidence.sourceName === 'string' &&
    evidence.sourceName.length > 0 &&
    typeof evidence.sourceUrl === 'string' &&
    evidence.sourceUrl.length > 0 &&
    evidence.retrievedAt instanceof Date &&
    typeof evidence.evidenceText === 'string' &&
    evidence.evidenceText.length > 0
  );
}

// ---------------------------------------------------------------------------
// DEL 41/42 — manuell kvalitetsgranskning och precision.
// ---------------------------------------------------------------------------

export type ManualReviewOutcome =
  | 'CORRECT'
  | 'PARTIAL'
  | 'WRONG_BRF'
  | 'WRONG_SUPPLIER'
  | 'WRONG_TECHNOLOGY'
  | 'WRONG_CONTRACT_TYPE'
  | 'WRONG_FEE'
  | 'WRONG_SPEED'
  | 'STALE_OR_AMBIGUOUS'
  | 'UNVERIFIABLE';

export interface ReviewedFinding {
  outcome: ManualReviewOutcome;
  /** Vilka fält som faktiskt gick att granska - ogranskade fält räknas aldrig. */
  reviewedFields: {
    identity: boolean;
    supplier: boolean;
    technology: boolean;
    collectiveStatus: boolean;
    feeStatus: boolean;
    speed: boolean;
  };
  fieldOutcomes: {
    identity?: boolean;
    supplier?: boolean;
    technology?: boolean;
    collectiveStatus?: boolean;
    feeStatus?: boolean;
    speed?: boolean;
  };
}

export interface PrecisionResult {
  identityPrecision: number | null;
  supplierPrecision: number | null;
  technologyPrecision: number | null;
  collectiveStatusPrecision: number | null;
  feeStatusPrecision: number | null;
  speedPrecision: number | null;
  overallFindingPrecision: number | null;
  reviewedCount: number;
}

function ratio(correct: number, total: number): number | null {
  return total === 0 ? null : correct / total;
}

/**
 * DEL 42. Nämnaren innehåller ENDAST granskade fält. Ett fält som inte gick
 * att granska drar varken upp eller ned precisionen - det utesluts helt, i
 * stället för att tyst räknas som korrekt (vilket hade blåst upp siffran).
 *
 * `overallFindingPrecision` räknar endast CORRECT som korrekt: PARTIAL är
 * INTE ett godkänt fynd på fyndnivå, eftersom ett delvis korrekt fynd ändå
 * skulle ha behövt manuell rättning innan det fick bli evidens.
 * UNVERIFIABLE räknas bort ur nämnaren helt - det säger något om källan,
 * inte om extraktionens träffsäkerhet.
 */
export function computePrecision(
  findings: readonly ReviewedFinding[],
): PrecisionResult {
  const counters = {
    identity: { correct: 0, total: 0 },
    supplier: { correct: 0, total: 0 },
    technology: { correct: 0, total: 0 },
    collectiveStatus: { correct: 0, total: 0 },
    feeStatus: { correct: 0, total: 0 },
    speed: { correct: 0, total: 0 },
  };
  let overallCorrect = 0;
  let overallTotal = 0;

  for (const f of findings) {
    (Object.keys(counters) as (keyof typeof counters)[]).forEach((field) => {
      if (!f.reviewedFields[field]) return;
      counters[field].total += 1;
      if (f.fieldOutcomes[field] === true) counters[field].correct += 1;
    });
    if (f.outcome === 'UNVERIFIABLE') continue;
    overallTotal += 1;
    if (f.outcome === 'CORRECT') overallCorrect += 1;
  }

  return {
    identityPrecision: ratio(
      counters.identity.correct,
      counters.identity.total,
    ),
    supplierPrecision: ratio(
      counters.supplier.correct,
      counters.supplier.total,
    ),
    technologyPrecision: ratio(
      counters.technology.correct,
      counters.technology.total,
    ),
    collectiveStatusPrecision: ratio(
      counters.collectiveStatus.correct,
      counters.collectiveStatus.total,
    ),
    feeStatusPrecision: ratio(
      counters.feeStatus.correct,
      counters.feeStatus.total,
    ),
    speedPrecision: ratio(counters.speed.correct, counters.speed.total),
    overallFindingPrecision: ratio(overallCorrect, overallTotal),
    reviewedCount: findings.length,
  };
}

// ---------------------------------------------------------------------------
// DEL 45 — unik-BRF-yield.
// ---------------------------------------------------------------------------

export interface UniqueBrfYieldInput {
  brfId: string;
  identityConfidence: IdentityConfidenceAudit;
  hasSupplier: boolean;
  hasTechnology: boolean;
  hasCollectiveStatus: boolean;
  hasFeeStatus: boolean;
  hasSpeed: boolean;
  hasContractInfo: boolean;
}

export interface UniqueBrfYield {
  uniqueBrfWithAnyTelecom: number;
  uniqueBrfWithSupplier: number;
  uniqueBrfWithContractType: number;
  uniqueBrfWithFeeStatus: number;
  uniqueBrfWithSpeed: number;
  uniqueBrfWithTechnology: number;
  uniqueBrfWithContractInfo: number;
}

/**
 * DEL 45. Samma BRF får räknas EN gång oavsett hur många listings eller
 * källor den hittades via - annars blåser tre mäklarträffar för en enda
 * förening upp portalens täckningssiffra tredubbelt.
 *
 * `minimumIdentity` styr vilken identitetsnivå som får räknas. Huvudstatistiken
 * ska köras med IDENTITY_HIGH (DEL 12); MEDIUM rapporteras separat.
 */
export function computeUniqueBrfYield(
  rows: readonly UniqueBrfYieldInput[],
  minimumIdentity: IdentityConfidenceAudit = 'IDENTITY_HIGH',
): UniqueBrfYield {
  const threshold = IDENTITY_RANK[minimumIdentity];
  const eligible = rows.filter(
    (r) => IDENTITY_RANK[r.identityConfidence] >= threshold,
  );
  const uniq = (predicate: (r: UniqueBrfYieldInput) => boolean): number =>
    new Set(eligible.filter(predicate).map((r) => r.brfId)).size;

  return {
    uniqueBrfWithAnyTelecom: uniq(
      (r) =>
        r.hasSupplier ||
        r.hasTechnology ||
        r.hasCollectiveStatus ||
        r.hasFeeStatus ||
        r.hasSpeed ||
        r.hasContractInfo,
    ),
    uniqueBrfWithSupplier: uniq((r) => r.hasSupplier),
    uniqueBrfWithContractType: uniq((r) => r.hasCollectiveStatus),
    uniqueBrfWithFeeStatus: uniq((r) => r.hasFeeStatus),
    uniqueBrfWithSpeed: uniq((r) => r.hasSpeed),
    uniqueBrfWithTechnology: uniq((r) => r.hasTechnology),
    uniqueBrfWithContractInfo: uniq((r) => r.hasContractInfo),
  };
}

// ---------------------------------------------------------------------------
// DEL 46/47/71/72 — källbedömning.
// ---------------------------------------------------------------------------

export type StructuralStability =
  | 'STRUCTURED_STABLE'
  | 'SEMI_STRUCTURED_STABLE'
  | 'FREE_TEXT_STABLE_SECTION'
  | 'HIGHLY_VARIABLE'
  | 'UNSTABLE';

export type AccessStatus =
  | 'ACCESSIBLE'
  | 'ROBOTS_BLOCKED'
  | 'CAPTCHA_BLOCKED'
  | 'LOGIN_REQUIRED'
  | 'RATE_LIMITED'
  | 'TECHNICALLY_UNREADABLE'
  | 'NOT_FOUND';

export type ConnectorRecommendation =
  | 'BUILD_CONNECTOR'
  | 'DISCOVERY_ONLY'
  | 'RETEST'
  | 'NOT_WORTH_IMPLEMENTING'
  | 'NOT_SUITABLE_FOR_AUTOMATION';

export interface ValuePerRequestInput {
  usefulBrfCount: number;
  usefulFieldCount: number;
  searchCalls: number;
  pageFetches: number;
}

export interface ValuePerRequest {
  usefulBrfPerRequest: number | null;
  usefulFieldsPerRequest: number | null;
  searchCallsPerUsefulBrf: number | null;
}

export function computeValuePerRequest(
  input: ValuePerRequestInput,
): ValuePerRequest {
  const requests = input.searchCalls + input.pageFetches;
  return {
    usefulBrfPerRequest:
      requests === 0 ? null : input.usefulBrfCount / requests,
    usefulFieldsPerRequest:
      requests === 0 ? null : input.usefulFieldCount / requests,
    searchCallsPerUsefulBrf:
      input.usefulBrfCount === 0
        ? null
        : input.searchCalls / input.usefulBrfCount,
  };
}

export interface ProductionThresholdInput {
  access: AccessStatus;
  structuralStability: StructuralStability;
  /** Andel av granskade fynd som var CORRECT. null = inget granskat. */
  overallPrecision: number | null;
  /** Antal unika BRF med HIGH-identitet och minst ett telekomfält. */
  uniqueHighIdentityBrfWithTelecom: number;
  /** Alla accepterade fynd har fullständig fält-nivå-provenance. */
  fullProvenance: boolean;
  usefulBrfPerRequest: number | null;
}

/**
 * DEL 71/72. Ingen enskild procentsats avgör ensam. Ordningen är medvetet
 * hierarkisk: en källa som inte går att LÄSA kan aldrig bli en evidenskälla
 * oavsett hur bra dess robots.txt, precision eller yield ser ut - det var
 * exakt situationen för den tredje valda källan i denna pilot.
 */
export function recommendConnector(
  input: ProductionThresholdInput,
): ConnectorRecommendation {
  if (input.access === 'TECHNICALLY_UNREADABLE') {
    return 'NOT_SUITABLE_FOR_AUTOMATION';
  }
  if (
    input.access === 'ROBOTS_BLOCKED' ||
    input.access === 'CAPTCHA_BLOCKED' ||
    input.access === 'LOGIN_REQUIRED'
  ) {
    return 'NOT_WORTH_IMPLEMENTING';
  }
  if (!input.fullProvenance) return 'RETEST';
  if (input.overallPrecision === null) return 'RETEST';
  if (input.uniqueHighIdentityBrfWithTelecom === 0) return 'DISCOVERY_ONLY';
  if (
    input.structuralStability === 'UNSTABLE' ||
    input.structuralStability === 'HIGHLY_VARIABLE'
  ) {
    return 'RETEST';
  }
  if (input.overallPrecision < 0.8) return 'RETEST';
  return 'BUILD_CONNECTOR';
}

// ---------------------------------------------------------------------------
// Återexporter, så att en konsument slipper importera från två filer för
// samma begreppsfamilj. Ingen omimplementation - BRF-098 äger dessa typer.
// ---------------------------------------------------------------------------

export type { IdentityConfidenceAudit, TelecomTechnology, CollectiveStatus };
