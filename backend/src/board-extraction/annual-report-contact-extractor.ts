import { BoardRole } from '../../generated/prisma/client';
import { classifyEmailAddress } from '../external-sources/contact-classification';
import { MANAGING_AGENT_WORDS_REGEX_SOURCE } from '../external-sources/managing-agent-words';

/**
 * BRF-044 DEL 7: styrelsens GEMENSAMMA kontaktväg (t.ex. "Styrelsen nås på
 * styrelsen@brfexempel.se" eller "Ordförande nås på 070-123 45 67") -
 * INTE knuten till en specifik namngiven person (det fallet hanteras redan
 * av den samlokaliserade e-post/telefon-fångsten i board-contact-extractor.ts,
 * återanvänd av annual-report-board-extractor.ts's Steg 3/BoardMember.email).
 *
 * Detta är en HELT EGEN, medvetet STRIKTARE motor än webbcrawl-fallets
 * generella `classifyPhoneByNearbyText()` (som accepterar vilket "kontakta"/
 * "telefon"-ord som helst i närheten - för löst för en årsredovisnings
 * löpande text, där en förvaltares/revisorns egen kontaktuppgift ofta står
 * bara någon mening bort). Kontaktuppgifter ska enligt sprintuppdraget
 * (DEL 7) behandlas "mycket striktare" än namn/roll:
 *
 * 1. FÖRSTA (v1, meningsbaserad) implementationen dry-run-testades mot hela
 *    62-dokumentskorpusen INNAN aktivering (BRF-044 DEL 4-disciplinen) och
 *    gav 9 TRÄFFAR - SAMTLIGA falska positiva. Rotorsak: `DocumentText.rawText`
 *    saknar radbrytningar (se annual-report-board-extractor.ts), och en
 *    siffertät ekonomisk notupplysning (balansräkningens "Not 19/20/21"-
 *    tabeller) saknar ofta punkt/semikolon i flera tusen tecken - hela
 *    tabellen blev därför EN enda "mening" tillsammans med en helt orelaterad
 *    avslutningsfras ("...har signerats av styrelsen...") långt bort i
 *    samma stycke, vilket lät en tabellsiffra (t.ex. ett datum "06-30 2024")
 *    matcha telefonmönstret OCH räknas som "samma mening som styrelsen".
 *    LÖST i v2 (denna version): ett FAST TECKENFÖNSTER (±80 tecken) runt
 *    själva e-post/telefon-träffen ersätter meningsdelning helt - motsvarar
 *    projektets etablerade "samlokalisering"-princip (se
 *    board-contact-extractor.ts's CO_LOCATED_EMAIL_PATTERN) tillämpad på fri
 *    löptext istället för ett redan HTML-avgränsat block.
 * 2. En e-post/telefon får bara kopplas till styrelsen om FÖNSTRET
 *    uttryckligen innehåller "styrelsen" (ordgräns, matchar även
 *    "styrelsen@..." - "@" är ett ordgränstecken) eller en specifik, ENSKILD
 *    styrelseroll (ordförande/vice ordförande/kassör/sekreterare/ledamot/
 *    suppleant - UTTRYCKLIGEN INTE revisor/valberedning, som inte är
 *    styrelsen).
 * 3. Samma fönster får INTE INNEHÅLLA något av denylist-orden nedan - kända
 *    förvaltarnamn (HSB/Riksbyggen/SBC/Nabo/Bredablick), revisor/revision,
 *    valberedning, vaktmästare/fastighetsskötare, jour, mäklare,
 *    redovisning(sbyrå), förvaltare/förvaltning, producerad/framtagen
 *    (dokumentproducent), ELLER tecken på att fönstret ligger i en EKONOMISK
 *    NOT-TABELL (siffertäta rader - "Not <nummer>", "balansräkning",
 *    "resultaträkning", "skulder", "tillgångar", "avskrivning"). Detta är
 *    den konkreta spärren mot sprintuppdragets exempel: "Ekonomisk
 *    förvaltning: Nabo, 010-xxx xx xx" får ALDRIG bli styrelsens
 *    telefonnummer, ÄVEN OM en lösare heuristik (t.ex. "kontakta"/"telefon"
 *    i närheten) annars skulle ha accepterat den.
 * 4. En e-postadress klassificeras via SIN EGEN lokaldel
 *    (`classifyEmailAddress`, samma motor som webbcrawl-fallet) - ROLE ger
 *    BOARD_ROLE, GENERAL (bl.a. "styrelsen@"/"info@") ger BRF_GENERAL,
 *    UNCLASSIFIED (t.ex. ett personnamn i lokaldelen) avvisas helt - en
 *    adress som INTE själv säger "jag är en delad brevlåda" ska aldrig
 *    gissas vara det.
 * 5. Ett telefonnummer saknar en "lokaldel" att klassificera - kategorin
 *    avgörs istället av VILKET av gate-orden (styrelsen vs. en specifik
 *    roll) som faktiskt förekom i fönstret (se p.2).
 */

