/**
 * BRF-034 PRIORITET B: deterministisk extraktion av ekonomiska nyckeltal ur
 * "Flerårsöversikt"-tabellen (och i vissa mallar en separat "nyckeltal"-
 * sammanfattning på framsidan) i en redan extraherad sida (DocumentText).
 *
 * VIKTIGT, bekräftat genom att läsa RIKTIG text från tre olika BRF:er i
 * BRF-030:s population (olika förvaltare/mallar): samma nyckeltal fraseras
 * OLIKA mellan mallar, t.ex.:
 *   "Årsavgift per kvm upplåten bostadsrätt, kr"  (Grimberget/Nabo-mall)
 *   "Årsavgifter, kr/kvm"                          (HSB Barometern-mall)
 * Varje fält har därför EN LISTA av kända, verkligt observerade
 * etikettvarianter - prövas i ordning, första träff vinner. Detta är EN
 * FÖRSTA, medvetet begränsad uppsättning - fler mallar upptäcks troligen i
 * framtida sprintar (se slutrapportens rekommendation).
 *
 * Samtliga värden här är EXPLICIT ANGIVNA i dokumentets egen nyckeltalstabell
 * - INGET beräknas av denna extraktor (se annual-report-extraction.service.ts
 * för hur explicit/DERIVED skiljs åt, DEL 8).
 */
import {
  firstPlausibleMatch,
  normalizeSwedishNumber,
  shrinkToPlausible,
} from './annual-report-number-format';

export interface KeyMetricsResult {
  annualFeePerSqm?: number;
  debtPerSqm?: number;
  savingsPerSqm?: number;
  resultAfterFinancialItemsKr?: number;
  /** BRF-034 DEL 8: bevarar källans EGEN enhet ("kr" eller "tkr") - värdet ovan är alltid normaliserat till hela kronor. */
  resultUnit?: 'kr' | 'tkr';
  soliditetPercent?: number;
}

// Ett "kr/kvm"-belopp: 1-3 inledande siffror + högst 3 extra
// tretalsgrupperade block (täcker belopp upp till ~9 999 999). Kräver att
// nästa tretalsgrupp är EXAKT 3 siffror (äkta svensk tusentalsgruppering) -
// ett nytt tals INLEDANDE grupp är nästan alltid KORTARE än 3 siffror för
// realistiska kr/kvm-nyckeltal, vilket gör gränsen otvetydig i praktiken
// (verifierat mot BRF-030:s riktiga Flerårsöversikt-tabeller).
const AMOUNT = `-?\\d{1,3}(?:\\s\\d{3}){0,3}`;
const PERCENT = `-?\\d{1,3}(?:[.,]\\d+)?`;

// BRF-034: en flerårsöversikt flattenas till EN textrad utan kolumngräns
// (samma kända problem som tv-broadband-field-proposal.ts:s COST_NUMBER_RE
// redan dokumenterar). När FLERA år i rad råkar ha exakt tresiffriga värden
// (t.ex. "871 864 790" för tre år) kan AMOUNT-mönstret ovan omöjligt skilja
// "ett tal med tusentalsgruppering" från "tre olika års värden" - verifierat
// mot en riktig sådan kollision (Brf Grimberget: "Årsavgift per kvm ... 871
// 864 790" gav felaktigt 871864790 innan denna spärr fanns). Ett kr/kvm-
// nyckeltal överstiger i praktiken ALDRIG detta värde (jfr HSB:s egen
// "Mycket hög >15 000 kr/kvm"-skala, sedd i Barometerns årsredovisning) -
// ett fynd över taket är ett tecken på en felaktig sammanslagning, INTE ett
// äkta högt värde. Hellre NOT_FOUND än ett uppenbart fel tal.
const MAX_PLAUSIBLE_PER_SQM_KR = 50_000;

