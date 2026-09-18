/**
 * BRF-034/BRF-035 PRIORITET A: deterministisk, konservativ extraktion av
 * fastighets-/lägenhetsfakta ur en redan extraherad sida (DocumentText).
 * Regel-/regexbaserad, INGEN AI/gissning - "hellre NOT_FOUND än fel
 * gissning".
 *
 * BRF-035 DEL 4: breddad efter att ha läst RIKTIG text i samtliga 23
 * dokument i BRF-030:s benchmark-population (inte gissat i förväg) - fyra
 * distinkta, verkligt observerade mallmönster bekräftades utöver BRF-034:s
 * ursprungliga Grimberget-mening:
 *   - "Föreningen äger fastigheten X" / "innehar tomträtten till
 *     fastigheten X" (Fältspaten/Matrosen/Riksbyggen)
 *   - "på fastigheten finns N byggnader med M lägenheter" (Fältspaten)
 *   - "... i Göteborgs kommun med N lägenheter." (Riksbyggen, flera
 *     fastigheter i samma mening - ENDAST totalantalet är otvetydigt,
 *     INTE fördelningen mellan bostadsrätt/hyresrätt)
 *   - "N lägenheter (upplåtna med bostadsrätt) AREA" / "N lokaler
 *     (hyresrätt) AREA" (HSB Kortedala/Betel, en flattenad objekttabell)
 *   - "Antal lokaler N ... Total bostadsarea X m² Total lokalarea Y m²"
 *     (Riksbyggen Göteborgshus 14/38, samma tabellstil som Matrosen)
 * Varje fält har därför flera kända etikettvarianter, samma princip som
 * key-metrics-extractor.ts. Fler mallar upptäcks troligen i framtida
 * sprintar.
 */
import {
  firstPlausibleMatch,
  normalizeSwedishNumber,
} from './annual-report-number-format';

export interface PropertyFactsResult {
  propertyDesignation?: string;
  apartmentCountResidential?: number;
  apartmentCountRental?: number;
  /**
   * BRF-035 DEL 4: NYTT fält - ett odifferentierat totalantal lägenheter
   * ("... med 431 lägenheter"), använt ENDAST när källtexten inte själv
   * anger fördelningen mellan bostadsrätt/hyresrätt. Blandas ALDRIG ihop
   * med apartmentCountResidential - att anta att samtliga är bostadsrätter
   * vore en gissning (Grimbergets eget exempel visar att en fastighet kan
   * ha BÅDA typerna).
   */
  apartmentCountTotal?: number;
  premisesCount?: number;
  residentialAreaSqm?: number;
  commercialAreaSqm?: number;
  totalAreaSqm?: number;
  /**
   * BRF-038 DEL C: EN EGEN, minimal finding för föreningens 2:a, 3:e...
   * fastighet (se extractPropertyDesignations()) - ALDRIG satt av
   * extractPropertyFacts() själv. Markören är NÖDVÄNDIG (inte bara
   * kosmetisk): utan den kan en sådan finding (proposedFields = ENDAST
   * `{propertyDesignation}`) inte skiljas från en HUVUD-finding vars sida
   * råkade sakna alla andra fält - samma tvetydighet som BRF-035:s
   * `derived`-markör löser för DERIVED-fynd, se annual-report-extraction.
   * service.ts:s computeDedupKind(). Filtreras bort från review-UI:t på
   * samma sätt som derived/formula/inputs (se annual-report-findings.
   * service.ts) - ett internt dedup-/proveniensmärke, inget sakfält.
   */
  additionalDesignation?: true;
}

// Ett ytbelopp ("m²"/"kvm"): samma tresiffrig-gruppering-tvetydighet som
// key-metrics-extractor.ts:s AMOUNT - en yta överstiger i praktiken aldrig
// detta (den största observerade i korpuset är ~30 200 kvm för en stor
// Riksbyggen-förening).
const AREA = `\\d{1,3}(?:\\s\\d{3}){0,2}`;
const MAX_PLAUSIBLE_AREA_SQM = 200_000;
const COUNT = `\\d{1,4}`;

