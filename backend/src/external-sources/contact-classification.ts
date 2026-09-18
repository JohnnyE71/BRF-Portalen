import { BoardRole } from '../../generated/prisma/client';

/**
 * BRF-021C DEL 8: deterministisk klassificering av en E-POSTADRESS i tre
 * kategorier - GENERAL (föreningens allmänna brevlåda), ROLE (en
 * rollbaserad brevlåda som "ordforande@brf.se" - INGEN specifik person) och
 * UNCLASSIFIED (varken av de ovan - t.ex. en persons eget för- och
 * efternamn i adressen). UNCLASSIFIED gissas ALDRIG till PERSON här -
 * personkoppling kräver att källan SJÄLV samlokaliserar adressen med ett
 * namn (se board-contact-extractor.ts's samlokaliseringsregel), inte att
 * lokaldelen "råkar se personlig ut".
 *
 * Ren, regelbaserad textmatchning på lokaldelen (delen före '@') - ingen
 * AI/fuzzy-gissning, samma stil som roleFromText() i board-contact-
 * extractor.ts. Skiljande tecken (punkt/bindestreck/understreck) tas bort
 * före matchning så "ordf.orande@", "ordf-orande@" m.fl. varianter också
 * fångas.
 */

export type EmailClassification =
  | { category: 'GENERAL' }
  | { category: 'ROLE'; role: BoardRole }
  | { category: 'UNCLASSIFIED' };

const GENERAL_LOCAL_PART_WORDS = [
  'styrelsen',
  'styrelse',
  'info',
  'kontakt',
  'brf',
  'forening',
  'foreningen',
  'reception',
  'expedition',
  'admin',
];

// Ordning spelar roll: "vice ordförande" måste testas FÖRE "ordförande" -
// annars matchar den kortare ordföranderegexen redan inuti "viceordforande".
// Teckenklassen [oö0] täcker BÅDE e-postens lokaldel (som typiskt skriver
// om å/ä/ö till o/a/o, t.ex. "ordforande@") OCH fri svensk text i
// classifyPhoneByNearbyText (som skriver "ordförande" med riktigt ö).
const ROLE_LOCAL_PART_PATTERNS: { pattern: RegExp; role: BoardRole }[] = [
  { pattern: /vice ?ordf[oö0]rande/, role: BoardRole.VICE_ORDFORANDE },
  { pattern: /ordf[oö0]rande/, role: BoardRole.ORDFORANDE },
  { pattern: /kass[oö0]r/, role: BoardRole.KASSOR },
  { pattern: /sekreterare/, role: BoardRole.SEKRETERARE },
  { pattern: /suppleant/, role: BoardRole.SUPPLEANT },
  { pattern: /ledamot/, role: BoardRole.LEDAMOT },
  { pattern: /revisor/, role: BoardRole.REVISOR },
  { pattern: /valberedning/, role: BoardRole.VALBEREDNING },
];

function localPartOf(email: string): string {
  const at = email.indexOf('@');
  const raw = at === -1 ? email : email.slice(0, at);
  return raw.toLowerCase().replace(/[._-]/g, '');
}

export function classifyEmailAddress(email: string): EmailClassification {
  const localPart = localPartOf(email);

  for (const { pattern, role } of ROLE_LOCAL_PART_PATTERNS) {
    if (pattern.test(localPart)) return { category: 'ROLE', role };
  }
  if (GENERAL_LOCAL_PART_WORDS.some((word) => localPart.includes(word))) {
    return { category: 'GENERAL' };
  }
  return { category: 'UNCLASSIFIED' };
}

/**
 * Samma rollordslista, men tillämpad på fri text i NÄRHETEN av ett funnet
 * telefonnummer (telefonnummer har ingen "lokaldel" att klassificera från) -
 * t.ex. blockets `label` ("Ordförande") eller en kort omgivande textrad
 * ("Ordförande: 070-123 45 67"). `nearbyText` ska vara textinnehållet i
 * SAMMA block som telefonnumret hittades i - aldrig hela sidan (samma
 * samlokaliseringsprincip som DEL 8).
 */
export function classifyPhoneByNearbyText(
  nearbyText: string,
): EmailClassification {
  const normalized = nearbyText.toLowerCase();
  for (const { pattern, role } of ROLE_LOCAL_PART_PATTERNS) {
    if (pattern.test(normalized.replace(/[._-]/g, ''))) {
      return { category: 'ROLE', role };
    }
  }
  if (
    GENERAL_LOCAL_PART_WORDS.some((word) => normalized.includes(word)) ||
    /telefon|tel\.?:|kontakta/.test(normalized)
  ) {
    return { category: 'GENERAL' };
  }
  return { category: 'UNCLASSIFIED' };
}
