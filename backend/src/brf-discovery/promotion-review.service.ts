import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCandidateService } from './brf-candidate.service';
import { derivePromotionPolicyInput } from './promotion-policy-signals';
import {
  classifyPromotionPolicy,
  PromotionPolicyClassification,
  PromotionPolicyResult,
} from './promotion-policy';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { PromotionReviewDecision } from '../../generated/prisma/client';

/**
 * BRF-081 DEL 7: EN kanonisk, read-only-beräknad granskningskö -
 * `promotionPolicyResult` PERSISTERAS ALDRIG (samma "spara rått, härled
 * klassificering i kod"-princip som `activity-classification.ts`, BRF-078)
 * - härleds alltid på nytt från redan lagrad data via
 * `derivePromotionPolicyInput()`/`classifyPromotionPolicy()` (delade med
 * `promotion-policy-report.pilot.cli.ts` - DEL 1: "ingen duplicerad logik").
 *
 * DEL 14/15: `review()` skriver UTESLUTANDE `promotionReview*`-fälten -
 * ALDRIG `candidateStatus`/`linkedBrfId` - och skapar ALDRIG en `Brf`.
 */

export type PromotionSource =
  'SCB' | 'SVENSKBRF' | 'SCB_AND_SVENSKBRF' | 'UNKNOWN';
export type PromotionReviewStatus = 'NOT_REVIEWED' | PromotionReviewDecision;

export interface PromotionReviewQueueFilters {
  municipality?: string;
  policyResult?: PromotionPolicyResult;
  scbResult?: string;
  activityStatus?: string;
  source?: PromotionSource;
  reviewStatus?: PromotionReviewStatus;
  search?: string;
  page: number;
  pageSize: number;
}

export interface PromotionReviewQueueItem {
  candidateId: string;
  organisationNumber: string | null;
  name: string;
  municipality: string | null;
  address: string | null;
  legalForm: string | null;
  activityStatus: string;
  activityCheckedAt: string | null;
  geographicStatus: string;
  scbResult: string;
  scbDetail: string | null;
  source: PromotionSource;
  latestEvidenceAt: string | null;
  discoveryStatus: string;
  policyResult: PromotionPolicyResult;
  policyReasons: PromotionPolicyClassification['facts'];
  blockedReason: string | null;
  manualReviewReason: string | null;
  manualReviewTier: string | null;
  reviewDecision: PromotionReviewStatus;
  reviewedAt: string | null;
  reviewedById: string | null;
  reviewReason: string | null;
}

