/**
 * BRF-145 (Board Person Identity Review & Safe Resolution) — se
 * prisma/schema.prisma-kommentaren för sprintöverblick och namnkollisionen
 * med den TIDIGARE, orelaterade BRF-145 (Address Source Conflict Review).
 *
 * Arkitektur (samma mönster som AddressSourceConflictReviewService, se
 * ../physical-address/address-source-conflict-review/):
 *
 *   syncReviewQueue() → för varje BRF med REVIEW_REQUIRED-grupper (BRF-144:s
 *   OFÖRÄNDRADE planner, board-person-key-backfill-planner.ts):
 *     buildBoardPersonIdentityReviewCandidates() (REN, generator.ts)
 *     → idempotent create/supersede/suppress (STEG 13/14/21)
 *     → BoardPersonIdentityReview (OPEN)
 *     → operatörsbeslut: decideSamePerson/decideDifferentPersons/
 *       decideKeepSeparateUnresolved/decideRejectReview (STEG 3/10)
 *     → SAME_PERSON: status → PENDING_APPLY, väntar på en SEPARAT,
 *       guard:ad apply() (STEG 10/11/12) - övriga beslut är REDAN sin egen
 *       resolution (status → RESOLVED direkt, ingen skrivning).
 *
 * Ett beslut ändrar ALDRIG name/role/mandate/kontaktdata/dokumentproveniens.
 * apply() skriver UTESLUTANDE BoardMember.personKey på exakt de rader
 * granskningen gäller - ingen delete, ingen fysisk merge.
 */
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BoardPersonIdentityReviewDecisionType,
  Prisma,
} from '../../generated/prisma/client';
import {
  BoardPersonIdentityGeneratorInputRow,
  BoardPersonIdentityReviewCandidate,
  buildBoardPersonIdentityReviewCandidates,
} from './board-person-identity-review-generator';
import { computePersonKey } from './board-member-identity';
import {
  BoardPersonIdentityEvidenceRow,
  computeBoardPersonIdentityReviewVersion,
} from './board-person-identity-review-fingerprint';

export interface SyncResult {
  scanned: number;
  candidateGroupsFound: number;
  created: number;
  superseded: number;
  suppressed: number;
  unchanged: number;
}

export interface DecisionInput {
  reviewVersion: string;
  decisionNote: string;
  decidedById?: string;
}

export interface ApplyInput {
  reviewVersion: string;
  appliedById?: string;
  note?: string;
}

const SELECT_BOARD_MEMBER_ROWS = {
  id: true,
  brfId: true,
  name: true,
  personKey: true,
  verificationStatus: true,
  role: true,
  roleSourceText: true,
  reportingYear: true,
  termYear: true,
  startDate: true,
  endDate: true,
  note: true,
  phone: true,
  email: true,
  documentId: true,
  document: {
    select: { documentType: true, fiscalYear: true, originalFileName: true },
  },
  sourceReferenceId: true,
  sourceReference: {
    select: {
      pageNumber: true,
      excerpt: true,
      source: { select: { type: true } },
    },
  },
} satisfies Prisma.BoardMemberSelect;

@Injectable()
export class BoardPersonIdentityReviewService {
  private readonly logger = new Logger(BoardPersonIdentityReviewService.name);

  constructor(private readonly prisma: PrismaService) {}

  private async fetchRows(
    brfIds?: readonly string[],
  ): Promise<BoardPersonIdentityGeneratorInputRow[]> {
    const rows = await this.prisma.boardMember.findMany({
      where: brfIds ? { brfId: { in: [...brfIds] } } : undefined,
      select: SELECT_BOARD_MEMBER_ROWS,
    });
    return rows;
  }

  /**
   * STEG 9 (produktionsanvändning) — bygger EXAKT de kandidater som
   * fortfarande behöver granskas, scopat till `brfIds` om angivet (annars
   * hela BoardMember-populationen).
   */
  async previewCandidates(brfIds?: readonly string[]) {
    const rows = await this.fetchRows(brfIds);
    return buildBoardPersonIdentityReviewCandidates(rows);
  }

