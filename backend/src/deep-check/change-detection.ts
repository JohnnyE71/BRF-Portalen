/**
 * BRF-100 DEL 30/31/32: förändringsdetektering mot CURRENT_STATE.
 *
 * Deep Check är DISCOVER -> COMPARE -> PRESENT, aldrig AUTO APPLY (DEL 36).
 * Denna fil äger klassificeringen av vad en ny observation BETYDER i förhållande
 * till det portalen redan vet - den skriver aldrig något.
 *
 * Bärande princip (DEL 31): en skillnad över tid är INTE automatiskt en konflikt.
 * En årsredovisning från 2024 som säger Tele2 och en mäklarannons från 2026 som
 * säger Bahnhof beskriver troligen två olika tidpunkter, inte ett fel. Endast två
 * observationer som pekar på SAMMA tidpunkt med olika värde är en äkta konflikt.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

export type ChangeClassification =
  | 'UNCHANGED'
  | 'NEW_INFORMATION'
  | 'UPDATED_INFORMATION'
  | 'POSSIBLE_TEMPORAL_CHANGE'
  | 'CONFLICT'
  | 'NEW_SOURCE'
  | 'NEW_DOCUMENT'
  | 'NEW_BROKER_LISTING'
  | 'SOURCE_RECONFIRMED'
  | 'CONTENT_CHANGED'
  | 'SOURCE_NOT_REACHABLE'
  | 'ALREADY_KNOWN_DOCUMENT'
  | 'NO_LONGER_OBSERVED'
  | 'UNKNOWN';

/**
 * Tidpunkten en observation FAKTISKT beskriver - inte när vi råkade hämta den.
 * `retrievedAt` är medvetet INTE med här: DEL 31 slår uttryckligen fast att
 * hämtningstidpunkten aldrig får användas som ett validFrom.
 */
export interface ObservationTime {
  /** Uttryckligt ikraftträdande i källtexten ("gäller från 2026-04-01"). */
  explicitValidFrom: Date | null;
  /** Annonsdatum/publiceringsdatum. */
  listingDate: Date | null;
  /** Räkenskapsår för ett dokumentbaserat påstående. */
  fiscalYear: number | null;
}

export interface FieldObservation {
  value: string | null;
  time: ObservationTime;
}

/**
 * Härleder en jämförbar tidpunkt ur en observation, i fallande styrkeordning.
 * Returnerar null när källan inte tidsbestämmer sitt eget påstående - och då
 * får ingen temporal slutsats dras alls.
 */
export function effectiveObservationTime(time: ObservationTime): Date | null {
  if (time.explicitValidFrom) return time.explicitValidFrom;
  if (time.listingDate) return time.listingDate;
  if (time.fiscalYear !== null) {
    // Ett räkenskapsår jämförs som årets slut - en 2024-årsredovisning
    // beskriver läget under 2024, aldrig ett exakt datum.
    return new Date(Date.UTC(time.fiscalYear, 11, 31));
  }
  return null;
}

/**
 * DEL 30/31. Jämför EN ny observation mot portalens nuvarande värde.
 *
 * Ordningen är noga vald:
 *  - saknas nuvarande värde är allt nytt information, aldrig en konflikt
 *  - lika värden är UNCHANGED oavsett tidsstämplar
 *  - olika värden där BÅDA är tidsbestämda och tiderna SKILJER sig är en
 *    möjlig förändring över tid
 *  - olika värden vid samma tidpunkt är en äkta konflikt
 *  - olika värden där tid saknas kan inte avgöras - UPDATED_INFORMATION, som
 *    signalerar "något har ändrats, en människa måste titta" utan att påstå
 *    vare sig förändring eller fel
 */
export function classifyFieldChange(params: {
  current: FieldObservation | null;
  incoming: FieldObservation;
}): ChangeClassification {
  const { current, incoming } = params;
  if (incoming.value === null) return 'UNKNOWN';
  if (current === null || current.value === null) return 'NEW_INFORMATION';
  if (current.value === incoming.value) return 'UNCHANGED';

  const currentTime = effectiveObservationTime(current.time);
  const incomingTime = effectiveObservationTime(incoming.time);
  if (currentTime === null || incomingTime === null) {
    return 'UPDATED_INFORMATION';
  }
  if (currentTime.getTime() === incomingTime.getTime()) return 'CONFLICT';
  return 'POSSIBLE_TEMPORAL_CHANGE';
}

// ---------------------------------------------------------------------------
// DEL 32 — källor som hittas igen.
// ---------------------------------------------------------------------------

export interface SourceObservation {
  url: string;
  previousRetrievedAt: Date | null;
  newRetrievedAt: Date | null;
  reachable: boolean;
  /** Verifierbart innehåll (t.ex. hash eller normaliserat utdrag) har ändrats. */
  contentChanged: boolean;
}

/**
 * DEL 32. Att en känd källa hittas igen är ett eget, positivt resultat -
 * SOURCE_RECONFIRMED - och inte "ingenting hände". Att en källa inte längre går
 * att nå betyder INTE att den gamla informationen är fel; den blir bara
 * obekräftad, vilket är precis vad SOURCE_NOT_REACHABLE uttrycker.
 */
