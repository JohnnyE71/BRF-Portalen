import { ContentBlock } from '../external-sources/page-content-parser';
import {
  ExtractedBoardMember,
  extractBoardMembers,
  splitPersonNames,
} from '../external-sources/board-contact-extractor';
import { MANAGING_AGENT_WORDS_REGEX_SOURCE } from '../external-sources/managing-agent-words';
import { BoardRole } from '../../generated/prisma/client';
import {
  extractPositionalTemporalTail,
  extractProseTemporalInfo,
  mergeTemporalInfo,
} from './board-temporal-extractor';

/**
 * BRF-021B/BRF-021B3: styrelseextraktion från EN redan textextraherad
 * årsredovisning (`DocumentText.rawText` per sida). Återanvänder MEDVETET
 * den befintliga, deterministiska namn-/rollmotorn
 * (extractBoardMembers/splitPersonNames/ContentBlock, BRF-016) istället
 * för att bygga en parallell extraktor - se filkommentaren i
 * board-contact-extractor.ts för själva namnsplittrings-/rollreglerna.
 *
 * Skillnaden mot webbcrawl-fallet: `extractPdfText()` (documents/pdf/
 * pdf-text-extractor.ts) normaliserar MEDVETET bort alla radbrytningar i
 * `DocumentText.rawText` (samma text används för fulltextsökning, där
 * radbrytningar inte spelar någon roll) - `ContentBlock.lines`, som
 * extractBoardMembers() annars använder för att skilja "Namn<br>Namn" från
 * "Namn Namn", är alltså ALDRIG tillgänglig här. `splitIntoNameRoleSegments()`
 * nedan kompenserar genom att själv dela den platta texten vid tydliga
 * listavgränsare (komma/semikolon/"samt") OCH vid varje ny rollords början -
 * varje segment blir ett EGET ContentBlock, vilket ger extractBoardMembers()
 * samma "ett tydligt namn+roll-par per block"-förutsättning som en
 * verklig HTML-lista annars ger den. Ett segment som ändå inte går att
 * tolka ger helt enkelt inget fynd (samma "hellre inget än fel"-princip).
 *
 * BRF-021B3 lägger till ett STEG FÖRE detta: `extractGroupRoleClauses()`
 * hittar explicita GRUPP-rollsatser ("med A och B som suppleanter",
 * "Suppleanter: A, B", "A, B (suppleanter)") - ett mönster den befintliga
 * per-segment-motorn (byggd för EN person + EN roll per block) inte kan
 * uttrycka. Se DEL 3 i sprintrapporten för den fullständiga
 * rollbevisprincipen (EXPLICIT INDIVIDUELL > EXPLICIT GRUPP > SÄKERT
 * MEDLEMSKAP [i praktiken aldrig tillämpad, se motivering] > INFERENS
 * [FÖRBJUDEN]).
 */

// DEL 9 (BRF-021B): deterministisk sektionslokalisering - samma svenska
// nyckelord sprintuppdraget anger. Kolliderar medvetet INTE med
// ANNUAL_REPORT_KEYWORDS (candidate-scoring.ts) - det är en helt annan
// fråga ("är DETTA DOKUMENT en årsredovisning") än denna ("var BÖRJAR
// styrelseavsnittet INOM dokumentet").
//
// Två prioritetsnivåer, medvetet: en specifik frasmarkör ("styrelsen har
// bestått av...") står typiskt OMEDELBART före själva namnlistan och söks
// därför FÖRST över SAMTLIGA sidor. De generiska enordsmarkörerna
// ("styrelsen"/"förvaltningsberättelse") är ofta bara en RUBRIK långt
// FÖRE den faktiska listan (med flera stycken emellan) - de används bara
// som sista utväg om ingen specifik fras hittas alls.
const SPECIFIC_BOARD_SECTION_MARKERS = [
  'styrelsen har under året bestått av',
  'styrelsen har bestått av',
  // BRF-021B3 DEL 1: verklig, generell svensk formulering (Väderkvarnens
  // årsredovisning 2020) - inte en engångsfras, samma "styrelsen har ...
  // sammansättning"-mönster återfinns brett i svenska BRF-årsredovisningar.
  'haft följande sammansättning',
  'styrelsens sammansättning',
  'föreningens styrelse',
  'styrelseledamöter',
  // BRF-120C: en tabellhuvudrad ("Namn Funktion Från Till Notering") är ett
  // strukturellt, mall-drivet mönster i sig - inte en engångsfras för en
  // specifik förening. Utan denna markör faller lokaliseringen tillbaka på
  // GENERIC_BOARD_SECTION_MARKERS ("styrelsen"/"förvaltningsberättelse"),
  // vars första träff ofta ligger i en inledande rubrik/mening LÅNGT före
  // den faktiska personlistan - SECTION_WINDOW_CHARS (900 tecken) hinner då
  // aldrig fram till listan (verifierat: ~2400 tecken mellanliggande prosa
  // i BRF Dalen nr 26:s årsredovisning 2025). Tabellhuvudet står alltid
  // OMEDELBART före den faktiska listan, så samma 900-teckensfönster räcker.
  'namn funktion',
];
const GENERIC_BOARD_SECTION_MARKERS = ['styrelsen', 'förvaltningsberättelse'];

