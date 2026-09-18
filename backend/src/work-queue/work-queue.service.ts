import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { computeBrfCompleteness } from '../brf/brf-completeness';
import {
  BrfActionType,
  findCandidateAction,
  isActionStillApplicable,
} from '../brf/brf-recommended-action';
import { ListWorkQueueDto } from './dto/list-work-queue.dto';
import {
  BrfWorkItem,
  BrfWorkItemPriority,
  Prisma,
} from '../../generated/prisma/client';

/** BrfWorkItem kan aldrig ha actionType=NONE (det representerar "inget arbete", se resolveAction) - denna typ uttrycker det på kompileringstid. */
type QueueableActionType = Exclude<BrfActionType, 'NONE'>;

interface ResolvedAction {
  actionType: QueueableActionType;
  reason: string;
  isManualOverride: boolean;
}

export interface BatchCreateSummary {
  requested: number;
  created: number;
  skippedDuplicate: number;
  skippedNotApplicable: number;
  skippedNoActionNeeded: number;
  skippedNotFound: number;
}

/**
 * BRF-022A: styr en kontrollerad arbetskö - skapar/listar/avbryter
 * `BrfWorkItem`-poster. EXEKVERAR INGET (DEL 7) - en post som skapas här
 * ligger kvar som PENDING tills en framtida Executor (022B, INTE byggd)
 * hämtar upp den. All rekommendations-/valideringslogik återanvänds
 * OFÖRÄNDRAD från brf-recommended-action.ts (DEL 17-principen från
 * BRF-021D: en enda regeluppsättning, aldrig en parallell tolkning här).
 */
