/**
 * BRF-142 STEG 2 — stabil, deterministisk identitetsnyckel för en
 * styrelseperson INOM en enskild BRF (kombineras alltid med brfId av
 * anroparen, aldrig använd fristående). Gör det möjligt att gruppera samma
 * persons rader över flera årsredovisningar/källor utan att anta att
 * `BoardMember.name` är tecken-för-tecken identiskt vid varje fynd - och
 * utan en global persondatabas (scope är uttryckligen BARA denna BRF, se
 * CLAUDE.md "ingen global persondatabas om det inte behövs").
 *
 * Ren funktion - normaliserar ENDAST ett redan känt namn, ingen databas,
 * ingen gissning. Diakritiska tecken strippas medvetet (t.ex. blir "Åsa"
 * "asa") för robusthet mot små encoding-/OCR-skillnader mellan ett
 * webbcrawl-fynd och en dokumentextraherad rad för samma verkliga person.
 * Implementerad som en explicit kodpunktsjämförelse (Unicode "Combining
 * Diacritical Marks", U+0300-U+036F, kvar efter NFD-dekomposition) istället
 * för en regex-teckenklass - undviker osynliga/svårredigerade literal-tecken
 * i källkoden.
 */
const COMBINING_MARKS_START = 0x0300;
const COMBINING_MARKS_END = 0x036f;

function stripCombiningDiacritics(value: string): string {
  let result = '';
  for (const ch of value) {
    const codePoint = ch.codePointAt(0) ?? 0;
    if (
      codePoint >= COMBINING_MARKS_START &&
      codePoint <= COMBINING_MARKS_END
    ) {
      continue;
    }
    result += ch;
  }
  return result;
}

export function computePersonKey(name: string): string {
  return stripCombiningDiacritics(name.normalize('NFD'))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}
