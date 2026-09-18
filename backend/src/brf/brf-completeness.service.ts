import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BrfCompleteness,
  BrfCompletenessInput,
  computeBrfCompleteness,
} from './brf-completeness';
import { isActionStillApplicable } from './brf-recommended-action';
import { isRunStale } from '../brf-discovery/scb-contact-preview.service';
import { resolveCompletenessPolicy } from './brf-completeness-filters';

export interface WorkItemSummaryForBrf {
  activeCount: number;
  /** BRF-022C DEL 10: true om minst en PENDING-post för denna BRF inte längre är tillämplig - samma regel som /work-queues isStale (BRF-022A), men synlig HÄR (BRF-detaljsidan, /brfs) utan att behöva besöka arbetskön. */
  hasStale: boolean;
}

/**
 * BRF-021D DEL 15/16: batchad hämtning för statusmotorn i brf-completeness.ts.
 * EXAKT åtta frågor OAVSETT hur många BRF-id:n som skickas in (aldrig en
 * fråga per BRF) - körs antingen för en sida (25 BRF:er från /brfs) eller
 * för en enskild BRF (detaljsidan), samma metod i båda fallen.
 */
@Injectable()
export class BrfCompletenessService {
  constructor(private readonly prisma: PrismaService) {}

  async computeForBrfIds(
    brfIds: string[],
  ): Promise<Map<string, BrfCompleteness>> {
    const inputs = await this.computeInputsForBrfIds(brfIds);
    const result = new Map<string, BrfCompleteness>();
    for (const [brfId, input] of inputs) {
      result.set(brfId, computeBrfCompleteness(input));
    }
    return result;
  }

  async computeForBrfId(brfId: string): Promise<BrfCompleteness | null> {
    const map = await this.computeForBrfIds([brfId]);
    return map.get(brfId) ?? null;
  }

