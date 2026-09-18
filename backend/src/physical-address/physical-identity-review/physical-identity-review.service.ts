/**
 * BRF-133 — granskningskö för blockerade reverification-fynd
 * (STRUCTURAL_CHANGE/IDENTITY_CONFLICT från BRF-131/132s `classifyReverification()`).
 *
 * Arkitektur (se docs/ARCHITECTURE.md för fullständig motivering):
 *
 *   Reverification → classifyReverification() → STRUCTURAL_CHANGE/IDENTITY_CONFLICT
 *     → recordBlockedChange() (denna fil, STEG 2: target-scoped, idempotent, dedupe)
 *     → PhysicalIdentityReviewItem (OPEN)
 *     → operatörsbeslut (approve/keepCurrent/defer, STEG 4/5)
 *     → server-side revalidation MOT LIVE canonical data (STEG 4, aldrig blind apply)
 *     → APPROVE_PROPOSED återanvänder OFÖRÄNDRAT `PhysicalIdentityPersistenceService.applyPreResolved()`
 *       (SAMMA degraderings-/kollisionsskydd som BRF-131/132 redan har - ingen
 *       parallell PhysicalIdentity-skrivväg byggs här)
 *     → append-only `PhysicalIdentityReviewAuditEvent` för varje försök (STEG 12)
 *
 * Ingen bulk-approve, ingen auto-resolution - varje beslut är ett explicit,
 * enskilt anrop mot ETT granskningsobjekt.
 */
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentity } from '../physical-identity-types';
import {
  computeIdentityFingerprint,
  computeReviewVersion,
} from './physical-identity-review-fingerprint';
import {
  classifyApplyReadiness,
  type ApplyReadinessClassification,
} from './physical-identity-review-apply-readiness';
import {
  PhysicalIdentityReviewClassification,
  PhysicalIdentityReviewDecisionType,
  PhysicalIdentityReviewStatus,
  PhysicalIdentityReviewVerificationMode,
  Prisma,
} from '../../../generated/prisma/client';
import {
  PhysicalIdentityFingerprintMismatchError,
  PhysicalIdentityMappingConflictError,
  PhysicalIdentityPreWriteValidationError,
} from '../physical-identity-apply-errors';

/**
 * BRF-140 STEG 11 — klassificerar VARFÖR `approve()`s transaktion rullades
 * tillbaka till precis den diagnostik (audit `applyResult`, HTTP-felkod,
 * publikt meddelande) som passar orsaken - utan att läcka en stack trace
 * eller en rå enum till den som ringer. `MAPPING_CONFLICT` och
 * `FINGERPRINT_MISMATCH` är de två KÄNDA, förväntade rollback-orsakerna
 * (STEG 6/9); allt annat (ett oväntat kastat fel längre ner i kedjan)
 * mappas konservativt till samma `APPLY_FAILED`-kategori BRF-133 redan
 * använde.
 */
