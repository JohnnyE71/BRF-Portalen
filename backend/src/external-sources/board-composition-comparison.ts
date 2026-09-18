import { BoardRole } from '../../generated/prisma/client';

/**
 * BRF-048 DEL 10: jämför en BRF:s AKTUELLA webbfynd mot SENASTE
 * årsredovisningens styrelse - ren, deterministisk observationsdata (INGEN
 * apply-logik, skriver ingenting, ändrar ingen verificationStatus). Skild
 * från den redan befintliga `BoardContactService.compareToAnnualReport()`
 * (BRF-021C) som jämför per NAMNGIVEN PERSON för granskningskön - denna
 * modul svarar istället på en grövre, BRF-nivå-fråga ("ser webbstyrelsen
 * rimlig ut jämfört med historiken, som helhet?") längs TVÅ oberoende
 * dimensioner:
 *
 * 1) chairOutcome - är ordföranden SAMMA person? (SAME_CHAIR/NEW_CHAIR)
 * 2) memberSetOutcome - hur stor del av den historiska
 *    medlemsmängden återfinns i den aktuella? (SAME_MEMBER_SET/
 *    PARTIAL_OVERLAP/NO_OVERLAP)
 *
 * Namnjämförelsen är MEDVETET enkel (trimmad, skiftlägesokänslig exakt
 * matchning) - ingen fuzzy-matchning, ingen gissning. Två genuint olika
 * stavningar av samma person räknas som olika personer (hellre ett falskt
 * NO_OVERLAP än en felaktig sammanslagning).
 */

export interface BoardCompositionMember {
  name: string;
  role: BoardRole;
}

export type ChairOutcome = 'SAME_CHAIR' | 'NEW_CHAIR' | 'INSUFFICIENT_DATA';
export type MemberSetOutcome =
  'SAME_MEMBER_SET' | 'PARTIAL_OVERLAP' | 'NO_OVERLAP' | 'INSUFFICIENT_DATA';

export interface BoardCompositionComparison {
  chairOutcome: ChairOutcome;
  memberSetOutcome: MemberSetOutcome;
  historicalCount: number;
  currentCount: number;
  overlapCount: number;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * `historical` ska vara SENASTE årsredovisningens styrelse för denna BRF
 * (anroparens ansvar att redan ha valt ut rätt `reportingYear`) - denna
 * funktion vet inget om år, bara om två redan avgränsade personmängder.
 */
export function compareBoardComposition(
  historical: BoardCompositionMember[],
  current: BoardCompositionMember[],
): BoardCompositionComparison {
  if (historical.length === 0 || current.length === 0) {
    return {
      chairOutcome: 'INSUFFICIENT_DATA',
      memberSetOutcome: 'INSUFFICIENT_DATA',
      historicalCount: historical.length,
      currentCount: current.length,
      overlapCount: 0,
    };
  }

  const historicalChair = historical.find(
    (m) => m.role === BoardRole.ORDFORANDE,
  );
  const currentChair = current.find((m) => m.role === BoardRole.ORDFORANDE);
  const chairOutcome: ChairOutcome =
    !historicalChair || !currentChair
      ? 'INSUFFICIENT_DATA'
      : normalizeName(historicalChair.name) === normalizeName(currentChair.name)
        ? 'SAME_CHAIR'
        : 'NEW_CHAIR';

  const historicalNames = new Set(historical.map((m) => normalizeName(m.name)));
  const currentNames = new Set(current.map((m) => normalizeName(m.name)));
  const overlapCount = [...historicalNames].filter((n) =>
    currentNames.has(n),
  ).length;

  let memberSetOutcome: MemberSetOutcome;
  if (overlapCount === 0) {
    memberSetOutcome = 'NO_OVERLAP';
  } else if (
    overlapCount === historicalNames.size &&
    overlapCount === currentNames.size
  ) {
    memberSetOutcome = 'SAME_MEMBER_SET';
  } else {
    memberSetOutcome = 'PARTIAL_OVERLAP';
  }

  return {
    chairOutcome,
    memberSetOutcome,
    historicalCount: historical.length,
    currentCount: current.length,
    overlapCount,
  };
}
