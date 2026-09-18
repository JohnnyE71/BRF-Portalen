import { BoardRole } from '../../generated/prisma/client';
import { ContentBlock, PageLink } from './page-content-parser';
import { MANAGING_AGENT_WORDS_LOWERCASE } from './managing-agent-words';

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
  /**
   * BRF-021C DEL 8: e-post EXPLICIT samlokaliserad med DETTA namn+roll i
   * SAMMA block (t.ex. "Anna Andersson, ordförande, anna@brf.se") - `null`
   * om inget sådant hittades. Sätts ENDAST när blocket beskriver EN enda
   * person (se extractBoardMembers) - en adress i ett block med FLERA namn
   * (t.ex. "Anna och Peter, styrelsen@brf.se") är inte entydigt kopplad till
   * någon av dem och lämnas därför alltid `null` här (hamnar istället som en
   * BRF_GENERAL/BOARD_ROLE-kontakt, se board-contact.service.ts).
   */
  email?: string | null;
  /** Samma samlokaliseringsprincip som `email`. */
  phone?: string | null;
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
//
// BRF-045 DEL 1-2: samma princip utökad med de kanoniska förvaltarnamnen
// (`MANAGING_AGENT_WORDS`, delad källa - se den filens kommentar för
// varför). Konkret, bekräftat fynd som saknade detta skydd: HSB Brf
// Kallkällan i Göteborgs årsredovisning 2024 innehåller den sammansatta
// termen "HSB-ledamot" (en styrelseledamot utsedd av HSB - en legitim
// svensk BRF-term). `NAME_THEN_ROLE_PATTERN` nedan tillåter ETT
// BINDESTRECK som namn/roll-avgränsare, vilket gjorde att bindestrecket
// I "HSB-ledamot" felaktigt tolkades som separatorn - "HSB" hamnade sist
// i det fångade namnet ("Johannes Wikhede HSB"), och utan detta skydd
// klarade det ordräkningen (3 "riktiga" ord) och validerades felaktigt
// som ett namn. Verifierat direkt i produktionsdatabasen innan fixen.
//
// BRF-046 DEL 5/6: samma princip, verklig, privacy-relevant falsk positiv
// från pilotens webbcrawl (Brf Matrosen, matrosen.se/organisation/styrelsen/).
// Sidans faktiska text: "Anders Hammarstrand - Kassör. sekreterare\nBåtsman
// Kapers Gata 78\nE-post: ...". Ett dubblerat/felformulerat rollord
// ("sekreterare" direkt efter "Kassör.") gjorde att `ROLE_THEN_NAME_PATTERN`
// (som tillåter radbrytning i namnfångsten) i praktiken fångade nästa rad -
// personens EGEN GATUADRESS ("Båtsman Kapers Gata 78", tre kapitaliserade
// ord utan siffran) - som om det vore ett namn. Detta är INTE bara en
// precisionsbugg utan en konkret överträdelse av DEL 5:s uttryckliga
// personuppgiftsgräns ("Samla inte: ... privata adresser") - raden
// raderades omedelbart efter upptäckt (se sprintrapporten). Svenska
// gatu-/adressord läggs därför till samma denylist - ingen legitim
// efternamn är ett rent gatu-ord.
const STREET_SUFFIX_WORDS = [
  'gata',
  'gatan',
  'väg',
  'vägen',
  'gränd',
  'gränden',
  'stig',
  'stigen',
  'allé',
  'allén',
  'plan',
  'planen',
  'torg',
  'torget',
  'backe',
  'backen',
];
const NON_NAME_WORDS = new Set([
  'brf',
  ...MANAGING_AGENT_WORDS_LOWERCASE,
  ...STREET_SUFFIX_WORDS,
]);

