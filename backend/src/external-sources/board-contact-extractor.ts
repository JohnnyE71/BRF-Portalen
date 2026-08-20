import { BoardRole } from '../../generated/prisma/client';
import { ContentBlock, PageLink } from './page-content-parser';

/**
 * Ren, deterministisk styrelse-/kontaktextraktion (BRF-015, förbättrad i
 * BRF-016 §2-4). Samma "precision > recall"-princip som resten av crawler-
 * lagret: en svag/tvetydig träff hoppas hellre över än gissas fram. Ingen
 * extern personsökning - detta letar BARA efter namn+roll-mönster på den
 * REDAN hämtade sidan. INGEN AI/fuzzy-splittring - se namesplitting-reglerna
 * nedan, dokumenterade i docs/PROJECT_STATUS.md (BRF-016).
 */

export interface ExtractedBoardMember {
  name: string;
  role: BoardRole;
  /** Originaltexten källan använde för rollen (t.ex. "Styrelseordförande"), se BRF-016 §4. */
  roleSourceText: string;
}

// ---------------------------------------------------------------------
// Namesplitting (BRF-016 §2-3)
//
// REGEL: ett namn ÄR maximalt 3 "riktiga" (kapitaliserade, icke-partikel)
// ord, plus valfritt antal namnpartiklar (von/af/de/la/...). En sekvens med
// FLER än 3 kapitaliserade ord UTAN en explicit avgränsare (komma/och/&/
// semikolon/radbrytning/skilda länkar) är strukturellt tvetydig - "Mona
// Skafsgaard Jennie Andersson" (4 ord, ingen avgränsare) förkastas hellre
// än att gissas som EN eller TVÅ personer. Detta är den konkreta lösningen
// på BRF-015-buggen.
//
// Med en EXPLICIT avgränsare delas segmentet upp och VARJE del valideras
// OBEROENDE mot samma regel - om någon del inte ser ut som ett namn
// förkastas HELA fyndet (ingen delvis gissning).
// ---------------------------------------------------------------------

/** Vanliga svenska/nordiska namnpartiklar - räknas inte som egna "namnord" vid längdvalidering. */
const NAME_PARTICLES = new Set([
  'von',
  'af',
  'de',
  'la',
  'van',
  'der',
  'den',
  'zu',
  'du',
  'le',
  'da',
  'do',
  'del',
]);

const MIN_NAME_WORDS = 2;
const MAX_NAME_WORDS = 3;

// BRF-016-piloten mot allabrf.se/.../styrelse hittade en verklig falsk
// positiv: en kontaktformulär-modals rubrik "Kontakta BRF Antennen" är tre
// kapitaliserade ord (klarar realWordCount 2-3) och blev därför felaktigt
// godkänd som namn. "BRF" är en organisatorisk förkortning som ALDRIG kan
// vara en del av ett personnamn - en hård, domän-grundad regel (inte en
// gissning/heuristik) som utesluter segmentet oavsett källa.
const NON_NAME_WORDS = new Set(['brf']);

function isCapitalizedWord(word: string): boolean {
  // Tillåter bindestreck (Lars-Erik) - hela ordet ska vara ETT kapitaliserat token.
  return /^[A-ZÅÄÖ][a-zåäöA-ZÅÄÖ-]*$/.test(word);
}

function isNameParticle(word: string): boolean {
  return NAME_PARTICLES.has(word.toLowerCase());
}

/**
 * Ett enskilt namnsegment (INGEN avgränsare kvar) - kräver att varje ord
 * antingen är kapitaliserat eller en känd partikel, att första/sista ordet
 * är kapitaliserat, att INGET ord är en känd icke-namn-token (t.ex. "BRF"),
 * och att antalet RIKTIGA (icke-partikel) ord är 2-3.
 */
