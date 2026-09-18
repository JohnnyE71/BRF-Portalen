/**
 * BRF-025B DEL 6-15: konservativ, deterministisk (regex-baserad, ingen AI/
 * gissning) förslagsmotor för strukturerade AgreementService-fält från EN
 * meningskontext. "TEXTFYND ≠ AVTAL" - varje regel returnerar `undefined`
 * (okänt) så fort texten INTE uttryckligen stödjer fältet, ALDRIG `false`/0
 * som en gissning. Se filkommentarerna per regel för den exakta,
 * medvetet snäva tolkningen.
 */

import { shrinkToPlausible } from '../annual-report-extraction/annual-report-number-format';
import { lastAnchorTermEndIndex } from './tv-broadband-terms';

export interface ProposedFields {
  serviceType?: 'BROADBAND' | 'TV';
  /** Rått textkandidatnamn - INTE en Supplier-FK. Leverantörsupplösning (DEL 7/26) sker separat, aldrig här. */
  supplierNameCandidate?: string;
  speedDownMbps?: number;
  speedUpMbps?: number;
  groupAgreement?: boolean;
  includedInFee?: boolean;
  fiberToProperty?: boolean;
  openNetwork?: boolean;
  networkOwnerNameCandidate?: string;
  communicationsOperatorNameCandidate?: string;
  tvPackageName?: string;
  tvBoxCount?: number;
  /** DEL 11/40: den råa siffran - ALDRIG automatiskt tolkad som AgreementService.price. */
  costAmount?: number;
  /** DEL 40: håller ENDAST vad texten faktiskt antyder - sant först när kringliggande ord (not/driftskostnad/kostnader) faktiskt förekommer. */
  costLooksLikeOperatingCostLine?: boolean;
  /** DEL 15: den råa, explicita ISO-datumsträngen - tolkas till ett riktigt Date-värde först vid mänsklig bekräftelse, aldrig här. */
  validFromText?: string;
  validToText?: string;
}

function normalizeNumber(raw: string): number {
  return Number(raw.replace(/[\s.]/g, '').replace(',', '.'));
}

// DEL 8: 1 Gbit/s -> 1000 Mbps - endast denna deterministiska omvandling.
const SPEED_GBIT_RE = /(\d+(?:[.,]\d+)?)\s*gbit\/s/i;
const SPEED_PAIR_RE = /(\d+)\s*\/\s*(\d+)\s*mbit\/s|(\d+)\s*\/\s*(\d+)\s*mbps/i;
const SPEED_SINGLE_RE = /(\d+)\s*mbit\/s|(\d+)\s*mbps/i;

/**
 * DEL 8: extraherar ENDAST explicit angivna hastigheter. En ensam siffra
 * utan "/" tolkas som SYMMETRISK (nedströms=uppströms) - vanlig svensk
 * fiberterminologi ("100 Mbit/s symmetriskt") - INTE en gissning om
 * uppströmshastigheten, utan den enda rimliga tolkningen av en explicit,
 * icke-asymmetrisk angivelse. "snabbt bredband" ger inget fynd alls.
 */
function proposeSpeed(
  sentence: string,
): Pick<ProposedFields, 'speedDownMbps' | 'speedUpMbps'> {
  const gbit = sentence.match(SPEED_GBIT_RE);
  if (gbit) {
    const mbps = Math.round(normalizeNumber(gbit[1]) * 1000);
    return { speedDownMbps: mbps, speedUpMbps: mbps };
  }
  const pair = sentence.match(SPEED_PAIR_RE);
  if (pair) {
    const down = Number(pair[1] ?? pair[3]);
    const up = Number(pair[2] ?? pair[4]);
    return { speedDownMbps: down, speedUpMbps: up };
  }
  const single = sentence.match(SPEED_SINGLE_RE);
  if (single) {
    const value = Number(single[1] ?? single[2]);
    return { speedDownMbps: value, speedUpMbps: value };
  }
  return {};
}

