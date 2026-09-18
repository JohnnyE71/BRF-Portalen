import { BoardRole } from '../../generated/prisma/client';

/**
 * BRF-145 (Board Person Identity Review) STEG 8 — rena, testbara
 * ANALYSKATEGORIER som hjälper en mänsklig granskare tolka VARFÖR
 * BRF-144:s planner blockerade en identitetsgrupp (samma brfId+normaliserat
 * namn). Ingen automatisk merge-regel - se board-person-identity-review-
 * generator.ts/service.ts, som ALDRIG låter denna klassificering avgöra ett
 * SAME_PERSON-beslut åt en människa.
 *
 * Grund (verifierad mot samtliga 21 riktiga REVIEW_REQUIRED-grupper,
 * BRF-145 STEG 2/8 - se DOKUMENTATION.md): en styrelseordförande/vice
 * ordförande/kassör/sekreterare är i en svensk BRF ALLTID formellt även
 * ledamot - en årsredovisning nämner personen ibland en gång med sin
 * specifika post och en gång i en generell ledamotsförteckning. Detta är
 * ren, dokumenterad svensk föreningsrätt/branschkonvention (inte en
 * kodifierad regel i projektets extraction-lager - board-observation-
 * extractor.ts/annual-report-board-extractor.ts skapar ALDRIG denna
 * koppling automatiskt, se modulens gitblame/CLAUDE.md STEG 8-anmärkning).
 * REVISOR/VALBEREDNING/SUPPLEANT deltar ALDRIG i denna kompatibilitet -
 * de är strukturellt SKILDA från den ordinarie styrelsen.
 */

export type RoleConflictCategory =
  | 'COMPATIBLE_ROLE_COMBINATION'
  | 'POSSIBLE_DUPLICATE_EXTRACTION'
  | 'TRUE_ROLE_CONFLICT'
  | 'INSUFFICIENT_EVIDENCE';

/** Samma svenska etiketter som frontend/src/lib/api.ts BOARD_ROLE_LABELS - hålls medvetet i synk manuellt (backend kan inte importera frontend-kod). */
export const BOARD_ROLE_LABELS_SV: Record<BoardRole, string> = {
  ORDFORANDE: 'Ordförande',
  VICE_ORDFORANDE: 'Vice ordförande',
  KASSOR: 'Kassör',
  SEKRETERARE: 'Sekreterare',
  LEDAMOT: 'Ledamot',
  SUPPLEANT: 'Suppleant',
  REVISOR: 'Revisor',
  VALBEREDNING: 'Valberedning',
  OVRIG: 'Övrig',
};

const OFFICER_ROLES_COMPATIBLE_WITH_LEDAMOT: ReadonlySet<BoardRole> = new Set([
  'ORDFORANDE',
  'VICE_ORDFORANDE',
  'KASSOR',
  'SEKRETERARE',
]);

function isCompatiblePair(distinctRoles: readonly BoardRole[]): boolean {
  if (distinctRoles.length !== 2) return false;
  const hasLedamot = distinctRoles.includes('LEDAMOT');
  const hasCompatibleOfficer = distinctRoles.some((r) =>
    OFFICER_ROLES_COMPATIBLE_WITH_LEDAMOT.has(r),
  );
  return hasLedamot && hasCompatibleOfficer;
}

/**
 * Klassificerar EN grupp roller observerade för samma person/år. `roles`
 * kan innehålla dubbletter (flera rader med samma roll) - endast de
 * DISTINKTA rollerna avgör kategorin.
 */
export function classifyRolesForYear(
  roles: readonly BoardRole[],
): RoleConflictCategory {
  const distinct = [...new Set(roles)];
  if (distinct.length === 0) return 'INSUFFICIENT_EVIDENCE';
  if (distinct.length === 1) return 'POSSIBLE_DUPLICATE_EXTRACTION';
  if (isCompatiblePair(distinct)) return 'COMPATIBLE_ROLE_COMBINATION';
  return 'TRUE_ROLE_CONFLICT';
}