export function looksLikeName(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < MIN_NAME_WORDS) return false;
  if (words.some((w) => NON_NAME_WORDS.has(w.toLowerCase()))) return false;
  if (!words.every((w) => isCapitalizedWord(w) || isNameParticle(w)))
    return false;
  if (
    !isCapitalizedWord(words[0]) ||
    !isCapitalizedWord(words[words.length - 1])
  )
    return false;
  const realWordCount = words.filter((w) => !isNameParticle(w)).length;
  return realWordCount >= MIN_NAME_WORDS && realWordCount <= MAX_NAME_WORDS;
}

// Explicita avgränsare: komma, semikolon, snedstreck, "&", radbrytning,
// eller ordet "och" som ett eget ord (word boundary, för att inte råka
// matcha inuti ett namn). Radbrytning ingår här som ett vanligt tecken
// eftersom anroparen (extractBoardMembers) skickar in text där <br>/källans
// egna radbrytningar bevarats som "\n" (se ContentBlock.lines) - textfältet
// från cheerio kollapsar annars bort dem helt.
const DELIMITER_PATTERN = /\s*(?:,|;|\/|&|\n|\boch\b)\s*/i;

/**
 * Delar ETT textsegment i flera namn OM det finns en explicit avgränsare
 * OCH samtliga delar valideras som namn. Utan avgränsare: returnerar
 * segmentet som EN person om det ser ut som ett namn, annars ingen (aldrig
 * en gissad split).
 */
function splitPersonNamesInSegment(rawSegment: string): string[] {
  const trimmed = rawSegment.trim();
  if (!trimmed) return [];

  if (DELIMITER_PATTERN.test(trimmed)) {
    const parts = trimmed
      .split(DELIMITER_PATTERN)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2 && parts.every(looksLikeName)) {
      return parts;
    }
    return []; // en del validerade inte - hellre inget än en felaktig split
  }

  return looksLikeName(trimmed) ? [trimmed] : [];
}

/**
 * Namnsplittring för HELA namnkandidaten till en roll - prövar i tur och
 * ordning de starkaste signalerna först:
 * 1) Flera <a>-länkar i samma block, var och en ett giltigt namn (starkast
 *    - riktig DOM-struktur, "flera länkar under samma roll").
 * 2) Textbaserad avgränsare (komma/och/&/semikolon/snedstreck/radbrytning).
 * 3) Ett enda namn utan avgränsare.
 */
export function splitPersonNames(input: {
  text: string;
  linkTexts?: string[];
}): string[] {
  const linkTexts = (input.linkTexts ?? [])
    .map((t) => t.trim())
    .filter(Boolean);
  if (linkTexts.length >= 2 && linkTexts.every(looksLikeName)) {
    return linkTexts;
  }

  return splitPersonNamesInSegment(input.text);
}

// ---------------------------------------------------------------------
// Rollnormalisering (BRF-016 §4) - konservativ, gissar aldrig en roll som
// inte framgår. `sourceText` bevarar HELA det matchade roll-ORDET (t.ex.
// "Styrelseordförande"), inte bara kärnan, oavsett vilken BoardRole det
// normaliseras till.
// ---------------------------------------------------------------------

const ROLE_CORE =
  '(?:ordf[oö]rande|kass[oö]r|sekreterare|suppleant|ledamot|revisor|valberedning)';
// Tillåter ett hopskrivet svenskt prefix (t.ex. "styrelse" i
// "styrelseordförande") ELLER "vice ordförande" som egen fras - men INTE
// ett separat föregående ord (se filkommentar i extractManagingAgent-stil:
// "styrelsens ordförande" fångar bara "ordförande", inte hela frasen,
// eftersom mellanslag inte ingår i prefix-teckenklassen).
const ROLE_TOKEN_SOURCE = `(vice\\s*${ROLE_CORE}|[a-zA-ZåäöÅÄÖ]*${ROLE_CORE})`;
const ROLE_TOKEN_PATTERN = new RegExp(ROLE_TOKEN_SOURCE, 'i');
const ROLE_ONLY_PATTERN = new RegExp(`^${ROLE_TOKEN_SOURCE}\\s*[:\\-]?$`, 'i');

