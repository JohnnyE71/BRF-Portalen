import { IdentityEvidenceType } from '../../../generated/prisma/client';
import { IdentityEvidenceItem } from './identity';

/**
 * BRF-020A3: bygger identitetsevidens från SBC:s STRUKTURERADE, publika
 * config-API (configs/{slug}) - INTE fritext på en skrapad sida. Samma
 * konservativa princip som external-source-identity.ts/candidate-scoring.ts:
 * exakt matchning (efter normalisering), ingen fuzzy-matchning, och ett
 * avvikande org.nr slår ALLTID igenom som konflikt oavsett övriga signaler.
 */

function normalizeOrgNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/[^0-9]/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

function normalizeName(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed : null;
}

export interface SbcIdentityInput {
  /** BRF:ens lokala, kända uppgifter (Brf-tabellen). */
  brfName: string;
  brfOrganisationNumber: string | null;
  /** SBC config-API:ets summary.clientInfo-fält för samma tenant. */
  sbcClientName: string | null;
  sbcOrganisationNumber: string | null;
  /**
   * True om denna SBC-sida nåddes genom att följa BRF:ens EGET, redan kända
   * `Brf.website`-fält (dvs. föreningen/förvaltaren har själva angett denna
   * väg dit) - inte genom en gissning/sökning.
   */
  reachedViaOwnBrfWebsite: boolean;
}

export interface SbcIdentityResult {
  evidence: IdentityEvidenceItem[];
  /** True om ett annat giltigt org.nr hittades - identitet får ALDRIG godkännas i detta läge. */
  hasConflict: boolean;
}

export function buildSbcIdentityEvidence(
  input: SbcIdentityInput,
): SbcIdentityResult {
  const evidence: IdentityEvidenceItem[] = [];

  const localOrg = normalizeOrgNumber(input.brfOrganisationNumber);
  const sbcOrg = normalizeOrgNumber(input.sbcOrganisationNumber);
  let hasConflict = false;

  if (localOrg && sbcOrg) {
    if (localOrg === sbcOrg) {
      evidence.push({
        type: IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER,
        detail: input.sbcOrganisationNumber ?? undefined,
      });
    } else {
      hasConflict = true;
      evidence.push({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
        detail: input.sbcOrganisationNumber ?? undefined,
      });
    }
  }

  const localName = normalizeName(input.brfName);
  const sbcName = normalizeName(input.sbcClientName);
  if (localName && sbcName && localName === sbcName) {
    evidence.push({ type: IdentityEvidenceType.STRUCTURED_NAME_MATCH });
  }

  if (input.reachedViaOwnBrfWebsite) {
    evidence.push({ type: IdentityEvidenceType.OFFICIAL_BRF_DOMAIN });
  }

  return { evidence, hasConflict };
}