// Hur långt EFTER en träffad markör som avsnittet antas sträcka sig -
// tillräckligt för en typisk styrelselista (5-8 personer), men avgränsat
// för att inte svälja in efterföljande, orelaterade stycken.
const SECTION_WINDOW_CHARS = 900;

// Rubriker som avslutar avsnittet TIDIGARE om de dyker upp inom fönstret -
// alla vanliga NÄSTA rubriker i en svensk årsredovisnings disposition.
//
// BRF-120C: matchas med ORDGRÄNS (\b...\b), aldrig som en ren delsträng.
// "noter" är ett kort, generiskt ord som annars matchar INUTI "Notering"/
// "Noteringar" - en vanlig kolumnrubrik i en styrelsetabell ("Namn Funktion
// Från Till Notering") - och trunkerade då avsnittet till några enstaka
// tecken, långt innan den faktiska personlistan (verifierat mot BRF Dalen
// nr 26:s årsredovisning 2025, där avsnittet annars klipptes till " Från
// Till "). En delsträngsmatchning är alltså strukturellt osäker för varje
// kort slutmarkör - ordgräns är den generella, korrekta lösningen.
const SECTION_END_MARKERS = [
  'resultaträkning',
  'balansräkning',
  'revisionsberättelse',
  'noter',
  'kassaflödesanalys',
  'väsentliga händelser',
  'flerårsöversikt',
];
const SECTION_END_MARKER_PATTERNS = SECTION_END_MARKERS.map(
  (marker) => new RegExp(`\\b${marker}\\b`, 'i'),
);

export interface BoardSectionMatch {
  pageNumber: number;
  text: string;
  matchedMarker: string;
}

function findSectionOnPage(
  page: { pageNumber: number; text: string },
  markers: string[],
): BoardSectionMatch | null {
  const lower = page.text.toLowerCase();
  let bestIndex = -1;
  let bestMarker = '';
  for (const marker of markers) {
    const idx = lower.indexOf(marker);
    if (idx !== -1 && (bestIndex === -1 || idx < bestIndex)) {
      bestIndex = idx;
      bestMarker = marker;
    }
  }
  if (bestIndex === -1) return null;

  // Texten BÖRJAR EFTER själva markörfrasen - markören är typiskt
  // inledande prosa ("Styrelsen har bestått av") som annars skulle hamna
  // ihopklumpad med det FÖRSTA namnet i samma segment (se
  // splitIntoNameRoleSegments) och göra att extractBoardMembers() inte
  // kan hitta namnet.
  const contentStart = bestIndex + bestMarker.length;
  const windowEnd = Math.min(
    page.text.length,
    contentStart + SECTION_WINDOW_CHARS,
  );
  let sectionText = page.text.slice(contentStart, windowEnd);

  let earliestEnd = -1;
  for (const pattern of SECTION_END_MARKER_PATTERNS) {
    const m = pattern.exec(sectionText);
    if (m && (earliestEnd === -1 || m.index < earliestEnd)) {
      earliestEnd = m.index;
    }
  }
  if (earliestEnd !== -1) {
    sectionText = sectionText.slice(0, earliestEnd);
  }

  return {
    pageNumber: page.pageNumber,
    text: sectionText,
    matchedMarker: bestMarker,
  };
}

/**
 * DEL 9 (BRF-021B) / DEL 10 (BRF-021B3): hittar ALLA sidor som innehåller
 * en styrelsemarkör - INTE bara den första - eftersom relevant information
 * i en verklig årsredovisning kan stå på flera ställen (förvaltnings-
 * berättelsens sammansättningsmening OCH en separat signatursida, t.ex.).
 *
 * Prioriteringen är GLOBAL, inte per sida: om NÅGON sida i dokumentet har
 * en specifik frasträff används UTESLUTANDE specifika träffar (från vilken
 * eller vilka sidor de än kommer) - en svag, generisk enordsträff på en
 * ANNAN sida (t.ex. en rubrik "Förvaltningsberättelse" långt ifrån den
 * faktiska styrelselistan) får då INTE blandas in. Generiska markörer
 * används bara som sista utväg när INGEN sida alls har en specifik träff.
 * Returnerar `[]` (inget "bästa gissning"-fallback) om ingen markör alls
 * hittas i hela dokumentet.
 */
export function locateBoardSections(
  pages: { pageNumber: number; text: string }[],
): BoardSectionMatch[] {
  const specificSections = pages
    .map((page) => findSectionOnPage(page, SPECIFIC_BOARD_SECTION_MARKERS))
    .filter((m): m is BoardSectionMatch => m !== null);
  if (specificSections.length > 0) {
    return specificSections;
  }

  return pages
    .map((page) => findSectionOnPage(page, GENERIC_BOARD_SECTION_MARKERS))
    .filter((m): m is BoardSectionMatch => m !== null);
}

/** @deprecated Använd locateBoardSections() - kvar för bakåtkompatibilitet i tester. Returnerar bara den FÖRSTA sektionen. */
export function locateBoardSection(
  pages: { pageNumber: number; text: string }[],
): BoardSectionMatch | null {
  return locateBoardSections(pages)[0] ?? null;
}