// En svensk fastighetsbeteckning: <namn> <block>:<enhet>, t.ex.
// "Annedal 6:15", "Kärra 43:10", "Biskopsgården 53:10". Det valfria andra
// ordet är MEDVETET gemener-bara (t.ex. "Lilla Le 2:1") - annars matchar
// mönstret för girigt in i en föregående versal rubrik/etikett (bekräftat
// regressionsfall: "Fastighetsbeteckning Förvärv Kommun Staden 5:6" skulle
// annars ge "Kommun Staden 5:6" istället för bara "Staden 5:6").
// BRF-127: `:\\s*` (inte bara `:`) tolererar ett känt, rent PDF-extraktion-
// artefakt - ett mellanslag som ibland hamnar mellan kolon och enhetstalet
// ("Heden 39: 15", verifierad riktig text i 6 av korpusens BRF:er). Det
// fångade mellanslaget normaliseras bort direkt (se `stripColonSpace()`
// nedan) innan strängen någonsin lämnar denna modul - varken
// PROPERTY_DESIGNATION_PATTERNS eller ALL_DESIGNATIONS_RE nedan matchar
// därför NÅGONSIN en beteckning med kvarvarande mellanslag efter kolon.
// BRF-128: `(?:Inom\\s+)?` - ett specifikt, LITERALT prefixord (aldrig ett
// generellt "två versala ord tillåts"-mönster, som skulle riskera att
// glida in i en föregående, orelaterad versal rubrik). "Inom X" är en
// riktig, etablerad svensk fastighetstrakt-namnkonvention (t.ex. "Inom
// Vallgraven" - centrala Göteborg) - verifierad riktig text i 4 BRF/6
// unika beteckningar i denna databas ("Inom Vallgraven 37:11/37:12/41:7/
// 45:2/62:12/62:13"). Utan detta prefix trunkerades traktnamnet till bara
// "Vallgraven", vilket aldrig kan matcha Lantmäteriets riktiga trakt
// ("INOM VALLGRAVEN") - bekräftat NO_MATCH-orsak i BRF-128 STEG 3-5.
const DESIGNATION = `(?:Inom\\s+)?[A-ZÅÄÖ][\\wÅÄÖåäö]*(?:\\s+[a-zåäö]+)?\\s+\\d{1,3}:\\s*\\d{1,4}`;

/** BRF-127: tar bort ett PDF-extraktionsartefakt-mellanslag mellan kolon och enhetstal ("39: 15" → "39:15"). */
function stripColonSpace(designation: string): string {
  return designation.replace(/:\s+/, ':');
}

const PROPERTY_DESIGNATION_PATTERNS = [
  // "Fastighetsbeteckning Förvärv Kommun Annedal 6:15 2005 Göteborg" - en
  // flattenad tabell (rubrikrad följd av värdesrad). Kräver att ordet
  // "Fastighetsbeteckning" förekommer strax innan - annars är "X 6:15"
  // alldeles för svagt för att gissa på egen hand. BRF-127: "[Ff]" (inte en
  // 'i'-flagga på HELA regexet) fångar även den grammatiskt normala, gemena
  // mitt-i-meningen-formen ("... och fastighetsbeteckning Olivedal 14:14.")
  // UTAN att röra DESIGNATIONs egna versalkrav - se regressionstestet
  // nedan om varför en global 'i'-flagga aldrig får användas här.
  new RegExp(`[Ff]astighetsbeteckning[\\s\\S]{0,120}?\\b(${DESIGNATION})\\b`),
  // "Föreningen äger fastigheten Backa 176:1 i Göteborgs kommun." /
  // "Föreningen äger och förvaltar fastigheten Stampen 13:36." (BRF-127,
  // verifierad riktig mening) / "Föreningen innehar tomträtten till
  // fastigheten Kärra 43:10 (...)." MEDVETET utan 'i'-flaggan (skiljt från
  // etikettmönstren i key-metrics-extractor.ts): 'i' hade gjort DESIGNATIONs
  // versalkrav verkningslöst och låtit ett föregående GEMENT ord (t.ex.
  // "byggnad" i "... Nybyggnadsår byggnad Biskopsgården 53:10 ...")
  // felaktigt glida in i fångsten som en del av namnet - bekräftat
  // regressionsfall.
  new RegExp(
    `(?:äger(?:\\s+och\\s+förvaltar)?|innehar\\s+tomträtten\\s+till)\\s+fastigheten\\s+(${DESIGNATION})`,
  ),
  // "Fastighet Upplåts av Avgäldsperiod ... Biskopsgården 53:10 Göteborgs
  // Kommun 10 år ..." - en flattenad tabell, samma princip som ovan.
  new RegExp(
    `Fastighet\\s+Upplåts\\s+av[\\s\\S]{0,120}?\\b(${DESIGNATION})\\b`,
  ),
  // BRF-127: "Föreningens fastighet har beteckningen Vasastaden 12:21."
  // - verifierad riktig mening, ett fjärde, distinkt observerat mallmönster
  // (skiljt från "äger fastigheten X"/"Fastighetsbeteckning X").
  new RegExp(`har\\s+beteckningen\\s+(${DESIGNATION})`),
  // BRF-127: "Föreningen förvärvade fastigheten/fastigheterna Stigberget
  // 1:28 (...)." / "Föreningen förvärvade 1935 fastigheterna Stigberget
  // 1:28 (...)." (årtal ofta inskjutet mellan verb och "fastighet(en|erna)")
  // - verifierad riktig mening, ett historiskt förvärvsomnämnande (skiljt
  // från nuvarande ägande "äger fastigheten X"). "fastigheten" är INTE ett
  // prefix av "fastigheterna" (böjningsändelserna "en"/"erna" läggs båda
  // direkt på stammen "fastighet" - samma etablerade mönster som
  // `DOCUMENTED_PREFIX_PATTERN` i designation-recovery.ts, INTE
  // "fastigheten" + valfritt "rna").
  new RegExp(
    `förvärvade\\s+(?:\\d{4}\\s+)?fastighet(?:en|erna)\\s+(${DESIGNATION})`,
  ),
];

