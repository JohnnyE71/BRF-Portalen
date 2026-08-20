import type {
  BrfComparisonResult,
  ComparisonStatus,
} from './brf-comparison.types';

/**
 * BRF-005E: en REN, härledd förklaring av VARFÖR en adress skiljer sig - ett
 * rent UX-/presentationslager. Påverkar ALDRIG SAME/DIFFERENT-status
 * (compareField/EQUALITY_NORMALIZERS är oförändrade, se diff/brf-comparison.types.ts)
 * och skrivs ALDRIG till Brf eller BolagsverketOrganisation.
 *
 * Analysen bakom detta (69 adressavvikelser, se sprintuppdraget) visade att
 * 0/69 var dolda formatvarianter - alla är genuina semantiska skillnader.
 * Detta försöker bara FÖRKLARA vilken TYP av genuin skillnad det rör sig om,
 * inte dölja den.
 */
export type AddressDifferenceExplanation =
  | 'LIKELY_MANAGER_ADDRESS'
  | 'SAME_STREET_DIFFERENT_NUMBER'
  | 'SAME_ADDRESS_DIFFERENT_SUFFIX'
  | 'DIFFERENT_POSTAL_ADDRESS'
  | 'OTHER_ADDRESS_DIFFERENCE';

/**
 * Minst detta många ANDRA BRF:er (utöver denna) måste dela exakt samma
 * Bolagsverket-adress (gata+postnr) för att räknas som en trolig
 * förvaltaradress. Kalibrerat mot verklig data (se sprintuppdraget): i
 * registret är adressdelning ALLTID förknippad med ifyllt c/o redan från och
 * med 1 annan BRF (dvs. 2 BRF:er totalt) - inga gränsfall observerade. Det
 * dubbla kravet (delning OCH ifyllt c/o) är ett medvetet extra
 * säkerhetsbälte, inte bara denna tröskel.
 */
export const MANAGER_ADDRESS_MIN_OTHER_BRFS = 1;

export interface AddressDifferenceContext {
  streetLocal: string | null;
  streetRemote: string | null;
  streetStatus: ComparisonStatus;
  postalCodeStatus: ComparisonStatus;
  postalCityStatus: ComparisonStatus;
  /** Bolagsverkets c/o-värde (oavsett om det själv skiljer sig) - en av signalerna för förvaltaradress. */
  remoteCareOf: string | null;
  /** Antal ANDRA BRF:er (exklusive denna) vars Bolagsverket-adress (gata+postnr) exakt matchar denna BRF:s. */
  otherBrfsSharingRemoteAddress: number;
}

