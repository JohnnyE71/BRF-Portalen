/**
 * BRF-025C DEL 9/10/11/15: fält-för-fält-jämförelse mellan ett föreslaget
 * värde (från ett textfynd) och en redan registrerad AgreementService.
 * Ren, testbar funktion - ingen databasåtkomst. Avgör BÅDE vilken etikett
 * UI ska visa (DEL 9) OCH om fältet kräver ett explicit mänskligt
 * bekräftelseklick innan det får skrivas (DEL 10: en INFERRED-observation
 * får ALDRIG automatiskt skriva över ett befintligt VERIFIED-värde).
 */

import { DataQuality } from '../../generated/prisma/client';

export const FIELD_COMPARISON_STATUSES = [
  'NYTT_FALT',
  'SAMMA_VARDE',
  'KONFLIKT',
  'SVAGARE_EVIDENS',
  'STARKARE_NYARE_EVIDENS',
] as const;
export type FieldComparisonStatus = (typeof FIELD_COMPARISON_STATUSES)[number];

export type ComparableValue = string | number | boolean;

export interface FieldComparisonInput {
  /** `null` = fältet är okänt/tomt på den befintliga tjänsten idag (ingen huvudvärde, ingen evidens). */
  existingValue: ComparableValue | null;
  /** Senaste icke-retraherade evidensens kvalitet för detta fält - `null` om huvudvärdet finns men aldrig fått en evidensrad (t.ex. manuellt satt innan evidensmodellen fanns). */
  existingDataQuality: DataQuality | null;
  /** Räkenskapsåret för dokumentet BAKOM den befintliga evidensen (om evidensens källa är ett dokument) - används ENDAST för "nyare"-jämförelsen (DEL 11), aldrig för att gissa datum. */
  existingSourceFiscalYear: number | null;
  proposedValue: ComparableValue;
  /** Räkenskapsåret för dokumentet bakom DETTA fynd. */
  newSourceFiscalYear: number | null;
}

function valuesEqual(a: ComparableValue, b: ComparableValue): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return (
      a.trim().toLocaleLowerCase('sv-SE') ===
      b.trim().toLocaleLowerCase('sv-SE')
    );
  }
  return a === b;
}

/**
 * DEL 9: klassificerar EN fältjämförelse. DEL 10/11: "differ"-grenen
 * (KONFLIKT/SVAGARE_EVIDENS/STARKARE_NYARE_EVIDENS) kräver ALLTID explicit
 * mänsklig bekräftelse innan skrivning - se
 * `fieldComparisonRequiresConfirmation()`.
 */
export function compareField(
  input: FieldComparisonInput,
): FieldComparisonStatus {
  if (input.existingValue === null) return 'NYTT_FALT';
  if (valuesEqual(input.existingValue, input.proposedValue))
    return 'SAMMA_VARDE';

  // Värdena skiljer sig. DEL 10: ett befintligt VERIFIED-värde är ALLTID
  // skyddat - en ny, per definition INFERRED observation räknas som den
  // svagare parten, oavsett hur "säker" extraktionen verkar.
  if (input.existingDataQuality === DataQuality.VERIFIED) {
    return 'SVAGARE_EVIDENS';
  }

  // DEL 11: det befintliga värdet är INTE oberoende verifierat - om det
  // nya fyndets källdokument är NYARE än det befintliga värdets källa,
  // ge den nyansen till granskaren (utan att för den skull auto-skriva).
  if (
    input.existingSourceFiscalYear !== null &&
    input.newSourceFiscalYear !== null &&
    input.newSourceFiscalYear > input.existingSourceFiscalYear
  ) {
    return 'STARKARE_NYARE_EVIDENS';
  }

  return 'KONFLIKT';
}

/** DEL 10/14: exakt vilka statusar som INTE får skrivas utan ett explicit bekräftelseklick - "NYTT_FÄLT"/"SAMMA_VÄRDE" är alltid säkra. */
export function fieldComparisonRequiresConfirmation(
  status: FieldComparisonStatus,
): boolean {
  return (
    status === 'KONFLIKT' ||
    status === 'SVAGARE_EVIDENS' ||
    status === 'STARKARE_NYARE_EVIDENS'
  );
}