// Rått namnsegment - tillåter avgränsartecken (komma/&/snedstreck/
// semikolon/radbrytning) INOM segmentet så splitPersonNames() kan hantera
// flerpersonslistor; stoppar vid meningsslut (ingen punkt i teckenklassen).
//
// BRF-016-piloten mot jakten.nu/kontakt/ visade en verklig lucka: samma
// block kan innehålla FLERA "etikett: värde"-fält på separata rader (t.ex.
// "Valberedning:\nMona Skafsgaard\nJennie Andersson\nE-post: ...") - utan
// spärr sväljer den giriga teckenklassen in nästa rads etikett-ORD ("E-post",
// kolon stoppar redan matchningen men själva ordet hinner tas med), vilket
// gör att all-or-nothing-splitregeln förkastar HELA fyndet (namnen också)
// eftersom "E-post" inte validerar som namn. Den negativa lookaheaden
// `(?!\n[^\n]*:)` stoppar segmentet INNAN en ny "\nnågotord:"-rad påbörjas -
// en strukturell, deterministisk gräns (ingen gissning om innehållet).
const RAW_NAME_SEGMENT_SOURCE =
  '([A-ZÅÄÖ](?:(?!\\n[^\\n]*:)[A-Za-zÅÄÖåäö&,;/\\n -]){0,80})';

const ROLE_THEN_NAME_PATTERN = new RegExp(
  `${ROLE_TOKEN_SOURCE}\\s*[:\\-]?\\s*${RAW_NAME_SEGMENT_SOURCE}`,
  'i',
);
const NAME_THEN_ROLE_PATTERN = new RegExp(
  `${RAW_NAME_SEGMENT_SOURCE}\\s*[-–,(]\\s*${ROLE_TOKEN_SOURCE}\\)?`,
  'i',
);

function roleFromText(text: string): BoardRole | null {
  const t = text.toLowerCase();
  if (/vice\s*ordf[oö]rande/.test(t)) return BoardRole.VICE_ORDFORANDE;
  if (/ordf[oö]rande/.test(t)) return BoardRole.ORDFORANDE;
  if (/kass[oö]r/.test(t)) return BoardRole.KASSOR;
  if (/sekreterare/.test(t)) return BoardRole.SEKRETERARE;
  if (/suppleant/.test(t)) return BoardRole.SUPPLEANT;
  if (/ledamot/.test(t)) return BoardRole.LEDAMOT;
  if (/revisor/.test(t)) return BoardRole.REVISOR;
  if (/valberedning/.test(t)) return BoardRole.VALBEREDNING;
  return null;
}

interface RoleContext {
  role: BoardRole;
  sourceText: string;
  /** Hur många block sedan kontexten sattes - används för att begränsa hur långt den propagerar (BRF-016 §2, HTML-listor). */
  blocksSince: number;
}

const MAX_ROLE_CONTEXT_PROPAGATION_BLOCKS = 20;