function normalizeWords(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function extractDigitGroups(value: string): string {
  return (value.match(/\d+/g) ?? []).join(',');
}

/** Postboxadresser ("Box 305", "Fack 12") - ett delat boxnummer betyder INTE "samma gata", det avgörs istället av delning över registret (LIKELY_MANAGER_ADDRESS). */
function isBoxAddress(value: string): boolean {
  return /^(box|fack)\b/i.test(value.trim());
}

/** Samma gata+nummer, men ett enstaka avslutande bokstavssuffix skiljer (t.ex. "16 A" vs "16 C"). */
function isSameAddressDifferentSuffix(local: string, remote: string): boolean {
  const stripSuffix = (v: string) =>
    normalizeWords(v)
      .replace(/\s+[a-zäöå]$/i, '')
      .trim();
  const a = stripSuffix(local);
  const b = stripSuffix(remote);
  return (
    a.length > 0 && a === b && normalizeWords(local) !== normalizeWords(remote)
  );
}

/** Samma gatunamn (siffror bortplockade), men olika husnummer. Boxadresser räknas ALDRIG hit - se isBoxAddress. */
function isSameStreetDifferentNumber(local: string, remote: string): boolean {
  if (isBoxAddress(local) || isBoxAddress(remote)) return false;
  const wordsA = normalizeWords(local)
    .replace(/\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const wordsB = normalizeWords(remote)
    .replace(/\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!wordsA || wordsA !== wordsB) return false;
  return extractDigitGroups(local) !== extractDigitGroups(remote);
}

/**
 * Härleder EN förklaringstyp för en adressavvikelse, eller `null` om inget
 * adressfält faktiskt skiljer sig. Prioritetsordning (mest specifikt och
 * säkert först):
 *   1. SAME_ADDRESS_DIFFERENT_SUFFIX - otvetydigt, samma gata+nummer.
 *   2. SAME_STREET_DIFFERENT_NUMBER - otvetydigt, samma gatunamn.
 *   3. LIKELY_MANAGER_ADDRESS - kräver BÅDE att adressen delas av andra
 *      BRF:er OCH att Bolagsverkets c/o är ifyllt (se krav #3 i
 *      sprintuppdraget - namnet på förvaltaren påstås ALDRIG).
 *   4. DIFFERENT_POSTAL_ADDRESS - postnummer och/eller postort skiljer sig
 *      genuint (annan ort/område).
 *   5. OTHER_ADDRESS_DIFFERENCE - kvarvarande, osäkra fall.
 */
export function explainAddressDifference(
  context: AddressDifferenceContext,
): AddressDifferenceExplanation | null {
  const hasAddressDifference =
    context.streetStatus === 'DIFFERENT' ||
    context.postalCodeStatus === 'DIFFERENT' ||
    context.postalCityStatus === 'DIFFERENT';
  if (!hasAddressDifference) return null;

  if (
    context.streetStatus === 'DIFFERENT' &&
    context.streetLocal &&
    context.streetRemote
  ) {
    if (
      isSameAddressDifferentSuffix(context.streetLocal, context.streetRemote)
    ) {
      return 'SAME_ADDRESS_DIFFERENT_SUFFIX';
    }
    if (
      isSameStreetDifferentNumber(context.streetLocal, context.streetRemote)
    ) {
      return 'SAME_STREET_DIFFERENT_NUMBER';
    }
  }

  if (
    context.otherBrfsSharingRemoteAddress >= MANAGER_ADDRESS_MIN_OTHER_BRFS &&
    !!context.remoteCareOf
  ) {
    return 'LIKELY_MANAGER_ADDRESS';
  }

  if (
    context.postalCodeStatus === 'DIFFERENT' ||
    context.postalCityStatus === 'DIFFERENT'
  ) {
    return 'DIFFERENT_POSTAL_ADDRESS';
  }

  return 'OTHER_ADDRESS_DIFFERENCE';
}

/**
 * Bekvämlighetsomslag: extraherar adress-/c-o-fälten ur en redan beräknad
 * `BrfComparisonResult.fields` (från den oförändrade `compareBrfWithBolagsverket()`)
 * och bygger `AddressDifferenceContext` åt anroparen - delas mellan den
 * enskilda BRF-jämförelsen (BrfBolagsverketCompareService) och
 * granskningskön (BolagsverketReviewQueueService), så de aldrig kan komma
 * ur synk med varandra.
 */
export function explainAddressDifferenceFromResult(
  result: Pick<BrfComparisonResult, 'fields'>,
  otherBrfsSharingRemoteAddress: number,
): AddressDifferenceExplanation | null {
  const street = result.fields.find((f) => f.field === 'correspondenceStreet');
  const postalCode = result.fields.find(
    (f) => f.field === 'correspondencePostalCode',
  );
  const postalCity = result.fields.find(
    (f) => f.field === 'correspondencePostalCity',
  );
  const careOf = result.fields.find((f) => f.field === 'correspondenceCareOf');

  return explainAddressDifference({
    streetLocal: street?.localValue ?? null,
    streetRemote: street?.remoteValue ?? null,
    streetStatus: street?.status ?? 'BOTH_EMPTY',
    postalCodeStatus: postalCode?.status ?? 'BOTH_EMPTY',
    postalCityStatus: postalCity?.status ?? 'BOTH_EMPTY',
    remoteCareOf: careOf?.remoteValue ?? null,
    otherBrfsSharingRemoteAddress,
  });
}
