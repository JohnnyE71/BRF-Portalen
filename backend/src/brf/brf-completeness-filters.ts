import { Prisma } from '../../generated/prisma/client';
import { resolveCurrentReportYear } from '../documents/active-report-years';
import { boardYearsFromPrimary } from '../board-extraction/board-year-policy';
import type { CompletenessYearPolicy } from './brf-completeness';

/**
 * BRF-021D DEL 7/16/17: Prisma-where-byggare för samtliga "behöver arbete"-
 * filter, DELADE mellan `BrfService.list()` (filtrering på /brfs) och
 * `DashboardService` (aggregerade räkningar på Översikt) - EXAKT samma
 * regel ska ge samma resultat på båda ställena (DEL 17). Uttrycks som
 * relations-`where`-villkor (Prisma genererar EXISTS/NOT EXISTS-SQL) - INGEN
 * hämtning av rader till Node för att räkna, oavsett hur många BRF:er
 * databasen växer till (DEL 16).
 *
 * Reglerna här måste hållas i synk med den fristående statusmotorn i
 * brf-completeness.ts (samma "vad räknas som klart/granskningsbart"-
 * definition, bara uttryckt som SQL-villkor istället för en JS-funktion på
 * redan hämtad data).
 *
 * BRF-113B (datacompletion sync): styrelse- och kontaktfiltren beror på
 * den centrala årspolicyn (primaryYear/primaryYear-1) och byggs därför via
 * `buildCompletenessFilters(policy)` - aldrig ett hårdkodat år. Hämta
 * policyn med `resolveCompletenessPolicy(prisma)`.
 */

const NON_BOARD_ROLES = ['REVISOR', 'VALBEREDNING'] as const;

export async function resolveCompletenessPolicy(prisma: {
  documentDiscoverySettings: {
    findFirst: (args: {
      select: { primaryYear: true };
    }) => Promise<{ primaryYear: number | null } | null>;
  };
}): Promise<CompletenessYearPolicy> {
  const settings = await prisma.documentDiscoverySettings.findFirst({
    select: { primaryYear: true },
  });
  const { currentReportYear } = resolveCurrentReportYear({
    configuredPrimaryYear: settings?.primaryYear ?? null,
    calendarYear: new Date().getFullYear(),
  });
  return boardYearsFromPrimary(currentReportYear);
}

export const missingAnnualReportFilter: Prisma.BrfWhereInput = {
  documents: { none: { documentType: 'ANNUAL_REPORT' } },
};

export const needsOcrFilter: Prisma.BrfWhereInput = {
  documents: {
    some: { documentType: 'ANNUAL_REPORT', status: 'OCR_REQUIRED' },
  },
};

/** Dokumentrad inom policyåren (eller utan känt år) ELLER aktuell (webb/manuell) rad. */
function eligibleBoardRow(
  policy: CompletenessYearPolicy,
): Prisma.BoardMemberWhereInput {
  return {
    role: { notIn: [...NON_BOARD_ROLES] },
    OR: [
      { documentId: null },
      { reportingYear: null },
      { reportingYear: { gte: policy.fallbackYear } },
    ],
  };
}

function pendingBoardFinding(
  policy: CompletenessYearPolicy,
): Prisma.ExtractedFindingWhereInput {
  return {
    findingType: 'BOARD_MEMBER_MENTION',
    verificationStatus: 'UNVERIFIED',
    documentText: { document: { fiscalYear: { gte: policy.fallbackYear } } },
  };
}

/** STYRELSE = SAKNAS eller ENDAST_HISTORISK i motorn: ingen godkänd/ogranskad rad inom policyn, inga väntande observationer. */
export function missingBoardFilter(
  policy: CompletenessYearPolicy,
): Prisma.BrfWhereInput {
  return {
    AND: [
      {
        boardMembers: {
          none: {
            ...eligibleBoardRow(policy),
            verificationStatus: { in: ['VERIFIED', 'UNVERIFIED'] },
          },
        },
      },
      {
        boardMembers: {
          none: { ...eligibleBoardRow(policy), appliedAt: { not: null } },
        },
      },
      { extractedFindings: { none: pendingBoardFinding(policy) } },
    ],
  };
}