function pushAll(
  results: ExtractedBoardMember[],
  seen: Set<string>,
  names: string[],
  role: BoardRole,
  sourceText: string,
) {
  for (const name of names) {
    const key = `${name.trim().toLowerCase()}|${role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      name: name.trim(),
      role,
      roleSourceText: sourceText.trim(),
    });
  }
}

/**
 * Går igenom blocken i dokumentordning och extraherar (namn, roll)-par.
 * Se filkommentaren ovan för namnsplittringsreglerna. En "roll-only"-rubrik
 * (t.ex. ett ensamt "Valberedning") sätter en rollkontext som efterföljande
 * namnliknande block (t.ex. <li>-poster i en lista) ärver tills en ny
 * rollrubrik ses eller ett tak på antal block passeras.
 */
export function extractBoardMembers(
  blocks: ContentBlock[],
): ExtractedBoardMember[] {
  const results: ExtractedBoardMember[] = [];
  const seen = new Set<string>();
  let roleContext: RoleContext | null = null;

  for (const block of blocks) {
    if (roleContext) {
      roleContext.blocksSince += 1;
      if (roleContext.blocksSince > MAX_ROLE_CONTEXT_PROPAGATION_BLOCKS) {
        roleContext = null;
      }
    }

    // Radbrytnings-medveten text (källans egna radbrytningar OCH <br>
    // bevarade som "\n") - `block.text` har kollapsat bort dem helt, vilket
    // annars gör "Namn<br>Namn" omöjligt att skilja från "Namn Namn" (se
    // BRF-016 §2). Motsvarar `block.text` när blocket bara har en rad.
    const matchText =
      block.lines.length > 0 ? block.lines.join('\n') : block.text;

    // 1) Label/value-struktur (dt/dd, th/td) - säkrast.
    if (block.label && ROLE_TOKEN_PATTERN.test(block.label.trim())) {
      const role = roleFromText(block.label);
      const roleMatch = block.label.trim().match(ROLE_TOKEN_PATTERN);
      if (role && roleMatch) {
        const names = splitPersonNames({
          text: matchText,
          linkTexts: block.linkTexts,
        });
        if (names.length > 0) {
          pushAll(results, seen, names, role, roleMatch[0]);
          continue;
        }
      }
    }

    // 2) "Roll: Namn" inom blocket.
    const roleFirst = matchText.match(ROLE_THEN_NAME_PATTERN);
    if (roleFirst) {
      const role = roleFromText(roleFirst[1]);
      if (role) {
        const names = splitPersonNames({
          text: roleFirst[2],
          linkTexts: block.linkTexts,
        });
        if (names.length > 0) {
          pushAll(results, seen, names, role, roleFirst[1]);
          continue;
        }
      }
    }

    // 3) "Namn – Roll" inom blocket.
    const nameFirst = matchText.match(NAME_THEN_ROLE_PATTERN);
    if (nameFirst) {
      const role = roleFromText(nameFirst[2]);
      if (role) {
        const names = splitPersonNames({
          text: nameFirst[1],
          linkTexts: block.linkTexts,
        });
        if (names.length > 0) {
          pushAll(results, seen, names, role, nameFirst[2]);
          continue;
        }
      }
    }

    // 4) Ett block som ENDAST innehåller en rollrubrik (t.ex. "Valberedning")
    //    sätter kontext för efterföljande namnliknande block.
    const roleOnlyMatch = matchText.trim().match(ROLE_ONLY_PATTERN);
    if (roleOnlyMatch) {
      const role = roleFromText(roleOnlyMatch[1]);
      if (role) {
        roleContext = { role, sourceText: roleOnlyMatch[1], blocksSince: 0 };
        continue;
      }
    }

    // 5) Under en aktiv rollkontext: ett block som SJÄLVT bara är namn
    //    (ingen egen rolltext) ärver kontextens roll - täcker HTML-listor
    //    och flera personblock under samma rubrik.
    if (roleContext) {
      const names = splitPersonNames({
        text: matchText,
        linkTexts: block.linkTexts,
      });
      if (names.length > 0) {
        pushAll(results, seen, names, roleContext.role, roleContext.sourceText);
        continue;
      }
    }
  }

  return results;
}

const BOARD_CONTACT_FOLLOW_KEYWORDS = [
  'styrelse',
  'styrelsen',
  'kontakt',
  'kontakta oss',
  'organisation',
  'om föreningen',
];

/**
 * Interna länkar (samma värdnamn) vars text/sökväg matchar sprintens lista
 * av relevanta sidor - används för att veta vilka ytterligare sidor "Sök
 * styrelse & kontakt" ska följa, utöver den redan godkända källans egen
 * sida.
 */
export function findBoardContactLinks(
  links: PageLink[],
  siteHostname: string,
): PageLink[] {
  const seen = new Set<string>();
  const result: PageLink[] = [];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href);
    } catch {
      continue;
    }
    if (url.hostname !== siteHostname) continue;
    if (seen.has(url.toString())) continue;
    const haystack = `${link.text} ${url.pathname}`.toLowerCase();
    if (BOARD_CONTACT_FOLLOW_KEYWORDS.some((k) => haystack.includes(k))) {
      seen.add(url.toString());
      result.push(link);
    }
  }
  return result;
}
