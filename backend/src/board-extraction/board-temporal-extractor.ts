/**
 * BRF-120D — extraktion av en styrelsepersons period (startDate/endDate)
 * och notering ur en årsredovisnings styrelseavsnitt.
 *
 * Kräver ALDRIG specifika kolumnrubriker ("Från"/"Till"/"Notering") - ett
 * dokument kan uttrycka samma information på flera sätt:
 *
 *  A) TABELL utan rubrikberoende: ett eller två datum står DIREKT efter
 *     "Namn Roll" (positionellt, se `extractPositionalTemporalTail()`) -
 *     fungerar oavsett vad tabellens kolumner faktiskt heter, eftersom
 *     ingen rubriktext någonsin läses - bara POSITIONEN (direkt efter
 *     rollordet) avgör.
 *  B) LÖPTEXT: "NAMN ... sedan DATUM", "NAMN ... avgick/avgått/utträdde ...
 *     DATUM", "NAMN ... tillträdde ... DATUM" (se
 *     `extractProseTemporalInfo()`) - namn-ankrat, ingen tabell krävs alls.
 *
 * Endast FULLSTÄNDIGA, kalendermässigt giltiga datum (ÅÅÅÅ-MM-DD,
 * DD/M(M) ÅÅÅÅ, DD månad ÅÅÅÅ) normaliseras och lagras. Ett bart årtal
 * ("2024") eller "månad ÅÅÅÅ" ("maj 2024") omvandlas ALDRIG till ett
 * gissat datum - `parseFlexibleDate()` returnerar då `null`, och den
 * ursprungliga texten bevaras i stället oförändrad i `note`/evidensen.
 */

export interface TemporalInfo {
  startDate: string | null;
  endDate: string | null;
  note: string | null;
}

const MONTH_NAMES: Record<string, number> = {
  januari: 1,
  februari: 2,
  mars: 3,
  april: 4,
  maj: 5,
  juni: 6,
  juli: 7,
  augusti: 8,
  september: 9,
  oktober: 10,
  november: 11,
  december: 12,
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Kalendervalidering via ett Date-rundturstest - avvisar t.ex. 2024-02-30. */
function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Normaliserar EN redan hittad, fullständig datumsträng till YYYY-MM-DD.
 * Returnerar `null` (ALDRIG en gissning) om strängen inte är ett
 * kalendermässigt giltigt, fullständigt datum.
 */
export function parseFlexibleDate(raw: string): string | null {
  const s = raw.trim().replace(/\.$/, '');

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    return isValidCalendarDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }

  m = /^(\d{1,2})\/(\d{1,2})[ -](\d{4})$/.exec(s);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = Number(m[3]);
    return isValidCalendarDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }

  m = /^(\d{1,2})\s+([a-zA-ZåäöÅÄÖ]+)\s+(\d{4})$/.exec(s);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_NAMES[m[2].toLowerCase()];
    const y = Number(m[3]);
    if (!mo) return null;
    return isValidCalendarDate(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }

  return null;
}

const DATE_TOKEN_SOURCE =
  '\\d{4}-\\d{1,2}-\\d{1,2}\\.?|\\d{1,2}/\\d{1,2}[ -]\\d{4}|\\d{1,2}\\s+(?:januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december)\\s+\\d{4}';
const LEADING_DATE_TOKEN = new RegExp(`^(${DATE_TOKEN_SOURCE})`, 'i');

function normalizeNote(raw: string): string | null {
  const trimmed = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-–:.,]+\s*/, '')
    .replace(/[-–:.,\s]+$/, (tail) => (tail.includes('.') ? '.' : ''));
  if (!trimmed) return null;
  // Säkerhetsgräns - om gränsberäkningen för svansen skulle vara för
  // generös ska en enstaka felberäkning aldrig svälja in flera stycken.
  return trimmed.slice(0, 300);
}

/**
 * A) Positionell tabelltolkning - används DIREKT efter ett redan
 * lokaliserat "Namn Roll"-fynd. `tailStart` är fyndets slutposition i
 * `text`, `tailEnd` är en redan beräknad bortre gräns (typiskt nästa
 * persons fyndstart, eller sektionens slut). Konsumerar 0-2 giltiga datum
 * i följd, därefter blir resten av svansen `note`. Inget rubrikord läses
 * någonsin - bara positionen avgör.
 */
