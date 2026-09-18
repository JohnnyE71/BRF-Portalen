/**
 * BRF-035 DEL 6-8: EXAKT ETT kontrollerat DERIVED-nyckeltal denna sprint -
 * sparande per kvadratmeter totalyta.
 *
 * FORMEL (fastställd INNAN implementation genom att läsa förklarande text i
 * TRE oberoende dokumentmallar i BRF-030:s benchmark-korpus - Brf
 * Grimberget/Nabo-mall, Riksbyggen Göteborgshus 14, Brf Matrosen -
 * samtliga formulerar EXAKT samma definition, ordagrant nästan identisk):
 *
 *   Sparande/m² = (Årets resultat + avskrivningar + kostnadsfört
 *                  planerat underhåll [+ ev. utrangeringar/
 *                  jämförelsestörande poster]) / totalyta
 *
 * Källcitat (Riksbyggen Göteborgshus 14): "Sparande: Beräknas på årets
 * resultat med återläggning av avskrivningar, kostnader för planerat
 * underhåll samt eventuella utrangeringar samt eventuella exceptionella/
 * jämförelsestörande poster delat med kvadratmeter för den totala ytan."
 *
 * "Årets resultat" = `resultAfterFinancialItemsKr` (bekräftat likvärdigt i
 * korpusens egna resultaträkningar - "Resultat efter finansiella poster"
 * och "Årets resultat" visar SAMMA belopp när ingen skattejustering finns,
 * vilket är det normala för en äkta bostadsrättsförening).
 *
 * VIKTIGT (DEL 6-7, precision > recall): "kostnadsfört planerat underhåll"
 * är EXTREMT sällan en egen, otvetydigt märkt siffra i korpusen (endast 1
 * av 23 dokument hade en tydlig sådan mening under kartläggningen). Denna
 * modul GISSAR ALDRIG bort den termen - en DERIVED-observation skapas
 * ENDAST när samtliga tre termer OCH totalytan faktiskt kunde extraheras
 * för SAMMA dokument. Detta ger en ärligt LÅG träfffrekvens, inte en
 * urvattnad tvåtermersformel - se slutrapporten för exakt utfall.
 */
import { normalizeSwedishNumber } from './annual-report-number-format';

export interface DerivedSavingsInputs {
  resultAfterFinancialItemsKr?: number;
  depreciationKr?: number;
  expensedPlannedMaintenanceKr?: number;
  totalAreaSqm?: number;
}

export interface DerivedSavingsResult {
  savingsPerSqm: number;
  derived: true;
  formula: 'resultat+avskrivningar+kostnadsfört underhåll / totalyta';
  inputs: {
    resultAfterFinancialItemsKr: number;
    depreciationKr: number;
    expensedPlannedMaintenanceKr: number;
    totalAreaSqm: number;
  };
}

/**
 * "I resultatet ingår avskrivningar med 1 499 tkr, exkluderar man
 * avskrivningarna blir resultatet 4 880 tkr." - bekräftad, identisk
 * mening i tre oberoende dokument (Grimberget/Matrosen/Riksbyggen
 * Göteborgshus 14/38). Alltid i tkr i samtliga observerade fall.
 */
const DEPRECIATION_RE =
  /ingår\s+avskrivningar\s+med\s+(-?\d{1,3}(?:\s\d{3}){0,2})\s*tkr/i;

/**
 * "Av det totala underhållet har 328 tkr kostnadsförts i
 * resultaträkningen" - EN enda bekräftad förekomst i hela korpusen
 * (Riksbyggen Göteborgshus 14). Medvetet snävt, inte en gissning på fler
 * varianter som inte finns belagda.
 */
const EXPENSED_MAINTENANCE_RE =
  /(-?\d{1,3}(?:\s\d{3}){0,2})\s*tkr\s+kostnadsförts\s+i\s+resultaträkningen/i;

export function extractDepreciationKr(text: string): number | undefined {
  const match = DEPRECIATION_RE.exec(text);
  return match ? normalizeSwedishNumber(match[1]) * 1000 : undefined;
}

export function extractExpensedPlannedMaintenanceKr(
  text: string,
): number | undefined {
  const match = EXPENSED_MAINTENANCE_RE.exec(text);
  return match ? normalizeSwedishNumber(match[1]) * 1000 : undefined;
}

/**
 * Beräknar DERIVED sparande/m² - returnerar `undefined` (INTE 0 eller en
 * gissning) om NÅGON av de fyra termerna saknas. Skriver ALDRIG över ett
 * explicit angivet värde - se annual-report-extraction.service.ts för hur
 * explicit/derived hålls isär som separata observationer (DEL 7).
 */
export function computeDerivedSavingsPerSqm(
  inputs: DerivedSavingsInputs,
): DerivedSavingsResult | undefined {
  const {
    resultAfterFinancialItemsKr,
    depreciationKr,
    expensedPlannedMaintenanceKr,
    totalAreaSqm,
  } = inputs;
  if (
    resultAfterFinancialItemsKr === undefined ||
    depreciationKr === undefined ||
    expensedPlannedMaintenanceKr === undefined ||
    totalAreaSqm === undefined ||
    totalAreaSqm === 0
  ) {
    return undefined;
  }

  const numerator =
    resultAfterFinancialItemsKr + depreciationKr + expensedPlannedMaintenanceKr;
  const savingsPerSqm = Math.round(numerator / totalAreaSqm);

  return {
    savingsPerSqm,
    derived: true,
    formula: 'resultat+avskrivningar+kostnadsfört underhåll / totalyta',
    inputs: {
      resultAfterFinancialItemsKr,
      depreciationKr,
      expensedPlannedMaintenanceKr,
      totalAreaSqm,
    },
  };
}