// "Föreningen har 1 hyreslägenhet och 149 bostadsrätter om totalt 8 769
// kvm och 5 lokaler om 66 kvm." - EN mening, fem tal i fast ordning,
// otvetydig fördelning mellan bostadsrätt/hyresrätt/lokal.
const APARTMENTS_AND_AREAS_RE =
  /Föreningen har\s+(\d+)\s+hyreslägenhet(?:er)?\s+och\s+(\d+)\s+bostadsr(?:ä|a)tt(?:er)?\s+om\s+totalt\s+([\d\s]+?)\s*kvm\s+och\s+(\d+)\s+lokal(?:er)?\s+om\s+([\d\s]+?)\s*kvm/i;

// "N lägenheter (upplåtna med bostadsrätt) AREA" - en flattenad
// objekttabell (HSB Kortedala/Betel). Ger BÅDE antal och yta i en och
// samma träff.
const RESIDENTIAL_APARTMENTS_WITH_AREA_RE = new RegExp(
  `(${COUNT})\\s+lägenheter\\s*\\(upplåtna\\s+med\\s+bostadsrätt\\)\\s*(${AREA})?`,
  'i',
);

// "N lokaler (hyresrätt) AREA" - samma tabellstil, för lokaler.
const PREMISES_WITH_TENURE_RE = new RegExp(
  `(${COUNT})\\s+lokaler\\s*\\(hyresrätt\\)\\s*(${AREA})?`,
  'i',
);

// "Antal lokaler 16" (Riksbyggen Göteborgshus 14/38) - separat, enklare
// etikett utan tabellparentes.
const ANTAL_LOKALER_RE = new RegExp(`Antal\\s+lokaler\\s+(${COUNT})\\b`, 'i');

// "På fastigheten finns 4 byggnader med 133 lägenheter" (Fältspaten) - ger
// INTE en bostadsrätt/hyresrätt-fördelning, se apartmentCountTotal ovan.
const BUILDINGS_WITH_APARTMENTS_RE = new RegExp(
  `byggnader?\\s+med\\s+(${COUNT})\\s+lägenheter`,
  'i',
);

// "... i Göteborgs kommun med 431 lägenheter." (Riksbyggen, flera
// fastigheter uppräknade i samma mening) - samma odifferentierade
// totalantal-princip.
const MUNICIPALITY_WITH_APARTMENTS_RE = new RegExp(
  `kommun\\s+med\\s+(${COUNT})\\s+lägenheter`,
  'i',
);