@Injectable()
export class WorkQueueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly completenessService: BrfCompletenessService,
  ) {}

  /**
   * DEL 6/8/15: skapar EN arbetspost. Kastar (aldrig en "skip"-retur) om
   * BRF:en saknas, åtgärden inte är tillämplig, eller en aktiv
   * (PENDING/RUNNING) post redan finns för samma (brf, actionType) -
   * enskild skapelse ska vara tydlig, inte tyst hoppa över.
   */
  async create(
    brfId: string,
    input: { actionType?: QueueableActionType; priority?: BrfWorkItemPriority },
    createdById?: string,
  ): Promise<BrfWorkItem> {
    const result = await this.createBatch([brfId], input, createdById);
    if (result.items.length > 0) return result.items[0];

    if (result.summary.skippedNotFound > 0) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }
    if (result.summary.skippedDuplicate > 0) {
      throw new ConflictException(
        'En aktiv arbetspost för denna åtgärd finns redan i kön för denna BRF.',
      );
    }
    if (result.summary.skippedNoActionNeeded > 0) {
      throw new UnprocessableEntityException(
        'Inget arbete kvarstår för denna BRF just nu.',
      );
    }
    throw new UnprocessableEntityException(
      'Åtgärden är inte tillämplig för denna BRF just nu.',
    );
  }

  /**
   * DEL 12/13: skapar arbetsposter för FLERA BRF:er i ett svep - varje
   * BRF utvärderas OBEROENDE (en BRF som redan har åtgärden aktiv i kön,
   * eller vars rekommenderade åtgärd är NONE, hoppas bara över - stoppar
   * ALDRIG resten av batchen). `input.actionType` satt = samma explicita
   * override-åtgärd prövas för ALLA valda BRF:er (DEL 14); utelämnad =
   * varje BRF:s EGEN rekommendation används.
   */
  async createBatch(
    brfIds: string[],
    input: { actionType?: QueueableActionType; priority?: BrfWorkItemPriority },
    createdById?: string,
  ): Promise<{ items: BrfWorkItem[]; summary: BatchCreateSummary }> {
    const uniqueBrfIds = [...new Set(brfIds)];

    const [existingBrfs, inputsByBrf, activeItems] = await Promise.all([
      this.prisma.brf.findMany({
        where: { id: { in: uniqueBrfIds } },
        select: { id: true },
      }),
      this.completenessService.computeInputsForBrfIds(uniqueBrfIds),
      this.prisma.brfWorkItem.findMany({
        where: {
          brfId: { in: uniqueBrfIds },
          status: { in: ['PENDING', 'RUNNING'] },
        },
        select: { brfId: true, actionType: true },
      }),
    ]);

    const existingBrfIdSet = new Set(existingBrfs.map((b) => b.id));
    const activeKeys = new Set(
      activeItems.map((i) => `${i.brfId}|${i.actionType}`),
    );

    let skippedNotFound = 0;
    let skippedDuplicate = 0;
    let skippedNotApplicable = 0;
    let skippedNoActionNeeded = 0;
    const toCreate: ({ brfId: string } & ResolvedAction)[] = [];

    for (const brfId of uniqueBrfIds) {
      const completenessInput = inputsByBrf.get(brfId);
      if (!existingBrfIdSet.has(brfId) || !completenessInput) {
        skippedNotFound += 1;
        continue;
      }

      const resolved = this.resolveAction(completenessInput, input.actionType);
      if (resolved === 'NOT_APPLICABLE') {
        skippedNotApplicable += 1;
        continue;
      }
      if (resolved === 'NO_ACTION_NEEDED') {
        skippedNoActionNeeded += 1;
        continue;
      }

      const key = `${brfId}|${resolved.actionType}`;
      if (activeKeys.has(key)) {
        skippedDuplicate += 1;
        continue;
      }
      // Förhindrar även dubbletter INOM samma batch (samma BRF+actionType
      // begärd två gånger i en enda anrops-brfIds-lista).
      activeKeys.add(key);
      toCreate.push({ brfId, ...resolved });
    }

    const created =
      toCreate.length === 0
        ? []
        : await this.prisma.$transaction(
            toCreate.map((item) =>
              this.prisma.brfWorkItem.create({
                data: {
                  brfId: item.brfId,
                  actionType: item.actionType,
                  priority: input.priority ?? 'NORMAL',
                  reason: item.reason,
                  isManualOverride: item.isManualOverride,
                  createdById: createdById ?? null,
                },
              }),
            ),
          );

    return {
      items: created,
      summary: {
        requested: uniqueBrfIds.length,
        created: created.length,
        skippedDuplicate,
        skippedNotApplicable,
        skippedNoActionNeeded,
        skippedNotFound,
      },
    };
  }

  /**
   * DEL 15: backend-validering, ALDRIG bara en frontend-kontroll. Löser
   * antingen systemets rekommendation (ingen `explicitActionType`) eller
   * validerar ett uttryckligt användarval (DEL 14) mot EXAKT samma regler
   * (brf-recommended-action.ts) - ingen egen, parallell tolkning här.
   */
  private resolveAction(
    completenessInput: Parameters<typeof computeBrfCompleteness>[0],
    explicitActionType: QueueableActionType | undefined,
  ): ResolvedAction | 'NOT_APPLICABLE' | 'NO_ACTION_NEEDED' {
    const completeness = computeBrfCompleteness(completenessInput);

    if (explicitActionType) {
      const candidate = findCandidateAction(
        completenessInput,
        completeness.steps,
        explicitActionType,
      );
      if (!candidate || candidate.blocked) return 'NOT_APPLICABLE';
      return {
        actionType: explicitActionType,
        reason: candidate.reason,
        isManualOverride:
          explicitActionType !== completeness.recommendedAction.actionType,
      };
    }

    const { recommendedAction } = completeness;
    if (recommendedAction.actionType === 'NONE' || recommendedAction.blocked) {
      return 'NO_ACTION_NEEDED';
    }
    return {
      actionType: recommendedAction.actionType,
      reason: recommendedAction.reason,
      isManualOverride: false,
    };
  }

  /** DEL 16: endast en väntande post kan avbrytas direkt - se filkommentaren i schema.prisma om varför RUNNING normalt inte förekommer i 022A. */
  async cancel(id: string): Promise<BrfWorkItem> {
    const item = await this.prisma.brfWorkItem.findUnique({ where: { id } });
    if (!item) {
      throw new NotFoundException(`Arbetspost med id ${id} hittades inte.`);
    }
    if (item.status !== 'PENDING') {
      throw new ConflictException('Endast väntande arbetsposter kan avbrytas.');
    }
    return this.prisma.brfWorkItem.update({
      where: { id },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
  }

  /**
   * DEL 10/11/21: sidoöverskridande, filtrerad/paginerad lista. `isStale`
   * (DEL 22) beräknas ENDAST för sidans PENDING-poster, via EN batchad
   * completeness-hämtning - aldrig en fråga per rad.
   */
  async list(query: ListWorkQueueDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;

    const where: Prisma.BrfWorkItemWhereInput = {
      AND: [
        query.status ? { status: query.status } : {},
        query.actionType ? { actionType: query.actionType } : {},
        query.priority ? { priority: query.priority } : {},
        query.brfId ? { brfId: query.brfId } : {},
        query.municipality ? { brf: { municipality: query.municipality } } : {},
        query.search
          ? {
              brf: {
                OR: [
                  { name: { contains: query.search, mode: 'insensitive' } },
                  { organisationNumber: { contains: query.search } },
                ],
              },
            }
          : {},
      ],
    };

    const [items, total] = await Promise.all([
      this.prisma.brfWorkItem.findMany({
        where,
        include: {
          brf: {
            select: {
              id: true,
              name: true,
              municipality: true,
              organisationNumber: true,
            },
          },
        },
        orderBy: [
          { status: 'asc' },
          { priority: 'desc' },
          { createdAt: 'asc' },
        ],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.brfWorkItem.count({ where }),
    ]);

    // BRF-022C DEL 6: samma batchade completeness-hämtning används nu för
    // TVÅ syften på en och samma sida - `isStale` för PENDING-poster
    // (BRF-022A/B, oförändrat) OCH `nextRecommendedAction` för COMPLETED-
    // poster (DEL 6/7 - visar "nästa steg" utan att någonsin skapa ett
    // nytt work item automatiskt). EN gemensam batch, inte två.
    const relevantBrfIds = [
      ...new Set(
        items
          .filter((i) => i.status === 'PENDING' || i.status === 'COMPLETED')
          .map((i) => i.brfId),
      ),
    ];
    const completenessInputs =
      relevantBrfIds.length > 0
        ? await this.completenessService.computeInputsForBrfIds(relevantBrfIds)
        : new Map<string, Parameters<typeof computeBrfCompleteness>[0]>();

    return {
      items: items.map((item) => ({
        ...item,
        isStale: this.computeIsStale(item, completenessInputs),
        nextRecommendedAction: this.computeNextRecommendedAction(
          item,
          completenessInputs,
        ),
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /**
   * BRF-022C DEL 6: efter ETT avslutat jobb - vad är BRF:ens (fräscha,
   * omberäknade) rekommenderade nästa steg NU? Beräknas ENDAST för
   * COMPLETED-poster (DEL 7 - detta skapar INGET nytt work item, bara en
   * visningsuppgift som UI kan erbjuda "Lägg i arbetskön" eller en
   * granskningslänk för, se DEL 8).
   */
  private computeNextRecommendedAction(
    item: BrfWorkItem,
    inputsByBrf: Map<string, Parameters<typeof computeBrfCompleteness>[0]>,
  ) {
    if (item.status !== 'COMPLETED') return null;
    const input = inputsByBrf.get(item.brfId);
    if (!input) return null;
    return computeBrfCompleteness(input).recommendedAction;
  }

  private computeIsStale(
    item: BrfWorkItem,
    inputsByBrf: Map<string, Parameters<typeof computeBrfCompleteness>[0]>,
  ): boolean {
    if (item.status !== 'PENDING') return false;
    const input = inputsByBrf.get(item.brfId);
    if (!input) return false;
    const completeness = computeBrfCompleteness(input);
    return !isActionStillApplicable(input, completeness.steps, item.actionType);
  }

  /**
   * BRF-022B DEL 17: FAILED-poster ändras ALDRIG tillbaka till PENDING -
   * skapar istället en NY post med samma actionType, validerad på nytt mot
   * FÄRSK data (samma väg som `create()` med en explicit `actionType`,
   * `isManualOverride` blir alltså false om det fortfarande är BRF:ens
   * egen rekommendation). Den gamla FAILED-posten och dess `errorMessage`
   * bevaras oförändrade - historik raderas aldrig.
   */
  async retry(id: string): Promise<BrfWorkItem> {
    const failed = await this.prisma.brfWorkItem.findUnique({ where: { id } });
    if (!failed) {
      throw new NotFoundException(`Arbetspost med id ${id} hittades inte.`);
    }
    if (failed.status !== 'FAILED') {
      throw new ConflictException(
        'Endast misslyckade arbetsposter kan startas om.',
      );
    }
    return this.create(
      failed.brfId,
      {
        actionType: failed.actionType,
        priority: failed.priority,
      },
      failed.createdById ?? undefined,
    );
  }

  /** DEL 18: sammanfattning för Dashboard-panelen. */
  async getSummary() {
    const [pending, running, completed, failed, cancelled] = await Promise.all([
      this.prisma.brfWorkItem.count({ where: { status: 'PENDING' } }),
      this.prisma.brfWorkItem.count({ where: { status: 'RUNNING' } }),
      this.prisma.brfWorkItem.count({ where: { status: 'COMPLETED' } }),
      this.prisma.brfWorkItem.count({ where: { status: 'FAILED' } }),
      this.prisma.brfWorkItem.count({ where: { status: 'CANCELLED' } }),
    ]);
    return { pending, running, completed, failed, cancelled };
  }
}
