import {
  DocumentType,
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../../generated/prisma/client';

export interface IdentityEvidenceItem {
  type: IdentityEvidenceType;
  /** Kort, strukturerat kompletterande värde (t.ex. det matchade org.numret/årtalet). */
  detail?: string;
}

/**
 * Slår ihop sid- och PDF-nivå-evidens och tar bort EXAKTA dubbletter
 * (samma typ + samma detail, t.ex. om både sidcrawlingen och PDF-
 * inspektionen oberoende av varandra hittar "DOCUMENT_TYPE_MATCH:
 * ANNUAL_REPORT"). Två poster av SAMMA typ med OLIKA detail (t.ex. olika
 * årtal från olika källor) behålls båda - det är genuint olika information,
 * inte en dubblett, och döljer den skillnaden hellre än att gissa vilken
 * som är "rätt".
 */
export function dedupeEvidence(
  evidence: IdentityEvidenceItem[],
): IdentityEvidenceItem[] {
  const seen = new Set<string>();
  const result: IdentityEvidenceItem[] = [];
  for (const item of evidence) {
    const key = `${item.type}:${item.detail ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

export interface PageEvidenceInput {
  hasOrgNumberOnPage: boolean;
  hasBrfNameOnPage: boolean;
  isOwnBrfDomain: boolean;
  suggestedDocumentType?: DocumentType;
  suggestedFiscalYear?: number;
}

/** Bygger evidens från de signaler som redan finns tillgängliga vid
 * sidcrawling (utan att behöva hämta/analysera själva PDF:en). */
export function buildPageEvidence(
  input: PageEvidenceInput,
): IdentityEvidenceItem[] {
  const evidence: IdentityEvidenceItem[] = [];

  if (input.isOwnBrfDomain) {
    evidence.push({ type: IdentityEvidenceType.OFFICIAL_BRF_DOMAIN });
  }
  if (input.hasOrgNumberOnPage) {
    evidence.push({ type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE });
  }
  if (input.hasBrfNameOnPage) {
    evidence.push({ type: IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE });
  }
  if (input.suggestedDocumentType) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      detail: input.suggestedDocumentType,
    });
  }
  if (input.suggestedFiscalYear) {
    evidence.push({
      type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      detail: String(input.suggestedFiscalYear),
    });
  }

  return evidence;
}

/**
 * Deterministisk identitetsbedömning utifrån ALL insamlad evidens (sid- och
 * PDF-nivå kombinerat). Ingen AI/LLM. Reglerna är medvetet konservativa -
 * "precision är viktigare än recall" (BRF-004B): en konflikt slår alltid
 * igenom oavsett hur många positiva signaler som också finns.
 *
 * VERY_HIGH  - org.nr bekräftat I SJÄLVA DOKUMENTET (eller i en STRUKTURERAD
 *              enskild-tenant-källa, t.ex. SBC:s config-API) + dokumenttyp
 *              + årtal.
 * HIGH       - org.nr bekräftat i dokumentet/strukturerad källa (även utan
 *              typ/år), ELLER officiell BRF-domän + exakt namn (i dokument,
 *              strukturerad källa eller på sidan) + dokumenttyp/år matchar.
 * MEDIUM     - officiell domän + exakt namn, men utan typ/år-bekräftelse,
 *              ELLER ett org.nr hittat enbart på KÄLLSIDAN (inte i själva
 *              dokumentet - svagare signal, sidan kan nämna flera BRF:er).
 * LOW        - endast svaga signaler (t.ex. bara filnamn/länktext).
 * CONFLICT   - ett ANNAT giltigt org.nr hittades i dokumentet där BRF:ens
 *              eget förväntades - importeras ALDRIG automatiskt oavsett
 *              övriga signaler.
 */
export function computeIdentityConfidence(
  evidence: IdentityEvidenceItem[],
): IdentityConfidence {
  const has = (type: IdentityEvidenceType) =>
    evidence.some((e) => e.type === type);

  if (has(IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT)) {
    return IdentityConfidence.CONFLICT;
  }

  // BRF-020A3: ett org.nr hämtat från en STRUKTURERAD, enskild-tenant-källa
  // (t.ex. SBC:s publika config-API, som returnerar exakt en förenings data
  // per anrop) har inte samma svaghet som "org.nr någonstans på en fritext-
  // sida" (som kan nämna flera BRF:er) - det räknas därför på samma
  // tillitsnivå som ORGANISATION_NUMBER_IN_DOCUMENT, inte ORGANISATION_
  // NUMBER_ON_PAGE.
  const orgInDocument =
    has(IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT) ||
    has(IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER);
  const orgOnPage = has(IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE);
  const nameInDocument =
    has(IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT) ||
    has(IdentityEvidenceType.STRUCTURED_NAME_MATCH);
  const nameOnPage = has(IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE);
  const officialDomain =
    has(IdentityEvidenceType.OFFICIAL_BRF_DOMAIN) ||
    has(IdentityEvidenceType.OFFICIAL_MANAGER_DOMAIN);
  const typeMatch = has(IdentityEvidenceType.DOCUMENT_TYPE_MATCH);
  const yearMatch = has(IdentityEvidenceType.DOCUMENT_YEAR_MATCH);

  if (orgInDocument && typeMatch && yearMatch) {
    return IdentityConfidence.VERY_HIGH;
  }
  if (orgInDocument) {
    return IdentityConfidence.HIGH;
  }
  if (
    officialDomain &&
    (nameInDocument || nameOnPage) &&
    (typeMatch || yearMatch)
  ) {
    return IdentityConfidence.HIGH;
  }
  if (officialDomain && (nameInDocument || nameOnPage)) {
    return IdentityConfidence.MEDIUM;
  }
  if (orgOnPage) {
    return IdentityConfidence.MEDIUM;
  }
  return IdentityConfidence.LOW;
}