const RESIDENTIAL_AREA_PATTERNS = [
  new RegExp(`Total\\s+bostadsarea\\s+(${AREA})\\s*m²`, 'i'),
];
const COMMERCIAL_AREA_PATTERNS = [
  new RegExp(`Total\\s+lokalarea\\s+(${AREA})\\s*m²`, 'i'),
];

// "Byggnadernas totalyta är 9566 kvm." - fristående mening.
const TOTAL_AREA_RE =
  /(?:Byggnadernas\s+totalyta|Totalyta)\s+(?:är|uppgår till)?\s*([\d\s]+?)\s*kvm/i;

// BRF-038 DEL B/D: HSB:s tomträttsmall - en flattenad "Antal | Benämning |
// Total yta m²"-tabell (bekräftad i 11 av 32 BRF-037-benchmarkdokument,
// samtliga "Föreningen äger och förvaltar Byggnader på fastigheter som
// upplåts med tomträtt i Göteborg kommun"-HSB-mallen). Varje rad har formen
// "<antal> <benämning> <yta>" utan kolumngräns i den redan flattenade
// texten - en direkt regexfångst kan därför INTE (som BRF-037 bevisade
// mot fyra riktiga dokument) tillförlitligt skilja en rads egen yta från
// nästa rads antal. Löst genom att ANKRA på de faktiskt observerade,
// begränsade benämningsfraserna (aldrig gissa på kolumnposition) - en
// rads yta fångas girigt-men-inskränkt fram till nästa KÄNDA
// benämningsfras eller tabellens egen "Totalt N objekt Y"-slutrad.
// Verifierat manuellt mot samtliga 11 dokuments EGNA kontrollsummor
// (summan av alla antal = "Totalt N objekt", summan av alla ytor = den
// sista siffran) - alla 11 stämmer exakt. Denna kontrollsumma används
// ÄVEN i koden nedan som en aktiv valideringsspärr: stämmer den inte
// kasseras HELA tabelltolkningen (ingen partiell/gissad utdata) - "hellre
// NOT_FOUND än fel gissning".
const HSB_TABLE_HEADER_RE = /Antal\s+Benämning\s+Total\s+yta\s*m\s*2?/i;
const HSB_TABLE_FOOTER_RE =
  /Totalt\s+(\d{1,5})\s+objekt\s+([\d\s]+?)(?=\s+[A-ZÅÄÖ]|\s*$)/i;

// Varje post: [fältroll, regex-fras]. Ordningen spelar ingen roll för
// matchning (varje fras är unik/otvetydig), men listas i den ordning de
// oftast observerats. "lägenheter (hyresrätt)" och "lägenheter (upplåtna
// med bostadsrätt)" hålls MEDVETET isär (Brf Lödöse har båda i SAMMA
// tabell - att slå ihop dem vore att gissa bort en verklig, källbelagd
// åtskillnad).
const HSB_TABLE_ROW_PHRASES: Array<{
  role: 'residentialBrf' | 'residentialHyresratt' | 'premises' | 'ignored';
  phrase: string;
}> = [
  {
    role: 'residentialBrf',
    phrase: 'lägenheter\\s*\\(upplåtna\\s+med\\s+bostadsrätt\\)',
  },
  { role: 'residentialHyresratt', phrase: 'lägenheter\\s*\\(hyresrätt\\)' },
  { role: 'premises', phrase: 'lokaler\\s*\\(hyresrätt\\)' },
  {
    role: 'ignored',
    phrase: 'garageplatser(?:,\\s*varav\\s+\\d+\\s*st\\s*MC-platser)?',
  },
  { role: 'ignored', phrase: 'p-platser' },
  { role: 'ignored', phrase: 'MC-platser' },
];
const HSB_ANY_PHRASE_ALT = HSB_TABLE_ROW_PHRASES.map((p) => p.phrase).join('|');
// OBS: INGEN `\b` efter (?:${HSB_ANY_PHRASE_ALT}) i lookahead - flera
// fraser slutar med bokstavligt ")" (t.ex. "bostadsrätt)"), och `\b`
// mellan två icke-ordtecken (")" följt av mellanslag) matchar ALDRIG -
// gjorde att lookahead föll igenom till "Totalt"-grenen och lät en enda
// fångst sluka flera rader (bekräftad, hittad genom att testa mot samtliga
// 11 riktiga dokument innan denna fix).
const HSB_ROW_RE = new RegExp(
  `(\\d{1,4})\\s+(${HSB_ANY_PHRASE_ALT})\\s+([\\d\\s]*?)(?=\\s+\\d{1,4}\\s+(?:${HSB_ANY_PHRASE_ALT})|\\s+Totalt\\s+\\d{1,5}\\s+objekt)`,
  'gi',
);

