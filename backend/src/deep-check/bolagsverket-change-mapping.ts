import type { ComparisonStatus } from '../bolagsverket/diff/brf-comparison.types';
import type { ChangeClassification } from './change-detection';

/**
 * BRF-106 - översätter Bolagsverkets fältjämförelse till Deep Checks
 * förändringsmodell.
 *
 * BRF-105 lämnade en lucka: `stepBolagsverket()` byggde ett fullständigt
 * jämförelseresultat men pushade aldrig en enda `ChangeClassification`.
 * `summarizeChanges()` fick därför aldrig se fälten, och Dalen nr 26 kunde
 * visa `totalChanges: 0` trots att sex uppgifter just hade återupptäckts
 * från en tom baseline.
 *
 * Ren funktion - ingen databas, inget nätverk, inga sidoeffekter.
 */

/**
 * En upptäckt uppgift är INTE detsamma som en tillämpad uppgift.
 *
 * Deep Check är DISCOVER → COMPARE → PRESENT (BRF-100). Att ett fält
 * klassificeras som NEW betyder att kontrollen HITTADE något nytt - aldrig
 * att `Brf`-raden ändrats. Skrivning sker uteslutande via de explicita
 * apply-flödena i respektive domän, och den semantiken ändras inte här.
 */
export interface FieldChangeOutcome {
  field: string;
  comparisonStatus: ComparisonStatus;
  /** Klassificeringen som går in i summarizeChanges(). Null = ingen post. */
  classification: ChangeClassification | null;
  /** Hittades uppgiften av denna kontroll? */
  discovered: boolean;
  /** Skrevs den till Brf-raden? Alltid false i Deep Check. */
  applied: boolean;
}

/**
 * Mappar EN fältjämförelse.
 *
 *  REMOTE_ONLY  Lokalt tomt, källan har ett värde -> NEW_INFORMATION.
 *               Detta är hela poängen med BRF-106: en tom baseline som får
 *               ett verifierat värde HAR upptäckt något nytt, även när
 *               värdet inte appliceras.
 *
 *  DIFFERENT    Båda sidor har värden som skiljer sig -> UPDATED_INFORMATION.
 *               Medvetet INTE 'CONFLICT': konflikt är i denna kodbas
 *               reserverat för motstridiga uppgifter mellan KÄLLOR, inte för
 *               en normal avvikelse mellan vår lagrade uppgift och registret.
 *               Ingen automatisk överskrivning - apply-policyn är orörd.
 *
 *  SAME         Källan bekräftar det vi redan har -> UNCHANGED.
 *               Räknas ALDRIG i totalChanges (BRF-100): annars skulle varje
 *               omkörning se ut som om den hittat något.
 *
 *  BOTH_EMPTY   Varken vi eller källan har uppgiften -> ingen post alls.
 *               Frånvaron av data är inte ett fynd.
 *
 *  LOCAL_ONLY   Vi har en uppgift källan inte lämnar -> ingen post alls.
 *               Det får ALDRIG tolkas som att uppgiften ska tas bort:
 *               Bolagsverket utelämnar rutinmässigt fält det inte för
 *               register över, och ett tyst svar är inte ett dementi.
 *               NO_LONGER_OBSERVED är reserverat för källor där den
 *               slutsatsen faktiskt är domänmässigt giltig (t.ex. en
 *               mäklarannons som försvunnit ur ett fullständigt observerat
 *               kommunindex) - se change-detection.ts.
 */
export function classifyFieldComparison(
  field: string,
  status: ComparisonStatus,
): FieldChangeOutcome {
  switch (status) {
    case 'REMOTE_ONLY':
      return {
        field,
        comparisonStatus: status,
        classification: 'NEW_INFORMATION',
        discovered: true,
        applied: false,
      };
    case 'DIFFERENT':
      return {
        field,
        comparisonStatus: status,
        classification: 'UPDATED_INFORMATION',
        discovered: true,
        applied: false,
      };
    case 'SAME':
      return {
        field,
        comparisonStatus: status,
        classification: 'UNCHANGED',
        discovered: false,
        applied: false,
      };
    case 'BOTH_EMPTY':
    case 'LOCAL_ONLY':
    default:
      return {
        field,
        comparisonStatus: status,
        classification: null,
        discovered: false,
        applied: false,
      };
  }
}

export interface FieldComparisonLike {
  field: string;
  status: ComparisonStatus;
}

/** Sammanräkning per jämförelsestatus - underlag för stegets sammanfattning. */
export interface BolagsverketFieldSummary {
  checked: number;
  same: number;
  remoteOnly: number;
  localOnly: number;
  different: number;
  bothEmpty: number;
  /** Antal fält som blir NEW - alltså nya uppgifter från källan. */
  newInformation: number;
  /** Antal fält som blir UPDATED - alltså avvikande uppgifter. */
  updatedInformation: number;
}

export function summarizeFieldComparisons(
  fields: readonly FieldComparisonLike[],
): {
  outcomes: FieldChangeOutcome[];
  summary: BolagsverketFieldSummary;
} {
  const outcomes = fields.map((f) =>
    classifyFieldComparison(f.field, f.status),
  );
  const count = (status: ComparisonStatus) =>
    fields.filter((f) => f.status === status).length;

  return {
    outcomes,
    summary: {
      checked: fields.length,
      same: count('SAME'),
      remoteOnly: count('REMOTE_ONLY'),
      localOnly: count('LOCAL_ONLY'),
      different: count('DIFFERENT'),
      bothEmpty: count('BOTH_EMPTY'),
      newInformation: outcomes.filter(
        (o) => o.classification === 'NEW_INFORMATION',
      ).length,
      updatedInformation: outcomes.filter(
        (o) => o.classification === 'UPDATED_INFORMATION',
      ).length,
    },
  };
}

/**
 * Stegets sammanfattningstext.
 *
 * BRF-105 skrev "0 fält skiljer sig" även när sex nya uppgifter just
 * hittats - tekniskt sant (REMOTE_ONLY är inte DIFFERENT) men missvisande
 * nog att dölja hela resultatet. Texten redovisar nu hela jämförelsen.
 */
export function describeBolagsverketFieldSummary(
  summary: BolagsverketFieldSummary,
): string {
  if (summary.checked === 0) return 'Inga fält kunde jämföras';

  const parts = [`${summary.checked} fält kontrollerade`];
  if (summary.newInformation > 0) {
    parts.push(`${summary.newInformation} nya uppgifter`);
  }
  parts.push(`${summary.different} avvikande`);
  if (summary.same > 0) parts.push(`${summary.same} bekräftade`);
  return parts.join(' · ');
}