const ROLE_WORD_SOURCE =
  '(?:vice\\s+)?(?:ordf[oö]rande|kass[oö]r|sekreterare|suppleant|ledamot|revisor|valberedning)';
const ROLE_BOUNDARY = new RegExp(`(?=\\b${ROLE_WORD_SOURCE}\\b)`, 'gi');
const ROLE_WORD_COUNTER = new RegExp(`\\b${ROLE_WORD_SOURCE}\\b`, 'gi');

// BRF-021B2: en person-avgränsare måste skilja MELLAN två personer -
// aldrig mellan ETT namn och DESS EGEN roll. Ett kommatecken används i
// praktiken på två olika, båda vanliga sätt: "Namn (Roll), Namn (Roll)"
// (kommat separerar PERSONER - rollen står redan inom parentes) och
// "Namn, Roll" (kommat separerar NAMNET från dess EGEN roll - vanligt i
// OCR-text där varje person står på en egen rad, se nedan). Ett komma
// som DIREKT följs av ett rollord är därför INTE en person-avgränsare -
// det hör ihop med namnet före. Radbrytning är alltid en person-
// avgränsare (relevant för OCR-text, som - till skillnad från den platta
// PDF_TEXT_LAYER-texten, se filkommentaren ovan - FAKTISKT bevarar
// tesseract.js egna radbrytningar).
const PERSON_SEPARATOR = new RegExp(
  `\\n|;|\\bsamt\\b|,(?!\\s*${ROLE_WORD_SOURCE}\\b)`,
  'i',
);

/**
 * Delar en textsträng (radbrytningar kan förekomma - se PERSON_SEPARATOR
 * ovan) i kandidatsegment - ETT namn+roll-par per segment, i den mån det
 * går att avgöra. Två lager, båda deterministiska:
 *  1) person-avgränsare (radbrytning/semikolon/"samt"/ett komma som INTE
 *     inleder personens egen rolltext) - täcker både "Namn (Roll), Namn
 *     (Roll) samt Namn (Roll)" och "Namn, Roll" (en person per rad).
 *  2) om ett enskilt segment ändå innehåller FLERA rollord (en
 *     sammanhängande rad utan skiljetecken, t.ex. "Ordförande Namn
 *     Ledamot Namn") delas det vidare vid varje ny rollords början.
 */