  /**
   * BRF-022A: rådatan bakom completeness-beräkningen, EXPONERAD separat så
   * work-queue.service.ts kan återanvända EXAKT samma batchade hämtning
   * för sin egen validering (`isActionStillApplicable()`, se
   * brf-recommended-action.ts) utan att göra en andra uppsättning frågor.
   */
  async computeInputsForBrfIds(
    brfIds: string[],
  ): Promise<Map<string, BrfCompletenessInput>> {
    if (brfIds.length === 0) return new Map();

    // BRF-113B: samma central årspolicy som Dokumentfynd/BRF-114 - aldrig
    // ett hårdkodat år i statusmotorn.
    const policy = await resolveCompletenessPolicy(this.prisma);

    const [
      brfs,
      bolagsverketRows,
      websiteCandidateRows,
      completedDiscoveryRunRows,
      annualReportDocumentRows,
      pendingAnnualReportCandidateRows,
      boardMemberRows,
      contactRows,
      completedContactSearchRunRows,
      agreementServiceRows,
      pendingTvBroadbandFindingRows,
      pendingBoardFindingRows,
    ] = await Promise.all([
      this.prisma.brf.findMany({
        where: { id: { in: brfIds } },
        select: { id: true, organisationNumber: true },
      }),
      this.prisma.bolagsverketOrganisation.findMany({
        where: { brfId: { in: brfIds } },
        select: { brfId: true },
      }),
      this.prisma.externalSourceCandidate.findMany({
        where: { brfId: { in: brfIds }, kind: 'BRF_WEBSITE' },
        select: { brfId: true, status: true, identityConfidence: true },
      }),
      this.prisma.externalSourceDiscoveryRun.findMany({
        where: { brfId: { in: brfIds }, status: 'COMPLETED' },
        select: { brfId: true },
      }),
      this.prisma.document.findMany({
        where: { brfId: { in: brfIds }, documentType: 'ANNUAL_REPORT' },
        select: { brfId: true, status: true, fiscalYear: true },
      }),
      this.prisma.documentCandidate.findMany({
        where: {
          brfId: { in: brfIds },
          suggestedDocumentType: 'ANNUAL_REPORT',
          status: 'PENDING',
        },
        select: { brfId: true },
      }),
      this.prisma.boardMember.findMany({
        where: { brfId: { in: brfIds } },
        select: {
          brfId: true,
          documentId: true,
          verificationStatus: true,
          role: true,
          reportingYear: true,
          appliedAt: true,
        },
      }),
      this.prisma.brfContact.findMany({
        where: { brfId: { in: brfIds } },
        select: { brfId: true, verificationStatus: true, category: true },
      }),
      this.prisma.boardContactSearchRun.findMany({
        where: { brfId: { in: brfIds }, status: 'COMPLETED' },
        select: { brfId: true },
      }),
      // BRF-025A DEL 26: ersätter den tidigare rena "finns ett Agreement?"-
      // kontrollen med en verifieringsmedveten hämtning - completeness ska
      // kunna skilja "registrerad men aldrig verifierad" (KRÄVER_GRANSKNING)
      // från "verifierad" (KLAR), inte bara "finns/finns inte".
      this.prisma.agreementService.findMany({
        where: { agreement: { brfId: { in: brfIds } } },
        select: {
          agreement: { select: { brfId: true } },
          fieldEvidence: { select: { dataQuality: true, retractedAt: true } },
        },
      }),
      // BRF-025B DEL 30: "textfynd väntar på granskning" ska aldrig visas
      // som SAKNAS - findingType begränsas till TV/bredband-
      // observationstyperna (inte SUPPLIER_MENTION/CONTRACT_TERM/
      // PRICE_MENTION/OTHER, som hör till andra, ännu ej byggda funktioner
      // på samma delade modell).
      this.prisma.extractedFinding.findMany({
        where: {
          brfId: { in: brfIds },
          verificationStatus: 'UNVERIFIED',
          findingType: {
            in: [
              'BROADBAND_MENTION',
              'TV_MENTION',
              'COMBINED_TV_BROADBAND_MENTION',
            ],
          },
        },
        select: { brfId: true },
      }),
      // BRF-113B/BRF-114: styrelseobservationer ur årsredovisning (inom
      // policyåren) som väntar på granskning - "hittade, väntar" är aldrig
      // SAKNAS.
      this.prisma.extractedFinding.findMany({
        where: {
          brfId: { in: brfIds },
          findingType: 'BOARD_MEMBER_MENTION',
          verificationStatus: 'UNVERIFIED',
          documentText: {
            document: { fiscalYear: { gte: policy.fallbackYear } },
          },
        },
        select: { brfId: true },
      }),
    ]);

    const bolagsverketSet = new Set(bolagsverketRows.map((r) => r.brfId));
    const discoveryRunSet = new Set(
      completedDiscoveryRunRows.map((r) => r.brfId),
    );
    const pendingCandidateSet = new Set(
      pendingAnnualReportCandidateRows.map((r) => r.brfId),
    );
    const contactSearchRunSet = new Set(
      completedContactSearchRunRows.map((r) => r.brfId),
    );
    const groupBy = <T extends { brfId: string }>(rows: T[]) => {
      const map = new Map<string, T[]>();
      for (const row of rows) {
        const list = map.get(row.brfId) ?? [];
        list.push(row);
        map.set(row.brfId, list);
      }
      return map;
    };
    const websiteCandidatesByBrf = groupBy(websiteCandidateRows);
    const annualReportDocsByBrf = groupBy(annualReportDocumentRows);
    const boardMembersByBrf = groupBy(boardMemberRows);
    const contactsByBrf = groupBy(contactRows);
    const agreementServicesByBrf = groupBy(
      agreementServiceRows.map((r) => ({
        brfId: r.agreement.brfId,
        hasVerifiedEvidence: r.fieldEvidence.some(
          (e) => e.dataQuality === 'VERIFIED' && !e.retractedAt,
        ),
      })),
    );
    const pendingTvBroadbandFindingSet = new Set(
      pendingTvBroadbandFindingRows.map((r) => r.brfId),
    );
    const pendingBoardFindingSet = new Set(
      pendingBoardFindingRows.map((r) => r.brfId),
    );

    const result = new Map<string, BrfCompletenessInput>();
    for (const brf of brfs) {
      result.set(brf.id, {
        organisationNumber: brf.organisationNumber,
        hasBolagsverketOrganisation: bolagsverketSet.has(brf.id),
        websiteCandidates: websiteCandidatesByBrf.get(brf.id) ?? [],
        hasCompletedWebsiteDiscoveryRun: discoveryRunSet.has(brf.id),
        annualReportDocuments: annualReportDocsByBrf.get(brf.id) ?? [],
        hasPendingAnnualReportCandidate: pendingCandidateSet.has(brf.id),
        boardMembers: boardMembersByBrf.get(brf.id) ?? [],
        contacts: contactsByBrf.get(brf.id) ?? [],
        hasCompletedContactSearchRun: contactSearchRunSet.has(brf.id),
        agreementServices: agreementServicesByBrf.get(brf.id) ?? [],
        hasPendingTvBroadbandFindings: pendingTvBroadbandFindingSet.has(brf.id),
        hasPendingBoardFindings: pendingBoardFindingSet.has(brf.id),
        policy,
      });
    }
    return result;
  }

