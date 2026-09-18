/**
 * BRF-050B DEL 1/3: TV-/bredbandsankarord + en Unicode-säker (å/ä/ö-medveten)
 * ordgränsmatchning - delad mellan `tv-broadband-observation-finder.ts`
 * (identifierar OM en mening är TV/bredband-relevant) och
 * `tv-broadband-field-proposal.ts` (behöver veta VAR i meningen det SISTA
 * ankarordet slutar för att kunna anchora kostnadsbeloppssökningen till
 * texten som faktiskt hör till just DEN tjänsten - se DEL 1/3:s rotorsak:
 * ett fönster som råkar innehålla FLERA kostnadsrader, t.ex.
 * "Kabel-TV 54 283 88 443 Bredband 168 433 125 148", fick tidigare av
 * misstag Kabel-TV:s belopp om sökningen inte var förankrad till rätt
 * etikett). Extraherad hit (från observation-finder.ts, oförändrad logik)
 * för att undvika en cirkulär import mellan de två filerna.
 */

export const TV_TERMS = ['tv', 'kabel-tv', 'kabeltv', 'digital-tv'];
export const BROADBAND_TERMS = [
  'bredband',
  'bredbandsavtal',
  'internet',
  'internetanslutning',
  'fiber',
  'fiberanslutning',
  'fibernät',
];
export const ANCHOR_TERMS = [...TV_TERMS, ...BROADBAND_TERMS];

const SWEDISH_WORD_CHARS = 'a-zA-ZåäöÅÄÖ0-9_';
const LEFT_BOUNDARY = `(?<![${SWEDISH_WORD_CHARS}])`;
const RIGHT_BOUNDARY = `(?![${SWEDISH_WORD_CHARS}])`;

function escapeRegExp(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function anchorPattern(term: string, flags: string): RegExp {
  const strictRightBoundary = term.length <= 3 && !term.includes(' ');
  return new RegExp(
    `${LEFT_BOUNDARY}${escapeRegExp(term)}${strictRightBoundary ? RIGHT_BOUNDARY : ''}`,
    flags,
  );
}

export function wordSafeIncludes(haystack: string, keyword: string): boolean {
  return anchorPattern(keyword, 'i').test(haystack);
}

/**
 * DEL 3: slutpositionen (index EFTER sista tecknet) för den SISTA träffen
 * av NÅGOT ankarord i texten, eller -1 om inget hittades. Används för att
 * anchora efterföljande sökningar (t.ex. kostnadsbelopp) till texten som
 * följer EFTER det ankarord den faktiskt hör till, istället för att söka
 * blint i hela (potentiellt flera-kostnadsrader-breda) textenheten.
 */
export function lastAnchorTermEndIndex(
  sentence: string,
  terms: string[] = ANCHOR_TERMS,
): number {
  let lastEnd = -1;
  for (const term of terms) {
    const pattern = anchorPattern(term, 'gi');
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(sentence)) !== null) {
      const end = match.index + match[0].length;
      if (end > lastEnd) lastEnd = end;
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return lastEnd;
}