/** STYRELSE = KRAVER_GRANSKNING i motorn: ogranskad rad inom policyn eller väntande observation - och ingen redan godkänd. */
export function boardNeedsReviewFilter(
  policy: CompletenessYearPolicy,
): Prisma.BrfWhereInput {
  return {
    AND: [
      {
        OR: [
          {
            boardMembers: {
              some: {
                ...eligibleBoardRow(policy),
                verificationStatus: 'UNVERIFIED',
              },
            },
          },
          { extractedFindings: { some: pendingBoardFinding(policy) } },
        ],
      },
      {
        boardMembers: {
          none: { ...eligibleBoardRow(policy), verificationStatus: 'VERIFIED' },
        },
      },
      {
        boardMembers: {
          none: { ...eligibleBoardRow(policy), appliedAt: { not: null } },
        },
      },
    ],
  };
}

const CONTACT_NOT_MANAGER: Prisma.BrfContactWhereInput = {
  category: { not: 'MANAGING_AGENT' },
};

export const missingContactFilter: Prisma.BrfWhereInput = {
  AND: [
    {
      contacts: {
        none: {
          ...CONTACT_NOT_MANAGER,
          verificationStatus: { in: ['VERIFIED', 'UNVERIFIED'] },
        },
      },
    },
    {
      boardMembers: {
        none: {
          documentId: null,
          role: { notIn: [...NON_BOARD_ROLES] },
          verificationStatus: { in: ['VERIFIED', 'UNVERIFIED'] },
        },
      },
    },
  ],
};

export const contactNeedsReviewFilter: Prisma.BrfWhereInput = {
  OR: [
    {
      contacts: {
        some: { ...CONTACT_NOT_MANAGER, verificationStatus: 'UNVERIFIED' },
      },
    },
    {
      boardMembers: {
        some: {
          documentId: null,
          role: { notIn: [...NON_BOARD_ROLES] },
          verificationStatus: 'UNVERIFIED',
        },
      },
    },
  ],
};

export const missingTvBroadbandFilter: Prisma.BrfWhereInput = {
  agreements: { none: {} },
};

// BRF-025A DEL 25: samma filterarkitektur, tre nya nyckar - "har bredband"/
// "har TV"/"har gruppavtal". `agreements.services` (INTE `agreements` direkt)
// eftersom ett Agreement kan sakna kopplade tjänster.
export const hasBroadbandFilter: Prisma.BrfWhereInput = {
  agreements: { some: { services: { some: { serviceType: 'BROADBAND' } } } },
};

export const hasTvFilter: Prisma.BrfWhereInput = {
  agreements: { some: { services: { some: { serviceType: 'TV' } } } },
};

export const hasGroupAgreementFilter: Prisma.BrfWhereInput = {
  agreements: { some: { services: { some: { groupAgreement: true } } } },
};

export const COMPLETENESS_FILTER_KEYS = [
  'missingAnnualReport',
  'needsOcr',
  'missingBoard',
  'boardNeedsReview',
  'missingContact',
  'contactNeedsReview',
  'missingTvBroadband',
  'hasBroadband',
  'hasTv',
  'hasGroupAgreement',
] as const;

export type CompletenessFilterKey = (typeof COMPLETENESS_FILTER_KEYS)[number];

export function buildCompletenessFilters(
  policy: CompletenessYearPolicy,
): Record<CompletenessFilterKey, Prisma.BrfWhereInput> {
  return {
    missingAnnualReport: missingAnnualReportFilter,
    needsOcr: needsOcrFilter,
    missingBoard: missingBoardFilter(policy),
    boardNeedsReview: boardNeedsReviewFilter(policy),
    missingContact: missingContactFilter,
    contactNeedsReview: contactNeedsReviewFilter,
    missingTvBroadband: missingTvBroadbandFilter,
    hasBroadband: hasBroadbandFilter,
    hasTv: hasTvFilter,
    hasGroupAgreement: hasGroupAgreementFilter,
  };
}