// DEL 9: EXPLICITA gruppavtalssignaler - "kollektivt"/"gruppavtal" som
// LÖSA ord räcker INTE (de är bara discovery-ankare, se
// tv-broadband-keyword-scan.ts) - kräver en faktisk avtals-/anslutnings-
// fras. En kostnadspost ("Kabel-TV och bredband 125 430") matchar ALDRIG detta.
const GROUP_AGREEMENT_RE =
  /gruppavtal|kollektiv[t]?\s+(bredbands)?avtal|kollektiv\s+anslutning/i;

// DEL 10: kräver "ingår i ... avgiften" - en fristående kostnadspost bevisar inte HUR kostnaden tas ut.
const INCLUDED_IN_FEE_RE = /ingår\s+i\s+(den\s+)?(månads|års)avgiften/i;

// DEL 14: fiber till fastigheten - kräver ordet "fiber" OCH en anslutningsfras
// NÅGONSTANS i SAMMA (redan korta) meningskontext, oavsett inbördes ordning
// ("Fastigheten är ansluten till fiber" / "Fiber är indragen i fastigheten").
const FIBER_TERM_RE = /fiber/i;
const FIBER_CONNECTOR_RE = /(till\s+fastigheten|indragen|ansluten|anslutning)/i;

// DEL 14: öppet nät.
const OPEN_NETWORK_RE =
  /öppet\s+n[äa]t|öppna\s+\S*\s*fibern[äa]t|öppna\s+n[äa]t/i;

// Namnfångst: KRÄVER versal första bokstav (ett egennamn) - t.ex.
// "kommunikationsoperatör är okänd" ska INTE ge ett förslag. VIKTIGT: denna
// deltagande regex är MEDVETET UTAN 'i'-flaggan (skiljt från de
// case-insensitiva "trigger"-fraserna nedan) - annars skulle versalkravet
// vara verkningslöst (JS RegExp:s 'i'-flagga gäller HELA mönstret, så
// [A-ZÅÄÖ] hade matchat gemener också). Stoppar dessutom vid ny mening
// (". Versal...") så fångsten aldrig sväljer nästa meningsfynd.
// Tillåter även "camelCase"-varumärken som börjar på gemen (t.ex. "iTUX") -
// gemen accepteras ENDAST om den omedelbart följs av en versal, vilket
// fortsatt utesluter ett vanligt litet ord som "okänd".
const LEADING_NAME_RE =
  /^\s*((?:[A-ZÅÄÖ]|[a-zåäö](?=[A-ZÅÄÖ]))[\wÅÄÖåäö0-9&.-]*(?:\s+[A-ZÅÄÖ][\wÅÄÖåäö0-9&.-]*){0,2})/;
const NAME_STOP_WORDS = /\s+(avseende|för|om|och|samt|är|har|som)\b.*$/i;

