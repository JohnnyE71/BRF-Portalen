/**
 * BRF-109 - vilka räkenskapsår som är AKTIVA sökmål just nu.
 *
 * BRF-108 nådde full aktiv täckning för 2025, 2024 och 2023, och beslutet
 * efter den sprinten är att tre år är det normala fönstret. 2022 är därmed
 * inte längre ett obligatoriskt aktivt sökmål - men äldre dokument får
 * fortfarande upptäckas, verifieras och importeras enligt BRF-097.
 *
 * VIKTIGT om hur ankaret bestäms. Deep Check härledde tidigare sina fyra år
 * ur `new Date().getFullYear()` direkt i `stepAnnualReports()`, vilket är
 * fel av två skäl: kalenderåret säger ingenting om vilket räkenskapsår som
 * faktiskt är avslutat och inlämnat, och regeln gick förbi den redan
 * existerande, administratörsstyrda inställningen. Ankaret här är i stället
 * `DocumentDiscoverySettings.primaryYear` - ett explicit konfigurerat värde
 * som redan valideras mot `priorityYears`. När rapportåret senare rullas
 * fram flyttas fönstret utan en enda kodändring.
 *
 * Ren logik - ingen klocka, ingen databas. Anroparen skickar alltid in
 * ankaret, samma mönster som `annual-report-import-policy.ts`.
 */

/** Antal år som aktivt söks. Tre sedan BRF-109 (var fyra i BRF-108). */
export const ACTIVE_REPORT_YEAR_COUNT = 3;

/**
 * Fönstret: ankaret plus de två föregående åren, nyast först.
 *
 * För ankaret 2025 (läget under 2026) blir detta [2025, 2024, 2023].
 */
export function getActiveReportYears(currentReportYear: number): number[] {
  const years: number[] = [];
  for (let i = 0; i < ACTIVE_REPORT_YEAR_COUNT; i += 1) {
    years.push(currentReportYear - i);
  }
  return years;
}

/**
 * Fallback när inget explicit ankare finns konfigurerat.
 *
 * Det SENAST AVSLUTADE räkenskapsåret, alltså kalenderåret minus ett - aldrig
 * det innevarande. En årsredovisning för ett år som fortfarande pågår kan
 * per definition inte finnas, och att söka efter den vore garanterat
 * bortkastad budget. Detta är avsiktligt en försiktig fallback, inte den
 * normala vägen: den normala vägen är ett konfigurerat `primaryYear`.
 */
export function deriveDefaultReportYearAnchor(calendarYear: number): number {
  return calendarYear - 1;
}

/**
 * Löser ut ankaret ur inställningarna, med fallback.
 *
 * `primaryYear` är sanningen när den finns. Saknas den (eller är den
 * orimlig) används det senast avslutade kalenderåret.
 */
export function resolveCurrentReportYear(params: {
  configuredPrimaryYear: number | null | undefined;
  calendarYear: number;
}): { currentReportYear: number; source: 'CONFIGURED' | 'DERIVED_FALLBACK' } {
  const configured = params.configuredPrimaryYear;
  if (
    typeof configured === 'number' &&
    Number.isFinite(configured) &&
    Number.isInteger(configured) &&
    configured > 1900 &&
    configured <= params.calendarYear
  ) {
    return { currentReportYear: configured, source: 'CONFIGURED' };
  }
  return {
    currentReportYear: deriveDefaultReportYearAnchor(params.calendarYear),
    source: 'DERIVED_FALLBACK',
  };
}

/**
 * Är året ett aktivt sökmål?
 *
 * Används för att avgöra om ett år får kosta sökbudget. Ett äldre år som
 * ändå dyker upp i ett sökresultat hanteras enligt BRF-097 - detta svar
 * betyder ENDAST "ska vi aktivt leta efter det", aldrig "är det värdefullt".
 */
export function isActiveSearchYear(params: {
  fiscalYear: number;
  currentReportYear: number;
}): boolean {
  return getActiveReportYears(params.currentReportYear).includes(
    params.fiscalYear,
  );
}
