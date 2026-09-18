/**
 * BRF-025B DEL 3/4/5: läser en sida i taget (redan extraherad
 * DocumentText), delar upp i meningar (tv-broadband-sentence-split.ts),
 * och identifierar TV-/bredbandsrelaterade OBSERVATIONER - en mening är
 * bara en discovery-signal, ALDRIG ett avtal (DEL 4). Återanvänder den
 * Unicode-säkra ordgränsen som `tv-broadband-keyword-scan.ts` redan
 * introducerade (BRF-024F upptäckte att JS RegExp \b missar å/ä/ö) -
 * återinför INTE samma bugg.
 */

import { FindingType } from '../../generated/prisma/client';
import { splitIntoSentences } from './tv-broadband-sentence-split';
import {
  proposeStructuredFields,
  ProposedFields,
} from './tv-broadband-field-proposal';
import {
  ANCHOR_TERMS,
  BROADBAND_TERMS,
  TV_TERMS,
  wordSafeIncludes,
} from './tv-broadband-terms';

const SWEDISH_WORD_CHARS = 'a-zA-ZåäöÅÄÖ0-9_';
const LEFT_BOUNDARY = `(?<![${SWEDISH_WORD_CHARS}])`;
const RIGHT_BOUNDARY = `(?![${SWEDISH_WORD_CHARS}])`;

// BRF-061 DEL 1/2: rotorsak, EMPIRISKT bekräftad mot riktig pilotdata
// (BRF-060, 12 % av TV/bredbandsfynden): PDF-textextraktionen normaliserar
// hela sidor till löpande text UTAN radbrytningar (samma mekanism som redan
// dokumenterat ovan för finansiella tabeller) - en BankID-/elektronisk
// signeringsfot (t.ex. "Dokumentet verifierades genom BankID av ...
// Enhet: Internet Explorer 11.0 on Windows 7") blandas därför in som en
// egen "mening" som råkar innehålla ordet "internet" (ett genuint,
// nödvändigt BROADBAND_TERMS-ord för RIKTIGA bredbandsmeningar) - och ett
// närliggande löst tal ("11.0") plockades felaktigt upp som ett
// kostnadsbelopp. Detta är MEDVETET en LOKAL (per-mening), INTE en
// dokumentglobal, spärr - en legitim mening som "Internet levereras av
// Bahnhof" på en ANNAN sida/mening i SAMMA dokument påverkas aldrig,
// eftersom varje mening/fönster bedöms helt isolerat (se
// findTvBroadbandObservations nedan).
const SIGNATURE_BLOCK_TERMS = [
  'bankid',
  'elektronisk signering',
  'elektroniskt signerad',
  'signerat med',
  'signerad med',
  'verifiera signatur',
  'signeringscertifikat',
  'digital underskrift',
  'internetbaserad signering',
  'länk för verifiering',
  'dokumentet verifierades',
];

// BRF-061 DEL 3 / BRF-062 DEL 12: "internet" (och sedan BRF-062: en ENSAM
// bar "tv") är de svagaste ankarorden - till skillnad från
// "bredband"/"fiber"/"kabel-tv" förekommer "internet" ofta i ett helt
// orelaterat sammanhang (webbläsarnamn, "via internet", kontaktvägar), och
// en ENSAM bar "tv" (2 tecken) är extremt känslig för OCR-brus (se
// BRF-062 DEL 11: tre verkliga WRONG-fynd, samtliga korta/garblade
// versal-textklumpar där "TV" råkade dyka upp isolerat, t.ex.
// "TROR NES ESSEN RAM ib BEE REN Se TV AD VARA POTESE SAN SORTS AE" och
// "sn 5NRENNNES TE AES AE TV" - ingen av dessa innehåller något av
// stödorden nedan). En mening där "internet" ELLER en ensam bar "tv" är
// det ENDA TV-/bredbandsordet kräver därför MINST en kompletterande
// signal - annars räknas den inte som en observation. Detta sänker INTE
// tröskeln för "bredband"/"fiber"/"kabel-tv"/"digital-tv" m.fl., som redan
// är tillräckligt specifika sammansättningar för att stå för sig själva
// (en OCR-felläsning råkar praktiskt taget aldrig producera en hel,
// bindestrecksförsedd sammansättning som "kabel-tv" av misstag).
const ANCHOR_SUPPORT_RE =
  /levere(?:ra|ras|rar)|leverant[öo]r|ingår|avtal|kollektiv|gruppavtal|mbit\/s|gbit\/s|fiber|bredband|kabel|digital|kanal|television|tv-utbud|tv-paket|kostnad|avgift/i;

const GROUP_AGREEMENT_TERMS = [
  'gruppavtal',
  'kollektivt avtal',
  'kollektiv anslutning',
  'kollektivt',
];
const NETWORK_OWNER_TERMS = ['nätägare'];
const KO_TERMS = ['kommunikationsoperatör'];
const OPEN_NETWORK_TERMS = ['öppet nät'];
const SPEED_TERMS = ['mbit/s', 'mbps', 'gbit/s'];
const CONTRACT_PERIOD_TERMS = [
  'avtalsperiod',
  'avtalstid',
  'löper till',
  't.o.m.',
  'fr.o.m.',
];

