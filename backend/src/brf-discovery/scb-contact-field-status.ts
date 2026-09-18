/**
 * BRF-023D DEL12: jämförelsestatus för ETT enskilt kontaktfält (telefon
 * ELLER e-post) mot redan lagrade `BrfContact(category=BRF_GENERAL)`-värden
 * för samma BRF. Använder MEDVETET `DIFFERENT_EXISTING_VALUE` istället för
 * "CONFLICT" - en avvikande SCB-uppgift betyder inte automatiskt att den
 * gamla ELLER nya uppgiften är fel (se DEL12/DEL20: "SCB är en källa, inte
 * ensam sanningskälla för kontakt").
 */
export type ScbContactFieldStatus =
  'NEW' | 'EXISTING' | 'DIFFERENT_EXISTING_VALUE' | 'EMPTY' | 'INVALID';

export function classifyContactFieldStatus(params: {
  normalizedValue: string | null;
  isInvalid: boolean;
  existingNormalizedValues: string[];
}): ScbContactFieldStatus {
  const { normalizedValue, isInvalid, existingNormalizedValues } = params;
  if (!normalizedValue) return 'EMPTY';
  if (isInvalid) return 'INVALID';
  if (existingNormalizedValues.includes(normalizedValue)) return 'EXISTING';
  if (existingNormalizedValues.length > 0) return 'DIFFERENT_EXISTING_VALUE';
  return 'NEW';
}
