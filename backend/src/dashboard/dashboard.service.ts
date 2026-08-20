import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  DataQuality,
  DocumentCandidateStatus,
  DocumentStatus,
} from '../../generated/prisma/client';
import {
  computeAgreementStatus,
  isExpiringWithinMonths,
} from '../agreement/agreement-status';
import { computeBoardMemberConflicts } from '../external-sources/board-conflict';

const EXPIRY_WINDOWS_MONTHS = [3, 6, 12, 24] as const;

const DOCUMENT_STATUSES = [
  'UPLOADED',
  'TEXT_EXTRACTED',
  'OCR_REQUIRED',
  'EXTRACTION_FAILED',
  'INDEXED',
] as const satisfies readonly DocumentStatus[];

const CANDIDATE_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'IMPORTED',
  'FAILED',
] as const satisfies readonly DocumentCandidateStatus[];

const DATA_QUALITIES = [
  'VERIFIED',
  'CALCULATED',
  'INFERRED',
  'UNKNOWN',
] as const satisfies readonly DataQuality[];

const MANAGING_AGENT_TOP_N = 5;
const RECENT_ACTIVITY_LIMIT = 15;
const RECENT_DOCUMENTS_LIMIT = 10;
const RECENT_FEED_QUERY_LIMIT = 10;

/** Räknar om en Prisma groupBy-rad-lista (`{[keyField]: K, _count: {_all}}`) till en komplett Record med 0 för nycklar som saknar rader. */
function countMap<K extends string, T extends { _count: { _all: number } }>(
  keys: readonly K[],
  rows: readonly T[],
  keyOf: (row: T) => K,
): Record<K, number> {
  const map = Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  for (const row of rows) {
    map[keyOf(row)] = row._count._all;
  }
  return map;
}

function sumRecords<K extends string>(
  keys: readonly K[],
  ...records: Record<K, number>[]
): Record<K, number> {
  const result = Object.fromEntries(keys.map((k) => [k, 0])) as Record<
    K,
    number
  >;
  for (const record of records) {
    for (const key of keys) {
      result[key] += record[key];
    }
  }
  return result;
}