// BRF-025B DEL 33 (kvalitetsgate, upptäckt mot RIKTIG pilotdata): PDF-
// textextraktionen (pdf-text-extractor.ts) slår ihop en hel sidas rader
// till EN lång rad utan radbrytningar (normalizeWhitespace()) - en
// finansiell not/tabell (t.ex. "Not 2 Nettoomsättning 2024-01-01 ...
// Kabel-TV och bredband -305 864 ... Fastighetsskatt ...") saknar därför
// ofta meningsskiljande skiljetecken helt och blir EN meningslöst lång
// "mening" i splitIntoSentences(). Utan denna spärr plockar
// fältförslagsmotorn (DEL 6-15) upp FEL, avlägsna siffror (t.ex. ett
// årtal eller org.nr långt bort i samma "mening") som `costAmount`, och
// excerpten som visas för granskaren (DEL 22) blir missvisande - exakt
// det DEL 33:s kvalitetsgate är till för att fånga. Lösning: ett segment
// längre än detta bryts istället ner till SMALA fönster centrerade kring
// varje faktiskt ankarordsträff.
const MAX_SEGMENT_CHARS = 240;
const WINDOW_RADIUS_CHARS = 100;

/**
 * Bryter ett för långt (troligen tabell-/notblock, inte prosa) segment i
 * smala, ankarordscentrerade fönster istället för att behandla hela
 * blocket som EN mening. Överlappande fönster slås ihop.
 */