function isCapitalizedWord(word: string): boolean {
  // Tillåter bindestreck (Lars-Erik) - hela ordet ska vara ETT kapitaliserat token.
  // BRF-021B3 §8: utökad med några ytterligare vanliga svenska/nordiska
  // namntecken (é/è/á/à/ü, t.ex. "Petersén") utöver å/ä/ö - ENDAST en
  // bredare TECKENKLASS (accepterar fler redan-existerande tecken i
  // källtexten), aldrig en stavningskorrigering av vad dokumentet faktiskt
  // innehåller.
  return /^[A-ZÅÄÖ][a-zåäöéèáàüA-ZÅÄÖÉÈÁÀÜ-]*$/.test(word);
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

// BRF-048 DEL 12: plural-former tillagda (kassörer/suppleanter/ledamöter/
// revisorer) - en verklig, bekräftad bugg hittades i en 80-BRF-kontrollerad
// discoverykörning (brflavetten.se/?page=styrelse): rollrubriken "Ledamöter"
// (plural, oregelbunden svensk böjning o->ö) matchade INTE `ROLE_CORE`s
// singularform "ledamot" alls - varken i det strikt ankrade
// `ROLE_ONLY_PATTERN` (rollkontext-rubrik) eller `ROLE_THEN_NAME_PATTERN`.
// Följden: rollrubriken "Ledamöter" föll igenom ALLA extraktionssteg utan
// att nollställa den redan aktiva rollkontexten ("Sekreterare") - tre
// EGENTLIGA ledamöter (Ida Vey, Christina Lindberg, Kent Antonsson) ärvde
// därför felaktigt SEKRETERARE-rollen från föregående rollrubrik. Samma
// strikta ankring (`^...$` i ROLE_ONLY_PATTERN, ingen suffix-wildcard i
// ROLE_TOKEN_SOURCE) hade identiskt drabbat "Suppleanter"/"Revisorer"/
// "Kassörer" (samtliga regelbundna svenska pluraler) - fixat konsekvent
// för alla fyra, inte bara det ena bekräftade fallet.
const ROLE_CORE =
  '(?:ordf[oö]rande|kass[oö]r(?:er)?|sekreterare|suppleant(?:er)?|ledamot|ledam[oö]ter|revisor(?:er)?|valberedning)';
// BRF-046 DEL 5/6: verkligt, bekräftat fynd (faxefjall.se/styrelsen/,
// pilotens webbcrawl) - texten "Catarina Backgård, Ordförande
// valberedningen" beskriver valberedningens EGEN ordförande, inte
// styrelsens. Utan detta tillägg fångade `[a-zA-ZåäöÅÄÖ]*${ROLE_CORE}`
// (som INTE tillåter mellanslag i prefix-teckenklassen) bara "Ordförande"
// och tappade " valberedningen" helt - vilket felaktigt gav BoardRole
// ORDFORANDE (styrelsens ordförande) istället för VALBEREDNING. Detta
// EGNA, tidigare alternativet måste stå FÖRE de andra i alternerings-
// listan (regex `|` provar i ordning, och den generella "vice\s*ROLE_CORE"
// eller `${ROLE_CORE}` ensam skulle annars matcha kortare och vinna
// först).
const ROLE_CORE_VALBEREDNING_ORDFORANDE = `${ROLE_CORE}\\s+(?:i\\s+)?valberedningen`;
// Tillåter ett hopskrivet svenskt prefix (t.ex. "styrelse" i
// "styrelseordförande") ELLER "vice ordförande" som egen fras - men INTE
// ett separat föregående ord (se filkommentar i extractManagingAgent-stil:
// "styrelsens ordförande" fångar bara "ordförande", inte hela frasen,
// eftersom mellanslag inte ingår i prefix-teckenklassen).
const ROLE_TOKEN_SOURCE = `(${ROLE_CORE_VALBEREDNING_ORDFORANDE}|vice\\s*${ROLE_CORE}|[a-zA-ZåäöÅÄÖ]*${ROLE_CORE})`;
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
// BRF-021B3 §8: samma utökade teckenklass som isCapitalizedWord() (é/è/á/à/ü).
const RAW_NAME_SEGMENT_SOURCE =
  '([A-ZÅÄÖ](?:(?!\\n[^\\n]*:)[A-Za-zÅÄÖåäöéèáàüÉÈÁÀÜ&,;/\\n -]){0,80})';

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
  // BRF-046 DEL 5/6: "valberedning" kollas FÖRST, oavsett vilket annat
  // rollord som råkar stå i samma fångade text (t.ex. "Ordförande
  // valberedningen") - ett omnämnande av valberedningen gör ALLTID att
  // fyndet gäller valberedningen, aldrig styrelsen, oavsett ordordning.
  if (/valberedning/.test(t)) return BoardRole.VALBEREDNING;
  // BRF-048 DEL 12: samma "kollas FÖRST"-princip som valberedning ovan -
  // ett verkligt, bekräftat fynd (brflavetten.se/?page=styrelse) visade att
  // "Revisorssuppleant" (revisorns EGEN suppleant, en revisionsroll - inte
  // en styrelseroll) annars föll igenom till den generella
  // suppleant-kontrollen nedan (prefixet "Revisorss" absorberas av
  // ROLE_TOKEN_SOURCE:s ordagranna prefix-wildcard) och felaktigt gav
  // BoardRole SUPPLEANT - en styrelsesuppleant-roll personen ALDRIG haft.
  // Mappas till REVISOR (redan uteslutet från BoardMember, se
  // board-contact.service.ts DEL 4) - samma "hellre inget fynd"-utfall som
  // en vanlig revisor.
  if (/revisorssuppleant/.test(t)) return BoardRole.REVISOR;
  if (/vice\s*ordf[oö]rande/.test(t)) return BoardRole.VICE_ORDFORANDE;
  if (/ordf[oö]rande/.test(t)) return BoardRole.ORDFORANDE;
  if (/kass[oö]r/.test(t)) return BoardRole.KASSOR;
  if (/sekreterare/.test(t)) return BoardRole.SEKRETERARE;
  if (/suppleant/.test(t)) return BoardRole.SUPPLEANT;
  // BRF-048 DEL 12: "ledamöter" (oregelbunden plural, o->ö) delar INGEN
  // gemensam textsträng med singularen "ledamot" - måste kollas separat.
  if (/ledamot|ledam[oö]ter/.test(t)) return BoardRole.LEDAMOT;
  if (/revisor/.test(t)) return BoardRole.REVISOR;
  return null;
}