function classifyApproveFailure(err: unknown): {
  applyResult: string;
  code: string;
  publicMessage: string;
  logMessage: string;
} {
  if (err instanceof PhysicalIdentityMappingConflictError) {
    return {
      applyResult: 'MAPPING_CONFLICT',
      code: 'PHYSICAL_IDENTITY_REVIEW_MAPPING_CONFLICT',
      publicMessage:
        'Förslaget kunde inte tillämpas eftersom en byggnads fastighet inte kunde fastställas entydigt. Inget sparades - objektet förblir öppet för ny granskning.',
      logMessage: err.message,
    };
  }
  if (err instanceof PhysicalIdentityPreWriteValidationError) {
    return {
      applyResult: 'PRE_WRITE_VALIDATION_FAILED',
      code: 'PHYSICAL_IDENTITY_REVIEW_PRE_WRITE_VALIDATION_FAILED',
      publicMessage:
        'Förslaget kunde inte tillämpas eftersom det innehöll en strukturell inkonsekvens (t.ex. en dubblerad fastighet, en tvetydig huvudbyggnad eller saknad källangivelse). Inget sparades - objektet förblir öppet för ny granskning.',
      logMessage: err.message,
    };
  }
  if (err instanceof PhysicalIdentityFingerprintMismatchError) {
    return {
      applyResult: 'FINGERPRINT_MISMATCH',
      code: 'PHYSICAL_IDENTITY_REVIEW_APPLY_REJECTED',
      publicMessage:
        'Skrivningen godkändes inte - resultatet matchade inte det föreslagna. Inget sparades (hela ändringen rullades tillbaka), objektet förblir öppet för ny granskning.',
      logMessage: err.message,
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    applyResult: 'APPLY_FAILED',
    code: 'PHYSICAL_IDENTITY_REVIEW_APPLY_FAILED',
    publicMessage: `Canonical persistence misslyckades - objektet förblir OPEN. (${message})`,
    logMessage: message,
  };
}

export interface RecordBlockedChangeInput {
  brfId: string;
  verificationMode: PhysicalIdentityReviewVerificationMode;
  classification: 'STRUCTURAL_CHANGE' | 'IDENTITY_CONFLICT';
  reason: string;
  current: PhysicalIdentity;
  proposed: PhysicalIdentity;
  sourceRunLabel?: string;
}

export interface RecordBlockedChangeResult {
  reviewItemId: string;
  created: boolean;
  superseded: boolean;
  /**
   * BRF-139 STEG 4/6 — `true` när fyndet är IDENTISKT ett tidigare
   * uttryckligen REJECTED (KEEP_CURRENT-beslutat) förslag för SAMMA
   * (brfId, verificationMode, classification). Inget nytt OPEN skapas och
   * `reviewItemId` pekar då på det BEFINTLIGA (REJECTED) objektet.
   */
  suppressed: boolean;
}

export interface ListReviewItemsFilter {
  status?: PhysicalIdentityReviewStatus;
  classification?: PhysicalIdentityReviewClassification;
  verificationMode?: PhysicalIdentityReviewVerificationMode;
  brfId?: string;
  municipality?: string;
  createdAfter?: Date;
  createdBefore?: Date;
}

export interface ListReviewItemsOptions {
  filter?: ListReviewItemsFilter;
  page?: number;
  pageSize?: number;
}

export interface DecisionInput {
  reviewVersion: string;
  decisionNote: string;
  decidedById?: string;
}

/**
 * STEG 4 STEG 5 — minimal, konservativ runtime-validering av en `proposed`-
 * identitet innan den skickas till `applyPreResolved()`. Ingen fri
 * JSON-redigering tillåts (sprintuppdragets STOPPREGEL) - detta kontrollerar
 * bara att formen är den förväntade, inte att INNEHÅLLET är sant (det gör
 * `applyPreResolved()`s egna guards).
 */
function assertValidPhysicalIdentity(
  value: Prisma.JsonValue,
  brfId: string,
): PhysicalIdentity {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    typeof (value as Record<string, unknown>).status !== 'string' ||
    !Array.isArray((value as Record<string, unknown>).properties) ||
    !Array.isArray((value as Record<string, unknown>).buildings) ||
    !Array.isArray((value as Record<string, unknown>).addresses) ||
    typeof (value as Record<string, unknown>).provenance !== 'object'
  ) {
    throw new ConflictException({
      code: 'PHYSICAL_IDENTITY_REVIEW_INVALID_SNAPSHOT',
      message:
        'Den föreslagna identitetens lagrade snapshot har oväntad form - kan inte appliceras säkert.',
    });
  }
  return { ...(value as unknown as PhysicalIdentity), brfId };
}

@Injectable()
export class PhysicalIdentityReviewService {
  private readonly logger = new Logger(PhysicalIdentityReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly persistence: PhysicalIdentityPersistenceService,
  ) {}