export interface PromotionReviewQueueResponse {
  items: PromotionReviewQueueItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PromotionReviewCounts {
  AUTO_READY: number;
  MANUAL_REVIEW: number;
  BLOCKED: number;
  total: number;
}

function deriveSource(candidate: {
  scbObservedAt: Date | null;
  svenskBrfObservedAt: Date | null;
}): PromotionSource {
  const scb = candidate.scbObservedAt !== null;
  const svenskBrf = candidate.svenskBrfObservedAt !== null;
  if (scb && svenskBrf) return 'SCB_AND_SVENSKBRF';
  if (scb) return 'SCB';
  if (svenskBrf) return 'SVENSKBRF';
  return 'UNKNOWN';
}

function latestOf(...dates: (Date | null)[]): Date | null {
  const known = dates.filter((d): d is Date => d !== null);
  if (known.length === 0) return null;
  return known.reduce((latest, d) => (d > latest ? d : latest));
}

const CANDIDATE_SELECT = {
  id: true,
  organisationNumber: true,
  name: true,
  municipality: true,
  address: true,
  bolagsverketStreet: true,
  bolagsverketOrganisationForm: true,
  geographicVerificationStatus: true,
  geographicVerifiedAt: true,
  sourceStatus: true,
  verifiedAt: true,
  verificationOutcome: true,
  linkedBrfId: true,
  candidateStatus: true,
  scbObservedAt: true,
  svenskBrfObservedAt: true,
  lastObservedAt: true,
  promotionReviewDecision: true,
  promotionReviewedAt: true,
  promotionReviewedById: true,
  promotionReviewReason: true,
} as const;

@Injectable()
export class PromotionReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly candidates: BrfCandidateService,
  ) {}

  /**
   * DEL 6/7: den FULLA, redan klassificerade populationen - använd internt
   * av både `list()` och `getCounts()` (samma princip som BRF-072A: en
   * räknare och en lista delar EXAKT samma urvalslogik).
   */
  private async computeQueue(): Promise<PromotionReviewQueueItem[]> {
    const unresolvedIds = await this.candidates.getUnresolvedCandidateIds();
    if (unresolvedIds.length === 0) return [];

    const [rows, existingBrfOrgNumbers] = await Promise.all([
      this.prisma.brfCandidate.findMany({
        where: { id: { in: unresolvedIds } },
        select: CANDIDATE_SELECT,
      }),
      this.candidates.getLiveBrfOrgNumbers(),
    ]);

    const orgNumbers = rows
      .map((r) =>
        r.organisationNumber
          ? normalizeOrgNumberDigits(r.organisationNumber)
          : null,
      )
      .filter((v): v is string => v !== null && v.length === 10);
    const scbChecks =
      orgNumbers.length > 0
        ? await this.prisma.scbPopulationDiscrepancyCheck.findMany({
            where: { organisationNumber: { in: orgNumbers } },
            orderBy: { checkedAt: 'desc' },
          })
        : [];
    const latestScbCheckByOrgNr = new Map<string, (typeof scbChecks)[number]>();
    for (const check of scbChecks) {
      if (!latestScbCheckByOrgNr.has(check.organisationNumber)) {
        latestScbCheckByOrgNr.set(check.organisationNumber, check);
      }
    }

    return rows.map((row) => {
      const normalizedOrgNumber = row.organisationNumber
        ? normalizeOrgNumberDigits(row.organisationNumber)
        : null;
      const latestScbCheck =
        normalizedOrgNumber && normalizedOrgNumber.length === 10
          ? (latestScbCheckByOrgNr.get(normalizedOrgNumber) ?? null)
          : null;

      const policyInput = derivePromotionPolicyInput(
        row,
        existingBrfOrgNumbers,
        latestScbCheck,
      );
      const classification = classifyPromotionPolicy(policyInput);

      return {
        candidateId: row.id,
        organisationNumber: row.organisationNumber,
        name: row.name,
        municipality: row.municipality,
        address: row.bolagsverketStreet ?? row.address,
        legalForm: row.bolagsverketOrganisationForm,
        activityStatus: policyInput.activityStatus,
        activityCheckedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
        geographicStatus: policyInput.geographicStatus,
        scbResult: policyInput.scbMembership,
        scbDetail: latestScbCheck
          ? (latestScbCheck as { detail: string }).detail
          : null,
        source: deriveSource(row),
        latestEvidenceAt:
          latestOf(
            row.verifiedAt,
            row.geographicVerifiedAt,
            row.lastObservedAt,
            latestScbCheck
              ? (latestScbCheck as { checkedAt: Date }).checkedAt
              : null,
          )?.toISOString() ?? null,
        discoveryStatus: row.candidateStatus,
        policyResult: classification.result,
        policyReasons: classification.facts,
        blockedReason: classification.blockedReason,
        manualReviewReason: classification.manualReviewReason,
        manualReviewTier: classification.manualReviewTier,
        reviewDecision: row.promotionReviewDecision ?? 'NOT_REVIEWED',
        reviewedAt: row.promotionReviewedAt
          ? row.promotionReviewedAt.toISOString()
          : null,
        reviewedById: row.promotionReviewedById,
        reviewReason: row.promotionReviewReason,
      };
    });
  }

  async list(
    filters: PromotionReviewQueueFilters,
  ): Promise<PromotionReviewQueueResponse> {
    const all = await this.computeQueue();
    const searchLower = filters.search?.trim().toLowerCase();
    const filtered = all.filter((item) => {
      if (filters.municipality && item.municipality !== filters.municipality)
        return false;
      if (filters.policyResult && item.policyResult !== filters.policyResult)
        return false;
      if (filters.scbResult && item.scbResult !== filters.scbResult)
        return false;
      if (
        filters.activityStatus &&
        item.activityStatus !== filters.activityStatus
      )
        return false;
      if (filters.source && item.source !== filters.source) return false;
      if (filters.reviewStatus && item.reviewDecision !== filters.reviewStatus)
        return false;
      if (searchLower) {
        const nameMatch = item.name.toLowerCase().includes(searchLower);
        const orgMatch = (item.organisationNumber ?? '')
          .toLowerCase()
          .includes(searchLower);
        if (!nameMatch && !orgMatch) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / filters.pageSize));
    const start = (filters.page - 1) * filters.pageSize;
    const items = filtered.slice(start, start + filters.pageSize);

    return {
      items,
      total,
      page: filters.page,
      pageSize: filters.pageSize,
      totalPages,
    };
  }

  async getCounts(): Promise<PromotionReviewCounts> {
    const all = await this.computeQueue();
    const counts: PromotionReviewCounts = {
      AUTO_READY: 0,
      MANUAL_REVIEW: 0,
      BLOCKED: 0,
      total: all.length,
    };
    for (const item of all) counts[item.policyResult] += 1;
    return counts;
  }

  /**
   * DEL 12/14/15/29: skriver UTESLUTANDE promotion-granskningsfälten.
   * ALDRIG `candidateStatus`/`linkedBrfId` - ALDRIG en `Brf`-skrivning.
   * `APPROVE_FOR_PROMOTION` är ENDAST ett framtida godkännande (DEL 12).
   */
  async review(
    id: string,
    decision: PromotionReviewDecision,
    reason: string | undefined,
    userId: string | undefined,
  ): Promise<PromotionReviewQueueItem> {
    const existing = await this.prisma.brfCandidate.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Ingen BrfCandidate med id ${id} hittades.`);
    }
    if (existing.linkedBrfId) {
      throw new BadRequestException(
        'Denna kandidat är redan länkad till en Brf - promotion-granskning är inte relevant.',
      );
    }
    await this.prisma.brfCandidate.update({
      where: { id },
      data: {
        promotionReviewDecision: decision,
        promotionReviewedAt: new Date(),
        promotionReviewedById: userId ?? null,
        promotionReviewReason: reason ?? null,
      },
    });
    const all = await this.computeQueue();
    const updated = all.find((item) => item.candidateId === id);
    if (!updated) {
      throw new NotFoundException(
        `Kandidaten ${id} är inte längre en olöst kandidat.`,
      );
    }
    return updated;
  }
}
