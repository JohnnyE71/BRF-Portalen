import type { AddressDifferenceExplanation } from './address-difference-explanation';

export type ComparisonStatus =
  'SAME' | 'LOCAL_ONLY' | 'REMOTE_ONLY' | 'DIFFERENT' | 'BOTH_EMPTY';

export interface FieldComparison {
  field: string;
  localValue: string | null;
  remoteValue: string | null;
  status: ComparisonStatus;
}

/**
 * Resultatet av att jämföra EN lokal Brf mot Bolagsverkets organisationsdata.
 * Rent, JSON-serialiserbart värde - INGET av detta skrivs till databasen i
 * denna sprint (krav #8: "ingen automatisk merge"). Pilot-kommandot skriver
 * ut/loggar detta; en framtida sprint beslutar vad som får synkroniseras.
 */
export interface BrfComparisonResult {
  brfId: string;
  brfName: string;
  localOrganisationNumber: string | null;
  queriedOrganisationNumber: string;
  /**
   * Sant om Bolagsverkets svar självt anger ett ANNAT organisationsnummer
   * än det vi frågade om (krav #7) - t.ex. om svaret av misstag gäller fel
   * organisation. Om sant ska INGET av fälten nedan litas på; hela
   * jämförelsen ska flaggas för mänsklig granskning.
   */
  identityConflict: boolean;
  fields: FieldComparison[];
  /**
   * ISO-tidsstämpel för senaste LYCKADE Bolagsverket-kontroll av denna BRF
   * (från `BolagsverketCheckResult.lastSucceededAt`), oavsett om något
   * någonsin applicerats. Medvetet VALFRITT här - den rena
   * `compareBrfWithBolagsverket()` nedan sätter aldrig detta fält (den har
   * inget DB-beroende); `BrfBolagsverketCompareService` fyller i det separat
   * efter att ha kört den rena funktionen OCH skrivit kontrollhistoriken.
   * Skild från `lastAppliedAt` sedan masskontroll-sprinten - en vanlig
   * jämförelse uppdaterar nu denna utan att röra BRF-data.
   */
  lastCheckedAt?: string | null;
  /** ISO-tidsstämpel för senaste faktiska fältuppdatering via apply (BrfFieldEvidence), eller null. Rörs ALDRIG av en ren kontroll. */
  lastAppliedAt?: string | null;
  /**
   * BRF-005C: ISO-tidsstämpel för senaste gången den lagrade
   * `BolagsverketOrganisation`-snapshoten hämtades (`fetchedAt`), eller
   * `null` om BRF:en aldrig importerats än - i så fall är `fields` alltid
   * tom (ingen jämförelse har kunnat göras, INTE ett fel). Tredje, skilda
   * begreppet utöver `lastCheckedAt`/`lastAppliedAt` - se
   * BrfBolagsverketCompareService.
   */
  remoteFetchedAt?: string | null;
  /**
   * BRF-005E: en REN, härledd förklaring av VARFÖR adressen skiljer sig
   * (t.ex. "troligen förvaltaradress" eller "samma gata, annat husnummer") -
   * eller `null` om inget adressfält skiljer sig. Ett rent UX-lager ovanpå
   * `fields` ovan - påverkar ALDRIG SAME/DIFFERENT-status. Sätts ENDAST av
   * `BrfBolagsverketCompareService`/granskningskön (kräver registeromfattande
   * kontext) - den rena `compareBrfWithBolagsverket()` sätter aldrig detta.
   */
  addressDifferenceExplanation?: AddressDifferenceExplanation | null;
}

function normalizeForCompare(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Fältspecifik EKVIVALENS-normalisering (produktionsverifiering, Brf
 * Antennen 757201-7684): löser ENDAST rena format-/skiftlägesskillnader som
 * "851 04" vs "85104" och "Sundsvall" vs "SUNDSVALL" - INTE en generell
 * normalisering för alla fält. Påverkar bara vilken `status` som beräknas;
 * `localValue`/`remoteValue` som returneras för visning kommer alltid från
 * `normalizeForCompare()` (endast trim), aldrig från dessa funktioner.
 *
 * Medvetet INTE tillagt för `name`/`correspondenceCareOf` - "Brf Antennen"
 * vs "Bostadsrättsföreningen Antennen" och "SBC" vs "C/o Sveriges
 * Bostadsrättscentrum" ska fortsätta klassas DIFFERENT. Ingen fuzzy
 * matchning eller organisationsnamn-expansion byggs.
 */
const EQUALITY_NORMALIZERS: Partial<Record<string, (value: string) => string>> =
  {
    // Ignorerar allt whitespace (inte bara kant-trim) - "851 04" === "85104".
    correspondencePostalCode: (value) => value.replace(/\s+/g, ''),
    // Skiftlägesokänslig - "Sundsvall" === "SUNDSVALL".
    correspondencePostalCity: (value) => value.trim().toLowerCase(),
  };

export function compareField(
  field: string,
  localValue: string | null | undefined,
  remoteValue: string | null | undefined,
): FieldComparison {
  const local = normalizeForCompare(localValue);
  const remote = normalizeForCompare(remoteValue);

  const normalizeForEquality = EQUALITY_NORMALIZERS[field];
  const localForEquality =
    local !== null && normalizeForEquality
      ? normalizeForEquality(local)
      : local;
  const remoteForEquality =
    remote !== null && normalizeForEquality
      ? normalizeForEquality(remote)
      : remote;

  let status: ComparisonStatus;
  if (local === null && remote === null) {
    status = 'BOTH_EMPTY';
  } else if (local === null) {
    status = 'REMOTE_ONLY';
  } else if (remote === null) {
    status = 'LOCAL_ONLY';
  } else if (localForEquality === remoteForEquality) {
    status = 'SAME';
  } else {
    status = 'DIFFERENT';
  }

  return { field, localValue: local, remoteValue: remote, status };
}
