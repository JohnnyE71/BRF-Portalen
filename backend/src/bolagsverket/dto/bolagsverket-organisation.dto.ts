/**
 * BRF-004D-B: schemat är BEKRÄFTAT mot Bolagsverkets verkliga testmiljö
 * ("accept2", API VärdefullaDatamängder v1) via ett live POST
 * /organisationer-anrop med en riktig Bostadsrättsförening-testidentitet
 * (7164099017). Se `mapping/organisation-mapper.ts` för exakta fältvägar
 * och docs/PROJECT_STATUS.md för det fullständiga verifierade svaret.
 *
 * `BolagsverketRawOrganisation` förblir `Record<string, unknown>` (inte en
 * uttömmande typ) eftersom Bolagsverkets svar kan innehålla fler fält än de
 * vi använder, och enskilda delfält kan sakna uppgift (`fel`-objekt per
 * datakälla) utan att vi vill kräva att TypeScript känner till varenda
 * variant. All tolkning sker i `mapping/organisation-mapper.ts`, som
 * kraschar aldrig på saknade/oväntade fält.
 */
export type BolagsverketRawOrganisation = Record<string, unknown>;

export interface BolagsverketOrganisation {
  /** Alltid satt - det org.nr vi faktiskt slog upp med, inte utläst ur svaret. */
  organisationNumber: string;
  /**
   * Det organisationsnummer själva SVARET påstår sig gälla, om det fältet
   * går att hitta i råsvaret. Skiljs medvetet från `organisationNumber`
   * ovan (som bara ekar frågan) - en avvikelse HÄR är den starkaste
   * maskinella signalen på att fel organisation returnerats (krav #7:
   * identitetskonflikt, aldrig automatisk korrigering).
   */
  rawOrganisationNumber: string | null;
  name: string | null;
  organisationForm: string | null;
  status: string | null;
  registrationDate: string | null;
  careOf: string | null;
  street: string | null;
  postalCode: string | null;
  postalCity: string | null;
  municipality: string | null;
  businessDescription: string | null;
  /** Rådatan bevaras alltid, så inget går förlorat även om mapping missar ett fält. */
  raw: BolagsverketRawOrganisation;
}