export interface SharedBoardContact {
  email: string | null;
  phone: string | null;
  category: 'BRF_GENERAL' | 'BOARD_ROLE';
  role: BoardRole | null;
  pageNumber: number;
  evidenceText: string;
}

// BRF-048 DEL 9: toppdomänen begränsad till GEMENA bokstäver - se
// board-contact-extractor.ts's CO_LOCATED_EMAIL_PATTERN-kommentar för den
// fullständiga motiveringen (samma bekräftade artefakt).
const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/g;
const PHONE_PATTERN = /\b0\d{1,3}[-\s]?\d{2,3}[-\s]?\d{2}[-\s]?\d{2}\b/g;
// v2-fynd (dry-run mot hela korpusen): styrelsens SIGNATURSIDOR listar ofta
// "Namn Roll ÅÅÅÅ-MM-DD ÅÅÅÅ-MM-DD" (tillträdes-/omvaldsdatum) - två
// angränsande ISO-datum ("...2020-12-08 2023-01-19...") kan tillsammans
// råka bilda en sifferström som matchar telefonmönstret rakt över
// datumgränsen (t.ex. "08 2023-01"). LÖST genom att maska bort samtliga
// ÅÅÅÅ-MM-DD-förekomster (ersätta med lika många mellanslag, så index
// bevaras) INNAN telefonsökningen körs - exakt samma "occupied ranges"-
// princip som används i annual-report-board-extractor.ts, fast via
// textmaskering istället för en explicit intervall-lista.
const ISO_DATE_PATTERN = /\b\d{4}-\d{2}-\d{2}\b/g;

function maskIsoDates(text: string): string {
  return text.replace(ISO_DATE_PATTERN, (m) => ' '.repeat(m.length));
}

// Hur många tecken åt vardera hållet som räknas som "samma sammanhang" runt
// en e-post/telefon-träff. Kort nog för att en förvaltares kontaktuppgift
// någon mening bort INTE räknas som samlokaliserad, långt nog för att täcka
// en hel realistisk enskild sats ("Styrelsen nås på ... " / "... kontakta
// kassören på ...").
const CONTEXT_WINDOW_CHARS = 80;

// DEL 7: kända förvaltarnamn (BRF-045 DEL 2: nu byggda från samma delade
// källa som `board-contact-extractor.ts`:s `NON_NAME_WORDS`, se
// `managing-agent-words.ts` - identiska värden som tidigare) plus
// revisor/valberedning/vaktmästare/jour/mäklare/redovisning/förvaltare/
// dokumentproducent, samt (v2, se filkommentaren) signalord för en EKONOMISK
// NOT-TABELL - varje ord här gör att en TRÄFF avvisas, oavsett hur nära ett
// "styrelsen"-ord annars råkar stå i den siffertäta, radbrytningslösa texten.
const DENYLIST_PATTERN = new RegExp(
  '\\b(' +
    MANAGING_AGENT_WORDS_REGEX_SOURCE +
    '|revisor|revision|valberedning|vaktmästare|fastighetsskötare|jour|mäklare|redovisning|förvaltare|förvaltning|producerad|framtagen|balansräkning|resultaträkning|skulder|tillgångar|avskrivning|kreditinstitut|Not\\s?\\d)',
  'i',
);