  /**
   * STEG 13/14/21 — idempotent/duplicate-safe skapande, EXAKT samma mönster
   * som AddressSourceConflictReviewService.recordConflict()/
   * PhysicalIdentityReviewService.recordBlockedChange(): en OFÖRÄNDRAD
   * kandidat (samma fingerprint) mot en redan OPEN/PENDING_APPLY-rad är ett
   * no-op; en ÄNDRAD kandidat superseder den gamla och skapar en ny OPEN.
   * En kandidat som exakt matchar den SENASTE RESOLVED-radens fingerprint
   * SUPPRESSAS tyst (STEG 13/14: "samma review ska inte återuppstå om
   * evidensen är identisk") - ändrad evidens (annan fingerprint) skapar
   * alltid en färsk OPEN-rad, oavsett tidigare beslut.
   */
  async syncReviewQueue(brfIds?: readonly string[]): Promise<SyncResult> {
    const { candidates } = await this.previewCandidates(brfIds);

    let created = 0;
    let superseded = 0;
    let suppressed = 0;
    let unchanged = 0;

    for (const candidate of candidates) {
      const outcome = await this.reconcileCandidate(candidate);
      if (outcome === 'CREATED') created++;
      else if (outcome === 'SUPERSEDED') superseded++;
      else if (outcome === 'SUPPRESSED') suppressed++;
      else unchanged++;
    }

    return {
      scanned: brfIds ? brfIds.length : await this.prisma.brf.count(),
      candidateGroupsFound: candidates.length,
      created,
      superseded,
      suppressed,
      unchanged,
    };
  }

  private async reconcileCandidate(
    candidate: BoardPersonIdentityReviewCandidate,
  ): Promise<'CREATED' | 'SUPERSEDED' | 'SUPPRESSED' | 'UNCHANGED'> {
    const existingActive =
      await this.prisma.boardPersonIdentityReview.findFirst({
        where: {
          brfId: candidate.brfId,
          candidatePersonKey: candidate.candidatePersonKey,
          status: { in: ['OPEN', 'PENDING_APPLY'] },
        },
      });

    if (existingActive) {
      if (existingActive.fingerprint === candidate.fingerprint) {
        return 'UNCHANGED';
      }
      const created = await this.createOpenReview(candidate);
      await this.prisma.boardPersonIdentityReview.update({
        where: { id: existingActive.id },
        data: { status: 'SUPERSEDED', supersededById: created.id },
      });
      return 'SUPERSEDED';
    }

    const latestResolved =
      await this.prisma.boardPersonIdentityReview.findFirst({
        where: {
          brfId: candidate.brfId,
          candidatePersonKey: candidate.candidatePersonKey,
          status: 'RESOLVED',
        },
        orderBy: { createdAt: 'desc' },
      });

    if (
      latestResolved &&
      latestResolved.fingerprint === candidate.fingerprint
    ) {
      return 'SUPPRESSED';
    }

    const created = await this.createOpenReview(candidate);
    if (latestResolved) {
      await this.prisma.boardPersonIdentityReview.update({
        where: { id: latestResolved.id },
        data: { supersededById: created.id },
      });
    }
    return 'CREATED';
  }

  private async createOpenReview(
    candidate: BoardPersonIdentityReviewCandidate,
  ) {
    const reviewVersion = computeBoardPersonIdentityReviewVersion({
      fingerprint: candidate.fingerprint,
      status: 'OPEN',
    });
    return this.prisma.boardPersonIdentityReview.create({
      data: {
        brfId: candidate.brfId,
        candidatePersonKey: candidate.candidatePersonKey,
        boardMemberIds: candidate.boardMemberIds,
        evidenceSnapshot:
          candidate.evidenceSnapshot as unknown as Prisma.InputJsonValue,
        blockers: candidate.blockers,
        roleConflictCategory: candidate.roleConflictCategory,
        reason: candidate.reason,
        fingerprint: candidate.fingerprint,
        reviewVersion,
        status: 'OPEN',
      },
    });
  }

  // -------------------------------------------------------------------
  // Läsvägar
  // -------------------------------------------------------------------