// BRF-037 DEL 15, korpusbekräftat: Resultaträkning/Kassaflödesanalys-sidor
// upprepar OFTA "Resultat efter finansiella poster" på en egen rad med två
// kolumner (innevarande/föregående år) DIREKT efter varandra utan tydlig
// kolumngräns - exakt samma flerkolumns-hopslagningsproblem som
// MAX_PLAUSIBLE_PER_SQM_KR ovan löser för kr/kvm-nyckeltal, men RESULT_
// PATTERNS saknade helt en spärr. Bekräftat mot RIKTIG text i tre olika
// dokument (BRF-037 breddad korpus): "Resultat efter finansiella poster
// -77 744 120 835" (Brf Sybågen i Lunden - korrekt värde -77 744 120 kr,
// bevisat genom att flerårsöversiktens egen -78 121 tkr på samma dokument
// ligger inom en normal avrundningsmarginal), "... 521 039 419 768" (Brf
// Björcksgatan 1937 - implausibelt 521 miljarder kr, uppenbar
// sammanslagning), "... 2 180 056 685 140" (HSB Brf Guldlänken,
// Kassaflödesanalys - samma mönster). Ett enskilt års resultat för en BRF
// överstiger i praktiken aldrig detta, oavsett hur stor föreningen är
// (jfr denna moduls övriga MAX_PLAUSIBLE-spärrar) - hellre NOT_FOUND/en
// krympt, rimlig delmängd än ett uppenbart felaktigt jättetal.
const MAX_PLAUSIBLE_RESULT_KR = 100_000_000;

const ANNUAL_FEE_PER_SQM_PATTERNS = [
  new RegExp(`Årsavgift(?:er)?\\s+per\\s+kvm[^\\d]{0,40}?(${AMOUNT})`, 'i'),
  new RegExp(`Årsavgift(?:er)?,\\s*kr/kvm\\s+(${AMOUNT})`, 'i'),
  new RegExp(`Årsavgift(?:er)?\\s+kr/kvm[^\\d]{0,40}?(${AMOUNT})`, 'i'),
  new RegExp(`\\bÅrsavgift\\s+(${AMOUNT})\\s*kr/kvm`, 'i'),
];

const DEBT_PER_SQM_PATTERNS = [
  new RegExp(
    `Skuldsättning\\s+per\\s+kvm\\s+totalyta,?\\s*kr\\s+(${AMOUNT})`,
    'i',
  ),
  new RegExp(`Skuldsättning,\\s*kr/kvm\\s+(${AMOUNT})`, 'i'),
  new RegExp(
    `Skuldsättning\\s+kr/kvm(?!\\s+upplåten)[^\\d]{0,10}?(${AMOUNT})`,
    'i',
  ),
  new RegExp(`\\bSkuldsättning\\s+(${AMOUNT})\\s*kr/kvm`, 'i'),
];

const SAVINGS_PER_SQM_PATTERNS = [
  new RegExp(`Sparande\\s+per\\s+kvm\\s+totalyta,?\\s*kr\\s+(${AMOUNT})`, 'i'),
  new RegExp(`Sparande,\\s*kr/kvm\\s+(${AMOUNT})`, 'i'),
  // BRF-035 DEL 4/6: Riksbyggen Göteborgshus 14-varianten - "Sparande
  // kr/kvm* 296 ..." (inget kommatecken, en asterisk för "obligatoriskt
  // nyckeltal" mellan enheten och första årets värde).
  new RegExp(`Sparande\\s+kr/kvm\\*?\\s+(${AMOUNT})`, 'i'),
  new RegExp(`\\bSparande\\s+(${AMOUNT})\\s*kr/kvm`, 'i'),
];

// DEL 8: dessa två rader bär OFTA sin egen enhet i själva etiketten
// ("tkr" = tusen kronor) - fångas i en egen grupp så anroparen kan
// normalisera korrekt istället för att blint anta hela kronor.
// BRF-036 DEL 2: Riksbyggen Göteborgshus 14-varianten - en asterisk direkt
// efter "poster" markerar "obligatoriskt nyckeltal" i den mallen
// ("Resultat efter finansiella poster* 3 381 1 077 ..."), bekräftad genom
// att läsa den riktiga källtexten. `\*?` tillåter (men kräver inte) den.
const RESULT_PATTERNS: Array<{ pattern: RegExp; unit: 'kr' | 'tkr' }> = [
  {
    pattern: new RegExp(
      `Resultat efter (?:fin\\.|finansiella)\\s*poster\\*?,?\\s*tkr\\s+(${AMOUNT})`,
      'i',
    ),
    unit: 'tkr',
  },
  {
    pattern: new RegExp(
      `Resultat efter (?:fin\\.|finansiella)\\s*poster\\*?\\s+(${AMOUNT})`,
      'i',
    ),
    unit: 'kr',
  },
];

