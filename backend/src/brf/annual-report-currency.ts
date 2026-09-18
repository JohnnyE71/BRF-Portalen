/**
 * BRF-024F DEL 3: en enda, delad regel för hur AKTUELL en årsredovisning
 * är - portalens nya produktregel ("aktuella årsredovisningar i första
 * hand"). Ren TS read-model, INGET Prisma-enum (behövs bara för
 * beräknade statusar/filter, ingen egen lagrad kolumn) - se
 * `CompletenessStatus`/`brf-completeness.ts` för samma princip.
 *
 * Detta ska vara den ENDA platsen som definierar "aktuell" kontra
 * "historisk" - `DashboardService`s tidigare egna, avvikande tröskel
 * (`fiscalYear >= currentYear - 1`) ersätts av denna funktion (DEL 26:
 * "en gemensam, återanvändbar regel" - inte en till parallell).
 */

export const ANNUAL_REPORT_CURRENCY_CLASSES = [
  'CURRENT_PRIORITY',
  'RECENT',
  'HISTORICAL',
  'UNKNOWN',
] as const;

export type AnnualReportCurrency =
  (typeof ANNUAL_REPORT_CURRENCY_CLASSES)[number];

/**
 * DEL 3: sprintuppdragets EGET, explicit fasta produktbeslut - "1. 2025 —
 * viktigast, 2. 2024, 3. 2023" - INTE en rullande "innevarande år"-regel.
 * Medvetet EJ härledd från `new Date().getFullYear()`: portalens
 * BRF-räkenskapsår släpar normalt efter kalenderåret (en årsredovisning
 * för 2025 kan rimligen publiceras/hittas långt in på 2026), så en
 * rullande regel hade flyttat "viktigast" innan verkligt nya dokument
 * ens hunnit bli tillgängliga. Uppdateras EXPLICIT av en framtida sprint
 * när produktbeslutet flyttas framåt - se DEL 21:s notering om att
 * samma regel senare ska styra SearchProvider-prioritering.
 */
export const CURRENT_PRIORITY_YEAR = 2025;

/**
 * DEL 3: 2025 = CURRENT_PRIORITY (alltid rankad högst), 2024/2023 =
 * RECENT, äldre = HISTORICAL. `null`/saknat årtal = UNKNOWN - ett
 * dokument utan säkert fastställt årtal (DEL 4) får ALDRIG tolkas som
 * varken aktuellt eller historiskt, det är helt enkelt okänt och ska
 * markeras för granskning av anroparen.
 */
export function classifyAnnualReportCurrency(
  fiscalYear: number | null | undefined,
  currentPriorityYear: number = CURRENT_PRIORITY_YEAR,
): AnnualReportCurrency {
  if (fiscalYear === null || fiscalYear === undefined) return 'UNKNOWN';
  if (fiscalYear === currentPriorityYear) return 'CURRENT_PRIORITY';
  if (fiscalYear >= currentPriorityYear - 2) return 'RECENT';
  return 'HISTORICAL';
}

/**
 * DEL 3/14/16: väljer den "bästa" (mest aktuella) årsredovisningen ur en
 * lista redan kända fiscalYear-värden - CURRENT_PRIORITY rankas alltid
 * högst, sedan RECENT (nyaste året inom RECENT), UNKNOWN (fiscalYear=
 * null) rankas ALDRIG som "senaste" om ett känt årtal finns, eftersom vi
 * inte vet om det faktiskt är nyare. Returnerar `null` om listan är tom.
 * Ren funktion - "senaste årsredovisning"-läsmodellen för BRF-sidan/
 * /brfs/Dashboard (DEL 16/17) bygger direkt på denna.
 */
export function pickLatestAnnualReportYear(
  fiscalYears: Array<number | null>,
): number | null {
  const known = fiscalYears.filter((y): y is number => y !== null);
  if (known.length === 0) return null;
  return Math.max(...known);
}

export interface AnnualReportCurrencySummary {
  /** Det senaste KÄNDA årtalet bland de importerade årsredovisningarna - `null` om inget importerat dokument har ett fastställt årtal. */
  latestKnownYear: number | null;
  /** Aktualitetsklass för `latestKnownYear` (UNKNOWN om `latestKnownYear` är `null`). */
  currency: AnnualReportCurrency;
  /** True om minst ETT importerat dokument saknar fastställt årtal (DEL 4) - oavsett `latestKnownYear`, en signal att något bör granskas. */
  hasDocumentWithUnknownYear: boolean;
}

/**
 * DEL 16/17: den fullständiga sammanfattningen för "Senaste
 * årsredovisning"-läsmodellen, byggd från redan hämtade
 * (dokumenttyp=ANNUAL_REPORT) Document-rader för EN BRF. Ren funktion,
 * ingen databasåtkomst - se `brf-completeness.service.ts`/
 * `dashboard.service.ts` för den batchade hämtningen.
 */
export function summarizeAnnualReportCurrency(
  documents: Array<{ fiscalYear: number | null }>,
  currentPriorityYear: number = CURRENT_PRIORITY_YEAR,
): AnnualReportCurrencySummary {
  const latestKnownYear = pickLatestAnnualReportYear(
    documents.map((d) => d.fiscalYear),
  );
  return {
    latestKnownYear,
    currency: classifyAnnualReportCurrency(
      latestKnownYear,
      currentPriorityYear,
    ),
    hasDocumentWithUnknownYear: documents.some((d) => d.fiscalYear === null),
  };
}