function windowsAroundAnchors(segment: string): string[] {
  const positions: number[] = [];
  for (const term of ANCHOR_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const strictRightBoundary = term.length <= 3 && !term.includes(' ');
    const pattern = new RegExp(
      `${LEFT_BOUNDARY}${escaped}${strictRightBoundary ? RIGHT_BOUNDARY : ''}`,
      'gi',
    );
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(segment)) !== null) {
      positions.push(match.index);
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  if (positions.length === 0) return [];
  positions.sort((a, b) => a - b);

  const merged: [number, number][] = [];
  for (const pos of positions) {
    const start = Math.max(0, pos - WINDOW_RADIUS_CHARS);
    const end = Math.min(segment.length, pos + WINDOW_RADIUS_CHARS);
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged.map(([start, end]) => segment.slice(start, end).trim());
}

/** DEL 4: den faktiska textenhet fältförslag/klassificering körs mot - ett normalt segment OFÖRÄNDRAT, ett för långt tabellblock BRUTET till ankarcentrerade fönster (se ovan). */
function relevantTextUnits(segment: string): string[] {
  return segment.length > MAX_SEGMENT_CHARS
    ? windowsAroundAnchors(segment)
    : [segment];
}

export interface TvBroadbandObservation {
  pageNumber: number;
  sentence: string;
  matchedKeywords: string[];
  /** DEL 5: den "rubrik"-observationstyp som lagras som ExtractedFinding.findingType. */
  primaryFindingType: FindingType;
  /** DEL 5: samtliga observationstaggar meningen berör - bevaras i proposedFields.signals för granskaren, se DEL 22. */
  allFindingTypes: FindingType[];
  proposedFields: ProposedFields;
}

function anyMatch(sentence: string, terms: string[]): string[] {
  return terms.filter((t) => wordSafeIncludes(sentence, t));
}

/**
 * DEL 5: klassificerar en redan TV/bredband-relevant mening till en eller
 * flera observationstyper. En sammansatt "Kabel-TV och bredband"-mening
 * blir COMBINED_TV_BROADBAND_MENTION - ALDRIG två fabricerade separata
 * fulla tjänster (DEL 13).
 */
function classifyFindingTypes(sentence: string): FindingType[] {
  const types: FindingType[] = [];
  const hasTv = anyMatch(sentence, TV_TERMS).length > 0;
  const hasBroadband = anyMatch(sentence, BROADBAND_TERMS).length > 0;

  if (hasTv && hasBroadband)
    types.push(FindingType.COMBINED_TV_BROADBAND_MENTION);
  else if (hasTv) types.push(FindingType.TV_MENTION);
  else if (hasBroadband) types.push(FindingType.BROADBAND_MENTION);

  if (anyMatch(sentence, SPEED_TERMS).length > 0)
    types.push(FindingType.SPEED_MENTION);
  if (anyMatch(sentence, GROUP_AGREEMENT_TERMS).length > 0)
    types.push(FindingType.GROUP_AGREEMENT_MENTION);
  if (/ingår\s+i\s+(den\s+)?(månads|års)avgiften/i.test(sentence))
    types.push(FindingType.INCLUDED_IN_FEE_MENTION);
  if (anyMatch(sentence, NETWORK_OWNER_TERMS).length > 0)
    types.push(FindingType.NETWORK_OWNER_MENTION);
  if (anyMatch(sentence, KO_TERMS).length > 0)
    types.push(FindingType.COMMUNICATIONS_OPERATOR_MENTION);
  if (anyMatch(sentence, OPEN_NETWORK_TERMS).length > 0)
    types.push(FindingType.OPEN_NETWORK_MENTION);
  if (anyMatch(sentence, ['fiber', 'fiberanslutning', 'fibernät']).length > 0)
    types.push(FindingType.FIBER_MENTION);
  if (anyMatch(sentence, CONTRACT_PERIOD_TERMS).length > 0)
    types.push(FindingType.CONTRACT_PERIOD_MENTION);
  // DEL 11: ett rent kostnadstal räknas ENDAST som COST_MENTION om meningen
  // redan är TV/bredband-relevant (den yttre anropskedjan garanterar detta
  // - se findTvBroadbandObservations) - annars skulle varenda kronbelopp i
  // hela årsredovisningen bli en "observation".
  if (/-?\d[\d ]{2,}\d/.test(sentence)) types.push(FindingType.COST_MENTION);

  return types.length > 0 ? types : [FindingType.OTHER];
}

/**
 * Huvudingång: EN sida i taget. Returnerar en observation PER mening som
 * innehåller minst ett TV-/bredbandsankarord (DEL 3) - inga
 * databasanrop, ren funktion.
 */
export function findTvBroadbandObservations(
  pages: Array<{ pageNumber: number; text: string }>,
): TvBroadbandObservation[] {
  const observations: TvBroadbandObservation[] = [];
  for (const page of pages) {
    const segments = splitIntoSentences(page.text);
    // DEL 33: varje segment expanderas till en eller flera "textenheter" -
    // ett normalt segment ger EN enhet (sig själv), ett för långt
    // tabellblock ger FLERA smala, ankarcentrerade fönster (se
    // relevantTextUnits ovan) - annars blir en hel notruta felaktigt EN mening.
    const units = segments.flatMap((segment) => relevantTextUnits(segment));
    for (const sentence of units) {
      const matchedTv = anyMatch(sentence, TV_TERMS);
      const matchedBroadband = anyMatch(sentence, BROADBAND_TERMS);
      const matchedGroup = anyMatch(sentence, GROUP_AGREEMENT_TERMS);
      const matchedOwner = anyMatch(sentence, NETWORK_OWNER_TERMS);
      const matchedKo = anyMatch(sentence, KO_TERMS);
      const matchedOpen = anyMatch(sentence, OPEN_NETWORK_TERMS);
      const matchedKeywords = [
        ...matchedTv,
        ...matchedBroadband,
        ...matchedGroup,
        ...matchedOwner,
        ...matchedKo,
        ...matchedOpen,
      ];
      // DEL 3: kräver minst ETT verkligt TV-/bredbandsankarord - ett löst
      // kronbelopp eller "nätägare" i en helt orelaterad mening räknas inte.
      if (matchedTv.length === 0 && matchedBroadband.length === 0) continue;

      // BRF-061 DEL 2: en LOKAL (per-mening) spärr mot signeringsfotar
      // (BankID m.fl.) - se SIGNATURE_BLOCK_TERMS-kommentaren ovan för
      // rotorsaksanalysen. Påverkar ALDRIG en annan mening i samma
      // dokument, bara DENNA specifika textenhet.
      if (anyMatch(sentence, SIGNATURE_BLOCK_TERMS).length > 0) continue;

      // BRF-061 DEL 3: "internet" ensamt (inget annat TV-/bredbandsord i
      // samma mening) kräver en kompletterande signal - se
      // ANCHOR_SUPPORT_RE-kommentaren ovan.
      const onlyInternetMatch =
        matchedTv.length === 0 &&
        matchedBroadband.length === 1 &&
        matchedBroadband[0] === 'internet';
      if (onlyInternetMatch && !ANCHOR_SUPPORT_RE.test(sentence)) continue;

      // BRF-062 DEL 12: en ENSAM bar "tv" (ingen "kabel-tv"/"kabeltv"/
      // "digital-tv"-sammansättning, inget bredbandsord) kräver samma
      // kompletterande signal - se ANCHOR_SUPPORT_RE-kommentaren ovan för
      // de tre verkliga WRONG-fynd som motiverar detta.
      const hasCompoundTv = matchedTv.some((t) => t !== 'tv');
      const onlyBareTvMatch =
        matchedTv.length > 0 && !hasCompoundTv && matchedBroadband.length === 0;
      if (onlyBareTvMatch && !ANCHOR_SUPPORT_RE.test(sentence)) continue;

      const findingTypes = classifyFindingTypes(sentence);
      observations.push({
        pageNumber: page.pageNumber,
        sentence,
        matchedKeywords: [...new Set(matchedKeywords)],
        primaryFindingType: findingTypes[0],
        allFindingTypes: findingTypes,
        proposedFields: proposeStructuredFields(sentence),
      });
    }
  }
  return observations;
}