export interface YearRoleFinding {
  year: number;
  roles: BoardRole[];
  category: RoleConflictCategory;
}

/**
 * Prioritetsordning för att välja EN övergripande kategori när en grupp har
 * flera berörda år med olika fynd - mest anmärkningsvärt för en granskare
 * (TRUE_ROLE_CONFLICT) vinner alltid över mindre anmärkningsvärda fynd.
 */
const CATEGORY_PRIORITY: Record<RoleConflictCategory, number> = {
  TRUE_ROLE_CONFLICT: 0,
  COMPATIBLE_ROLE_COMBINATION: 1,
  INSUFFICIENT_EVIDENCE: 2,
  POSSIBLE_DUPLICATE_EXTRACTION: 3,
};

export function pickDominantCategory(
  findings: readonly YearRoleFinding[],
): RoleConflictCategory {
  if (findings.length === 0) return 'INSUFFICIENT_EVIDENCE';
  return findings.reduce<RoleConflictCategory>(
    (best, f) =>
      CATEGORY_PRIORITY[f.category] < CATEGORY_PRIORITY[best]
        ? f.category
        : best,
    findings[0].category,
  );
}

function describeYearFinding(f: YearRoleFinding): string {
  const roleLabels = [...new Set(f.roles)]
    .map((r) => BOARD_ROLE_LABELS_SV[r])
    .join('/');
  switch (f.category) {
    case 'POSSIBLE_DUPLICATE_EXTRACTION':
      return (
        `Samma namn och roll (${roleLabels}) förekommer flera gånger för räkenskapsår ${f.year}, ` +
        `hämtat från flera separata dokumentuppladdningar - sannolikt samma verkliga styrelse omnämnd ` +
        `i flera dokument som helt eller delvis täcker samma räkenskapsår, inte en rollkonflikt.`
      );
    case 'COMPATIBLE_ROLE_COMBINATION':
      return (
        `Samma namn förekommer med två roller under räkenskapsår ${f.year} (${roleLabels}). ` +
        `Detta är en vanlig kombination i en BRF-styrelse eftersom en ordförande/vice ordförande/` +
        `kassör/sekreterare formellt även är ledamot - stödjer men avgör inte ensamt att raderna avser samma person.`
      );
    case 'TRUE_ROLE_CONFLICT':
      return (
        `Samma namn förekommer med flera roller under räkenskapsår ${f.year} (${roleLabels}) utan en ` +
        `naturlig gemensam förklaring - kan bero på ett genuint rollbyte under året eller att raderna avser olika personer.`
      );
    case 'INSUFFICIENT_EVIDENCE':
      return `Underlaget för räkenskapsår ${f.year} räcker inte för att avgöra orsaken till konflikten.`;
  }
}

export interface RoleConflictAnalysis {
  category: RoleConflictCategory;
  reason: string;
  yearFindings: YearRoleFinding[];
}

/**
 * Toppnivå - bygger den fullständiga, läsbara STEG 6/8-analysen för en
 * REVIEW_REQUIRED-grupp. `rowsByYear` ska ENDAST innehålla de år planner-
 * blockerarna (SAME_YEAR_ROLE_CONFLICT/DUPLICATE_SAME_YEAR_ROLE) pekar på -
 * anroparen (generatorn) ansvarar för att extrahera rätt delmängd.
 */
export function analyzeRoleConflicts(
  rowsByYear: ReadonlyMap<number, readonly BoardRole[]>,
): RoleConflictAnalysis {
  const yearFindings: YearRoleFinding[] = [...rowsByYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, roles]) => ({
      year,
      roles: [...roles],
      category: classifyRolesForYear(roles),
    }));

  const category = pickDominantCategory(yearFindings);
  const reason =
    yearFindings.length > 0
      ? yearFindings.map(describeYearFinding).join(' ')
      : 'Underlaget räcker inte för att avgöra orsaken till konflikten.';

  return { category, reason, yearFindings };
}
