/**
 * BRF-046 DEL 2: en genuint ny, liten byggsten - projektet hade INGEN
 * befintlig "hur aktuell är denna webbsida"-signal innan denna sprint
 * (bekräftat via en riktad kodinventering, se sprintrapporten DEL 1).
 *
 * Konservativ princip: en webbsida ska ALDRIG antas beskriva "styrelsen
 * just nu" bara för att den är live och hämtningsbar - en sida kan ligga
 * oförändrad i flera år. Denna funktion letar EFTER en EXPLICIT, textbunden
 * tidssignal (ett årtal samlokaliserat med ett styrelse-/stämma-/
 * uppdateringsord) - hittas ingen sådan signal returneras `null`, ALDRIG en
 * gissning. Samma samlokaliseringsprincip (fast teckenfönster kring en
 * redan validerad datapunkt) som redan etablerad i
 * `annual-report-contact-extractor.ts` (BRF-044).
 *
 * Återanvänder INTE `extractPlausibleYears()` (candidate-scoring.ts) direkt
 * - den funktionen returnerar bara EN lista årtal utan positionsinformation,
 * och denna funktion behöver varje årtals exakta position i texten för att
 * kunna avgöra samlokalisering. Samma underliggande "isolerat 20XX-mönster"
 * återskapas därför lokalt (en trivial, stabil enrads-regex - inte den typ
 * av verkligt duplicerings-/driftrisk som motiverade BRF-045:s delade
 * denylist).
 */

export interface RecencySignal {
  /** Det funna årtalet - alltid innevarande eller föregående kalenderår, aldrig gissat. */
  year: number;
  /** Vilket typ av signalord som samlokaliserades med årtalet. */
  triggerWord: string;
  /** Textutdraget signalen hittades i - underlag för mänsklig granskning. */
  evidenceText: string;
}

const ISOLATED_YEAR_PATTERN = /(?<!\d)(20\d{2})(?!\d)/g;

// Endast ord som faktiskt signalerar "detta beskriver ett SPECIFIKT år" -
// inte generella styrelseomnämnanden (t.ex. bara "styrelse" i en rubrik
// utan årtal ger ingen signal alls, per konstruktion - denna lista styr
// bara VILKET ord som får "godkänna" ett redan hittat årtal som en
// aktualitetssignal, den hittar inte årtal på egen hand).
//
// BRF-048 DEL 5: "senast\s+\w*" (ursprunglig, BRF-046) var för generös -
// en verklig, bekräftad falsk positiv hittades i en 80-BRF-kontrollerad
// discoverykörning (Riksbyggens Brf Göteborgshus nr 14,
// goteborgshus14.se): "...snarast möjligt och senast 7 dagar innan.
// Fr.o.m. den 1 juli 2025 är hyran..." - "senast 7" (en bokningsdeadline
// för ett övernattningsrum) och "2025" (ett hyrasprisdatum) råkade stå
// inom samma 60-teckensfönster utan något som helst samband med
// styrelsens aktualitet. "senast" ska ENDAST godkänna ett årtal när det
// omedelbart följs av ett faktiskt uppdateringsord (uppdaterad/reviderad/
// ändrad/publicerad) - aldrig ett godtyckligt ord. Kontrollerat mot en
// FULL, verklig 80-URL-körning (BRF-048): denna åtstramning tog bort
// EXAKT den bekräftade falska positiven och INGEN av de 31 övriga redan
// bekräftade korrekta signalerna (inklusive den redan existerande
// legitima "senast uppdaterad"-varianten, se testfilen).
const RECENCY_TRIGGER_PATTERN =
  /\b(styrelse\w*|årsstämma\w*|föreningsstämma\w*|bolagsstämma\w*|uppdaterad\w*|publicerad\w*|senast\s+(uppdaterad\w*|reviderad\w*|ändrad\w*|publicerad\w*))\b/i;

const CONTEXT_WINDOW_CHARS = 60;

function windowAround(text: string, start: number, end: number): string {
  const windowStart = Math.max(0, start - CONTEXT_WINDOW_CHARS);
  const windowEnd = Math.min(text.length, end + CONTEXT_WINDOW_CHARS);
  return text.slice(windowStart, windowEnd);
}

/**
 * Söker igenom HELA sidans text efter en aktualitetssignal. Accepterar
 * ENDAST årtal som är innevarande eller föregående kalenderår (`now`,
 * injicerbar för test - annars `new Date()`) - ett äldre eller framtida
 * årtal (t.ex. "Styrelsen 2019" eller ett felaktigt "Styrelsen 2099") är
 * per definition INTE en aktualitetssignal, oavsett samlokalisering.
 * Returnerar den FÖRSTA giltiga träffen (dokumentordning) - ingen
 * "bästa"-heuristik, samma "först hittade, deterministiska ordning"-
 * princip som resten av extraktionslagret.
 */
function findSignalWhere(
  text: string,
  isAcceptableYear: (year: number) => boolean,
): RecencySignal | null {
  for (const match of text.matchAll(ISOLATED_YEAR_PATTERN)) {
    const year = Number(match[1]);
    if (!isAcceptableYear(year)) continue;

    const start = match.index ?? 0;
    const end = start + match[0].length;
    const window = windowAround(text, start, end);
    const triggerMatch = window.match(RECENCY_TRIGGER_PATTERN);
    if (!triggerMatch) continue;

    return {
      year,
      triggerWord: triggerMatch[0].trim(),
      evidenceText: window.trim(),
    };
  }

  return null;
}

export function findRecencySignal(
  text: string,
  now: Date = new Date(),
): RecencySignal | null {
  const currentYear = now.getFullYear();
  const acceptableYears = new Set([currentYear, currentYear - 1]);
  return findSignalWhere(text, (year) => acceptableYears.has(year));
}

/**
 * BRF-048 DEL 6: fyra aktualitetsnivåer, ren rapporteringsklassificering -
 * INGEN ny databasmodell/enum (samma uttryckliga sprintvillkor som
 * board-contactability.ts's ContactReachCategory). Ingen bred gissning -
 * OUTDATED kräver SAMMA strikta samlokaliseringsprincip som
 * `findRecencySignal`, bara med ett äldre årtal (strikt före föregående
 * kalenderår - datat "just utanför" CURRENT_PLAUSIBLE-gränsen räknas
 * fortfarande som UNKNOWN, inte OUTDATED, eftersom `findRecencySignal`
 * redan skulle ha fångat det annars).
 */
export type RecencyLevel =
  'CURRENT_STRONG' | 'CURRENT_PLAUSIBLE' | 'UNKNOWN' | 'OUTDATED';

export function classifyRecencyLevel(
  text: string,
  now: Date = new Date(),
): RecencyLevel {
  const currentYear = now.getFullYear();
  const signal = findRecencySignal(text, now);
  if (signal) {
    return signal.year === currentYear ? 'CURRENT_STRONG' : 'CURRENT_PLAUSIBLE';
  }
  const outdatedSignal = findSignalWhere(
    text,
    (year) => year < currentYear - 1,
  );
  return outdatedSignal ? 'OUTDATED' : 'UNKNOWN';
}
