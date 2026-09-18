import { SEARCH_BUDGET } from './search-budget';

/**
 * BRF-026A DEL 5: server-sidig validering av dokumentdiscovery-
 * konfigurationen - ren funktion, ingen databasåtkomst. Ogiltig
 * konfiguration ska ALDRIG kunna skapa okontrollerad SearchProvider-
 * kostnad (sprintkrav) - `queriesPerBrf` klampas därför alltid till
 * samma redan befintliga hårda tak (`SEARCH_BUDGET.MAX_QUERIES_PER_BRF`)
 * query-buildern ändå respekterar, oavsett vad en administratör anger.
 */

const MIN_PLAUSIBLE_YEAR = 2000;
const MAX_PLAUSIBLE_YEAR = 2100;
const MIN_QUERIES_PER_BRF = 1;

export interface DocumentDiscoverySettingsInput {
  annualReportEnabled: boolean;
  managementReportEnabled: boolean;
  priorityYears: number[];
  primaryYear: number;
  localCrawlEnabled: boolean;
  externalSearchEnabled: boolean;
  queriesPerBrf: number;
  earlyStopEnabled: boolean;
  allowUnknownYearToReview: boolean;
  hsbRiksbyggenEnabled: boolean;
  brokerSiteEnabled: boolean;
}

export interface DocumentDiscoverySettingsValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateDocumentDiscoverySettings(
  input: DocumentDiscoverySettingsInput,
): DocumentDiscoverySettingsValidationResult {
  const errors: string[] = [];

  if (input.priorityYears.length === 0) {
    errors.push('Minst ett prioriterat räkenskapsår måste anges.');
  }

  const seenYears = new Set<number>();
  for (const year of input.priorityYears) {
    if (
      !Number.isInteger(year) ||
      year < MIN_PLAUSIBLE_YEAR ||
      year > MAX_PLAUSIBLE_YEAR
    ) {
      errors.push(`Orimligt räkenskapsår: ${year}.`);
      continue;
    }
    if (seenYears.has(year)) {
      errors.push(`Räkenskapsåret ${year} förekommer flera gånger.`);
    }
    seenYears.add(year);
  }

  if (!input.priorityYears.includes(input.primaryYear)) {
    errors.push(
      `Viktigaste räkenskapsåret (${input.primaryYear}) måste ingå i de prioriterade åren.`,
    );
  }

  if (!Number.isInteger(input.queriesPerBrf)) {
    errors.push('Querybudget per BRF måste vara ett heltal.');
  } else if (
    input.queriesPerBrf < MIN_QUERIES_PER_BRF ||
    input.queriesPerBrf > SEARCH_BUDGET.MAX_QUERIES_PER_BRF
  ) {
    errors.push(
      `Querybudget per BRF måste ligga mellan ${MIN_QUERIES_PER_BRF} och ${SEARCH_BUDGET.MAX_QUERIES_PER_BRF}.`,
    );
  }

  // DEL 5: "Ogiltig konfiguration får inte kunna skapa okontrollerad
  // SearchProvider-kostnad" - om discovery över huvud taget är tänkt att
  // köras (extern sökning aktiverad) måste minst en dokumenttyp vara
  // aktiv, annars finns inget query-buildern faktiskt kan bygga en
  // meningsfull fråga för.
  if (
    input.externalSearchEnabled &&
    !input.annualReportEnabled &&
    !input.managementReportEnabled
  ) {
    errors.push(
      'Minst en dokumenttyp (årsredovisning eller förvaltningsberättelse) måste vara aktiv när extern sökning är påslagen.',
    );
  }

  return { valid: errors.length === 0, errors };
}

/** DEL 5: samma klampning som redan används för `queriesPerBrf` i estimat-vägen (`clampQueriesPerBrf`, search-cost-estimate.ts) - återanvänd här så en administratörs sparade värde ALDRIG kan hamna över det tekniska taket, även om valideringen ovan av någon anledning kringgås. */
export function clampQueriesPerBrfForSettings(value: number): number {
  if (!Number.isFinite(value)) return MIN_QUERIES_PER_BRF;
  const rounded = Math.round(value);
  return Math.min(
    Math.max(rounded, MIN_QUERIES_PER_BRF),
    SEARCH_BUDGET.MAX_QUERIES_PER_BRF,
  );
}