export interface ActivityEvent {
  type:
    | 'DOCUMENT_UPLOADED'
    | 'CANDIDATE_DISCOVERED'
    | 'CANDIDATE_APPROVED'
    | 'CANDIDATE_REJECTED'
    | 'CANDIDATE_IMPORTED'
    | 'DISCOVERY_RUN_COMPLETED'
    | 'DISCOVERY_RUN_FAILED';
  timestamp: Date;
  brfId: string;
  brfName: string;
  description: string;
  href: string;
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary() {
    const currentYear = new Date().getFullYear();

    const [
      totalBrf,
      municipalityGroups,
      withWebsite,
      withEmail,
      withManagingAgent,
      totalDocuments,
      documentStatusGroups,
      brfWithDocumentGroups,
      totalAnnualReports,
      annualReportBrfGroups,
      totalCandidates,
      candidateStatusGroups,
      checkedBrfGroups,
      runsCompleted,
      runsFailed,
      runsRunning,
      latestRun,
      latestBulkDiscoveryRun,
      brfWithTv,
      brfWithBroadband,
      brfWithBoth,
      brfWithVerifiedPrice,
      brfWithIdentifiedSupplier,
      brfWithContractEnd,
      brfWithAnyPrice,
      agreementFieldQualityGroups,
      agreementServiceFieldQualityGroups,
      priceRecordQualityGroups,
      managingAgents,
      unidentifiedManagingAgentCount,
      recentDocuments,
      recentCandidatesDiscovered,
      recentCandidatesReviewed,
      recentRunsCompleted,
      identityConflictsPending,
      agreementsWithEndDate,
      boardMembersForConflictCheck,
      brfWithVerifiedBoardGroups,
      brfWithVerifiedContactEmailGroups,
      boardMemberPendingCount,
      brfContactPendingCount,
      externalSourceCandidatesPendingCount,
    ] = await Promise.all([
      this.prisma.brf.count(),
      this.prisma.brf.groupBy({
        by: ['municipality'],
        _count: { _all: true },
      }),
      this.prisma.brf.count({ where: { website: { not: null } } }),
      this.prisma.brf.count({ where: { email: { not: null } } }),
      this.prisma.brf.count({ where: { managingAgentId: { not: null } } }),
      this.prisma.document.count(),
      this.prisma.document.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.document.groupBy({ by: ['brfId'] }),
      this.prisma.document.count({ where: { documentType: 'ANNUAL_REPORT' } }),
      this.prisma.document.groupBy({
        by: ['brfId'],
        where: { documentType: 'ANNUAL_REPORT' },
        _max: { fiscalYear: true },
      }),
      this.prisma.documentCandidate.count(),
      this.prisma.documentCandidate.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.discoveryRun.groupBy({ by: ['brfId'] }),
      this.prisma.discoveryRun.count({ where: { status: 'COMPLETED' } }),
      this.prisma.discoveryRun.count({ where: { status: 'FAILED' } }),
      this.prisma.discoveryRun.count({ where: { status: 'RUNNING' } }),
      this.prisma.discoveryRun.findFirst({
        orderBy: { startedAt: 'desc' },
        include: { brf: { select: { id: true, name: true } } },
      }),
      // BRF-017: senaste massdiscovery-körningen, oavsett typ/status - ren
      // överblick, inte ett filter. Full detalj finns på /discovery/bulk.
      this.prisma.bulkDiscoveryRun.findFirst({
        orderBy: { startedAt: 'desc' },
      }),
      this.prisma.brf.count({
        where: {
          agreements: { some: { services: { some: { serviceType: 'TV' } } } },
        },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: { services: { some: { serviceType: 'BROADBAND' } } },
          },
        },
      }),
      this.prisma.brf.count({
        where: {
          AND: [
            {
              agreements: {
                some: { services: { some: { serviceType: 'TV' } } },
              },
            },
            {
              agreements: {
                some: { services: { some: { serviceType: 'BROADBAND' } } },
              },
            },
          ],
        },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: {
              OR: [
                { priceRecords: { some: { dataQuality: 'VERIFIED' } } },
                {
                  services: {
                    some: {
                      priceRecords: { some: { dataQuality: 'VERIFIED' } },
                    },
                  },
                },
              ],
            },
          },
        },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: { services: { some: { supplierId: { not: null } } } },
          },
        },
      }),
      this.prisma.brf.count({
        where: { agreements: { some: { endDate: { not: null } } } },
      }),
      this.prisma.brf.count({
        where: {
          agreements: {
            some: {
              OR: [
                { priceRecords: { some: {} } },
                { services: { some: { priceRecords: { some: {} } } } },
              ],
            },
          },
        },
      }),
      this.prisma.agreementFieldEvidence.groupBy({
        by: ['dataQuality'],
        where: { retractedAt: null },
        _count: { _all: true },
      }),
      this.prisma.agreementServiceFieldEvidence.groupBy({
        by: ['dataQuality'],
        where: { retractedAt: null },
        _count: { _all: true },
      }),
      this.prisma.priceRecord.groupBy({
        by: ['dataQuality'],
        _count: { _all: true },
      }),
      this.prisma.managingAgent.findMany({
        include: { _count: { select: { brfs: true } } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.brf.count({ where: { managingAgentId: null } }),
      this.prisma.document.findMany({
        orderBy: { uploadedAt: 'desc' },
        take: RECENT_DOCUMENTS_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.documentCandidate.findMany({
        orderBy: { discoveredAt: 'desc' },
        take: RECENT_FEED_QUERY_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.documentCandidate.findMany({
        where: { reviewedAt: { not: null } },
        orderBy: { reviewedAt: 'desc' },
        take: RECENT_FEED_QUERY_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.discoveryRun.findMany({
        where: { completedAt: { not: null } },
        orderBy: { completedAt: 'desc' },
        take: RECENT_FEED_QUERY_LIMIT,
        include: { brf: { select: { id: true, name: true } } },
      }),
      this.prisma.documentCandidate.count({
        where: { status: 'PENDING', identityConfidence: 'CONFLICT' },
      }),
      this.prisma.agreement.findMany({
        where: { endDate: { not: null } },
        select: { brfId: true, startDate: true, endDate: true, status: true },
      }),
      // BRF-016: minimal projektion för att räkna konflikter i minnet med
      // samma delade, deterministiska modell som granskningskön använder
      // (se board-conflict.ts) - inget dubblerat konfliktbegrepp.
      this.prisma.boardMember.findMany({
        select: {
          id: true,
          brfId: true,
          role: true,
          lastObservedAt: true,
          verificationStatus: true,
        },
      }),
      this.prisma.boardMember.groupBy({
        by: ['brfId'],
        where: { verificationStatus: 'VERIFIED' },
      }),
      this.prisma.brfContact.groupBy({
        by: ['brfId'],
        where: { verificationStatus: 'VERIFIED', email: { not: null } },
      }),
      this.prisma.boardMember.count({
        where: { verificationStatus: 'UNVERIFIED' },
      }),
      this.prisma.brfContact.count({
        where: { verificationStatus: 'UNVERIFIED' },
      }),
      // BRF-018: underlag för den centrala externa-käll-granskningskön.
      this.prisma.externalSourceCandidate.count({
        where: { status: 'PENDING' },
      }),
    ]);

    const documentsByStatus = countMap(
      DOCUMENT_STATUSES,
      documentStatusGroups,
      (r) => r.status,
    );
    const candidatesByStatus = countMap(
      CANDIDATE_STATUSES,
      candidateStatusGroups,
      (r) => r.status,
    );
    const dataQuality = sumRecords(
      DATA_QUALITIES,
      countMap(
        DATA_QUALITIES,
        agreementFieldQualityGroups,
        (r) => r.dataQuality,
      ),
      countMap(
        DATA_QUALITIES,
        agreementServiceFieldQualityGroups,
        (r) => r.dataQuality,
      ),
      countMap(DATA_QUALITIES, priceRecordQualityGroups, (r) => r.dataQuality),
    );
    const dataQualityTotal = DATA_QUALITIES.reduce(
      (sum, k) => sum + dataQuality[k],
      0,
    );

    const brfWithAtLeastOneDocument = brfWithDocumentGroups.length;
    const brfWithAnnualReport = annualReportBrfGroups.length;
    const brfWithCurrentAnnualReport = annualReportBrfGroups.filter(
      (g) => g._max.fiscalYear !== null && g._max.fiscalYear >= currentYear - 1,
    ).length;

    const brfChecked = checkedBrfGroups.length;

    // Avtal som löper ut inom N månader (krav: "mycket viktigt för portalens
    // framtida affärsvärde") - räknar DISTINKTA BRF:er, inte avtalsrader, och
    // räknar bara avtal vars beräknade status faktiskt är ACTIVE/UPCOMING
    // (ett redan EXPIRED eller manuellt TERMINATED avtal "löper inte ut").
    const relevantForExpiry = agreementsWithEndDate.filter((a) => {
      const status = computeAgreementStatus({
        startDate: a.startDate,
        endDate: a.endDate,
        storedStatus: a.status,
      });
      return status === 'ACTIVE' || status === 'UPCOMING';
    });
    const contractsExpiring = Object.fromEntries(
      EXPIRY_WINDOWS_MONTHS.map((months) => [
        `within${months}Months`,
        new Set(
          relevantForExpiry
            .filter((a) => isExpiringWithinMonths(a.endDate, months))
            .map((a) => a.brfId),
        ).size,
      ]),
    ) as Record<
      `within${(typeof EXPIRY_WINDOWS_MONTHS)[number]}Months`,
      number
    >;

    const boardConflictedIds = computeBoardMemberConflicts(
      boardMembersForConflictCheck,
    );
    const brfWithBoardConflict = new Set(
      boardMembersForConflictCheck
        .filter((m) => boardConflictedIds.has(m.id))
        .map((m) => m.brfId),
    ).size;

    const sortedAgents = [...managingAgents].sort(
      (a, b) => b._count.brfs - a._count.brfs,
    );
    const topAgents = sortedAgents.slice(0, MANAGING_AGENT_TOP_N);
    const otherAgentsCount = sortedAgents
      .slice(MANAGING_AGENT_TOP_N)
      .reduce((sum, a) => sum + a._count.brfs, 0);

    const municipalities = municipalityGroups
      .map((g) => ({
        municipality: g.municipality,
        count: g._count._all,
      }))
      .sort((a, b) => b.count - a.count);

    const activity: ActivityEvent[] = [
      ...recentDocuments.map((d): ActivityEvent => ({
        type: 'DOCUMENT_UPLOADED',
        timestamp: d.uploadedAt,
        brfId: d.brf.id,
        brfName: d.brf.name,
        description: `Dokument uppladdat: ${d.title}`,
        href: `/documents/${d.id}`,
      })),
      ...recentCandidatesDiscovered.map((c): ActivityEvent => ({
        type: 'CANDIDATE_DISCOVERED',
        timestamp: c.discoveredAt,
        brfId: c.brf.id,
        brfName: c.brf.name,
        description: `Dokumentkandidat hittad: ${c.title ?? c.discoveredFileName ?? c.sourceDomain}`,
        href: `/documents/candidates?brfId=${c.brf.id}`,
      })),
      ...recentCandidatesReviewed
        .filter((c) => c.status !== 'FAILED')
        .map((c): ActivityEvent => {
          const type =
            c.status === 'IMPORTED'
              ? 'CANDIDATE_IMPORTED'
              : c.status === 'REJECTED'
                ? 'CANDIDATE_REJECTED'
                : 'CANDIDATE_APPROVED';
          const label =
            type === 'CANDIDATE_IMPORTED'
              ? 'Kandidat godkänd och importerad'
              : type === 'CANDIDATE_REJECTED'
                ? 'Kandidat avvisad'
                : 'Kandidat godkänd';
          return {
            type,
            timestamp: c.reviewedAt as Date,
            brfId: c.brf.id,
            brfName: c.brf.name,
            description: `${label}: ${c.title ?? c.discoveredFileName ?? c.sourceDomain}`,
            href: `/documents/candidates?brfId=${c.brf.id}`,
          };
        }),
      ...recentRunsCompleted.map((r): ActivityEvent => ({
        type:
          r.status === 'FAILED'
            ? 'DISCOVERY_RUN_FAILED'
            : 'DISCOVERY_RUN_COMPLETED',
        timestamp: r.completedAt as Date,
        brfId: r.brf.id,
        brfName: r.brf.name,
        description:
          r.status === 'FAILED'
            ? `Discovery-körning misslyckades`
            : `Discovery-körning klar (${r.candidatesFound} kandidater hittade)`,
        href: `/brf/${r.brf.id}`,
      })),
    ]
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, RECENT_ACTIVITY_LIMIT);

    return {
      brf: {
        total: totalBrf,
        byMunicipality: municipalities,
      },
      contact: {
        total: totalBrf,
        withWebsite,
        withEmail,
        withManagingAgent,
      },
      documents: {
        total: totalDocuments,
        brfWithAtLeastOneDocument,
        byStatus: documentsByStatus,
        importedViaDiscovery: candidatesByStatus.IMPORTED,
        annualReports: {
          total: totalAnnualReports,
          brfWithAtLeastOne: brfWithAnnualReport,
          brfWithCurrentOrPriorYear: brfWithCurrentAnnualReport,
          currentYear,
        },
      },
      discovery: {
        totalCandidates,
        byStatus: candidatesByStatus,
        brfChecked,
        brfNeverChecked: totalBrf - brfChecked,
        runs: {
          completed: runsCompleted,
          failed: runsFailed,
          running: runsRunning,
        },
        latestRun: latestRun
          ? {
              id: latestRun.id,
              brfId: latestRun.brf.id,
              brfName: latestRun.brf.name,
              startedAt: latestRun.startedAt,
              completedAt: latestRun.completedAt,
              status: latestRun.status,
              candidatesFound: latestRun.candidatesFound,
            }
          : null,
      },
      bulkDiscovery: {
        latestRun: latestBulkDiscoveryRun
          ? {
              id: latestBulkDiscoveryRun.id,
              type: latestBulkDiscoveryRun.type,
              status: latestBulkDiscoveryRun.status,
              startedAt: latestBulkDiscoveryRun.startedAt,
              completedAt: latestBulkDiscoveryRun.completedAt,
              totalCount: latestBulkDiscoveryRun.totalCount,
              completedCount: latestBulkDiscoveryRun.completedCount,
              failedCount: latestBulkDiscoveryRun.failedCount,
              skippedCount: latestBulkDiscoveryRun.skippedCount,
            }
          : null,
      },
      tvBroadband: {
        brfWithTv,
        brfWithBroadband,
        brfWithBoth,
        brfWithVerifiedPrice,
        brfWithIdentifiedSupplier,
        brfWithKnownContractEnd: brfWithContractEnd,
      },
      contractsExpiring,
      dataQuality: {
        ...dataQuality,
        total: dataQualityTotal,
      },
      coverage: {
        total: totalBrf,
        website: withWebsite,
        email: withEmail,
        managingAgent: withManagingAgent,
        atLeastOneDocument: brfWithAtLeastOneDocument,
        atLeastOneAnnualReport: brfWithAnnualReport,
        tvData: brfWithTv,
        broadbandData: brfWithBroadband,
        priceData: brfWithAnyPrice,
        contractEnd: brfWithContractEnd,
      },
      managingAgents: {
        total: totalBrf,
        top: topAgents.map((a) => ({
          id: a.id,
          name: a.name,
          count: a._count.brfs,
        })),
        other: otherAgentsCount,
        unidentified: unidentifiedManagingAgentCount,
      },
      needsReview: {
        pendingCandidates: candidatesByStatus.PENDING,
        ocrRequired: documentsByStatus.OCR_REQUIRED,
        extractionFailed: documentsByStatus.EXTRACTION_FAILED,
        identityConflicts: identityConflictsPending,
        boardContactPending: boardMemberPendingCount + brfContactPendingCount,
        boardContactConflicts: brfWithBoardConflict,
        externalSourceCandidatesPending: externalSourceCandidatesPendingCount,
      },
      boardContact: {
        brfWithVerifiedBoard: brfWithVerifiedBoardGroups.length,
        brfWithVerifiedContactEmail: brfWithVerifiedContactEmailGroups.length,
      },
      recentDocuments: recentDocuments.map((d) => ({
        id: d.id,
        brfId: d.brf.id,
        brfName: d.brf.name,
        documentType: d.documentType,
        fiscalYear: d.fiscalYear,
        status: d.status,
        uploadedAt: d.uploadedAt,
      })),
      recentActivity: activity,
    };
  }
}

export type DashboardSummary = Awaited<
  ReturnType<DashboardService['getSummary']>
>;
