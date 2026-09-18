/**
 * BRF-023C2 DEL 4: en GENERELL, ren funktion som klassificerar varför en
 * organisation är `PORTAL_ONLY` eller `CANDIDATE_ONLY` (dvs. varför dess
 * organisationsnummer inte ingår i den aktuella, filtrerade SCB-
 * populationen för en kommun) - UTESLUTANDE från verifierade attribut från
 * en riktig SCB-uppslagning. INGEN BRF-specifik specialkod (inget "om
 * namnet är Timmerbyn..."), INGEN gissning - varje utfall är direkt
 * härlett från ett eller flera konkreta, jämförbara fält.
 *
 * Samma funktion används för BÅDA riktningarna (PORTAL_ONLY och
 * CANDIDATE_ONLY) - klassificeringen bryr sig inte om varifrån
 * organisationsnumret kom (en `Brf`-rad eller en `BrfCandidate`-rad),
 * bara om VARFÖR SCB:s filter (Företagsstatus=1 + Registreringsstatus=1 +
 * Juridisk form=53 + SätesKommun=vald kommun) inte träffade den.
 */

export type PopulationDiscrepancyReasonCode =
  | 'DIFFERENT_MUNICIPALITY'
  | 'INACTIVE'
  | 'NOT_REGISTERED'
  | 'WRONG_LEGAL_FORM'
  | 'ORG_NUMBER_MISMATCH'
  | 'NOT_FOUND_IN_SCB'
  | 'SOURCE_DATA_CONFLICT'
  | 'UNKNOWN';

export interface PopulationDiscrepancyClassification {
  reasonCode: PopulationDiscrepancyReasonCode;
  /** Kort, användarvänlig svensk etikett - t.ex. "Annan säteskommun". */
  reason: string;
  /** Konkret, källbelagd detalj - t.ex. "SCB anger Malung (2023)". ALDRIG en gissning. */
  detail: string;
}

/** BRF-023B DEL 4: samma verifierade, fasta filter som ScbBusinessRegistryPopulationProvider redan använder - ändras inte här. */
const REQUIRED_JURIDISK_FORM_KOD = '53';
const REQUIRED_FORETAGSSTATUS_KOD = '1';
const REQUIRED_REGISTRERINGSSTATUS_KOD = '1';

/**
 * Minsta, redan trimmade/normaliserade SCB-fält en riktig
 * `hamtaforetag`-post ger (se `mapScbRow`/BRF-023B) - `null` betyder att
 * fältet saknades/inte kunde tolkas i SCB:s svar, INTE att det är "tomt"
 * i någon annan mening.
 */
export interface ScbOrgLookupResult {
  /** SCB:s EGET normaliserade org.nr för den funna posten - jämförs mot det efterfrågade för att upptäcka en uppslagsintegritetsavvikelse (ORG_NUMBER_MISMATCH). */
  scbOrganisationNumber: string;
  name: string | null;
  foretagsstatusKod: string | null;
  foretagsstatus: string | null;
  registreringsstatusKod: string | null;
  registreringsstatus: string | null;
  juridiskFormKod: string | null;
  juridiskForm: string | null;
  sateskommunKod: string | null;
  sateskommun: string | null;
  sateslanKod: string | null;
  sateslan: string | null;
  postort: string | null;
  registreringsdatum: string | null;
}

export interface ClassifyPopulationDiscrepancyInput {
  /** Det organisationsnummer utredningen gäller (portalens/kandidatens, redan normaliserat till 10 siffror). */
  requestedOrganisationNumber: string;
  /** Kommunen coverage-analysen gäller (kod), t.ex. "1882". */
  expectedMunicipalityCode: string;
  expectedMunicipalityName: string;
  /** `null` = SCB:s uppslagning gav noll träffar (organisationen hittades inte alls). */
  scbResult: ScbOrgLookupResult | null;
}

/**
 * DEL 4: deterministisk, prioriterad klassificering - kontrollerna körs i
 * en FAST ordning (uppslagsintegritet → juridisk form → säteskommun →
 * registreringsstatus → företagsstatus → övrigt) så att exakt EN orsak
 * alltid rapporteras, aldrig flera motstridiga. `SOURCE_DATA_CONFLICT`
 * täcker det osannolika fallet att organisationen enligt SCB FAKTISKT
 * uppfyller alla fyra filterkriterierna men ändå inte förekom i den
 * separat hämtade kommun-populationen - ett tecken på en möjlig
 * inkonsekvens mellan två separata SCB-anrop, inte en förklarad
 * affärsorsak.
 */
