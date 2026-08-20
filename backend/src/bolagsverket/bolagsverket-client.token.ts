/**
 * DI-token för den (ev. null, om inte konfigurerad) Bolagsverket-klienten.
 * I EGEN FIL avsiktligt (BRF-005C) - `BrfBolagsverketCompareService` och
 * `BrfBolagsverketImportService` importerar båda detta, och importerar även
 * VARANDRA (compare beror på import för `refresh()`) - om token-konstanten
 * levde i endera av dem uppstod en cirkulär modulimport där NestJS ibland
 * fick tag i ett odefinierat token-värde vid uppstart
 * (`UndefinedDependencyException`).
 */
export const BOLAGSVERKET_CLIENT = 'BOLAGSVERKET_CLIENT';
