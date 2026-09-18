/**
 * BRF-025D DEL 2/3/4: väljer EN årsredovisning per BRF för huvudbatchen.
 * Strikt begränsat till {2025,2024,2023} (CURRENT_PRIORITY/RECENT enligt
 * BRF-024F:s `classifyAnnualReportCurrency()`, återanvänd oförändrad) -
 * prioritetsordning 2025 > 2024 > 2023. Äldre (HISTORICAL) och dokument
 * utan fastställt årtal (UNKNOWN) exkluderas ALLTID från huvudbatchen
 * (DEL 2: "Äldre än 2023 ska inte ingå i huvudpiloten annat än som redan
 * existerande regressions-/golden-underlag") - returnerar `null` om inget
 * av BRF:ens dokument ligger i det fönstret, ALDRIG en fallback till ett
 * äldre år (skiljer sig medvetet från `pickLatestAnnualReportYear()`, som
 * har ett annat syfte - "vad är BRF:ens senast kända årtal, oavsett hur
 * gammalt" - och därför INTE kan återanvändas rakt av här).
 */

import { classifyAnnualReportCurrency } from '../brf/annual-report-currency';

export interface BatchCandidateDocument {
  documentId: string;
  fiscalYear: number | null;
}

export function selectAnnualReportForMainBatch(
  documents: BatchCandidateDocument[],
): BatchCandidateDocument | null {
  const eligible = documents.filter(
    (d): d is { documentId: string; fiscalYear: number } =>
      d.fiscalYear !== null &&
      classifyAnnualReportCurrency(d.fiscalYear) !== 'HISTORICAL',
  );
  if (eligible.length === 0) return null;

  const bestYear = Math.max(...eligible.map((d) => d.fiscalYear));
  // Deterministiskt: om två dokument för samma BRF ändå delar exakt samma
  // årtal (ska normalt inte hända, unik-constraint saknas dock på
  // brfId+fiscalYear) - lägsta documentId vinner, aldrig en godtycklig
  // DB-returordning (DEL 4: "Urvalet ska vara deterministiskt").
  const tied = eligible
    .filter((d) => d.fiscalYear === bestYear)
    .sort((a, b) => a.documentId.localeCompare(b.documentId));
  return tied[0];
}