export function classifyPopulationDiscrepancy(
  input: ClassifyPopulationDiscrepancyInput,
): PopulationDiscrepancyClassification {
  const {
    requestedOrganisationNumber,
    expectedMunicipalityCode,
    expectedMunicipalityName,
    scbResult,
  } = input;

  if (!scbResult) {
    return {
      reasonCode: 'NOT_FOUND_IN_SCB',
      reason: 'Hittades inte hos SCB',
      detail: `SCB Företagsregister har ingen post för organisationsnummer ${requestedOrganisationNumber}.`,
    };
  }

  if (scbResult.scbOrganisationNumber !== requestedOrganisationNumber) {
    return {
      reasonCode: 'ORG_NUMBER_MISMATCH',
      reason: 'Organisationsnummer stämmer inte överens',
      detail: `Efterfrågat ${requestedOrganisationNumber}, men SCB:s svar avsåg ${scbResult.scbOrganisationNumber}.`,
    };
  }

  if (
    scbResult.juridiskFormKod !== null &&
    scbResult.juridiskFormKod !== REQUIRED_JURIDISK_FORM_KOD
  ) {
    return {
      reasonCode: 'WRONG_LEGAL_FORM',
      reason: 'Annan juridisk form',
      detail: `SCB anger juridisk form "${scbResult.juridiskForm ?? scbResult.juridiskFormKod}" (kod ${scbResult.juridiskFormKod}), inte Bostadsrättsförening (53).`,
    };
  }

  if (
    scbResult.sateskommunKod !== null &&
    scbResult.sateskommunKod !== expectedMunicipalityCode
  ) {
    return {
      reasonCode: 'DIFFERENT_MUNICIPALITY',
      reason: 'Annan säteskommun',
      detail: `SCB anger säteskommun ${scbResult.sateskommun ?? 'okänd'} (${scbResult.sateskommunKod}), inte ${expectedMunicipalityName} (${expectedMunicipalityCode}).`,
    };
  }

  if (
    scbResult.registreringsstatusKod !== null &&
    scbResult.registreringsstatusKod !== REQUIRED_REGISTRERINGSSTATUS_KOD
  ) {
    return {
      reasonCode: 'NOT_REGISTERED',
      reason: 'Inte registrerad hos Skatteverket',
      detail: `SCB anger registreringsstatus "${scbResult.registreringsstatus ?? scbResult.registreringsstatusKod}" (kod ${scbResult.registreringsstatusKod}).`,
    };
  }

  if (
    scbResult.foretagsstatusKod !== null &&
    scbResult.foretagsstatusKod !== REQUIRED_FORETAGSSTATUS_KOD
  ) {
    return {
      reasonCode: 'INACTIVE',
      reason: 'Inte längre verksam',
      detail: `SCB anger företagsstatus "${scbResult.foretagsstatus ?? scbResult.foretagsstatusKod}" (kod ${scbResult.foretagsstatusKod}).`,
    };
  }

  if (
    scbResult.foretagsstatusKod === REQUIRED_FORETAGSSTATUS_KOD &&
    scbResult.registreringsstatusKod === REQUIRED_REGISTRERINGSSTATUS_KOD &&
    scbResult.juridiskFormKod === REQUIRED_JURIDISK_FORM_KOD &&
    scbResult.sateskommunKod === expectedMunicipalityCode
  ) {
    return {
      reasonCode: 'SOURCE_DATA_CONFLICT',
      reason: 'Motstridiga SCB-svar',
      detail:
        'Organisationen uppfyller enligt denna uppslagning samtliga filterkriterier (verksam, registrerad, rätt juridisk form och säteskommun), men ingick ändå inte i den separat hämtade kommun-populationen. Kräver manuell utredning.',
    };
  }

  return {
    reasonCode: 'UNKNOWN',
    reason: 'Orsak ej fastställd',
    detail:
      'Tillgänglig SCB-data räckte inte för att entydigt fastställa orsaken.',
  };
}
