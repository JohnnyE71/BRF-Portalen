/**
 * BRF-034 PRIORITET C: deterministisk extraktion av lånedata ur en
 * årsredovisnings not för "Skulder till kreditinstitut" - en högst
 * strukturerad, radbaserad tabell i redan extraherad text, t.ex. (verklig
 * text, Brf Grimberget 2024):
 *
 *   "NOT 16, SKULDER TILL KREDITINSTITUT VILLKORS-ÄNDRINGSDAG RÄNTESATS
 *    2024-12-31 SKULD 2024-12-31 SKULD 2023-12-31 SEB 2025-07-28 0,86 %
 *    15 000 000 15 000 000 Stadshypotek ab 2026-10-30 2,57 % ...
 *    Summa 70 392 449 70 395 352 Varav kortfristig del 31 000 000 ..."
 *
 * Varje lånerad har formen <långivare> <datum> <räntesats>% - fångas
 * oberoende av belopp (beloppsspalterna är svårare att otvetydigt
 * kolumndela ur redan hopslagen text, se annual-report-number-format.ts:s
 * kommentarer om samma problem i key-metrics-extractor.ts). Långivarnamn
 * begränsas MEDVETET till en lista över faktiska svenska kreditinstitut
 * (samma princip som en känd Supplier-lista på andra ställen i projektet)
 * - gissar aldrig ett godtyckligt versalt ord som ett låneinstitut.
 */
import {
  normalizeSwedishNumber,
  shrinkToPlausible,
} from './annual-report-number-format';

export interface LoanLine {
  /** BRF-035 DEL 9: kanonisk, normaliserad långivare (t.ex. "Stadshypotek"). */
  lender: string;
  /** BRF-035 DEL 9: EXAKT den sträng som faktiskt stod i källtexten (t.ex. "Stadshypotek ab") - bevarad oförändrad, aldrig skrivs över. Identisk med `lender` när ingen normalisering behövdes. */
  lenderOriginal: string;
  maturityOrRateChangeDate: string;
  interestRatePercent: number;
  /**
   * BRF-036 DEL 3: skuldbeloppet för INNEVARANDE räkenskapsår - det FÖRSTA
   * av de (vanligtvis två, ibland bara ett) belopp som följer direkt efter
   * räntesatsen i lånenoten, t.ex. "SEB 2025-07-28 0,86 % 15 000 000
   * 15 000 000" → 15 000 000 (det andra beloppet, föregående års skuld,
   * extraheras INTE - inget fält för det efterfrågades). `undefined` (INTE
   * gissat/fördelat ur totalskulden) om källtexten inte otvetydigt anger
   * beloppet för just denna rad, ELLER om det girigt infångade beloppet
   * (BRF-036 DEL 4, korpusbekräftat) visade sig överstiga notens egen
   * totalsumma - ett bevis på en felaktig kolumnsammanslagning av två
   * separata tal (se `MAX_PLAUSIBLE_LOAN_PRINCIPAL_KR`-spärren i
   * extractLoanDebt). Känd, kvarstående begränsning: när en enskild rad
   * bara har ETT belopp (lånet är nästan återbetalat) kan detta belopp i
   * sällsynta fall visa sig vara FÖREGÅENDE års skuld snarare än
   * innevarande års (se Brf Grimberget-exemplet i loan-extractor.spec.ts)
   * - kan inte otvetydigt skiljas åt i flattened text.
   */
  principalAmountKr?: number;
}

export interface LoanDebtResult {
  totalInterestBearingDebtKr?: number;
  shortTermPortionKr?: number;
  loans: LoanLine[];
}

const KNOWN_LENDERS = [
  'SEB',
  'Swedbank',
  'Nordea',
  'Handelsbanken',
  'SBAB',
  'Stadshypotek(?:\\s+AB)?',
  'Länsförsäkringar(?:\\s+Bank|\\s+Hypotek)?',
  'Danske\\s+Bank',
];
// BRF-036 DEL 3: en femte, VALFRI fångstgrupp för principalbeloppet -
// samma tresiffrig-gruppering-tvetydighet som AMOUNT nedan, hanteras med
// samma shrinkToPlausible()-strategi som key-metrics/property-facts redan
// använder. Beloppet saknas ibland helt (t.ex. ett nästan fullt återbetalat
// lån: "SEB 2023-12-28 0,95 % 2 903" utan ett andra jämförelsetal) -
// gruppen är därför `?` (valfri), inte obligatorisk.
const LOAN_LINE_RE = new RegExp(
  `\\b(${KNOWN_LENDERS.join('|')})\\s+(\\d{4}-\\d{2}-\\d{2})\\s+(-?\\d{1,3}(?:[.,]\\d+)?)\\s*%\\s*(-?\\d{1,3}(?:\\s\\d{3}){0,3})?`,
  'gi',
);
// En enskild lånepost i en svensk BRF överstiger i praktiken aldrig detta -
// samma "hellre NOT_FOUND än en felaktig sammanslagning"-princip som
// MAX_PLAUSIBLE_PER_SQM_KR/MAX_PLAUSIBLE_AREA_SQM på andra ställen i modulen.
const MAX_PLAUSIBLE_LOAN_PRINCIPAL_KR = 500_000_000;