const STYRELSEN_WORD = /\bstyrelsen\b/i;

// UTTRYCKLIGEN INTE revisor/valberedning - de är inte styrelsen (samma
// princip som DEL 6/16-filtret i annual-report-board-extractor.ts).
// Valfri bestämd form ("kassören", "ordföranden", "ledamoten") - svensk
// böjning, samma typ av verklig miss som tvingade fram
// NAME_ROLE_EXCLUDED_WORD:s pluralformer i annual-report-board-extractor.ts.
const BOARD_ROLE_WORD_PATTERN =
  /\b(vice\s+ordf[oö]rande(?:n)?|ordf[oö]rande(?:n)?|kass[oö]r(?:en)?|sekreterare(?:n)?|suppleant(?:en)?|ledam[oö]t(?:en)?)\b/i;

function roleFromWord(word: string): BoardRole {
  const t = word.toLowerCase();
  if (/vice\s+ordf[oö]rande/.test(t)) return BoardRole.VICE_ORDFORANDE;
  if (/ordf[oö]rande/.test(t)) return BoardRole.ORDFORANDE;
  if (/kass[oö]r/.test(t)) return BoardRole.KASSOR;
  if (/sekreterare/.test(t)) return BoardRole.SEKRETERARE;
  if (/suppleant/.test(t)) return BoardRole.SUPPLEANT;
  return BoardRole.LEDAMOT;
}

function windowAround(text: string, start: number, end: number): string {
  const windowStart = Math.max(0, start - CONTEXT_WINDOW_CHARS);
  const windowEnd = Math.min(text.length, end + CONTEXT_WINDOW_CHARS);
  return text.slice(windowStart, windowEnd);
}

export function extractSharedBoardContacts(
  pages: { pageNumber: number; text: string }[],
): SharedBoardContact[] {
  const results: SharedBoardContact[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    const text = page.text;

    for (const m of text.matchAll(EMAIL_PATTERN)) {
      const start = m.index ?? 0;
      const window = windowAround(text, start, start + m[0].length);
      if (DENYLIST_PATTERN.test(window)) continue;
      if (
        !STYRELSEN_WORD.test(window) &&
        !BOARD_ROLE_WORD_PATTERN.test(window)
      ) {
        continue;
      }

      const classification = classifyEmailAddress(m[0]);
      let category: 'BRF_GENERAL' | 'BOARD_ROLE' | null = null;
      let role: BoardRole | null = null;
      if (
        classification.category === 'ROLE' &&
        classification.role !== BoardRole.REVISOR &&
        classification.role !== BoardRole.VALBEREDNING
      ) {
        category = 'BOARD_ROLE';
        role = classification.role;
      } else if (classification.category === 'GENERAL') {
        category = 'BRF_GENERAL';
      }
      // UNCLASSIFIED avvisas helt (p.4) - ingen gissning.
      if (!category) continue;

      const key = `email|${m[0].toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        email: m[0],
        phone: null,
        category,
        role,
        pageNumber: page.pageNumber,
        evidenceText: window.trim(),
      });
    }

    const textWithoutIsoDates = maskIsoDates(text);
    for (const m of textWithoutIsoDates.matchAll(PHONE_PATTERN)) {
      const start = m.index ?? 0;
      const window = windowAround(text, start, start + m[0].length);
      if (DENYLIST_PATTERN.test(window)) continue;
      const roleWordMatch = window.match(BOARD_ROLE_WORD_PATTERN);
      const hasStyrelsenWord = STYRELSEN_WORD.test(window);
      if (!roleWordMatch && !hasStyrelsenWord) continue;

      const category: 'BRF_GENERAL' | 'BOARD_ROLE' = roleWordMatch
        ? 'BOARD_ROLE'
        : 'BRF_GENERAL';
      const role = roleWordMatch ? roleFromWord(roleWordMatch[0]) : null;
      const key = `phone|${m[0].replace(/[-\s]/g, '')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        email: null,
        phone: m[0],
        category,
        role,
        pageNumber: page.pageNumber,
        evidenceText: window.trim(),
      });
    }
  }

  return results;
}
