import { BrfFieldName, FindingType } from '../../../generated/prisma/client';

/**
 * BRF-040 DEL 1/2/7: den EXPLICITA allowlistan över vilka
 * (findingType, proposedFields-nyckel)-par som faktiskt har en befintlig,
 * entydig Brf-masterdatamotsvarighet. Mirrorar
 * `bolagsverket/apply/applicable-fields.ts`s princip (en sluten allowlist,
 * frontend skickar ENDAST ett fältnamn, aldrig ett värde).
 *
 * INVENTERING (DEL 1) - av samtliga fält `PROPERTY_FACTS_MENTION`/
 * `KEY_METRICS_MENTION`/`LOAN_DEBT_MENTION` kan producera, är
 * `apartmentCountTotal` DET ENDA som har en existerande Brf-kolumn att
 * skriva till (`Brf.apartmentCount`, ett generellt "Lgh"-fält från den
 * ursprungliga Excel-grundimporten - semantiskt närmast "totalt antal
 * lägenheter, ej differentierat" snarare än `apartmentCountResidential`,
 * som specifikt utesluter hyresrätter). Övriga kandidater saknar en
 * befintlig masterdatamotsvarighet HELT (ingen kodändring kan fixa detta
 * utan en ny schemaändring, vilket uppdragets STOPPVILLKOR uttryckligen
 * förbjuder att bara "bygga för att apply ska fungera"):
 *
 * - `propertyDesignation` - `Brf` saknar HELT ett fastighetsbeteckningsfält
 *   (inte bara "kan bara hålla en" - BRF-038:s flerfastighetsproblem gäller
 *   här också, se DEL 8 i slutrapporten, men den mer grundläggande
 *   blockeraren är att fältet inte existerar alls).
 * - `apartmentCountResidential`/`apartmentCountRental`/`premisesCount` -
 *   ingen egen Brf-kolumn.
 * - `residentialAreaSqm`/`commercialAreaSqm`/`totalAreaSqm` - ingen egen
 *   Brf-kolumn.
 * - Samtliga `KEY_METRICS_MENTION`-fält (resultAfterFinancialItemsKr/
 *   soliditetPercent/annualFeePerSqm/debtPerSqm/savingsPerSqm) - årsberoende
 *   nyckeltal utan en årsbunden statistikmodell (DEL 14 - beslut A, stannar
 *   som ExtractedFinding).
 * - Samtliga `LOAN_DEBT_MENTION`-fält - ingen Loan-masterdatamodell (DEL 15).
 *
 * Lägg ALDRIG till ett fält här utan att först ha bekräftat att en riktig,
 * entydig Brf-kolumn faktiskt existerar.
 */
export interface ApplyTargetDef {
  /** Alltid "Brf" denna sprint - se ExtractedFindingApply.targetModel. */
  targetModel: 'Brf';
  /** Den faktiska Prisma-kolumnen på Brf som ska uppdateras. */
  brfColumn: 'apartmentCount';
  /** BrfFieldName-värdet BrfFieldEvidence-raden ska taggas med. */
  brfFieldName: BrfFieldName;
  /**
   * Tolkar ett fyndvärde (från proposedFields eller correctedFields) till
   * det faktiska värdet som ska skrivas. Returnerar `undefined` om värdet
   * inte är ett giltigt, skrivbart tal - anropande kod ska då avvisa
   * applyn, ALDRIG gissa/runda på ett annat sätt.
   */
  parseValue: (raw: unknown) => number | undefined;
}

const APARTMENT_COUNT_TOTAL_TARGET: ApplyTargetDef = {
  targetModel: 'Brf',
  brfColumn: 'apartmentCount',
  brfFieldName: BrfFieldName.APARTMENT_COUNT,
  parseValue: (raw) => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
    const truncated = Math.trunc(raw);
    return truncated >= 0 ? truncated : undefined;
  },
};

export const APPLY_TARGET_REGISTRY: Partial<
  Record<FindingType, Record<string, ApplyTargetDef>>
> = {
  [FindingType.PROPERTY_FACTS_MENTION]: {
    apartmentCountTotal: APARTMENT_COUNT_TOTAL_TARGET,
  },
};

export function getApplyTarget(
  findingType: FindingType,
  field: string,
): ApplyTargetDef | undefined {
  return APPLY_TARGET_REGISTRY[findingType]?.[field];
}