interface RoleContext {
  role: BoardRole;
  sourceText: string;
  /** Hur många block sedan kontexten sattes - används för att begränsa hur långt den propagerar (BRF-016 §2, HTML-listor). */
  blocksSince: number;
}

const MAX_ROLE_CONTEXT_PROPAGATION_BLOCKS = 20;

// BRF-021C DEL 8/9: samma mönster som generic-field-extractor.ts's
// extractEmail/extractPhone (medvetet INTE importerat därifrån - den filen
// söker sidan-övergripande, den här ENDAST inom ett redan avgränsat block).
//
// BRF-048 DEL 9: toppdomänen (efter sista punkten) begränsad till GEMENA
// bokstäver - en verklig, bekräftad extraktionsartefakt hittades i en
// 80-BRF-kontrollerad discoverykörning: block-texten "styrelsen@37an.net
// Brev ..." (utan mellanslag mellan domän och nästa etikett i den
// hopklumpade textnoden) gjorde att `[a-zA-Z]{2,}` (obegränsad, skiftlägs-
// okänslig) girigt även åt upp följande ord ("Brev"/"Telefon") som om det
// vore en del av toppdomänen - "styrelsen@37an.netBrev". Riktiga toppdomäner
// skrivs genomgående gement i skrapad text - en versal DIREKT efter ett
// redan giltigt toppdomänsmönster är alltid en signal att nästa etikett-ord
// börjar, aldrig en del av adressen. Verifierat mot HELA databasen (151
// lagrade kontakt-e-postadresser): 0 legitima adresser hade en versal i
// toppdomänsdelen - samtliga 4 befintliga träffar var bekräftade artefakter
// av exakt detta mönster.
const CO_LOCATED_EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/;
const CO_LOCATED_PHONE_PATTERN =
  /\b0\d{1,3}[-\s]?\d{2,3}[-\s]?\d{2}[-\s]?\d{2}\b/;

/**
 * BRF-021C DEL 8: söker EFTER en e-post/telefon inom EXAKT samma blocktext
 * som ett namn+roll-fynd kom från - detta är den konkreta, deterministiska
 * tolkningen av "källan själv gör kopplingen tydlig" (aldrig hela sidans
 * text, aldrig ett angränsande block).
 */