export function classifySourceObservation(
  obs: SourceObservation,
): ChangeClassification {
  if (!obs.reachable) return 'SOURCE_NOT_REACHABLE';
  if (obs.previousRetrievedAt === null) return 'NEW_SOURCE';
  if (obs.contentChanged) return 'CONTENT_CHANGED';
  return 'SOURCE_RECONFIRMED';
}

// ---------------------------------------------------------------------------
// DEL 18/19 — dokument.
// ---------------------------------------------------------------------------

export interface DocumentObservation {
  url: string;
  fiscalYear: number | null;
  /** Filhashen finns redan som ett importerat Document för denna BRF. */
  knownFileHash: boolean;
  /** URL:en finns redan som en DocumentCandidate eller ett Document. */
  knownUrl: boolean;
}

/**
 * DEL 18/19. Ett redan känt dokument som hittas via en NY källa ska aldrig bli
 * ett andra Document - det ska bli en ny källhänvisning till det befintliga.
 * Hashen väger tyngre än URL:en: samma fil kan ligga på flera adresser.
 */
export function classifyDocumentObservation(
  obs: DocumentObservation,
): ChangeClassification {
  if (obs.knownFileHash) return 'ALREADY_KNOWN_DOCUMENT';
  if (obs.knownUrl) return 'ALREADY_KNOWN_DOCUMENT';
  return 'NEW_DOCUMENT';
}

/**
 * DEL 17. Vilka räkenskapsår är intressanta att leta efter för en BRF som redan
 * har dokument? Nyare år först, och aldrig år portalen redan har.
 *
 * `configuredPriorityYears` kommer från den levande konfigurationen - listan
 * hårdkodas aldrig här.
 */
export function prioritizeMissingFiscalYears(params: {
  knownFiscalYears: readonly number[];
  configuredPriorityYears: readonly number[];
}): number[] {
  const known = new Set(params.knownFiscalYears);
  return [...params.configuredPriorityYears]
    .filter((year) => !known.has(year))
    .sort((a, b) => b - a);
}

// ---------------------------------------------------------------------------
// DEL 33/34 — sammanställning "Vad är nytt?".
// ---------------------------------------------------------------------------

export interface ChangeSummary {
  newSources: number;
  reconfirmedSources: number;
  unreachableSources: number;
  newBrokerListings: number;
  newDocuments: number;
  alreadyKnownDocuments: number;
  newInformation: number;
  updatedInformation: number;
  possibleTemporalChanges: number;
  conflicts: number;
  unchanged: number;
  totalChanges: number;
}

const EMPTY_SUMMARY: ChangeSummary = {
  newSources: 0,
  reconfirmedSources: 0,
  unreachableSources: 0,
  newBrokerListings: 0,
  newDocuments: 0,
  alreadyKnownDocuments: 0,
  newInformation: 0,
  updatedInformation: 0,
  possibleTemporalChanges: 0,
  conflicts: 0,
  unchanged: 0,
  totalChanges: 0,
};

/**
 * DEL 34. `totalChanges` räknar ENDAST det som faktiskt är nytt eller ändrat.
 * UNCHANGED, SOURCE_RECONFIRMED och ALREADY_KNOWN_DOCUMENT är bekräftelser, inte
 * förändringar - att räkna in dem hade fått varje omkörning att se ut som om den
 * hittat något, vilket är precis vad DEL 34:s "Ingen ny verifierbar information
 * hittades" ska kunna säga sanningsenligt.
 */
export function summarizeChanges(
  classifications: readonly ChangeClassification[],
): ChangeSummary {
  const summary: ChangeSummary = { ...EMPTY_SUMMARY };
  for (const c of classifications) {
    switch (c) {
      case 'NEW_SOURCE':
        summary.newSources += 1;
        break;
      case 'SOURCE_RECONFIRMED':
        summary.reconfirmedSources += 1;
        break;
      case 'SOURCE_NOT_REACHABLE':
        summary.unreachableSources += 1;
        break;
      case 'NEW_BROKER_LISTING':
        summary.newBrokerListings += 1;
        break;
      case 'NEW_DOCUMENT':
        summary.newDocuments += 1;
        break;
      case 'ALREADY_KNOWN_DOCUMENT':
        summary.alreadyKnownDocuments += 1;
        break;
      case 'NEW_INFORMATION':
        summary.newInformation += 1;
        break;
      case 'UPDATED_INFORMATION':
      case 'CONTENT_CHANGED':
        summary.updatedInformation += 1;
        break;
      case 'POSSIBLE_TEMPORAL_CHANGE':
        summary.possibleTemporalChanges += 1;
        break;
      case 'CONFLICT':
        summary.conflicts += 1;
        break;
      case 'UNCHANGED':
        summary.unchanged += 1;
        break;
      default:
        break;
    }
  }
  summary.totalChanges =
    summary.newSources +
    summary.newBrokerListings +
    summary.newDocuments +
    summary.newInformation +
    summary.updatedInformation +
    summary.possibleTemporalChanges +
    summary.conflicts;
  return summary;
}

export function hasAnythingNew(summary: ChangeSummary): boolean {
  return summary.totalChanges > 0;
}

/**
 * DEL 41. Idempotens: en omkörning utan externa förändringar ska bestå av
 * bekräftelser, inte av nya fynd. Används som en riktig kontroll i testerna
 * i stället för att bara antas.
 */
export function isIdempotentRerun(summary: ChangeSummary): boolean {
  return summary.totalChanges === 0;
}