export function splitIntoNameRoleSegments(text: string): string[] {
  const roughParts = text
    .split(PERSON_SEPARATOR)
    .map((s) => s.trim())
    .filter(Boolean);

  return roughParts.flatMap((part) => {
    const roleWordCount = (part.match(ROLE_WORD_COUNTER) ?? []).length;
    if (roleWordCount > 1) {
      return part
        .split(ROLE_BOUNDARY)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [part];
  });
}

export type BoardMatchKind = 'GROUP_CLAUSE' | 'NAME_THEN_ROLE' | 'SEGMENT';

export interface AnnualReportBoardMember extends ExtractedBoardMember {
  pageNumber: number;
  /** Textutdraget fyndet faktiskt gjordes i - evidensunderlag (DEL 11/12). */
  evidenceText: string;
  /** BRF-114: vilket deterministiskt mönster som gav fyndet (confidence-underlag). */
  matchKind?: BoardMatchKind;
  /** BRF-114: markören/rubriken som lokaliserade avsnittet. */
  sectionHeading?: string;
  /**
   * BRF-120D: personens styrelseperiod, om dokumentet uttryckligen anger
   * den (tabellform eller löptext, se board-temporal-extractor.ts). `null`
   * betyder "inte angivet i dokumentet" - ALDRIG en gissning.
   */
  startDate: string | null;
  endDate: string | null;
  /** BRF-120D: dokumentets sakliga notering (t.ex. "avgått p.g.a. avflyttning"), ordagrant bevarad. */
  periodNote: string | null;
}

// ---------------------------------------------------------------------
// BRF-021B3 DEL 3-5: explicit GRUPP-roll ("NIVÅ 2" i rollbevisprincipen).
// En hel namnlista delar EN gemensam, EXPLICIT uttryckt roll - ett mönster
// den befintliga per-segment-motorn (en person + en roll per block) inte
// kan uttrycka. Byggs som ett EGET, tidigt steg: matchade textsträckor
// "konsumeras" (blankas) innan resten går vidare till den befintliga
// motorn, så samma text aldrig extraheras två gånger.
// ---------------------------------------------------------------------

/** Pluralmedvetna gruppord - "suppleanter"/"ledamöter"/"kassörer" m.fl., utöver singularformerna. */
const GROUP_ROLE_WORD_SOURCE =
  '(?:vice\\s+)?(?:ordf[oö]rande|kass[oö]rer?|sekreterare|suppleant(?:er)?|ledam[oö]t(?:er|öter)?|revisor(?:er)?)';

function roleFromGroupWord(word: string): BoardRole | null {
  const t = word.toLowerCase();
  if (/vice\s*ordf[oö]rande/.test(t)) return BoardRole.VICE_ORDFORANDE;
  if (/ordf[oö]rande/.test(t)) return BoardRole.ORDFORANDE;
  if (/kass[oö]r/.test(t)) return BoardRole.KASSOR;
  if (/sekreterare/.test(t)) return BoardRole.SEKRETERARE;
  if (/suppleant/.test(t)) return BoardRole.SUPPLEANT;
  if (/ledam[oö]t/.test(t)) return BoardRole.LEDAMOT;
  if (/revisor/.test(t)) return BoardRole.REVISOR;
  return null;
}

// Övre gräns för hur lång en namnlista-textsträcka får vara innan "som
// ROLL"/":"/"(" - generöst nog för 5-6 namn, men avgränsat så en alldeles
// för lång, troligen orelaterad textsträcka inte råkar valideras.
// DEL 9: radbrytning UTESLUTS MEDVETET INTE ur klassen - en OCR-radbruten
// namnlista ("med Maria Nilsson\noch Lars Persson\nsom suppleanter") ska
// kunna matchas som EN sammanhängande lista. Punkt/semikolon förblir
// hårda stopp (en ny mening/sats), samma säkerhetsmarginal som förut.
const MAX_GROUP_NAME_LIST_CHARS = 150;
const NAME_LIST_CHUNK = `[A-ZÅÄÖ][^.;]{0,${MAX_GROUP_NAME_LIST_CHARS}}?`;

interface GroupRoleMatch {
  start: number;
  end: number;
  names: string[];
  role: BoardRole;
  roleSourceText: string;
  evidenceText: string;
}

/**
 * Kör EN regex globalt över texten, validerar varje kandidat-namnlista
 * via den redan befintliga splitPersonNames() (samma "allt-eller-inget"-
 * princip som resten av motorn - en enda ogiltig del ogiltigförklarar
 * HELA fyndet, ingen delvis gissning), och returnerar bara de fynd som
 * validerade rent. `nameGroupIndex` anger vilken regex-capture-grupp som
 * är namnlistan, `roleGroupIndex` vilken som är rollordet.
 */
function scanGroupRolePattern(
  text: string,
  pattern: RegExp,
  nameGroupIndex: number,
  roleGroupIndex: number,
  occupied: Array<[number, number]>,
): GroupRoleMatch[] {
  const results: GroupRoleMatch[] = [];
  for (const m of text.matchAll(pattern)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (occupied.some(([oStart, oEnd]) => start < oEnd && end > oStart)) {
      continue; // redan konsumerat av ett tidigare, mer specifikt mönster
    }
    const roleWord = m[roleGroupIndex];
    const role = roleFromGroupWord(roleWord);
    if (!role) continue;
    const names = splitPersonNames({ text: m[nameGroupIndex] });
    if (names.length === 0) continue;
    results.push({
      start,
      end,
      names,
      role,
      roleSourceText: roleWord.trim(),
      evidenceText: m[0].trim(),
    });
    occupied.push([start, end]);
  }
  return results;
}

/**
 * DEL 3-5: hittar explicita grupp-rollsatser i PRIORITETSORDNING (mest
 * otvetydigt anankrade mönster först - "med ... som ROLL" kräver det
 * explicita ordet "med" som gräns mot ev. föregående, orelaterad text,
 * medan "ROLL: ..."/"... (ROLL)" är strukturellt otvetydiga genom sin
 * egen form). Ett senare, svagare mönster får ALDRIG matcha en textbit
 * ett tidigare, starkare mönster redan konsumerat.
 */
function extractGroupRoleClauses(text: string): GroupRoleMatch[] {
  const occupied: Array<[number, number]> = [];
  const all: GroupRoleMatch[] = [];

  // 1) "med NAMN och NAMN som ROLL" - "med" är en otvetydig, explicit gräns.
  all.push(
    ...scanGroupRolePattern(
      text,
      new RegExp(
        `\\bmed\\s+(${NAME_LIST_CHUNK})\\s+som\\s+(${GROUP_ROLE_WORD_SOURCE})\\b`,
        'gi',
      ),
      1,
      2,
      occupied,
    ),
  );

  // 2) "ROLL: NAMN, NAMN" / "ROLL - NAMN, NAMN" - rollordet står FÖRST,
  //    strukturellt otvetydigt (samma "etikett: värde"-mönster som
  //    ROLE_THEN_NAME_PATTERN, men pluralmedvetet).
  all.push(
    ...scanGroupRolePattern(
      text,
      new RegExp(
        `\\b(${GROUP_ROLE_WORD_SOURCE})\\s*[:\\-]\\s*(${NAME_LIST_CHUNK})(?=[.;\\n]|$)`,
        'gi',
      ),
      2,
      1,
      occupied,
    ),
  );

  // 3) "NAMN, NAMN (ROLL)" - rollen inom parentes efter namnlistan.
  all.push(
    ...scanGroupRolePattern(
      text,
      new RegExp(
        `(${NAME_LIST_CHUNK})\\(\\s*(${GROUP_ROLE_WORD_SOURCE})\\s*\\)`,
        'gi',
      ),
      1,
      2,
      occupied,
    ),
  );

  // 4) "NAMN och NAMN som ROLL" UTAN föregående "med" - endast tillåtet
  //    vid en mening/segmentgräns (radbrytning/semikolon/punkt/textstart),
  //    så mönstret inte kan sträcka sig bakåt in i en TIDIGARE, orelaterad
  //    namnlista i samma mening (se DEL 3 Nivå 3 - just den risken är
  //    ANLEDNINGEN till att "sammansättning: A, B, C" INTE i sig själv får
  //    ge en gissad grupproll, se kommentaren vid extractAnnualReportBoardMembers).
  all.push(
    ...scanGroupRolePattern(
      text,
      new RegExp(
        // Ledande gräns: textstart, punkt/semikolon/radbrytning ELLER ett
        // kolon (t.ex. "sammansättning: Namn och Namn som ledamöter") -
        // ett kolon inleder precis som en radbrytning en NY, avgränsad
        // uppräkning, inte en fortsättning på tidigare namn.
        `(?:^|[.;:\\n])\\s*(${NAME_LIST_CHUNK})\\s+som\\s+(${GROUP_ROLE_WORD_SOURCE})\\b`,
        'gi',
      ),
      1,
      2,
      occupied,
    ),
  );

  return all;
}

// ---------------------------------------------------------------------
// BRF-044 DEL 3-5: "NAMN ROLL" utan explicit avgränsare (t.ex. "Klas
// Pettersson Ordförande", "Susanne Lundberg Ordförande 2025 Ann Fagerlund
// Sekreterare 2026 ...") - ett tredje, verkligt observerat mönster utöver
// den befintliga "Namn, Roll"/"Roll: Namn"-motorn (som kräver ett
// skiljetecken) och grupp-rollsatserna ovan. Endast mellanslag/tabb mellan
// namn och roll - vanligt i BÅDE per-rad-listor (radbrytning bevarad, se
// filkommentaren högst upp) OCH helt flattened tabeller utan radbrytning
// alls (Riksbyggen/Nabo-mallar: "Namn Roll Mandat t.o.m ordinarie stämma").
//
// EGEN, STRIKTARE säkerhetsmodell än grupp-rollsatserna ovan - byggd genom
// en dry-run mot HELA 62-dokumentskorpusen (BRF-044 DEL 4, se
// sprintrapporten) INNAN mönstret aktiverades, samma disciplin som
// BRF-041B:s TABLE_ROW_INLINE. Tre konkreta faror hittades och åtgärdades:
// 1) En global skiftlägesokänslig flagga ('i') gjorde AV MISSTAG hela
//    namnklassen gemen-tillåten också - lät bindeordsfraser ("utses till
//    valberedningens ordförande") matcha som om det vore ett personnamn.
//    Löst: INGEN global 'i'-flagga, versalkravet på namnet är absolut;
//    skiftlägesokänslighet för rollordet hanteras istället handkodat per
//    bokstav.
// 2) Ord som SJÄLVA är kapitaliserade men INTE en del av namnet svaldes in
//    - kända förvaltar-/kommunnamn (HSB, "HSB-Ledamot", Göteborg, ...),
//    tabellrubriker ("Namn", "Roll", "Uppdrag"), och modifierare framför en
//    roll som INTE är en person ("Auktoriserad revisor", "Adjungerad
//    ledamot", "Ekonomiansvarig NAMN"). Löst: en uttrycklig, dry-run-
//    bekräftad uteslutningslista (NAME_ROLE_EXCLUDED_WORD) - varje ord i
//    listan är verifierat mot en RIKTIG falsk positiv, ingen gissad
//    försiktighetsåtgärd.
// 3) Ett tvåkolumns "namnblock-sedan-rollblock"-tabellformat (Brf Blåvalen/
//    Beryllen: "Namn1 Namn2 Namn3 ... Roll1 Roll2 Roll3 ...") gav en
//    KONFIDENT FEL koppling (fel person fick fel roll, eftersom positionen
//    i listan avgör kopplingen - något detta mönster inte kan verifiera).
//    Detta tabellformat stöds MEDVETET INTE (positionsmatchning är för
//    riskabelt) - en negativ lookahead avvisar matchningen om rollordet
//    omedelbart följs av ÄNNU ett rollord (whitespace- eller
//    kommaseparerat), vilket är den strukturella signaturen för just denna
//    tabelltyp.
// BRF-120C: "æ" tillagt - ett namn som "Strætkvern" (verkligt förekommande
// efternamn i en riktig årsredovisning) missades annars helt, eftersom
// tecknet inte ingick i någon av de tillåtna bokstäverna efter versalen.
const NAME_ROLE_CAPITALIZED_WORD = '[A-ZÅÄÖ][A-Za-zÅÄÖåäöéèáàüæ-]*';
// BRF-045 DEL 2: "HSB" och de övriga förvaltarnamnen byggs nu från samma
// delade källa som `board-contact-extractor.ts`:s `NON_NAME_WORDS` (se
// `managing-agent-words.ts`) istället för en egen, oberoende bokstavlig
// kopia - IDENTISK struktur/beteende som tidigare (endast "HSB" har det
// valfria bindestreck-suffixet, exakt som förut; Bredablick tillkommer
// här som ny, EXTRA uteslutning - den fanns inte i BRF-044:s ursprungliga
// lista men ingår i den nu delade källan, se BRF-045 DEL 2:s uttryckliga
// kravlista). Övriga ord här (rollord/kommunnamn/modifierare) är
// specifika för DETTA mönster och delas medvetet inte.
const NAME_ROLE_EXCLUDED_WORD =
  '(?:Vice|Adjungerad|Auktoriserad|Förtroendevald|Extern|Ordinarie|Namn|Roll|Uppdrag|Intern|' +
  // BRF-120C: "Notering" (och "Funktion"/"Notering(ar)" som tabellrubriker)
  // är en kolumnrubrik i en "Namn Funktion Från Till Notering"-styrelse-
  // tabell, aldrig en del av ett personnamn - utan denna uteslutning svalde
  // NAME_THEN_ROLE-mönstret in rubrikordet som första ordet i nästa persons
  // namn (verifierat: "Notering Sebastian Mangelsen" i stället för
  // "Sebastian Mangelsen").
  'Funktion|Notering(?:ar)?|' +
  'Ordf[oö]rande|Kass[oö]r(?:er)?|Sekreterare|Suppleant(?:er)?|Ledam[oö]t(?:er|öter)?|Revisor(?:er)?|Styrelseledam[oö]t(?:er|öter)?|Styrelsesuppleant(?:er)?|' +
  // BRF-041B/042: samma kanoniska förvaltarnamn + de kommuner aktuell
  // BRF-population finns i - dry-run-bekräftade, verkliga fall (t.ex.
  // "HSB-Ledamot NAMN", "... i Göteborg NAMN").
  'HSB(?:-[A-ZÅÄÖ][A-Za-zÅÄÖåäö-]*)?|' +
  MANAGING_AGENT_WORDS_REGEX_SOURCE.split('|')
    .filter((w) => w !== 'HSB')
    .join('|') +
  '|Göteborg|Mölndal|Partille|Askersund|' +
  'Ekonomiansvarig|Huvudansvarig)';
const NAME_ROLE_NAME_WORD =
  '(?!' + NAME_ROLE_EXCLUDED_WORD + '\\b)' + NAME_ROLE_CAPITALIZED_WORD;
// Endast SINGULAR rollform - pluralformer ("ledamöter", "suppleanter") var
// i dry-run uteslutande rubriker/etiketter ("Styrelseledamöter", "Ordinarie
// ledamöter"), aldrig en faktisk per-person-rad.
const NAME_ROLE_ROLE_CORE =
  '(?:[Oo]rdf[oö]rande|[Kk]ass[oö]r|[Ss]ekreterare|[Ss]uppleant|[Ll]edam[oö]t|[Rr]evisor)';
// BRF-120C: "Lekmannarevisor" (en icke-auktoriserad, av föreningen vald
// revisor - ett vanligt, generellt svenskt BRF-begrepp, inte specifikt för
// en enskild förening) är samma sammansättning som "Styrelseledamot"
// ("Styrelse" + "Ledamot") - ett valfritt förled framför rollordets kärna.
// Utan detta prefix matchar ROLE_WORD-mönstret aldrig "Lekmannarevisor" som
// EN sammanhängande token, och personen försvinner helt (varken styrelse
// eller korrekt exkluderad som revisor).
const NAME_ROLE_ROLE_WORD =
  '(?:[Vv]ice\\s+)?(?:[Ss]tyrelse|[Ll]ekmanna)?' + NAME_ROLE_ROLE_CORE;
const NAME_ROLE_NOT_FOLLOWED_BY_ANOTHER_ROLE =
  '(?!\\s*,?\\s+(?:[Vv]ice\\s+)?(?:[Ss]tyrelse|[Ll]ekmanna)?' +
  NAME_ROLE_ROLE_CORE +
  '\\b)';
const NAME_THEN_ROLE_NO_SEPARATOR_PATTERN = new RegExp(
  '\\b(' +
    NAME_ROLE_NAME_WORD +
    '(?:[ \\t]+' +
    NAME_ROLE_NAME_WORD +
    '){1,2})[ \\t]+(' +
    NAME_ROLE_ROLE_WORD +
    ')\\b' +
    NAME_ROLE_NOT_FOLLOWED_BY_ANOTHER_ROLE,
  'g',
);

interface NameThenRoleMatch {
  start: number;
  end: number;
  name: string;
  role: BoardRole;
  roleSourceText: string;
  evidenceText: string;
}

/**
 * Global scan, samma "occupied ranges"-princip som scanGroupRolePattern
 * ovan - men EN person per träff (till skillnad från grupp-rollsatsernas
 * namnLISTA), eftersom "Namn Roll"-mönstret alltid beskriver EN person åt
 * gången.
 */
function extractNameThenRoleClauses(
  text: string,
  occupied: Array<[number, number]>,
): NameThenRoleMatch[] {
  const results: NameThenRoleMatch[] = [];
  for (const m of text.matchAll(NAME_THEN_ROLE_NO_SEPARATOR_PATTERN)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (occupied.some(([oStart, oEnd]) => start < oEnd && end > oStart)) {
      continue;
    }
    const role = roleFromGroupWord(m[2]);
    if (!role) continue;
    results.push({
      start,
      end,
      name: m[1].trim(),
      role,
      roleSourceText: m[2].trim(),
      evidenceText: m[0].trim(),
    });
    occupied.push([start, end]);
  }
  return results;
}

/**
 * DEL 9 B (BRF-021B) + DEL 2-12 (BRF-021B3) + DEL 3-5 (BRF-044):
 * strukturerad extraktion ovanpå de lokaliserade sektionerna. Ingen AI/LLM
 * (projektet har ingen sådan integration) - samma deterministiska
 * regelmotor som webbcrawl-fallet, kompletterad med grupp-rollsatser och
 * (BRF-044) separatorlösa "Namn Roll"-satser (se ovan).
 *
 * MEDVETET INTE implementerat: automatisk "generell LEDAMOT"-tilldelning
 * för en bar "styrelsen ... sammansättning: A, B, C"-uppräkning UTAN
 * någon egen rolltext (DEL 3 Nivå 3/DEL 5). Motivering: en sådan mening
 * utesluter STRUKTURELLT ALDRIG att en av de uppräknade personerna även
 * är ordförande (eller innehar en annan specifik funktion) - den
 * informationen står i så fall NORMALT på ett annat ställe i dokumentet
 * (t.ex. en signatursida), vilket DEL 3 Nivå 4 uttryckligen förbjuder
 * som ENDA grund för en rolltilldelning. Att ändå gissa LEDAMOT skulle
 * alltså kunna ge en KONFIDENT FEL roll för just den personen - värre än
 * inget fynd alls. Se DEL 16-fixturen "otydlig styrelselista ska inte
 * tilldelas specifik roll" för det avsedda beteendet.
 */
export function extractAnnualReportBoardMembers(
  pages: { pageNumber: number; text: string }[],
): { section: BoardSectionMatch | null; members: AnnualReportBoardMember[] } {
  const { sections, collected } = collectAnnualReportBoardMatches(pages);
  if (sections.length === 0) {
    return { section: null, members: [] };
  }
  return { section: sections[0], members: dedupeBoardMembers(collected) };
}

/**
 * BRF-114: revisor/valberedning UTESLUTS ur ett styrelseresultat (DEL 7,
 * BRF-021B) - men de är värdefulla som "identifierade men ej styrelse"
 * (revisorn ska synas som exkluderad i granskningen, inte försvinna).
 * Denna funktion returnerar därför den OFILTRERADE insamlingen + alla
 * lokaliserade sektioner, så att board-observation-extractor.ts kan
 * klassificera i stället för att kasta.
 */
export function collectAnnualReportBoardMatches(
  pages: { pageNumber: number; text: string }[],
): { sections: BoardSectionMatch[]; collected: AnnualReportBoardMember[] } {
  const sections = locateBoardSections(pages);
  const collected: AnnualReportBoardMember[] = [];
  if (sections.length === 0) return { sections, collected };

  for (const section of sections) {
    // Steg 1 (DEL 3-5): explicita grupp-rollsatser, konsumerar sin egen text.
    const groupMatches = extractGroupRoleClauses(section.text);
    for (const match of groupMatches) {
      for (const name of match.names) {
        collected.push({
          name,
          role: match.role,
          roleSourceText: match.roleSourceText,
          pageNumber: section.pageNumber,
          evidenceText: match.evidenceText,
          matchKind: 'GROUP_CLAUSE',
          sectionHeading: section.matchedMarker,
          // BRF-120D: en grupp-rollsats delar EN rad text mellan flera namn -
          // ingen positionell per-person-svans är meningsfull här. Löptexts-
          // passet nedan (namn-ankrat) kan ändå fylla i startDate/endDate/
          // periodNote om dokumentet uttrycker det ("sedan DATUM" etc.).
          startDate: null,
          endDate: null,
          periodNote: null,
        });
      }
    }

    // Blanka bort de redan konsumerade textsträckorna (samma längd bevarad,
    // så kvarvarande index inte förskjuts) innan resten av texten går
    // vidare till den befintliga per-segment-motorn.
    let remainingText = section.text;
    for (const match of [...groupMatches].sort((a, b) => b.start - a.start)) {
      remainingText =
        remainingText.slice(0, match.start) +
        ' '.repeat(match.end - match.start) +
        remainingText.slice(match.end);
    }

    // Steg 2 (BRF-044 DEL 3-5): separatorlösa "Namn Roll"-satser (t.ex.
    // "Klas Pettersson Ordförande"), konsumerar sin egen text precis som
    // grupp-rollsatserna. Byggd och dry-run-verifierad mot hela
    // 62-dokumentskorpusen INNAN aktivering - se filkommentaren ovan.
    const nameRoleOccupied: Array<[number, number]> = [];
    const nameRoleMatches = extractNameThenRoleClauses(
      remainingText,
      nameRoleOccupied,
    );
    // BRF-120D: `matchAll` (i extractNameThenRoleClauses) ger träffar i
    // stigande textordning - varje träffs "svans" (texten fram till NÄSTA
    // träffs start, eller sektionens slut för den sista) kan innehålla 0-2
    // datum + en notering, HELT UTAN att någon kolumnrubrik ("Från"/"Till"/
    // "Notering") någonsin läses - bara POSITIONEN direkt efter rollordet
    // avgör (se board-temporal-extractor.ts).
    for (let i = 0; i < nameRoleMatches.length; i += 1) {
      const match = nameRoleMatches[i];
      const tailEnd =
        i + 1 < nameRoleMatches.length
          ? nameRoleMatches[i + 1].start
          : remainingText.length;
      const temporal = extractPositionalTemporalTail(
        remainingText,
        match.end,
        tailEnd,
      );
      collected.push({
        name: match.name,
        role: match.role,
        roleSourceText: match.roleSourceText,
        pageNumber: section.pageNumber,
        evidenceText: match.evidenceText,
        matchKind: 'NAME_THEN_ROLE',
        sectionHeading: section.matchedMarker,
        startDate: temporal.startDate,
        endDate: temporal.endDate,
        periodNote: temporal.note,
      });
    }
    let textAfterNameRole = remainingText;
    for (const match of [...nameRoleMatches].sort(
      (a, b) => b.start - a.start,
    )) {
      textAfterNameRole =
        textAfterNameRole.slice(0, match.start) +
        ' '.repeat(match.end - match.start) +
        textAfterNameRole.slice(match.end);
    }

    // Steg 3 (BRF-021B, DEL 6/8 i BRF-021B3): explicit INDIVIDUELL roll
    // ("Namn, Roll" / "Roll: Namn" / "Namn – Roll") via den befintliga,
    // oförändrade motorn.
    const segments = splitIntoNameRoleSegments(textAfterNameRole);
    const blocks: ContentBlock[] = segments.map((segment) => ({
      text: segment,
      lines: [segment],
      linkTexts: [],
    }));
    const found = extractBoardMembers(blocks);
    for (const member of found) {
      const evidenceSegment =
        segments.find((s) =>
          s.toLowerCase().includes(member.name.toLowerCase()),
        ) ?? section.text;
      collected.push({
        ...member,
        pageNumber: section.pageNumber,
        evidenceText: evidenceSegment.trim(),
        matchKind: 'SEGMENT',
        sectionHeading: section.matchedMarker,
        // BRF-120D: ett segmentfynd ("Namn, Roll") saknar en egen
        // positionell svans (segmentgränsen skär av precis efter rollordet
        // - se filkommentaren om splitIntoNameRoleSegments). Löptextspasset
        // nedan kan ändå fylla i fälten från övrig sektionstext.
        startDate: null,
        endDate: null,
        periodNote: null,
      });
    }
  }

  // BRF-120D: löptextspass (namn-ankrat, kräver INGEN tabell/kolumnrubrik) -
  // gäller ENDAST fyndtyper som ALDRIG fick en egen positionell svans
  // (GROUP_CLAUSE/SEGMENT/HEADING_LIST). Ett NAME_THEN_ROLE-fynd har REDAN
  // en exakt avgränsad svans (fram till nästa persons fyndstart) - ett
  // "inget datum hittades där" är då ett definitivt, korrekt resultat för
  // just den personen, inte en lucka att fylla i. Ett namn-ankrat löptexts-
  // sök i en tätt packad tabellrad (flera personer inom några tiotal
  // tecken) skulle annars kunna plocka upp GRANNRADENS datum/notering -
  // konkret bekräftat i BRF-120D:s egen pilot (Johnny Eskilsson fick
  // Sebastian Mangelsens notering, Daniel Krans fick Elke Mangelsens
  // slutdatum) innan denna avgränsning lades till.
  const sectionTextByPage = new Map(
    sections.map((s) => [s.pageNumber, s.text]),
  );
  for (const member of collected) {
    if (member.matchKind === 'NAME_THEN_ROLE') continue;
    if (member.startDate && member.endDate && member.periodNote) continue;
    const sectionText = sectionTextByPage.get(member.pageNumber);
    if (!sectionText) continue;
    const prose = extractProseTemporalInfo(sectionText, member.name);
    const merged = mergeTemporalInfo(
      {
        startDate: member.startDate,
        endDate: member.endDate,
        note: member.periodNote,
      },
      prose,
    );
    member.startDate = merged.startDate;
    member.endDate = merged.endDate;
    member.periodNote = merged.note;
  }

  return { sections, collected };
}

/**
 * DEL 7 (BRF-021B) + DEL 6 (BRF-044): revisor och valberedning är INTE
 * styrelsen; DEL 10/11: deduplicera samma (namn, roll) - behåll den
 * TIDIGASTE sidan.
 */
export function dedupeBoardMembers(
  collected: AnnualReportBoardMember[],
): AnnualReportBoardMember[] {
  const withoutRevisor = collected.filter(
    (m) => m.role !== BoardRole.REVISOR && m.role !== BoardRole.VALBEREDNING,
  );
  const bestByKey = new Map<string, AnnualReportBoardMember>();
  for (const member of withoutRevisor) {
    const key = `${member.name.trim().toLowerCase()}|${member.role}`;
    const existing = bestByKey.get(key);
    if (!existing || member.pageNumber < existing.pageNumber) {
      bestByKey.set(key, member);
    }
  }
  return [...bestByKey.values()];
}