interface HsbTableResult {
  apartmentCountResidential?: number;
  apartmentCountRental?: number;
  premisesCount?: number;
  residentialAreaSqm?: number;
  commercialAreaSqm?: number;
}

function extractHsbTomtrattTable(text: string): HsbTableResult | undefined {
  const headerMatch = HSB_TABLE_HEADER_RE.exec(text);
  if (!headerMatch) return undefined;

  // Skopa till EXAKT denna tabell - från rubriken till dess egen
  // "Totalt N objekt"-slutrad - så en råkad förekomst av samma fraser i
  // en helt annan tabell längre bort på sidan aldrig blandas in.
  const footerMatch = HSB_TABLE_FOOTER_RE.exec(text.slice(headerMatch.index));
  if (!footerMatch) return undefined;
  const tableText = text.slice(
    headerMatch.index,
    headerMatch.index + footerMatch.index + footerMatch[0].length,
  );

  let totalAntal = 0;
  let totalYta = 0;
  let residentialAreaSqm = 0;
  let commercialAreaSqm = 0;
  let apartmentCountResidential: number | undefined;
  let apartmentCountRental: number | undefined;
  let premisesCount: number | undefined;
  let rowCount = 0;

  HSB_ROW_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HSB_ROW_RE.exec(tableText)) !== null) {
    rowCount++;
    const antal = Number(match[1]);
    const ytaRaw = match[3].trim();
    // Ett fält utan yta över huvud taget (t.ex. ett trasigt radslut) gör
    // hela tabelltolkningen osäker - hellre kasta hela tabellen än gissa.
    if (ytaRaw === '') return undefined;
    const yta = normalizeSwedishNumber(ytaRaw);
    totalAntal += antal;
    totalYta += yta;

    const phraseText = match[2].toLowerCase();
    if (/upplåtna\s+med\s+bostadsrätt/.test(phraseText)) {
      apartmentCountResidential = (apartmentCountResidential ?? 0) + antal;
      residentialAreaSqm += yta;
    } else if (/lägenheter/.test(phraseText)) {
      apartmentCountRental = (apartmentCountRental ?? 0) + antal;
      residentialAreaSqm += yta;
    } else if (/lokaler/.test(phraseText)) {
      premisesCount = (premisesCount ?? 0) + antal;
      commercialAreaSqm += yta;
    }
    // garageplatser/p-platser/MC-platser: konsumeras för radgränsning men
    // bidrar medvetet inte till något PropertyFactsResult-fält - det
    // finns inget sådant fält, och att uppfinna ett vore att lägga till
    // information utöver vad som efterfrågas.
  }

  if (rowCount === 0) return undefined;

  // Aktiv kontrollsumma mot tabellens EGEN "Totalt"-rad - stämmer den
  // inte kasseras HELA tolkningen (ingen partiell utdata).
  const footerAntal = Number(footerMatch[1]);
  const footerYta = normalizeSwedishNumber(footerMatch[2]);
  if (totalAntal !== footerAntal || totalYta !== footerYta) return undefined;

  return {
    apartmentCountResidential,
    apartmentCountRental,
    premisesCount,
    residentialAreaSqm:
      residentialAreaSqm > 0 ||
      apartmentCountResidential !== undefined ||
      apartmentCountRental !== undefined
        ? residentialAreaSqm
        : undefined,
    commercialAreaSqm:
      commercialAreaSqm > 0 || premisesCount !== undefined
        ? commercialAreaSqm
        : undefined,
  };
}

