/**
 * BRF-097: central, provider-oberoende policy för hur gamla årsredovisningar
 * som får importeras som fullständiga Document. Rullande sexårsfönster,
 * ALDRIG ett hårdkodat kalenderår - `currentYear` skickas alltid in explicit
 * av anroparen (samma "ingen dold klocka i ren logik"-mönster som redan
 * används av `document-coverage.ts`s `isStaleAnnualReportYear()`), aldrig
 * läst internt via `new Date()`, så policyn förblir deterministiskt testbar
 * oavsett vilket kalenderår testerna faktiskt körs.
 *
 * Medvetet EN separat modul, INTE en återanvändning av
 * `search-discovery/document-coverage.ts`s `isStaleAnnualReportYear()` -
 * den funktionen svarar på en annan fråga ("är BRF:ens SENASTE kända
 * årsredovisning gammal nog att vi bör LETA efter en nyare?", 3 års
 * relativ triggertröskel, per BRF) än denna modul ("ska DETTA enskilda
 * dokument importeras alls?", 6 års absolut importgräns, per dokument).
 */

export const ANNUAL_REPORT_IMPORT_WINDOW_YEARS = 6;

/** DEL 4: dynamisk gräns - currentYear - 6. Gränsåret självt är INKLUDERAT (ELIGIBLE). */
export function getMinimumAnnualReportImportFiscalYear(
  currentYear: number,
): number {
  return currentYear - ANNUAL_REPORT_IMPORT_WINDOW_YEARS;
}

export type AnnualReportImportAgeOutcome =
  'ELIGIBLE' | 'TOO_OLD' | 'UNKNOWN_YEAR';

/**
 * DEL 5: `fiscalYear` null/undefined -> UNKNOWN_YEAR, ALDRIG TOO_OLD - ett
 * dokument vars räkenskapsår inte kunnat fastställas säkert får inte kastas
 * bort som om det vore känt gammalt.
 */
export function evaluateAnnualReportImportAge(params: {
  fiscalYear: number | null | undefined;
  currentYear: number;
}): AnnualReportImportAgeOutcome {
  if (params.fiscalYear === null || params.fiscalYear === undefined) {
    return 'UNKNOWN_YEAR';
  }
  const minimumFiscalYear = getMinimumAnnualReportImportFiscalYear(
    params.currentYear,
  );
  return params.fiscalYear >= minimumFiscalYear ? 'ELIGIBLE' : 'TOO_OLD';
}

/**
 * Stabil, greppbar markör använd som prefix i felmeddelanden/
 * `DocumentCandidate.notes` när ett import blockeras av denna policy - se
 * ARCHITECTURE.md ("BRF-097") för varför detta ENDAST är en strängkonvention
 * (MODEL_PARTIAL, ingen egen enum-status) och inte ett nytt DB-fält.
 */
export const TOO_OLD_REASON_PREFIX = 'ANNUAL_REPORT_TOO_OLD';

/** Enhetlig, läsbar policy-reason - återanvänds av samtliga enforcement points så meddelandet aldrig divergerar. */
export function buildTooOldReason(params: {
  fiscalYear: number;
  currentYear: number;
}): string {
  const minimumFiscalYear = getMinimumAnnualReportImportFiscalYear(
    params.currentYear,
  );
  return (
    `${TOO_OLD_REASON_PREFIX}: räkenskapsår ${params.fiscalYear} är äldre än ` +
    `importgränsen ${minimumFiscalYear} (rullande sexårsfönster, ${params.currentYear}-${ANNUAL_REPORT_IMPORT_WINDOW_YEARS}).`
  );
}
