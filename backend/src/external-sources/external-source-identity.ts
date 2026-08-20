import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../generated/prisma/client';
import {
  dedupeEvidence,
  IdentityEvidenceItem,
} from '../document-discovery/providers/identity';
import {
  findOrgNumbersInText,
  normalizeOrgNumberDigits,
  orgNumbersMatch,
} from '../document-discovery/providers/org-number-match';

/**
 * Identitetskontroll för en ALLMÄN extern sida (BRF:ens egen webbplats,
 * förvaltarsida, mäklarsida) - motsvarigheten till
 * document-discovery/providers/identity.ts, men utan de dokumentspecifika
 * signalerna (typ/årtal). Återanvänder samma org.nr-sökning/Luhn-kontroll
 * och samma `IdentityEvidenceItem`/`dedupeEvidence` istället för en parallell
 * kopia.
 *
 * Var STRIKT (sprintkrav): en sida kopplas ALDRIG bara för att namnet
 * "liknar" - bara en EXAKT substräng-träff (efter trim/lowercase) räknas
 * som namn-evidens, aldrig fuzzy-matchning.
 */

const MIN_MATCHABLE_TEXT_LENGTH = 3;

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Exakt (inte fuzzy) substräng-träff, case-/whitespace-okänslig. */
export function hasExactSubstringMatch(
  haystack: string,
  needle: string | null | undefined,
): boolean {
  if (!needle) return false;
  const normalizedNeedle = normalize(needle);
  if (normalizedNeedle.length < MIN_MATCHABLE_TEXT_LENGTH) return false;
  return normalize(haystack).includes(normalizedNeedle);
}

export interface ExternalSourcePageIdentityInput {
  brfName: string;
  organisationNumber: string | null;
  /** BRF:ens korrespondensadress (gata) - inte fastighetsadress, se Brf-schemakommentaren. */
  correspondenceStreet: string | null;
  municipality: string | null;
  pageText: string;
  /** True för kind=BRF_WEBSITE när url-värdnamnet matchar Brf.website. */
  isOwnBrfDomain: boolean;
}

/**
 * Bygger evidens från EN hämtad sidas text. Ingen AI/fuzzy-gissning - bara
 * additiva, deterministiska signaler (samma stil som buildPageEvidence).
 */
export function buildExternalSourcePageEvidence(
  input: ExternalSourcePageIdentityInput,
): IdentityEvidenceItem[] {
  const evidence: IdentityEvidenceItem[] = [];

  const foundOrgNumbers = findOrgNumbersInText(input.pageText);
  const ownNormalized = input.organisationNumber
    ? normalizeOrgNumberDigits(input.organisationNumber)
    : null;
  const ownOrgMatch = ownNormalized
    ? foundOrgNumbers.find((o) => orgNumbersMatch(o.normalized, ownNormalized))
    : undefined;
  const conflictingOrg = foundOrgNumbers.find(
    (o) => !ownNormalized || !orgNumbersMatch(o.normalized, ownNormalized),
  );

  if (ownOrgMatch) {
    evidence.push({
      type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE,
      detail: ownOrgMatch.formatted,
    });
  }

  const nameMatch = hasExactSubstringMatch(input.pageText, input.brfName);
  if (nameMatch) {
    evidence.push({ type: IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE });
  }

  // "fel BRF med liknande namn" - namnet stämmer men sidans ENDA hittade
  // org.nr är ett ANNAT giltigt org.nr än BRF:ens eget. Detta slår igenom
  // oavsett övriga signaler (se computeExternalSourceIdentityConfidence).
  if (nameMatch && !ownOrgMatch && conflictingOrg) {
    evidence.push({
      type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
      detail: conflictingOrg.formatted,
    });
  }

  if (input.isOwnBrfDomain) {
    evidence.push({ type: IdentityEvidenceType.OFFICIAL_BRF_DOMAIN });
  }

  const addressMatch = hasExactSubstringMatch(
    input.pageText,
    input.correspondenceStreet,
  );
  if (addressMatch) {
    evidence.push({ type: IdentityEvidenceType.ADDRESS_MATCH_ON_PAGE });
  }

  const municipalityMatch = hasExactSubstringMatch(
    input.pageText,
    input.municipality,
  );
  if (nameMatch && municipalityMatch) {
    evidence.push({
      type: IdentityEvidenceType.NAME_AND_MUNICIPALITY_MATCH_ON_PAGE,
    });
  }

  return dedupeEvidence(evidence);
}

/**
 * Deterministisk identitetsbedömning, samma konservativa stil som
 * computeIdentityConfidence (dokument) - en konflikt slår alltid igenom.
 *
 * VERY_HIGH - org.nr bekräftat på sidan (starkast möjliga generella signal
 *             för en allmän webbsida - det finns ingen "i själva dokumentet"-
 *             distinktion att kräva utöver här).
 * HIGH      - exakt namn + adress matchar ("stark evidens" i sprintspecen),
 *             ELLER känd egen domän (Brf.website) + exakt namn bekräftat.
 * MEDIUM    - namn + kommun matchar, ELLER känd egen domän utan ytterligare
 *             bekräftelse på sidan (svagare - se sprintspecens exempel på
 *             "svagare signal").
 * LOW       - inga eller enbart otillräckliga signaler.
 * CONFLICT  - ett ANNAT giltigt org.nr hittades där BRF:ens eget förväntades
 *             - importeras/godkänns ALDRIG automatiskt oavsett övrigt.
 */
export function computeExternalSourceIdentityConfidence(
  evidence: IdentityEvidenceItem[],
): IdentityConfidence {
  const has = (type: IdentityEvidenceType) =>
    evidence.some((e) => e.type === type);

  if (has(IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT)) {
    return IdentityConfidence.CONFLICT;
  }

  const orgOnPage = has(IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE);
  if (orgOnPage) {
    return IdentityConfidence.VERY_HIGH;
  }

  const nameOnPage = has(IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE);
  const addressMatch = has(IdentityEvidenceType.ADDRESS_MATCH_ON_PAGE);
  const officialDomain =
    has(IdentityEvidenceType.OFFICIAL_BRF_DOMAIN) ||
    has(IdentityEvidenceType.OFFICIAL_MANAGER_DOMAIN);

  if (nameOnPage && addressMatch) {
    return IdentityConfidence.HIGH;
  }
  if (officialDomain && nameOnPage) {
    return IdentityConfidence.HIGH;
  }

  const nameAndMunicipality = has(
    IdentityEvidenceType.NAME_AND_MUNICIPALITY_MATCH_ON_PAGE,
  );
  if (nameAndMunicipality || officialDomain) {
    return IdentityConfidence.MEDIUM;
  }

  return IdentityConfidence.LOW;
}
