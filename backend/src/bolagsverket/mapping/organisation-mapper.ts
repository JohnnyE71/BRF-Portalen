import {
  BolagsverketOrganisation,
  BolagsverketRawOrganisation,
} from '../dto/bolagsverket-organisation.dto';

/**
 * BRF-004D-B: fältvägarna nedan är BEKRÄFTADE mot Bolagsverkets verkliga
 * testmiljö ("accept2", API VärdefullaDatamängder v1) - ett live POST
 * /organisationer-anrop mot testidentiteten 7164099017 (en riktig
 * Bostadsrättsförening-testpost) returnerade exakt denna struktur. Detta är
 * INTE längre gissningar - se docs/PROJECT_STATUS.md för det verifierade
 * svaret. Fortfarande defensiv (kraschar aldrig, returnerar null för
 * saknade/oväntade fält) eftersom produktionsmiljön inte testats än och
 * enskilda datakällor (Bolagsverket/SCB) kan sakna uppgift för ett visst
 * fält (`fel`-objektet i respektive delfält, inte djupt inspekterat här).
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  return null;
}

/** Läser `.klartext` ur ett {kod, klartext, dataproducent, fel}-format. */
function klartext(value: unknown): string | null {
  const rec = asRecord(value);
  return rec ? textOrNull(rec.klartext) : null;
}

/**
 * KORRIGERAD (produktionsverifiering, org.nr 7696211437): `verksamOrganisation`
 * används INTE längre för att härleda registreringsstatus. Skälet är
 * bekräftat med ett verkligt produktionssvar: en fullt registrerad,
 * fungerande BRF (Bostadsrättsföreningen Dalen nr 26) hade
 * `verksamOrganisation.kod = "NEJ"` samtidigt som `avregistreradOrganisation`
 * var `null` (dvs. INTE avregistrerad hos Bolagsverket). `verksamOrganisation`
 * är enligt API-schemats egen beskrivning ("Indicates if the organisation is
 * active") SCB:s ekonomiska aktivitetsindikator - ett annat begrepp än
 * Bolagsverkets registreringsstatus, och "NEJ" betyder INTE att föreningen
 * har upphört. Att mappa det till "Inaktiv" var därför missvisande.
 *
 * Status härleds nu ENDAST från fält som faktiskt beskriver
 * avregistrering/registreringsstatus hos Bolagsverket:
 * - Avregistrerad (avregistreradOrganisation satt): returnerar en tydlig
 *   text baserad på avregistreringsorsak.
 * - Inte avregistrerad: returnerar `null` (okänd/ej fastställd status) -
 *   INTE en gissning som "Aktiv", eftersom API-kontraktet inte uttryckligen
 *   stödjer den slutsatsen.
 *
 * `verksamOrganisation` finns kvar oförändrat i `raw` (rådata/DTO) för den
 * dag semantiken blir fullt verifierad och ett separat, tydligt märkt fält
 * (INTE "status") kan införas för SCB:s aktivitetsindikator.
 */
function deriveStatus(raw: BolagsverketRawOrganisation): string | null {
  if (asRecord(raw.avregistreradOrganisation)) {
    return klartext(raw.avregistreringsorsak) ?? 'Avregistrerad';
  }
  return null;
}

/** organisationsnamn.organisationsnamnLista är en lista - tar den första posten. */
function deriveName(raw: BolagsverketRawOrganisation): string | null {
  const lista = asRecord(raw.organisationsnamn)?.organisationsnamnLista;
  if (!Array.isArray(lista) || lista.length === 0) return null;
  return textOrNull(asRecord(lista[0])?.namn);
}

export function mapBolagsverketOrganisation(
  organisationNumber: string,
  raw: BolagsverketRawOrganisation,
): BolagsverketOrganisation {
  const postadress = asRecord(asRecord(raw.postadressOrganisation)?.postadress);

  return {
    organisationNumber,
    rawOrganisationNumber: textOrNull(
      asRecord(raw.organisationsidentitet)?.identitetsbeteckning,
    ),
    name: deriveName(raw),
    organisationForm: klartext(raw.organisationsform),
    status: deriveStatus(raw),
    registrationDate: textOrNull(
      asRecord(raw.organisationsdatum)?.registreringsdatum,
    ),
    careOf: textOrNull(postadress?.coAdress),
    street: textOrNull(postadress?.utdelningsadress),
    postalCode: textOrNull(postadress?.postnummer),
    postalCity: textOrNull(postadress?.postort),
    // Bekräftat: detta API returnerar ingen kommun-uppgift för organisationen
    // (varken på organisationen eller adressen) - alltid null, inte en gissning.
    municipality: null,
    businessDescription: textOrNull(
      asRecord(raw.verksamhetsbeskrivning)?.beskrivning,
    ),
    raw,
  };
}