const SOLIDITY_PATTERNS = [
  new RegExp(`Soliditet\\s*\\(%\\)\\s+(${PERCENT})`, 'i'),
  new RegExp(`Soliditet,?\\s*%\\s+(${PERCENT})`, 'i'),
];

// BRF-035 DEL 2: rotorsaken till BRF-034:s 8 tkr-relaterade konflikter -
// tkr-enheten anges MYCKET OFTA som en TABELL-/AVSNITTSRUBRIK en bit FÖRE
// själva "Resultat efter finansiella poster"-raden, inte alltid direkt
// klistrad på raden. Tre olika verkliga rubrikformuleringar bekräftade i
// BRF-030:s benchmark-korpus (Linnégatan/Järnbrott/Matrosen):
//   "(Tkr) 2024 2023 ..."
//   "Flerårsöversikt Resultat och ställning (tkr) 2023/2024 ..."
//   "Nyckeltal i tkr 2025 2024 ..."
// Sökfönstret (500 tecken bakåt FRÅN raden, på SAMMA sida - varje sida
// analyseras redan separat) är satt för att täcka avståndet i samtliga tre
// bekräftade fall utan att sträcka sig in i en helt annan tabell längre upp
// på sidan.
const TKR_HEADER_LOOKBEHIND_CHARS = 500;
const TKR_HEADER_RE = /\(tkr\)|\bi\s+tkr\b|\bnyckeltal\s+i\s+tkr\b|\btkr\b/i;

function hasTkrHeaderBefore(text: string, matchIndex: number): boolean {
  const start = Math.max(0, matchIndex - TKR_HEADER_LOOKBEHIND_CHARS);
  return TKR_HEADER_RE.test(text.slice(start, matchIndex));
}

export function extractKeyMetrics(text: string): KeyMetricsResult {
  const result: KeyMetricsResult = {};

  const fee = firstPlausibleMatch(
    text,
    ANNUAL_FEE_PER_SQM_PATTERNS,
    MAX_PLAUSIBLE_PER_SQM_KR,
  );
  if (fee) result.annualFeePerSqm = normalizeSwedishNumber(fee.raw);

  const debt = firstPlausibleMatch(
    text,
    DEBT_PER_SQM_PATTERNS,
    MAX_PLAUSIBLE_PER_SQM_KR,
  );
  if (debt) result.debtPerSqm = normalizeSwedishNumber(debt.raw);

  const savings = firstPlausibleMatch(
    text,
    SAVINGS_PER_SQM_PATTERNS,
    MAX_PLAUSIBLE_PER_SQM_KR,
  );
  if (savings) result.savingsPerSqm = normalizeSwedishNumber(savings.raw);

  for (const { pattern, unit } of RESULT_PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      // BRF-035 DEL 2: raden själv saknar ibland "tkr" (den står som en
      // tabellrubrik längre upp) - avgör enheten genom att även kolla
      // bakåt på sidan innan vi antar "kr". Avgörs INNAN krympningen
      // nedan eftersom taket skiljer sig åt beroende på enhet (en
      // tkr-angiven rad har redan 1000x mindre siffror än en kr-rad).
      const effectiveUnit: 'kr' | 'tkr' =
        unit === 'tkr' || hasTkrHeaderBefore(text, match.index) ? 'tkr' : 'kr';
      const maxPlausibleRaw =
        effectiveUnit === 'tkr'
          ? MAX_PLAUSIBLE_RESULT_KR / 1000
          : MAX_PLAUSIBLE_RESULT_KR;
      const shrunk = shrinkToPlausible(match[1], maxPlausibleRaw);
      if (shrunk !== undefined) {
        const raw = normalizeSwedishNumber(shrunk);
        result.resultAfterFinancialItemsKr =
          effectiveUnit === 'tkr' ? raw * 1000 : raw;
        result.resultUnit = effectiveUnit;
      }
      break;
    }
  }

  const soliditet = firstPlausibleMatch(text, SOLIDITY_PATTERNS);
  if (soliditet)
    result.soliditetPercent = normalizeSwedishNumber(soliditet.raw);

  return result;
}

export function hasAnyKeyMetric(result: KeyMetricsResult): boolean {
  return Object.keys(result).length > 0;
}