  async listReviews(
    options: {
      status?: 'OPEN' | 'PENDING_APPLY' | 'RESOLVED' | 'STALE' | 'SUPERSEDED';
      brfId?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) {
    const page = options.page && options.page > 0 ? options.page : 1;
    const pageSize =
      options.pageSize && options.pageSize > 0 && options.pageSize <= 200
        ? options.pageSize
        : 50;
    const where: Prisma.BoardPersonIdentityReviewWhereInput = {
      ...(options.status ? { status: options.status } : {}),
      ...(options.brfId ? { brfId: options.brfId } : {}),
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.boardPersonIdentityReview.count({ where }),
      this.prisma.boardPersonIdentityReview.findMany({
        where,
        include: {
          brf: { select: { name: true, organisationNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items: items.map((i) => this.toListItem(i)),
      total,
      page,
      pageSize,
    };
  }

  async getReviewsForBrf(brfId: string) {
    const items = await this.prisma.boardPersonIdentityReview.findMany({
      where: { brfId },
      include: { brf: { select: { name: true, organisationNumber: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return items.map((i) => this.toListItem(i));
  }

  async getReviewDetail(id: string) {
    const item = await this.prisma.boardPersonIdentityReview.findUnique({
      where: { id },
      include: {
        brf: { select: { name: true, organisationNumber: true } },
        auditEvents: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!item)
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);
    return {
      ...this.toListItem(item),
      evidenceSnapshot:
        item.evidenceSnapshot as unknown as BoardPersonIdentityEvidenceRow[],
      auditEvents: item.auditEvents.map((e) => ({
        id: e.id,
        decision: e.decision,
        outcome: e.outcome,
        note: e.note,
        createdAt: e.createdAt,
      })),
    };
  }

  private toListItem(
    item: Prisma.BoardPersonIdentityReviewGetPayload<{
      include: { brf: { select: { name: true; organisationNumber: true } } };
    }>,
  ) {
    return {
      id: item.id,
      brfId: item.brfId,
      brfName: item.brf.name,
      organisationNumber: item.brf.organisationNumber,
      candidatePersonKey: item.candidatePersonKey,
      boardMemberIds: item.boardMemberIds as unknown as string[],
      blockers: item.blockers as unknown as string[],
      roleConflictCategory: item.roleConflictCategory,
      reason: item.reason,
      status: item.status,
      reviewVersion: item.reviewVersion,
      decision: item.decision,
      decisionNote: item.decisionNote,
      decidedAt: item.decidedAt,
      appliedAt: item.appliedAt,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  // -------------------------------------------------------------------
  // STEG 15 — live-omvärdering. Räknar om EXAKT den grupp (brfId,
  // candidatePersonKey) om gällde vid skapandet, mot AKTUELL data - ALDRIG
  // den lagrade snapshoten. Detta täcker samtliga STEG 11/15-signaler
  // (nytt BoardMember tillkommet, personKey ändrad, namn redigerat,
  // dokument/provenance ändrad) EFTERSOM samtliga dessa fält ingår i
  // fingerprinten - en avvikelse där ÄR per definition en materiell
  // förändring.
  // -------------------------------------------------------------------

  private async computeLiveCandidate(
    brfId: string,
    candidatePersonKey: string,
  ): Promise<BoardPersonIdentityReviewCandidate | null> {
    const { candidates } = await this.previewCandidates([brfId]);
    return (
      candidates.find((c) => c.candidatePersonKey === candidatePersonKey) ??
      null
    );
  }

  private async logAuditEvent(
    item: { id: string; reviewVersion: string; fingerprint: string },
    decision: BoardPersonIdentityReviewDecisionType | null,
    outcome: string,
    note: string | null,
    decidedById?: string,
  ) {
    await this.prisma.boardPersonIdentityReviewAuditEvent.create({
      data: {
        reviewItemId: item.id,
        decision,
        reviewVersionAtEvent: item.reviewVersion,
        fingerprintAtEvent: item.fingerprint,
        outcome,
        note,
        decidedById: decidedById ?? null,
      },
    });
  }

  private async loadAndRevalidate(id: string, reviewVersion: string) {
    const item = await this.prisma.boardPersonIdentityReview.findUnique({
      where: { id },
    });
    if (!item)
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);
    if (item.status !== 'OPEN') {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_NOT_OPEN',
        message: `Granskningsobjektet är inte öppet (status: ${item.status}) - kan inte beslutas.`,
      });
    }

    const liveCandidate = await this.computeLiveCandidate(
      item.brfId,
      item.candidatePersonKey,
    );
    const liveFingerprint = liveCandidate?.fingerprint ?? null;
    if (liveFingerprint !== item.fingerprint) {
      await this.prisma.boardPersonIdentityReview.update({
        where: { id: item.id },
        data: { status: 'STALE' },
      });
      await this.logAuditEvent(item, null, 'STALE_BLOCKED', null);
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_STALE',
        message:
          'Underlaget har ändrats sedan denna granskning skapades - inget kan beslutas blint. Ett nytt granskningsunderlag behöver genereras.',
      });
    }

    const freshReviewVersion = computeBoardPersonIdentityReviewVersion({
      fingerprint: item.fingerprint,
      status: item.status,
    });
    if (freshReviewVersion !== reviewVersion) {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_VERSION_MISMATCH',
        message:
          'Granskningsversionen matchar inte - underlaget kan ha ändrats. Ladda om och kontrollera igen.',
        currentReviewVersion: freshReviewVersion,
      });
    }

    return item;
  }

  // -------------------------------------------------------------------
  // STEG 3/10 — decide(). Terminala beslut (DIFFERENT_PERSONS/
  // KEEP_SEPARATE_UNRESOLVED/REJECT_REVIEW) ÄR redan sin egen resolution -
  // status -> RESOLVED direkt, personKey rörs aldrig. SAME_PERSON kräver en
  // SEPARAT, guard:ad apply() (STEG 11/12) - status -> PENDING_APPLY.
  // -------------------------------------------------------------------

  private async decide(
    id: string,
    decision: BoardPersonIdentityReviewDecisionType,
    input: DecisionInput,
  ) {
    const item = await this.loadAndRevalidate(id, input.reviewVersion);

    if (decision === 'SAME_PERSON') {
      const updated = await this.prisma.boardPersonIdentityReview.update({
        where: { id: item.id },
        data: {
          status: 'PENDING_APPLY',
          // reviewVersion MÅSTE räknas om vid varje statusövergång (samma
          // tvålagersprincip som stale-kontrollen: hash av fingerprint+
          // status) - annars matchar apply()s efterföljande live-omräkning
          // (som använder den NYA statusen PENDING_APPLY) aldrig den gamla,
          // OPEN-baserade reviewVersion som klienten fortfarande bär.
          reviewVersion: computeBoardPersonIdentityReviewVersion({
            fingerprint: item.fingerprint,
            status: 'PENDING_APPLY',
          }),
          decision,
          decisionNote: input.decisionNote,
          decidedAt: new Date(),
          decidedById: input.decidedById ?? null,
        },
      });
      await this.logAuditEvent(
        item,
        decision,
        'PENDING_APPLY_RECORDED',
        input.decisionNote,
        input.decidedById,
      );
      this.logger.log(
        `BRF-145 (Board Person Identity Review): SAME_PERSON beslutat för ${item.brfId}/${item.candidatePersonKey} - väntar på apply.`,
      );
      return this.getReviewDetail(updated.id);
    }

    const updated = await this.prisma.boardPersonIdentityReview.update({
      where: { id: item.id },
      data: {
        status: 'RESOLVED',
        reviewVersion: computeBoardPersonIdentityReviewVersion({
          fingerprint: item.fingerprint,
          status: 'RESOLVED',
        }),
        decision,
        decisionNote: input.decisionNote,
        decidedAt: new Date(),
        decidedById: input.decidedById ?? null,
      },
    });
    await this.logAuditEvent(
      item,
      decision,
      'DECIDED_TERMINAL',
      input.decisionNote,
      input.decidedById,
    );
    this.logger.log(
      `BRF-145 (Board Person Identity Review): ${decision} beslutat för ${item.brfId}/${item.candidatePersonKey}.`,
    );
    return this.getReviewDetail(updated.id);
  }

  decideSamePerson(id: string, input: DecisionInput) {
    return this.decide(id, 'SAME_PERSON', input);
  }

  decideDifferentPersons(id: string, input: DecisionInput) {
    return this.decide(id, 'DIFFERENT_PERSONS', input);
  }

  decideKeepSeparateUnresolved(id: string, input: DecisionInput) {
    return this.decide(id, 'KEEP_SEPARATE_UNRESOLVED', input);
  }

  decideRejectReview(id: string, input: DecisionInput) {
    return this.decide(id, 'REJECT_REVIEW', input);
  }

  // -------------------------------------------------------------------
  // STEG 11/12 — apply(). Den ENDA platsen som skriver
  // BoardMember.personKey för denna kö. Samtliga guards kontrolleras HÄR,
  // omedelbart innan transaktionen - aldrig vid decide()-tillfället, eftersom
  // ytterligare tid (och därmed ytterligare möjlig datadrift) kan ha
  // passerat.
  // -------------------------------------------------------------------

  async apply(id: string, input: ApplyInput) {
    const item = await this.prisma.boardPersonIdentityReview.findUnique({
      where: { id },
    });
    if (!item)
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);

    if (item.status === 'RESOLVED') {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_ALREADY_RESOLVED',
        message: 'Denna granskning är redan applicerad/löst.',
      });
    }
    if (item.status !== 'PENDING_APPLY' || item.decision !== 'SAME_PERSON') {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_NOT_PENDING_APPLY',
        message:
          'Granskningen väntar inte på apply (kräver ett godkänt SAME_PERSON-beslut i status PENDING_APPLY).',
      });
    }

    // Live-omvärdering - identisk logik som decide(), men körd på nytt HÄR
    // (STEG 11: "review fortfarande är aktuell" kontrolleras vid
    // apply-tillfället, inte återanvänt från decide()-ögonblicket).
    const liveCandidate = await this.computeLiveCandidate(
      item.brfId,
      item.candidatePersonKey,
    );
    const liveFingerprint = liveCandidate?.fingerprint ?? null;
    if (liveFingerprint !== item.fingerprint) {
      await this.prisma.boardPersonIdentityReview.update({
        where: { id: item.id },
        data: { status: 'STALE' },
      });
      await this.logAuditEvent(item, item.decision, 'STALE_BLOCKED', null);
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_STALE',
        message:
          'Underlaget har ändrats sedan beslutet fattades - apply avvisad. Ett nytt granskningsunderlag behöver genereras.',
      });
    }
    const freshReviewVersion = computeBoardPersonIdentityReviewVersion({
      fingerprint: item.fingerprint,
      status: item.status,
    });
    if (freshReviewVersion !== input.reviewVersion) {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_VERSION_MISMATCH',
        message:
          'Granskningsversionen matchar inte - underlaget kan ha ändrats. Ladda om och kontrollera igen.',
        currentReviewVersion: freshReviewVersion,
      });
    }

    // STEG 11 explicita guards (belt-and-suspenders utöver fingerprint-
    // kontrollen ovan, som redan implicit fångar de flesta av dessa).
    const boardMemberIds = item.boardMemberIds as unknown as string[];
    const rows = await this.prisma.boardMember.findMany({
      where: { id: { in: boardMemberIds } },
      select: { id: true, brfId: true, name: true, personKey: true },
    });
    if (rows.length !== boardMemberIds.length) {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_MEMBERS_MISSING',
        message: 'En eller flera berörda styrelserader kunde inte hittas.',
      });
    }
    if (rows.some((r) => r.brfId !== item.brfId)) {
      // Strukturellt omöjligt (grupperingen är alltid brfId-scopad) - men
      // kontrolleras explicit ändå, se STEG 11/hårda regler.
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_CROSS_BRF',
        message: 'Cross-BRF-identitet upptäckt - apply avvisad.',
      });
    }
    if (
      rows.some(
        (r) => r.personKey !== null && r.personKey !== item.candidatePersonKey,
      )
    ) {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_CONFLICTING_PERSON_KEY',
        message:
          'En berörd rad har fått en motstridig personKey sedan granskningen skapades - apply avvisad.',
      });
    }
    if (
      rows.some((r) => computePersonKey(r.name) !== item.candidatePersonKey)
    ) {
      throw new ConflictException({
        code: 'BOARD_PERSON_IDENTITY_REVIEW_NAME_CHANGED',
        message:
          'Ett berört namn har ändrats sedan granskningen skapades - apply avvisad.',
      });
    }

    await this.prisma.$transaction([
      ...boardMemberIds.map((memberId) =>
        this.prisma.boardMember.update({
          where: { id: memberId },
          data: { personKey: item.candidatePersonKey },
        }),
      ),
      this.prisma.boardPersonIdentityReview.update({
        where: { id: item.id },
        data: {
          status: 'RESOLVED',
          reviewVersion: computeBoardPersonIdentityReviewVersion({
            fingerprint: item.fingerprint,
            status: 'RESOLVED',
          }),
          appliedAt: new Date(),
          appliedById: input.appliedById ?? null,
        },
      }),
    ]);
    await this.logAuditEvent(
      item,
      item.decision,
      'APPLIED',
      input.note ?? null,
      input.appliedById,
    );

    this.logger.log(
      `BRF-145 (Board Person Identity Review): SAME_PERSON applicerad för ${item.brfId}/${item.candidatePersonKey} - ${boardMemberIds.length} rader fick personKey.`,
    );
    return this.getReviewDetail(item.id);
  }
}