export function extractPropertyFacts(text: string): PropertyFactsResult {
  const result: PropertyFactsResult = {};

  const designation = firstPlausibleMatch(text, PROPERTY_DESIGNATION_PATTERNS);
  if (designation)
    result.propertyDesignation = stripColonSpace(designation.raw.trim());

  // BRF-038 DEL D: HSB-tomträttstabellen FÖRE de generiska mönstren nedan
  // - annars skulle de äldre, kolumnsammanslagnings-känsliga mönstren
  // (RESIDENTIAL_APARTMENTS_WITH_AREA_RE m.fl.) hinna matcha samma tabell
  // FÖRST och ge samma felaktiga värden som BRF-037 bevisade (t.ex. 200
  // istället för 20039 kvm). Endast fält tabelltolkningen FAKTISKT gav
  // (kontrollsummeverifierat) sätts - övriga faller igenom till den
  // vanliga logiken nedan som om tabellen aldrig funnits.
  // BRF-038 DEL D/F: "header detected" hålls MEDVETET åtskilt från
  // "tabelltolkning lyckades" - om vi känner igen HSB-tomträttstabellens
  // egen rubrik ska vi ALDRIG falla tillbaka till de äldre, redan
  // bevisat felaktiga generiska mönstren för just DENNA sidas fält, även
  // om tabellens egen kontrollsumma skulle visa sig inte stämma (då är
  // "hellre NOT_FOUND än fel gissning" rätt svar, INTE en tyst
  // reträtt till ett mönster vi redan vet ger fel siffror här).
  const hsbTableHeaderDetected = HSB_TABLE_HEADER_RE.test(text);
  const hsbTable = extractHsbTomtrattTable(text);
  if (hsbTable) {
    if (hsbTable.apartmentCountResidential !== undefined) {
      result.apartmentCountResidential = hsbTable.apartmentCountResidential;
    }
    if (hsbTable.apartmentCountRental !== undefined) {
      result.apartmentCountRental = hsbTable.apartmentCountRental;
    }
    if (hsbTable.premisesCount !== undefined) {
      result.premisesCount = hsbTable.premisesCount;
    }
    if (hsbTable.residentialAreaSqm !== undefined) {
      result.residentialAreaSqm = hsbTable.residentialAreaSqm;
    }
    if (hsbTable.commercialAreaSqm !== undefined) {
      result.commercialAreaSqm = hsbTable.commercialAreaSqm;
    }
  }

  // Precedens: den otvetydiga femtals-meningen (ger fördelning) FÖRE de
  // enskilda, mer generella mönstren nedan.
  const apartments = hsbTableHeaderDetected
    ? null
    : APARTMENTS_AND_AREAS_RE.exec(text);
  if (apartments) {
    result.apartmentCountRental = Number(apartments[1]);
    result.apartmentCountResidential = Number(apartments[2]);
    result.residentialAreaSqm = normalizeSwedishNumber(apartments[3]);
    result.premisesCount = Number(apartments[4]);
    result.commercialAreaSqm = normalizeSwedishNumber(apartments[5]);
  } else if (!hsbTableHeaderDetected) {
    // BRF-038 DEL D: körs INTE alls när HSB-tomträttstabellen redan gett
    // ett kontrollsummeverifierat svar ovan - annars skulle dessa äldre,
    // kolumnsammanslagnings-känsliga mönster hinna skriva över resultatet
    // med samma felaktiga värden BRF-037 bevisade.
    const residentialWithArea = RESIDENTIAL_APARTMENTS_WITH_AREA_RE.exec(text);
    if (residentialWithArea) {
      result.apartmentCountResidential = Number(residentialWithArea[1]);
      if (residentialWithArea[2]) {
        const area = normalizeSwedishNumber(residentialWithArea[2]);
        if (Math.abs(area) <= MAX_PLAUSIBLE_AREA_SQM) {
          result.residentialAreaSqm = area;
        }
      }
    } else {
      const buildings = BUILDINGS_WITH_APARTMENTS_RE.exec(text);
      const municipality = MUNICIPALITY_WITH_APARTMENTS_RE.exec(text);
      const totalMatch = buildings ?? municipality;
      if (totalMatch) result.apartmentCountTotal = Number(totalMatch[1]);
    }

    const premisesWithTenure = PREMISES_WITH_TENURE_RE.exec(text);
    if (premisesWithTenure) {
      result.premisesCount = Number(premisesWithTenure[1]);
      if (premisesWithTenure[2] && result.commercialAreaSqm === undefined) {
        const area = normalizeSwedishNumber(premisesWithTenure[2]);
        if (Math.abs(area) <= MAX_PLAUSIBLE_AREA_SQM) {
          result.commercialAreaSqm = area;
        }
      }
    } else {
      const antalLokaler = ANTAL_LOKALER_RE.exec(text);
      if (antalLokaler) result.premisesCount = Number(antalLokaler[1]);
    }
  }

  if (result.residentialAreaSqm === undefined) {
    const residentialArea = firstPlausibleMatch(
      text,
      RESIDENTIAL_AREA_PATTERNS,
      MAX_PLAUSIBLE_AREA_SQM,
    );
    if (residentialArea) {
      result.residentialAreaSqm = normalizeSwedishNumber(residentialArea.raw);
    }
  }
  if (result.commercialAreaSqm === undefined) {
    const commercialArea = firstPlausibleMatch(
      text,
      COMMERCIAL_AREA_PATTERNS,
      MAX_PLAUSIBLE_AREA_SQM,
    );
    if (commercialArea) {
      result.commercialAreaSqm = normalizeSwedishNumber(commercialArea.raw);
    }
  }

  const totalArea = TOTAL_AREA_RE.exec(text);
  if (totalArea) {
    result.totalAreaSqm = normalizeSwedishNumber(totalArea[1]);
  }

  return result;
}