function captureLeadingName(remainder: string | undefined): string | undefined {
  if (!remainder) return undefined;
  const match = remainder.match(LEADING_NAME_RE);
  if (!match) return undefined;
  const cutAtNextSentence = match[1].split(/\.\s+(?=[A-ZÅÄÖ])/)[0];
  const cleaned = cutAtNextSentence
    .replace(NAME_STOP_WORDS, '')
    .trim()
    .replace(/[.,;:]+$/, '');
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Kör en case-insensitiv "trigger"-regex (fångar RESTEN av strängen i grupp 1), extraherar sedan namnet case-känsligt ur den resten. */
function captureNameAfterTrigger(
  sentence: string,
  triggerRe: RegExp,
): string | undefined {
  const match = sentence.match(triggerRe);
  return captureLeadingName(match?.[1]);
}

// DEL 14: "Kommunikationsoperatör är iTUX" / "kommunikationsoperatör iTUX".
const KO_TRIGGER_RE =
  /kommunikationsoperat[öo]r(?:en)?\s+(?:är\s+)?([\s\S]*)$/i;
// DEL 14: "Nätägare är X" / "nätägare X" / skiljs uttryckligen från KO ovan.
const NETWORK_OWNER_TRIGGER_RE = /n[äa]t[äa]gare(?:n)?\s+(?:är\s+)?([\s\S]*)$/i;
// DEL 13: "TV-paket Lagom" / "TV-paketet Lagom".
const TV_PACKAGE_TRIGGER_RE = /tv-?paket(?:et)?\s+([\s\S]*)$/i;
// DEL 7: leverantör MÅSTE vara syntaktiskt kopplad via en avtals-/leverantörsfras
// - ett löst "leverantör X" utan "med"/"är" räcker INTE (för löst, se DEL 41.2).
const SUPPLIER_CONNECTOR_TRIGGER_RE =
  /(?:gruppavtal\s+med|avtal\s+med|leverant[öo]r(?:en)?\s+är)\s+([\s\S]*)$/i;

// DEL 15: ENDAST explicita ISO-datum ("2027-06-30") - "treårigt avtal" ger
// medvetet INGET fynd (inget startdatum -> inget säkert slutdatum).
const VALID_TO_RE = /(?:till|t\.?o\.?m\.?|löper till)\s+(\d{4}-\d{2}-\d{2})/i;
const VALID_FROM_RE = /(?:från och med|fr\.?o\.?m\.?)\s+(\d{4}-\d{2}-\d{2})/i;

// BRF-050B DEL 1/3/4/5 (rotorsak fastställd mot ett verkligt, bekräftat
// regressionsexempel - Brf 2-rumsstandards årsredovisning 2014, Not 3
// Driftskostnader: "Bredband 141 900 160 203" med årshuvud "2014 2013" på
// samma sida): den TIDIGARE regexen (`(?<!\d)(?<!-?\d\s)-?\d{1,3}
// (?:\s\d{3})?(?!\d)(?!\s?-?\d)`) vägrade MEDVETET matcha så fort ÄNNU en
// sifferrupp följde direkt efter (för att aldrig limma ihop flera
// kolumners belopp till ett) - men det innebar att den ALDRIG matchade
// alls för just den vanligaste svenska årsredovisningstabellformen:
// "Etikett INNEVARANDE_ÅR FÖREGÅENDE_ÅR". Detta är EXAKT samma
// tvåkolumns-tabellflatterings-problem som redan löstes generellt i
// `annual-report-number-format.ts`s `shrinkToPlausible()` (använd av
// key-metrics-/property-facts-/loan-extractorerna, se BRF-034/035) -
// istället för att uppfinna en egen, snävare lösning återanvänds SAMMA
// beprövade strategi här: fånga girigt HELA sifferkedjan, krymp sedan
// från höger till den STÖRSTA fortfarande RIMLIGA vänsterprefixen. Ett
// ensamt, för stort belopp (t.ex. en felaktig sammanslagning) ger
// `undefined` - hellre inget belopp än ett gissat (DEL 5).
//
// KRITISKT (DEL 1/3): sökningen görs INTE i hela textenheten/fönstret,
// utan ENDAST i texten EFTER det SISTA TV-/bredbandsankarordet
// (`lastAnchorTermEndIndex`, tv-broadband-terms.ts). Korpusauditen (DEL 2)
// visade verkliga fall där TVÅ kostnadsrader ligger nära varandra i samma
// fönster (t.ex. "Kabel-TV 54 283 88 443 Bredband 168 433 125 148") - att
// blint ta det FÖRSTA beloppet i hela fönstret hade felaktigt kunnat
// koppla Kabel-TV:s belopp till ett Bredband-fynd. Att anchora till
// senaste ankarordets slutposition säkerställer att beloppet som
// extraheras faktiskt är det som textmässigt HÖR TILL den observationen.
const COST_NUMBER_GREEDY_RE = /(?<!\d)(-?\d{1,3}(?:\s\d{3})*)(?!\d)/;
// En enskild TV-/bredbandskostnadsrad (aldrig en hel förenings resultat-
// eller balansräkning) - 10 miljoner kr är en medvetet rymlig, men ändå
// meningsfullt begränsande, övre gräns för en enskild driftskostnads-
// eller förutbetald-kostnadsrad. Skild från key-metrics-extractor.ts:s
// MAX_PLAUSIBLE_RESULT_KR (100 000 000 kr), som gäller en HEL förenings
// resultatrad, inte en enskild kostnadspost.
const MAX_PLAUSIBLE_COST_LINE_KR = 10_000_000;
const OPERATING_COST_CONTEXT_RE =
  /\b(not|kostnader|driftskostnad|driftkostnad|räkenskapsår)\b/i;

/**
 * Huvudingång: analyserar EN redan identifierad meningskontext (se
 * tv-broadband-observation-finder.ts) och föreslår de fält texten
 * FAKTISKT uttryckligen stödjer. Alla fält är optionella - frånvaro
 * betyder "okänt", ALDRIG "nej"/"0".
 */
export function proposeStructuredFields(sentence: string): ProposedFields {
  const fields: ProposedFields = {};

  const speed = proposeSpeed(sentence);
  if (speed.speedDownMbps !== undefined) {
    fields.speedDownMbps = speed.speedDownMbps;
    fields.speedUpMbps = speed.speedUpMbps;
  }

  if (GROUP_AGREEMENT_RE.test(sentence)) fields.groupAgreement = true;
  if (INCLUDED_IN_FEE_RE.test(sentence)) fields.includedInFee = true;
  if (FIBER_TERM_RE.test(sentence) && FIBER_CONNECTOR_RE.test(sentence)) {
    fields.fiberToProperty = true;
  }
  if (OPEN_NETWORK_RE.test(sentence)) fields.openNetwork = true;

  const ko = captureNameAfterTrigger(sentence, KO_TRIGGER_RE);
  if (ko) fields.communicationsOperatorNameCandidate = ko;

  const owner = captureNameAfterTrigger(sentence, NETWORK_OWNER_TRIGGER_RE);
  if (owner) fields.networkOwnerNameCandidate = owner;

  const tvPackage = captureNameAfterTrigger(sentence, TV_PACKAGE_TRIGGER_RE);
  if (tvPackage) fields.tvPackageName = tvPackage;

  // DEL 7: leverantör kräver en avtals-/leverantörsfras - "Telia" ensamt
  // någonstans i texten ger ALDRIG ett förslag.
  const supplier = captureNameAfterTrigger(
    sentence,
    SUPPLIER_CONNECTOR_TRIGGER_RE,
  );
  if (supplier) fields.supplierNameCandidate = supplier;

  const validTo = sentence.match(VALID_TO_RE);
  if (validTo) fields.validToText = validTo[1];
  const validFrom = sentence.match(VALID_FROM_RE);
  if (validFrom) fields.validFromText = validFrom[1];

  // DEL 1/3: anchora till EFTER det senaste TV-/bredbandsankarordet - se
  // filkommentaren på COST_NUMBER_GREEDY_RE för varför (undviker att av
  // misstag koppla en ANNAN näraliggande kostnadsrads belopp till denna
  // observation). Faller tillbaka till hela meningen OM inget ankarord
  // skulle hittas (ska inte kunna hända - proposeStructuredFields anropas
  // alltid på en redan ankarordsbekräftad textenhet - men aldrig kasta).
  const anchorEnd = lastAnchorTermEndIndex(sentence);
  const costSearchSpace = anchorEnd >= 0 ? sentence.slice(anchorEnd) : sentence;
  const costMatch = costSearchSpace.match(COST_NUMBER_GREEDY_RE);
  if (costMatch) {
    const shrunk = shrinkToPlausible(costMatch[1], MAX_PLAUSIBLE_COST_LINE_KR);
    if (shrunk !== undefined) {
      fields.costAmount = normalizeNumber(shrunk);
      fields.costLooksLikeOperatingCostLine =
        OPERATING_COST_CONTEXT_RE.test(sentence);
    }
  }

  if (
    /\btv\b|kabel-?tv|digital-tv/i.test(sentence) &&
    !/bredband|internet|fiber/i.test(sentence)
  ) {
    fields.serviceType = 'TV';
  } else if (
    /bredband|internet|fiber/i.test(sentence) &&
    !/\btv\b|kabel-?tv/i.test(sentence)
  ) {
    fields.serviceType = 'BROADBAND';
  }
  // Nämns BÅDA (t.ex. "Kabel-TV och bredband") lämnas serviceType
  // medvetet OSATT (DEL 13) - en kombinerad observation ska inte
  // fabricera en enda tjänstetyp.

  return fields;
}