  /**
   * STEG 2 — anropas av BRF-131/132s reverification-runners direkt efter
   * klassificering. Target-scoped (ett brfId+verificationMode), idempotent
   * (identiskt fynd återanvänder samma OPEN-objekt, ingen dubblett) och
   * duplicate-safe (ett ändrat fynd SUPERSEDER det gamla OPEN-objektet i
   * stället för att lämna två aktiva objekt för samma plats).
   *
   * Görs OAVSETT dry-run/skarpt läge hos anroparen - detta skriver ALDRIG
   * fysisk identitet (bara granskningskön), så det bryter inte
   * "dry-run skriver ingenting"-garantin, som är scopad till
   * `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding`.
   */
  async recordBlockedChange(
    input: RecordBlockedChangeInput,
  ): Promise<RecordBlockedChangeResult> {
    const currentFingerprint = computeIdentityFingerprint(input.current);
    const proposedFingerprint = computeIdentityFingerprint(input.proposed);

    const existingOpen = await this.prisma.physicalIdentityReviewItem.findFirst(
      {
        where: {
          brfId: input.brfId,
          verificationMode: input.verificationMode,
          status: 'OPEN',
        },
      },
    );

    if (existingOpen) {
      const sameFinding =
        existingOpen.currentFingerprint === currentFingerprint &&
        existingOpen.proposedFingerprint === proposedFingerprint &&
        existingOpen.classification === input.classification;
      if (sameFinding) {
        return {
          reviewItemId: existingOpen.id,
          created: false,
          superseded: false,
          suppressed: false,
        };
      }
      // Fyndet har ändrats sedan det öppna objektet skapades (t.ex. en ny
      // körning mot nyare Lantmäteriet-data) - det gamla objektet ersätts,
      // öppnas ALDRIG igen, och ett NYTT OPEN-objekt skapas för det
      // aktuella fyndet (STEG 3 SUPERSEDED).
      const created = await this.createOpenItem(
        input,
        currentFingerprint,
        proposedFingerprint,
      );
      await this.prisma.physicalIdentityReviewItem.update({
        where: { id: existingOpen.id },
        data: { status: 'SUPERSEDED', supersededById: created.id },
      });
      return {
        reviewItemId: created.id,
        created: true,
        superseded: true,
        suppressed: false,
      };
    }

    // BRF-139 STEG 4/6/7 — inget OPEN finns. Innan ett nytt granskningsobjekt
    // skapas: kontrollera om DETTA EXAKTA (brfId, verificationMode,
    // classification, currentFingerprint, proposedFingerprint) redan en
    // gång uttryckligen avvisades (KEEP_CURRENT ⇒ REJECTED). Om ja: samma
    // slutsats gäller fortfarande - suppressa tyst i stället för att återöppna
    // en exakt identisk fråga en operatör redan besvarat (reject-loopen,
    // BRF-136 STEG 15). ALDRIG en ny canonical-skrivning, ALDRIG ett nytt
    // OPEN-objekt - bara en observerbar audit-händelse på det BEFINTLIGA,
    // fortfarande REJECTED objektet (STEG 6/18).
    //
    // Matchningen är AVSIKTLIGT smal - ändras NÅGOT av de fem fälten
    // (ny canonical identity, nytt förslag, annan verifieringsväg, eller
    // annan klassificering) är det per definition INTE samma fråga, och
    // en ny OPEN-granskning MÅSTE tillåtas (DoD #9/#10, STOPPREGEL 8/9).
    const lastRejected = await this.prisma.physicalIdentityReviewItem.findFirst(
      {
        where: {
          brfId: input.brfId,
          verificationMode: input.verificationMode,
          classification: input.classification,
          status: 'REJECTED',
          currentFingerprint,
          proposedFingerprint,
        },
        orderBy: { decidedAt: 'desc' },
      },
    );
    if (lastRejected) {
      await this.logAuditEvent(
        lastRejected.id,
        'KEEP_CURRENT',
        lastRejected,
        'SUPPRESSED_EXACT_REJECTED_PROPOSAL',
        input.reason,
      );
      return {
        reviewItemId: lastRejected.id,
        created: false,
        superseded: false,
        suppressed: true,
      };
    }

    const created = await this.createOpenItem(
      input,
      currentFingerprint,
      proposedFingerprint,
    );
    return {
      reviewItemId: created.id,
      created: true,
      superseded: false,
      suppressed: false,
    };
  }

  private async createOpenItem(
    input: RecordBlockedChangeInput,
    currentFingerprint: string,
    proposedFingerprint: string,
  ) {
    const reviewVersion = computeReviewVersion({
      currentFingerprint,
      proposedFingerprint,
      classification: input.classification,
      status: 'OPEN',
    });
    return this.prisma.physicalIdentityReviewItem.create({
      data: {
        brfId: input.brfId,
        verificationMode: input.verificationMode,
        classification: input.classification,
        status: 'OPEN',
        currentSnapshot: input.current as unknown as Prisma.InputJsonValue,
        proposedSnapshot: input.proposed as unknown as Prisma.InputJsonValue,
        currentFingerprint,
        proposedFingerprint,
        reason: input.reason,
        sourceRunLabel: input.sourceRunLabel ?? null,
        reviewVersion,
      },
    });
  }