export function hasAnyPropertyFact(result: PropertyFactsResult): boolean {
  return Object.keys(result).length > 0;
}

/**
 * BRF-038 DEL C/D: en förening kan äga FLERA fastigheter (bekräftat i
 * 27/61 redan importerade årsredovisningar, 18 unika BRF:er - t.ex. Brf
 * Masthugget: 9 st "Stigberget 34:NN", HSB:s Brf Blåsut: 8 st "Majorna
 * NNN:NN"). `extractPropertyFacts()`s `propertyDesignation` förblir
 * MEDVETET oförändrad (alltid den FÖRSTA, samma beteende som tidigare för
 * enfastighetsdokument) - denna funktion returnerar i stället HELA listan
 * när fler än en finns, för att kunna skapa en EGEN finding per
 * fastighetsbeteckning (se annual-report-extraction.service.ts DEL C.9)
 * istället för att som tidigare tyst välja bort resten.
 *
 * Metod: den FÖRSTA beteckningen hittas via samma, redan etablerade
 * PROPERTY_DESIGNATION_PATTERNS. FastighetsNAMNET (allt utom det sista
 * "block:enhet"-numret) används sedan som ett EXAKT, redan bekräftat
 * ankare för att hitta ALLA förekomster av "<samma namn> block:enhet" på
 * sidan - INTE en generell sökning efter alla X:Y-liknande mönster (som
 * skulle riskera falska träffar mot orelaterade tal). Detta fungerar
 * oavsett hur tabellen är strukturerad (bekräftat mot både Blåsuts enkla
 * tomträttslista och Masthuggets rikare adress-/ytatabell, där posterna
 * är utspridda med adress-/ytutfyllnad emellan).
 */
export function extractPropertyDesignations(text: string): string[] {
  const first = firstPlausibleMatch(text, PROPERTY_DESIGNATION_PATTERNS);
  if (!first) return [];
  const firstDesignation = stripColonSpace(first.raw.trim());

  const nameMatch = /^(.*?)\s+\d{1,3}:\d{1,4}$/.exec(firstDesignation);
  if (!nameMatch) return [firstDesignation];
  const propertyName = nameMatch[1];
  const escapedName = propertyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // BRF-127: `:\s*` här också - samma PDF-extraktionsartefakt kan förekomma
  // på VILKEN SOM HELST av flera upprepade förekomster på sidan, inte bara
  // den första.
  const ALL_DESIGNATIONS_RE = new RegExp(
    `\\b(${escapedName}\\s+\\d{1,3}:\\s*\\d{1,4})\\b`,
    'g',
  );

  const seen = new Set<string>();
  const ordered: string[] = [];
  let m: RegExpExecArray | null;
  ALL_DESIGNATIONS_RE.lastIndex = 0;
  while ((m = ALL_DESIGNATIONS_RE.exec(text)) !== null) {
    const d = stripColonSpace(m[1].trim());
    if (!seen.has(d)) {
      seen.add(d);
      ordered.push(d);
    }
  }
  return ordered.length > 0 ? ordered : [firstDesignation];
}