export function extractPositionalTemporalTail(
  text: string,
  tailStart: number,
  tailEnd: number,
): TemporalInfo {
  let cursor = tailStart;
  const hardEnd = Math.min(Math.max(tailEnd, tailStart), text.length);

  const consumeOneDate = (): string | null => {
    const rest = text.slice(cursor, hardEnd);
    const leadingWs = /^[ \t]*/.exec(rest)![0];
    const afterWs = rest.slice(leadingWs.length);
    const m = LEADING_DATE_TOKEN.exec(afterWs);
    if (!m) return null;
    const parsed = parseFlexibleDate(m[1]);
    if (!parsed) return null;
    cursor += leadingWs.length + m[1].length;
    return parsed;
  };

  const startDate = consumeOneDate();
  const endDate = startDate ? consumeOneDate() : null;
  const note = normalizeNote(text.slice(cursor, hardEnd));
  return { startDate, endDate, note };
}

const PROSE_WINDOW_CHARS = 90;

/**
 * B) Löptextmönster, namn-ankrat - kräver INGEN tabell. Söker inom ett
 * litet fönster runt varje förekomst av `name` i `sectionText` efter:
 *   - "sedan DATUM" -> startDate (t.ex. "ledamot sedan 2022-09-15")
 *   - "avgick/avgått/utträdde ... DATUM" (i endera riktningen) -> endDate
 *   - "tillträdde ... DATUM" -> startDate
 * Fönstret är medvetet litet för att inte råka koppla ett datum till fel
 * person i en tätt packad text. Returnerar `null` för fält som inte kan
 * beläggas - ingen inferens.
 */
export function extractProseTemporalInfo(
  sectionText: string,
  name: string,
): TemporalInfo {
  let startDate: string | null = null;
  let endDate: string | null = null;
  const note: string | null = null;

  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameRegex = new RegExp(escaped, 'g');
  for (const m of sectionText.matchAll(nameRegex)) {
    const idx = m.index ?? 0;
    const windowStart = Math.max(0, idx - PROSE_WINDOW_CHARS);
    const windowEnd = Math.min(
      sectionText.length,
      idx + name.length + PROSE_WINDOW_CHARS,
    );
    const window = sectionText.slice(windowStart, windowEnd);

    if (!startDate) {
      const sedan = new RegExp(`\\bsedan\\s+(${DATE_TOKEN_SOURCE})`, 'i').exec(
        window,
      );
      if (sedan) {
        const parsed = parseFlexibleDate(sedan[1]);
        if (parsed) startDate = parsed;
      }
    }
    if (!startDate) {
      const tilltradde = new RegExp(
        `tilltr[aä]dde[^.;]{0,20}?(${DATE_TOKEN_SOURCE})`,
        'i',
      ).exec(window);
      if (tilltradde) {
        const parsed = parseFlexibleDate(tilltradde[1]);
        if (parsed) startDate = parsed;
      }
    }
    if (!endDate) {
      const avgickForward = new RegExp(
        `(?:avgick|avg[aå]tt|utträdde)[^.;]{0,20}?(${DATE_TOKEN_SOURCE})`,
        'i',
      ).exec(window);
      if (avgickForward) {
        const parsed = parseFlexibleDate(avgickForward[1]);
        if (parsed) endDate = parsed;
      }
    }
    if (!endDate) {
      const avgickBackward = new RegExp(
        `(${DATE_TOKEN_SOURCE})[^.;]{0,20}?(?:avgick|avg[aå]tt|utträdde)`,
        'i',
      ).exec(window);
      if (avgickBackward) {
        const parsed = parseFlexibleDate(avgickBackward[1]);
        if (parsed) endDate = parsed;
      }
    }
    if (startDate && endDate) break;
  }

  return { startDate, endDate, note };
}

/** Slår ihop två TemporalInfo - `primary` vinner fält för fält, `fallback` fyller bara i det `primary` saknar. */
export function mergeTemporalInfo(
  primary: TemporalInfo,
  fallback: TemporalInfo,
): TemporalInfo {
  return {
    startDate: primary.startDate ?? fallback.startDate,
    endDate: primary.endDate ?? fallback.endDate,
    note: primary.note ?? fallback.note,
  };
}