  async listReviewItems(options: ListReviewItemsOptions = {}) {
    const page = options.page && options.page > 0 ? options.page : 1;
    const pageSize =
      options.pageSize && options.pageSize > 0 && options.pageSize <= 200
        ? options.pageSize
        : 50;
    const f = options.filter ?? {};
    const where: Prisma.PhysicalIdentityReviewItemWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.classification ? { classification: f.classification } : {}),
      ...(f.verificationMode ? { verificationMode: f.verificationMode } : {}),
      ...(f.brfId ? { brfId: f.brfId } : {}),
      ...(f.municipality ? { brf: { municipality: f.municipality } } : {}),
      ...(f.createdAfter || f.createdBefore
        ? {
            createdAt: {
              ...(f.createdAfter ? { gte: f.createdAfter } : {}),
              ...(f.createdBefore ? { lte: f.createdBefore } : {}),
            },
          }
        : {}),
    };

    const [total, items] = await this.prisma.$transaction([
      this.prisma.physicalIdentityReviewItem.count({ where }),
      this.prisma.physicalIdentityReviewItem.findMany({
        where,
        include: {
          brf: {
            select: {
              name: true,
              organisationNumber: true,
              municipality: true,
            },
          },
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

  async getReviewItemsForBrf(brfId: string) {
    const items = await this.prisma.physicalIdentityReviewItem.findMany({
      where: { brfId },
      include: {
        brf: {
          select: { name: true, organisationNumber: true, municipality: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return items.map((i) => this.toListItem(i));
  }

  async getReviewItemDetail(id: string) {
    const item = await this.prisma.physicalIdentityReviewItem.findUnique({
      where: { id },
      include: {
        brf: {
          select: { name: true, organisationNumber: true, municipality: true },
        },
        auditEvents: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!item) {
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);
    }
    return {
      ...this.toListItem(item),
      currentSnapshot: item.currentSnapshot as unknown as PhysicalIdentity,
      proposedSnapshot: item.proposedSnapshot as unknown as PhysicalIdentity,
      deferNotes: item.deferNotes,
      auditEvents: item.auditEvents.map((e) => ({
        id: e.id,
        decision: e.decision,
        applyResult: e.applyResult,
        note: e.note,
        createdAt: e.createdAt,
      })),
    };
  }

  /**
   * BRF-140 STEG 18 — READ-ONLY preflight: klassificerar VARJE öppet
   * STRUCTURAL_CHANGE-granskningsobjekt (de enda som `approve()` faktiskt
   * kan tillämpa) som `SAFE_TO_APPLY`/`AMBIGUOUS_MAPPING`/`STALE`/
   * `OTHER_BLOCKER` genom att köra EXAKT samma, rena logik som en riktig
   * `approve()`-transaktion skulle - men utan att öppna en transaktion eller
   * skriva någonting. Görs ETT `getStored()`-läsanrop per objekt (aldrig ett
   * Lantmäteriet-anrop) - avsedd att köras mot en liten/måttlig kö, inte som
   * en högfrekvent polling-endpoint.
   */
  async previewApplyReadiness(): Promise<
    Array<{
      reviewItemId: string;
      brfId: string;
      classification: ApplyReadinessClassification;
      reason: string;
    }>
  > {
    const items = await this.prisma.physicalIdentityReviewItem.findMany({
      where: { status: 'OPEN', classification: 'STRUCTURAL_CHANGE' },
      orderBy: { createdAt: 'asc' },
    });
    const results: Array<{
      reviewItemId: string;
      brfId: string;
      classification: ApplyReadinessClassification;
      reason: string;
    }> = [];
    for (const item of items) {
      const liveCurrent = await this.persistence.getStored(item.brfId);
      const { classification, reason } = classifyApplyReadiness(liveCurrent, {
        currentFingerprint: item.currentFingerprint,
        proposedSnapshot: item.proposedSnapshot as unknown as PhysicalIdentity,
      });
      results.push({
        reviewItemId: item.id,
        brfId: item.brfId,
        classification,
        reason,
      });
    }
    return results;
  }

  private toListItem(
    item: Prisma.PhysicalIdentityReviewItemGetPayload<{
      include: {
        brf: {
          select: { name: true; organisationNumber: true; municipality: true };
        };
      };
    }>,
  ) {
    return {
      id: item.id,
      brfId: item.brfId,
      brfName: item.brf.name,
      organisationNumber: item.brf.organisationNumber,
      municipality: item.brf.municipality,
      verificationMode: item.verificationMode,
      classification: item.classification,
      status: item.status,
      reason: item.reason,
      sourceRunLabel: item.sourceRunLabel,
      reviewVersion: item.reviewVersion,
      decision: item.decision,
      decisionNote: item.decisionNote,
      decidedAt: item.decidedAt,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  /**
   * STEG 4 — den gemensamma server-side-revalideringen som BÅDA
   * `approve()`/`keepCurrent()`/`defer()` kör innan något beslut fattas.
   * Kastar `ConflictException` (och markerar objektet STALE i DB om
   * canonical data hunnit ändras) - ALDRIG en blind apply mot en inaktuell
   * snapshot.
   */
  private async loadAndRevalidate(
    id: string,
    reviewVersion: string,
    attemptedDecision: PhysicalIdentityReviewDecisionType,
  ) {
    const item = await this.prisma.physicalIdentityReviewItem.findUnique({
      where: { id },
    });
    if (!item)
      throw new NotFoundException(`Inget granskningsobjekt med id ${id}.`);
    if (item.status !== 'OPEN') {
      throw new ConflictException({
        code: 'PHYSICAL_IDENTITY_REVIEW_NOT_OPEN',
        message: `Granskningsobjektet är redan i ett terminalt tillstånd (${item.status}) - kan inte beslutas igen.`,
      });
    }

    // STEG 4 steg 1-4: läs AKTUELL canonical identity (aldrig den lagrade
    // snapshoten) och jämför dess fingerprint mot den som gällde när
    // objektet skapades - detta är den FAKTISKA stale-kontrollen (skiljer
    // sig från reviewVersion-kontrollen nedan, som bara fångar ett
    // inaktuellt KLIENT-token).
    const liveCurrent = await this.persistence.getStored(item.brfId);
    const liveCurrentFingerprint = computeIdentityFingerprint(liveCurrent);
    if (liveCurrentFingerprint !== item.currentFingerprint) {
      await this.prisma.physicalIdentityReviewItem.update({
        where: { id: item.id },
        data: { status: 'STALE' },
      });
      await this.logAuditEvent(
        item.id,
        attemptedDecision,
        item,
        'STALE_BLOCKED',
        null,
      );
      throw new ConflictException({
        code: 'PHYSICAL_IDENTITY_REVIEW_STALE',
        message:
          'Den fysiska identiteten har ändrats sedan detta granskningsobjekt skapades - inget kan appliceras blint. Objektet är markerat inaktuellt.',
      });
    }

    const freshReviewVersion = computeReviewVersion({
      currentFingerprint: item.currentFingerprint,
      proposedFingerprint: item.proposedFingerprint,
      classification: item.classification,
      status: item.status,
    });
    if (freshReviewVersion !== reviewVersion) {
      throw new ConflictException({
        code: 'PHYSICAL_IDENTITY_REVIEW_VERSION_MISMATCH',
        message:
          'Granskningsversionen matchar inte - underlaget kan ha ändrats. Ladda om och kontrollera igen.',
        currentReviewVersion: freshReviewVersion,
      });
    }

    return item;
  }

  private async logAuditEvent(
    reviewItemId: string,
    decision: PhysicalIdentityReviewDecisionType,
    item: {
      reviewVersion: string;
      currentFingerprint: string;
      proposedFingerprint: string;
    },
    applyResult: string,
    note: string | null,
    decidedById?: string,
  ) {
    await this.prisma.physicalIdentityReviewAuditEvent.create({
      data: {
        reviewItemId,
        decision,
        reviewVersionAtEvent: item.reviewVersion,
        currentFingerprintAtEvent: item.currentFingerprint,
        proposedFingerprintAtEvent: item.proposedFingerprint,
        applyResult,
        note,
        decidedById: decidedById ?? null,
      },
    });
  }

  /** STEG 5A — applicera det föreslagna resultatet via canonical persistence. */
  /**
   * BRF-140 STEG 8/9/10 — hela apply+verifiera+godkänn-sekvensen körs nu i
   * EN ENDA Prisma-transaktion: `applyPreResolvedInTransaction()` skriver
   * via SAMMA `tx` som sedan läser tillbaka resultatet, jämför fingeravtryck
   * och (endast vid match) markerar granskningsobjektet APPROVED - ALLT
   * eller INGET. Om NÅGOT steg kastar (mappningskonflikt, fingerprint-
   * missmatch, eller ett annat oväntat fel) rullar Prisma tillbaka HELA
   * transaktionen: canonical fysisk identitet återgår till exakt vad den
   * var FÖRE detta anrop, och granskningsobjektets statusrad (som bara
   * skrivs i SISTA steget, efter en lyckad fingerprint-match) skrivs aldrig
   * alls - `review` förblir därmed OPEN utan någon egen rollback-logik.
   *
   * Ett misslyckande loggas ALLTID i ett separat audit-anrop EFTER att
   * transaktionsförsöket avslutats (lyckat eller inte) - ett sådant anrop
   * kan per definition inte ligga INUTI den transaktion som eventuellt
   * rullades tillbaka (STEG 10/11).
   */
  async approve(id: string, input: DecisionInput) {
    const item = await this.loadAndRevalidate(
      id,
      input.reviewVersion,
      'APPROVE_PROPOSED',
    );
    const proposed = assertValidPhysicalIdentity(
      item.proposedSnapshot,
      item.brfId,
    );

    try {
      await this.prisma.$transaction(async (tx) => {
        const applied = await this.persistence.applyPreResolvedInTransaction(
          tx,
          item.brfId,
          proposed,
        );

        // STEG 9 - post-write fingerprint är COMMIT-GATE: en missmatch
        // kastar INUTI transaktionen, vilket rullar tillbaka ALLT
        // (inklusive den skrivning som just gjordes ovan).
        const appliedFingerprint = computeIdentityFingerprint(applied);
        if (appliedFingerprint !== item.proposedFingerprint) {
          throw new PhysicalIdentityFingerprintMismatchError(
            item.proposedFingerprint,
            appliedFingerprint,
          );
        }

        // STEG 10 - review får ENDAST bli APPROVED om canonical-skrivningen
        // verkligen kommer att committas (vi är fortfarande inuti samma tx).
        await tx.physicalIdentityReviewItem.update({
          where: { id: item.id },
          data: {
            status: 'APPROVED',
            decision: 'APPROVE_PROPOSED',
            decisionNote: input.decisionNote,
            decidedAt: new Date(),
            decidedById: input.decidedById ?? null,
          },
        });
      });
    } catch (err) {
      const { applyResult, code, publicMessage, logMessage } =
        classifyApproveFailure(err);
      this.logger.warn(
        `BRF-140: approve() rullade tillbaka för granskningsobjekt ${id} (${applyResult}): ${logMessage}`,
      );
      await this.logAuditEvent(
        item.id,
        'APPROVE_PROPOSED',
        item,
        applyResult,
        logMessage,
        input.decidedById,
      );
      throw new ConflictException({ code, message: publicMessage });
    }

    await this.logAuditEvent(
      item.id,
      'APPROVE_PROPOSED',
      item,
      'APPLIED',
      input.decisionNote,
      input.decidedById,
    );
    return this.getReviewItemDetail(item.id);
  }

  /** STEG 5B — behåll nuvarande identitet, förslaget avvisas. Ingen canonical-skrivning. */
  async keepCurrent(id: string, input: DecisionInput) {
    const item = await this.loadAndRevalidate(
      id,
      input.reviewVersion,
      'KEEP_CURRENT',
    );
    const updated = await this.prisma.physicalIdentityReviewItem.update({
      where: { id: item.id },
      data: {
        status: 'REJECTED',
        decision: 'KEEP_CURRENT',
        decisionNote: input.decisionNote,
        decidedAt: new Date(),
        decidedById: input.decidedById ?? null,
      },
    });
    await this.logAuditEvent(
      item.id,
      'KEEP_CURRENT',
      item,
      'REJECTED_NO_WRITE',
      input.decisionNote,
      input.decidedById,
    );
    return this.getReviewItemDetail(updated.id);
  }

  /** STEG 5C — lämna OPEN, logga bara en notering. Ingen statusändring, ingen canonical-skrivning. */
  async defer(id: string, input: DecisionInput) {
    const item = await this.loadAndRevalidate(id, input.reviewVersion, 'DEFER');
    await this.prisma.physicalIdentityReviewItem.update({
      where: { id: item.id },
      data: { deferNotes: [...item.deferNotes, input.decisionNote] },
    });
    await this.logAuditEvent(
      item.id,
      'DEFER',
      item,
      'DEFERRED',
      input.decisionNote,
      input.decidedById,
    );
    return this.getReviewItemDetail(item.id);
  }
}
