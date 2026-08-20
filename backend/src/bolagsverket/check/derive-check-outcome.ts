import { BolagsverketCheckOutcome } from '../../../generated/prisma/client';
import { BrfComparisonResult } from '../diff/brf-comparison.types';

/** BRF-005D: fältnamnen som räknas som "adress" vid semantisk klassificering. */
const ADDRESS_FIELDS = [
  'correspondenceStreet',
  'correspondencePostalCode',
  'correspondencePostalCity',
];

export interface DerivedCheckOutcome {
  /**
   * BRF-005B: fältnivåmedvetet utfall. Aldrig CHECK_ERROR härifrån - det
   * utfallet sätts bara av BrfBolagsverketCompareService när själva
   * Bolagsverket-anropet misslyckas, INNAN någon BrfComparisonResult finns
   * att härleda från (se compare.service.ts).
   */
  outcome: BolagsverketCheckOutcome;
  sameCount: number;
  differentCount: number;
  remoteOnlyCount: number;
  localOnlyCount: number;
  bothEmptyCount: number;
  /** = differentCount + remoteOnlyCount - fält som potentiellt kan appliceras. */
  differingFieldCount: number;
  /**
   * BRF-005D: `name` är DIFFERENT för i princip alla BRF:er (informella
   * lokala namn vs Bolagsverkets officiella registrerade namn) - inte i sig
   * ett datakvalitetsproblem, se granskningskö-sprintens grundprincip. Ändå
   * användbart att kunna filtrera på, separat från allvarligare avvikelser.
   */
  nameDifferent: boolean;
  /** ENDAST status DIFFERENT (båda sidor ifyllda) - REMOTE_ONLY/LOCAL_ONLY räknas inte som en avvikelse här. */
  careOfDifferent: boolean;
  /** Antal av de tre adressfälten (gata/postnr/postort) med status DIFFERENT - 0-3. Prioriteras högst av de "mjuka" kategorierna. */
  addressDifferentCount: number;
}

const EMPTY_COUNTS = {
  sameCount: 0,
  differentCount: 0,
  remoteOnlyCount: 0,
  localOnlyCount: 0,
  bothEmptyCount: 0,
  differingFieldCount: 0,
  nameDifferent: false,
  careOfDifferent: false,
  addressDifferentCount: 0,
};

/**
 * Härleder ETT sammanfattande, fältnivåmedvetet BRF-utfall ur en redan
 * beräknad `BrfComparisonResult` (från den befintliga, oförändrade
 * `compareBrfWithBolagsverket()` - ingen parallell jämförelselogik).
 *
 * Prioritetsordning (allvarligast/mest åtgärdskrävande vinner) för `outcome`:
 *   IDENTITY_CONFLICT > HAS_DIFFERENT > REMOTE_ONLY_ONLY > NO_DIFFERENCES.
 * `outcome` används fortsatt för identitetskonflikt/kontrollfel-detektering,
 * men granskningskön (BRF-005D) styrs numera huvudsakligen av de
 * fältspecifika räknarna nedan (nameDifferent/careOfDifferent/
 * addressDifferentCount) istället för det grova `outcome`-läget, eftersom
 * HAS_DIFFERENT annars alltid slår till bara på grund av namnet.
 *
 * LOCAL_ONLY räknas INTE i sig som ett granskningsbehov (kräver ingen
 * överskrivning av något lokalt värde) - en BRF med enbart LOCAL_ONLY-fält
 * (utöver SAME/BOTH_EMPTY) klassas NO_DIFFERENCES, precis som en BRF helt
 * utan avvikelser. `localOnlyCount` beräknas och returneras ändå, för
 * informationssyfte i granskningskön.
 */
export function deriveCheckOutcome(
  result: BrfComparisonResult,
): DerivedCheckOutcome {
  if (result.identityConflict) {
    return {
      outcome: BolagsverketCheckOutcome.IDENTITY_CONFLICT,
      ...EMPTY_COUNTS,
    };
  }

  const sameCount = result.fields.filter((f) => f.status === 'SAME').length;
  const differentCount = result.fields.filter(
    (f) => f.status === 'DIFFERENT',
  ).length;
  const remoteOnlyCount = result.fields.filter(
    (f) => f.status === 'REMOTE_ONLY',
  ).length;
  const localOnlyCount = result.fields.filter(
    (f) => f.status === 'LOCAL_ONLY',
  ).length;
  const bothEmptyCount = result.fields.filter(
    (f) => f.status === 'BOTH_EMPTY',
  ).length;
  const differingFieldCount = differentCount + remoteOnlyCount;

  const nameDifferent = result.fields.some(
    (f) => f.field === 'name' && f.status === 'DIFFERENT',
  );
  const careOfDifferent = result.fields.some(
    (f) => f.field === 'correspondenceCareOf' && f.status === 'DIFFERENT',
  );
  const addressDifferentCount = result.fields.filter(
    (f) => ADDRESS_FIELDS.includes(f.field) && f.status === 'DIFFERENT',
  ).length;

  const counts = {
    sameCount,
    differentCount,
    remoteOnlyCount,
    localOnlyCount,
    bothEmptyCount,
    differingFieldCount,
    nameDifferent,
    careOfDifferent,
    addressDifferentCount,
  };

  if (differentCount > 0) {
    return { outcome: BolagsverketCheckOutcome.HAS_DIFFERENT, ...counts };
  }
  if (remoteOnlyCount > 0) {
    return { outcome: BolagsverketCheckOutcome.REMOTE_ONLY_ONLY, ...counts };
  }
  return { outcome: BolagsverketCheckOutcome.NO_DIFFERENCES, ...counts };
}