// BRF-035 DEL 9: minsta nödvändiga normalisering, byggd på en full
// inventering av de 51 låneraderna BRF-034 redan extraherat - ENDAST
// "Stadshypotek ab"/"Stadshypotek" visade sig faktiskt variera (16
// respektive 2 förekomster - samma långivare, Handelsbankens
// bolånedotterbolag). SEB/Nordea/SBAB/Handelsbanken förekom alla med
// EXAKT en stavning vardera - normaliseras därför INTE (ingen gissad
// generalisering utan belagd variation).
const LENDER_NORMALIZATION_RE = /^Stadshypotek(?:\s+ab)?$/i;

function normalizeLenderName(raw: string): string {
  return LENDER_NORMALIZATION_RE.test(raw) ? 'Stadshypotek' : raw;
}

const AMOUNT = `-?\\d{1,3}(?:\\s\\d{3}){0,3}`;
const LOAN_NOTE_HEADING_RE =
  /(?:Övriga\s+)?[Ss]kulder\s+till\s+kreditinstitut[\s\S]{0,30}?(?:VILLKORS|RÄNTESATS|NOT\s+\d+)/i;
const SUMMA_RE = new RegExp(`\\bSumma\\s+(${AMOUNT})`, 'i');
const SHORT_TERM_RE = new RegExp(
  `Varav\\s+kortfristig\\s+del\\s+(${AMOUNT})`,
  'i',
);

/**
 * Snävar in sökningen till EXAKT lånenoten. "Summa"/"Varav kortfristig del"
 * är för generiska fraser för att sökas fritt över en hel sida (varje not i
 * en årsredovisning - driftskostnader, personal, m.fl. - har sin egen
 * "Summa"-rad) - hittas ingen tydlig lånenotsrubrik returneras `null` så
 * total-/kortfristigt-belopp INTE gissas fram från fel not. Lånerader
 * (lånare+datum+räntesats%) är däremot i sig redan en så pass ovanlig,
 * specifik signal att de fortsatt söks över HELA sidan oavsett rubrikfynd.
 */
function loanNoteWindow(text: string): string | null {
  const heading = LOAN_NOTE_HEADING_RE.exec(text);
  if (!heading) return null;
  const start = heading.index;
  return text.slice(start, start + 2000);
}

export function extractLoanDebt(text: string): LoanDebtResult {
  const loans: LoanLine[] = [];
  let match: RegExpExecArray | null;
  LOAN_LINE_RE.lastIndex = 0;
  while ((match = LOAN_LINE_RE.exec(text)) !== null) {
    let principalAmountKr: number | undefined;
    if (match[4]) {
      const shrunk = shrinkToPlausible(
        match[4],
        MAX_PLAUSIBLE_LOAN_PRINCIPAL_KR,
      );
      if (shrunk !== undefined) {
        principalAmountKr = normalizeSwedishNumber(shrunk);
      }
    }
    loans.push({
      lender: normalizeLenderName(match[1]),
      lenderOriginal: match[1],
      maturityOrRateChangeDate: match[2],
      interestRatePercent: normalizeSwedishNumber(match[3]),
      principalAmountKr,
    });
  }

  const result: LoanDebtResult = { loans };

  const window = loanNoteWindow(text);
  if (window) {
    const summa = SUMMA_RE.exec(window);
    if (summa) {
      result.totalInterestBearingDebtKr = normalizeSwedishNumber(summa[1]);
    }
    const shortTerm = SHORT_TERM_RE.exec(window);
    if (shortTerm) {
      result.shortTermPortionKr = normalizeSwedishNumber(shortTerm[1]);
    }
  }

  // BRF-036 DEL 4, korpusbekräftad: en enskild lånerads belopp kan aldrig
  // överstiga notens EGEN totalsumma ("Summa"-raden) - en post över denna
  // gräns bevisar en felaktig kolumnsammanslagning (t.ex. Brf Kolumbus:
  // "426 250 503 750" lästes som ETT tal 426250503 istället för två separata
  // tal 426250/503750 - verifierat genom att 22 501 498 - (övriga 8 radernas
  // summa) = exakt 426 250). Kasseras (INTE gissas/delas upp) - "hellre
  // NOT_FOUND än fel gissning". Kräver att notens totalsumma faktiskt
  // hittades - utan den finns ingen otvetydig övre gräns att validera mot.
  if (result.totalInterestBearingDebtKr !== undefined) {
    const total = result.totalInterestBearingDebtKr;
    for (const loan of loans) {
      if (
        loan.principalAmountKr !== undefined &&
        loan.principalAmountKr > total
      ) {
        loan.principalAmountKr = undefined;
      }
    }
  }

  return result;
}

export function hasAnyLoanFact(result: LoanDebtResult): boolean {
  return (
    result.loans.length > 0 ||
    result.totalInterestBearingDebtKr !== undefined ||
    result.shortTermPortionKr !== undefined
  );
}