function extractCoLocatedContact(blockText: string): {
  email: string | null;
  phone: string | null;
} {
  const email = blockText.match(CO_LOCATED_EMAIL_PATTERN)?.[0] ?? null;
  const phone = blockText.match(CO_LOCATED_PHONE_PATTERN)?.[0] ?? null;
  return { email, phone };
}

function pushAll(
  results: ExtractedBoardMember[],
  seen: Set<string>,
  names: string[],
  role: BoardRole,
  sourceText: string,
  // BRF-021C DEL 8: satt av anroparen ENDAST när `names.length === 1` - se
  // ExtractedBoardMember.email-kommentaren för varför en lista med flera
  // namn aldrig får en personbunden kontakt här.
  coLocated?: { email: string | null; phone: string | null },
) {
  for (const name of names) {
    const key = `${name.trim().toLowerCase()}|${role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // BRF-016s befintliga tester jämför med toEqual() mot objekt UTAN
    // email/phone-nycklar alls - `?? undefined` (inte `?? null`) gör att
    // Jests toEqual (som behandlar en `undefined`-nyckel som frånvarande)
    // fortsätter matcha dem oförändrat när inget samlokaliserat fynd finns.
    results.push({
      name: name.trim(),
      role,
      roleSourceText: sourceText.trim(),
      email: coLocated?.email ?? undefined,
      phone: coLocated?.phone ?? undefined,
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
  // BRF-047 DEL 1-2: en BARA namnliknande block (inget eget rollord) som
  // INTE står under en redan aktiv rollkontext hålls kvar EN iteration i
  // väntan på att NÄSTA block visar sig vara en ren rollrubrik ("Namn"
  // omedelbart följt av "Roll" i SEPARATA block, t.ex. HTML-listor där
  // varje person har ett eget <p>-block före sitt eget rollblock).
  //
  // Konkret, bekräftat fynd (tre verkliga, oberoende webbplatser -
  // brflarjedalen.se, linne4145.se, breitenfeld.se): utan detta gav den
  // befintliga rollkontexten (avsedd för "rollrubrik FÖLJT AV flera namn",
  // t.ex. Valberedning-listan nedan) motsatt effekt på denna layout -
  // rollen från block N+1 tillskrevs istället block N+2 (nästa persons
  // namn), vilket förskjuter VARJE roll ett steg och tappar DEN FÖRSTA
  // personen helt (inget rollblock föregår hen). Exempel: Brf Lärjedalen
  // tappade sin riktige ordförande Babis Faltsetas helt och visade Cristi
  // Feraru (egentligen vice ordförande) som ordförande istället.
  //
  // Kopplingen är MEDVETET strikt (endast omedelbart föregående block) -
  // ett block som varken är namn eller roll rensar `pendingName` (se
  // slutet av loopen). Detta matchar exakt de tre bekräftade fallens
  // struktur och gissar aldrig en koppling över ett mellanliggande block.
  let pendingName: { names: string[]; matchText: string } | null = null;
  // BRF-048 DEL 12: ett verkligt, bekräftat fynd (gbghus14.se/?page_id=195)
  // visade att en del sidor renderar VARJE namn- och rollblock TVÅ GÅNGER i
  // rad (troligen ett responsivt/tillgänglighets-dubblat markup-mönster,
  // t.ex. "Henrik Rydbeck","Henrik Rydbeck","Ordförande","Ordförande" - fyra
  // block för EN person). Utan denna spärr parade `pendingName`-mekaniken
  // (BRF-047) korrekt det FÖRSTA namn/roll-paret, men den DUBBLERADE
  // rollrubriken (block 2 av 2) triggade sedan ANDRA grenen ("ingen väntande
  // namn - sätt rollkontext framåt") istället för att bara ignoreras - vilket
  // startade om exakt samma förskjutningsbugg BRF-047 redan fixat, fast
  // orsakad av dubblering istället för ren sekvens. Ett block vars text är
  // EXAKT identisk med det OMEDELBART föregående blockets text bär ingen ny
  // information och hoppas därför över helt (som om det inte fanns) - rör
  // varken `pendingName`, `roleContext` eller dess `blocksSince`-räknare.
  let previousMatchText: string | null = null;

  for (const block of blocks) {
    // Radbrytnings-medveten text (källans egna radbrytningar OCH <br>
    // bevarade som "\n") - `block.text` har kollapsat bort dem helt, vilket
    // annars gör "Namn<br>Namn" omöjligt att skilja från "Namn Namn" (se
    // BRF-016 §2). Motsvarar `block.text` när blocket bara har en rad.
    const matchText =
      block.lines.length > 0 ? block.lines.join('\n') : block.text;
    const trimmedMatchText = matchText.trim();

    if (trimmedMatchText.length > 0 && trimmedMatchText === previousMatchText) {
      continue;
    }
    previousMatchText = trimmedMatchText.length > 0 ? trimmedMatchText : null;

    if (roleContext) {
      roleContext.blocksSince += 1;
      if (roleContext.blocksSince > MAX_ROLE_CONTEXT_PROPAGATION_BLOCKS) {
        roleContext = null;
      }
    }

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
          const coLocated =
            names.length === 1 ? extractCoLocatedContact(matchText) : undefined;
          pushAll(results, seen, names, role, roleMatch[0], coLocated);
          pendingName = null;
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
          const coLocated =
            names.length === 1 ? extractCoLocatedContact(matchText) : undefined;
          pushAll(results, seen, names, role, roleFirst[1], coLocated);
          pendingName = null;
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
          const coLocated =
            names.length === 1 ? extractCoLocatedContact(matchText) : undefined;
          pushAll(results, seen, names, role, nameFirst[2], coLocated);
          pendingName = null;
          continue;
        }
      }
    }

    // 4) Ett block som ENDAST innehåller en rollrubrik (t.ex. "Valberedning").
    const roleOnlyMatch = matchText.trim().match(ROLE_ONLY_PATTERN);
    if (roleOnlyMatch) {
      const role = roleFromText(roleOnlyMatch[1]);
      if (role) {
        if (pendingName) {
          // BRF-047: omedelbart föregående block var ett rent namn - denna
          // rollrubrik hör till DET namnet (Namn-block följt av eget
          // Roll-block), inte till block som kommer EFTER denna rubrik.
          // Sätter INTE roleContext framåt - kopplingen är redan löst 1:1.
          const coLocated =
            pendingName.names.length === 1
              ? extractCoLocatedContact(pendingName.matchText)
              : undefined;
          pushAll(
            results,
            seen,
            pendingName.names,
            role,
            roleOnlyMatch[1],
            coLocated,
          );
          pendingName = null;
          roleContext = null;
        } else {
          // Ingen väntande namn - klassisk "rollrubrik FÖLJT AV flera namn"
          // (t.ex. Valberedning-listan) - sätter kontext framåt som förut.
          roleContext = { role, sourceText: roleOnlyMatch[1], blocksSince: 0 };
        }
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
        const coLocated =
          names.length === 1 ? extractCoLocatedContact(matchText) : undefined;
        pushAll(
          results,
          seen,
          names,
          roleContext.role,
          roleContext.sourceText,
          coLocated,
        );
        pendingName = null;
        continue;
      }
    }

    // 6) Inget rollkontext aktivt - om blocket SJÄLVT bara är ett namn
    //    (inget eget rollord), håll det som väntande i EXAKT en iteration
    //    för att kunna paras bakåt med en omedelbart följande rollrubrik
    //    (steg 4 ovan). Se filkommentaren vid `pendingName`-deklarationen.
    if (!roleContext) {
      const names = splitPersonNames({
        text: matchText,
        linkTexts: block.linkTexts,
      });
      if (names.length > 0) {
        pendingName = { names, matchText };
        continue;
      }
    }

    // Blocket matchade inget alls - bryter en ev. namn/roll-angränsning.
    pendingName = null;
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
  // BRF-021C DEL 5: två ytterligare sidtyper sprintuppdraget uttryckligen
  // efterfrågar utöver BRF-016s ursprungliga lista.
  'förvaltning',
  'förtroendevalda',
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
