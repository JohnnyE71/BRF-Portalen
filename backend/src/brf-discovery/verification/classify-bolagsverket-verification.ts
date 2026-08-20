import { BolagsverketOrganisation } from '../../bolagsverket/dto/bolagsverket-organisation.dto';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';

export type OrganisationClassificationOutcome =
  'VERIFIED_BRF' | 'NOT_BRF' | 'IDENTITY_CONFLICT';

export interface OrganisationClassification {
  outcome: OrganisationClassificationOutcome;
  /** Rå organisationsform.kod, t.ex. "BRF" - se getOrganisationFormKod. */
  organisationFormKod: string | null;
}

/**
 * Läser den RÅA `organisationsform.kod` (inte bara klartext-strängen som
 * `BolagsverketOrganisation.organisationForm` exponerar) - produktions-
 * verifierat (BRF-004D-B, org.nr 7696211437; återbekräftat BRF-019D) att
 * Bolagsverkets egen kod för en bostadsrättsförening är den bokstavliga
 * strängen "BRF", inte en SCB-sifferkod. Detta är den striktast möjliga,
 * deterministiska kontrollen §2 efterfrågar
 * ("organisationsform.kod === 'BRF'").
 */
export function getOrganisationFormKod(
  raw: Record<string, unknown>,
): string | null {
  const form = raw.organisationsform;
  if (form && typeof form === 'object' && !Array.isArray(form)) {
    const kod = (form as Record<string, unknown>).kod;
    return typeof kod === 'string' ? kod : null;
  }
  return null;
}

/**
 * BRF-019E §1/§2: klassificerar ETT lyckat Bolagsverket-svar (nätverksfel
 * hanteras separat, se BolagsverketCandidateVerificationService). Ren
 * funktion, ingen databas-/nätverksåtkomst.
 *
 * §2 kräver, i denna ordning:
 * 1. Organisationsnumret i svaret (om angivet) matchar exakt det uppslagna -
 *    annars IDENTITY_CONFLICT (ENDAST när fältet faktiskt finns i svaret,
 *    aldrig en gissning när det saknas).
 * 2. organisationsform.kod === "BRF" -> VERIFIED_BRF, annars NOT_BRF.
 */
export function classifyOrganisation(
  requestedOrganisationNumber: string,
  org: BolagsverketOrganisation,
): OrganisationClassification {
  const organisationFormKod = getOrganisationFormKod(org.raw);

  if (
    org.rawOrganisationNumber &&
    normalizeOrgNumberDigits(org.rawOrganisationNumber) !==
      requestedOrganisationNumber
  ) {
    return { outcome: 'IDENTITY_CONFLICT', organisationFormKod };
  }

  return {
    outcome: organisationFormKod === 'BRF' ? 'VERIFIED_BRF' : 'NOT_BRF',
    organisationFormKod,
  };
}
