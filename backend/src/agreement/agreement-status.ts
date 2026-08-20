import { AgreementStatus } from '../../generated/prisma/client';

export interface AgreementStatusInput {
  startDate: Date | null;
  endDate: Date | null;
  /** Det lagrade, manuella override-värdet på Agreement.status. */
  storedStatus: AgreementStatus;
}

/**
 * Beräknar avtalets EFFEKTIVA status deterministiskt från start-/slutdatum
 * (BRF-006 krav #5: "lagra inte duplicerad status om den riskerar att bli
 * inkonsekvent med avtalsdatumen"). Det lagrade `Agreement.status`-fältet
 * används bara som en manuell override för TERMINATED - en förtida
 * uppsägning kan per definition inte härledas ur datumen. Alla andra lagrade
 * värden (ACTIVE/UPCOMING/EXPIRED/UNKNOWN) ignoreras helt till förmån för en
 * färsk beräkning, så statusen aldrig kan bli inaktuell.
 */
export function computeAgreementStatus(
  input: AgreementStatusInput,
  now: Date = new Date(),
): AgreementStatus {
  if (input.storedStatus === 'TERMINATED') return 'TERMINATED';

  const { startDate, endDate } = input;
  if (!startDate && !endDate) return 'UNKNOWN';
  if (startDate && now < startDate) return 'UPCOMING';
  if (endDate && now >= endDate) return 'EXPIRED';
  return 'ACTIVE';
}

/** Sant om avtalet har ett känt slutdatum som infaller inom `months` månader från `now`. */
export function isExpiringWithinMonths(
  endDate: Date | null,
  months: number,
  now: Date = new Date(),
): boolean {
  if (!endDate) return false;
  if (endDate < now) return false; // redan utgånget räknas inte som "kommande"
  const threshold = new Date(now);
  threshold.setMonth(threshold.getMonth() + months);
  return endDate <= threshold;
}