  /**
   * BRF-022C DEL 10: batchad sammanfattning av AKTIVA (PENDING/RUNNING)
   * arbetsposter per BRF - gör `isStale` synligt på BRF-detaljsidan och
   * `/brfs` utan att kräva ett besök på `/work-queue`. Samma batchade
   * `computeInputsForBrfIds()`-mönster som `WorkQueueService.list()`
   * redan använder för samma beräkning - ingen fråga per rad.
   */
  async getActiveWorkItemSummaryForBrfIds(
    brfIds: string[],
  ): Promise<Map<string, WorkItemSummaryForBrf>> {
    if (brfIds.length === 0) return new Map();

    const items = await this.prisma.brfWorkItem.findMany({
      where: { brfId: { in: brfIds }, status: { in: ['PENDING', 'RUNNING'] } },
      select: { brfId: true, actionType: true, status: true },
    });
    if (items.length === 0) return new Map();

    const pendingBrfIds = [
      ...new Set(
        items.filter((i) => i.status === 'PENDING').map((i) => i.brfId),
      ),
    ];
    const inputs =
      pendingBrfIds.length > 0
        ? await this.computeInputsForBrfIds(pendingBrfIds)
        : new Map<string, BrfCompletenessInput>();

    const result = new Map<string, WorkItemSummaryForBrf>();
    for (const item of items) {
      const current = result.get(item.brfId) ?? {
        activeCount: 0,
        hasStale: false,
      };
      current.activeCount += 1;
      if (item.status === 'PENDING') {
        const input = inputs.get(item.brfId);
        if (input) {
          const { steps } = computeBrfCompleteness(input);
          if (!isActionStillApplicable(input, steps, item.actionType)) {
            current.hasStale = true;
          }
        }
      }
      result.set(item.brfId, current);
    }
    return result;
  }

  /**
   * BRF-023E DEL 26: "SCB har kontaktuppgifter"-tillgänglighetsindikator -
   * ETT nytt, ADDITIVT read-model, INTE en ändring av den etablerade
   * primary `computeRecommendedAction()`-logiken (DEL 26 väljer uttryckligen
   * alternativ A: en secondaryAction/availability-indikator, inte en ny
   * `BrfActionType`). Sant för en BRF om minst en FÄRSK (icke-STALE),
   * COMPLETED `ScbContactPreviewItem` finns med ett tydligt importerbart
   * fält (NEW/DIFFERENT_EXISTING_VALUE + VALID) - gör ALDRIG en import
   * eller ett SCB-anrop, läser ENDAST redan persisterad preview-data.
   */
  async getScbContactAvailabilityForBrfIds(
    brfIds: string[],
  ): Promise<Map<string, boolean>> {
    const result = new Map<string, boolean>();
    if (brfIds.length === 0) return result;

    const items = await this.prisma.scbContactPreviewItem.findMany({
      where: {
        brfId: { in: brfIds },
        run: { status: 'COMPLETED' },
        OR: [
          {
            phoneValidity: 'VALID',
            phoneStatus: { in: ['NEW', 'DIFFERENT_EXISTING_VALUE'] },
          },
          {
            emailValidity: 'VALID',
            emailStatus: { in: ['NEW', 'DIFFERENT_EXISTING_VALUE'] },
          },
        ],
      },
      select: {
        brfId: true,
        run: { select: { status: true, completedAt: true } },
      },
    });

    for (const item of items) {
      if (!item.brfId || result.get(item.brfId)) continue;
      if (!isRunStale(item.run)) {
        result.set(item.brfId, true);
      }
    }
    return result;
  }
}
