import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { BoardContactService } from '../external-sources/board-contact.service';
import { runWithConcurrency } from './concurrency-pool';
import { HostThrottle, relevantHostnames } from './host-throttle';
import { withRetry } from './retry-policy';
import { classifyItemError } from './error-classifier';
import {
  BulkDiscoveryItemStatus,
  BulkDiscoveryRun,
  BulkDiscoveryRunStatus,
  BulkDiscoveryType,
  Prisma,
} from '../../generated/prisma/client';
import {
  BulkDiscoverySelectionDto,
  StartBulkDiscoveryDto,
} from './dto/start-bulk-discovery.dto';
import { ListBulkDiscoveryRunsDto } from './dto/list-bulk-discovery.dto';

// BRF-017 §12: minsta mellanrum mellan två bearbetningar av SAMMA host,
// oavsett vilka BRF:er som delar den. Konservativt värde - samma
// storleksordning som den befintliga artighetsspärren i
// document-discovery/providers/robots-txt.ts-familjen.
const HOST_MIN_SPACING_MS = 1500;

const RUN_ITEM_BRF_SELECT = {
  id: true,
  name: true,
  website: true,
} satisfies Prisma.BrfSelect;

interface CounterDelta {
  completed?: number;
  failed?: number;
  skipped?: number;
  documentCandidatesFound?: number;
  externalSourceCandidatesFound?: number;
  boardContactFindingsFound?: number;
}

export interface BulkDiscoveryPreview {
  type: BulkDiscoveryType;
  selectionMode: string;
  totalSelected: number;
  withWebsite: number;
  withoutWebsite: number;
  neverRunDocuments: number | null;
  neverRunExternalSources: number | null;
}

/**
 * Orkestrerar massdiscovery (BRF-017) genom att köra de REDAN BEFINTLIGA,
 * OFÖRÄNDRADE per-BRF-metoderna (DocumentDiscoveryService.runDiscovery,
 * ExternalSourcesService.runDiscovery, BoardContactService.runSearch) över
 * många BRF:er - se schemakommentaren i schema.prisma för den fulla
 * arkitekturmotiveringen. INGEN ny discovery-/extraktionslogik här.
 *
 * "Fire-and-forget bakgrundskörning"-mönstret är återanvänt oförändrat från
 * BolagsverketBulkCheckService (BRF-005C): `start()`/`resume()` skapar/
 * uppdaterar körningsraden synkront och returnerar direkt; själva loopen
 * körs i bakgrunden (`void this.runInBackground(...)`), och frontend pollar
 * `GET .../:id` för status.
 */
@Injectable()
export class BulkDiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(BulkDiscoveryService.name);
  private readonly hostThrottle = new HostThrottle(HOST_MIN_SPACING_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documentDiscovery: DocumentDiscoveryService,
    private readonly externalSources: ExternalSourcesService,
    private readonly boardContact: BoardContactService,
  ) {}

  /**
   * BRF-017 §17: en process som dör mitt i en körning lämnar raden i
   * databasen som RUNNING för alltid, eftersom all bakgrundsloop-state
   * (Promise-kedjor, HostThrottle-köer) bara finns i minnet. Vid en NY
   * process-uppstart är VARJE rad som redan står som RUNNING per definition
   * övergiven (denna process har aldrig startat den) - flytta dess
   * RUNNING-poster tillbaka till PENDING (säkert: alla underliggande
   * discovery-metoder är idempotenta per BRF) och markera körningen PARTIAL
   * med en tydlig förklaring. Ingen automatisk återupptagning - en människa
   * (eller framtida schemaläggning) anropar uttryckligen /resume, i linje
   * med sprintuppdragets "kontrollerat sätt".
   */
  async onModuleInit(): Promise<void> {
    const orphaned = await this.prisma.bulkDiscoveryRun.findMany({
      where: { status: 'RUNNING' },
      select: { id: true },
    });
    for (const { id } of orphaned) {
      await this.prisma.bulkDiscoveryRunItem.updateMany({
        where: { runId: id, status: 'RUNNING' },
        data: { status: 'PENDING', startedAt: null },
      });
      await this.prisma.bulkDiscoveryRun.update({
        where: { id },
        data: {
          status: 'PARTIAL',
          errorMessage:
            'Avbruten av en serveromstart (upptäckt vid uppstart). Poster som körde har återställts till väntande. Återuppta med POST /discovery/bulk/:id/resume.',
        },
      });
      this.logger.warn(
        `BulkDiscoveryRun ${id} var RUNNING vid uppstart - markerad PARTIAL, övergivna poster återställda till PENDING.`,
      );
    }
  }

  async preview(dto: BulkDiscoverySelectionDto): Promise<BulkDiscoveryPreview> {
    const brfIds = await this.resolveTargetBrfIds(dto);
    const brfs = await this.prisma.brf.findMany({
      where: { id: { in: brfIds } },
      select: { website: true },
    });
    const withWebsite = brfs.filter((b) => b.website).length;

    const needsDocuments = dto.type === 'DOCUMENTS' || dto.type === 'BOTH';
    const needsExternal =
      dto.type === 'EXTERNAL_SOURCES' || dto.type === 'BOTH';

    const neverRunDocuments = needsDocuments
      ? brfIds.length -
        (
          await this.prisma.discoveryRun.groupBy({
            by: ['brfId'],
            where: { brfId: { in: brfIds } },
          })
        ).length
      : null;
    const neverRunExternalSources = needsExternal
      ? brfIds.length -
        (
          await this.prisma.externalSourceDiscoveryRun.groupBy({
            by: ['brfId'],
            where: { brfId: { in: brfIds } },
          })
        ).length
      : null;

    return {
      type: dto.type,
      selectionMode: dto.selectionMode,
      totalSelected: brfIds.length,
      withWebsite,
      withoutWebsite: brfs.length - withWebsite,
      neverRunDocuments,
      neverRunExternalSources,
    };
  }

  async start(dto: StartBulkDiscoveryDto): Promise<BulkDiscoveryRun> {
    const active = await this.prisma.bulkDiscoveryRun.findFirst({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
    });
    if (active) {
      throw new ConflictException(
        'En massdiscovery-körning pågår redan - vänta tills den är klar, eller avbryt den först.',
      );
    }

    const brfIds = await this.resolveTargetBrfIds(dto);
    if (brfIds.length === 0) {
      throw new BadRequestException('Inga BRF:er matchade det valda urvalet.');
    }

    const concurrency = dto.concurrency ?? 3;
    const run = await this.prisma.bulkDiscoveryRun.create({
      data: {
        type: dto.type,
        selectionMode: dto.selectionMode,
        olderThanDays:
          dto.selectionMode === 'OLDER_THAN_DAYS' ? dto.olderThanDays : null,
        concurrency,
        totalCount: brfIds.length,
        pendingCount: brfIds.length,
      },
    });
    await this.prisma.bulkDiscoveryRunItem.createMany({
      data: brfIds.map((brfId) => ({ runId: run.id, brfId })),
    });

    // Medvetet INTE `await` - se klasskommentaren (samma mönster som
    // BolagsverketBulkCheckService). Fel i bakgrundsloopen fångas i sin
    // helhet av runInBackground() (markerar körningen FAILED).
    void this.runInBackground(run.id);

    return run;
  }

  async resume(runId: string): Promise<BulkDiscoveryRun> {
    const run = await this.getRunOrThrow(runId);
    if (run.status === 'RUNNING' || run.status === 'PENDING') {
      throw new ConflictException('Körningen pågår redan.');
    }
    if (run.status === 'COMPLETED') {
      throw new ConflictException('Körningen är redan slutförd.');
    }
    const other = await this.prisma.bulkDiscoveryRun.findFirst({
      where: { status: { in: ['PENDING', 'RUNNING'] }, id: { not: runId } },
    });
    if (other) {
      throw new ConflictException(
        'En annan massdiscovery-körning pågår redan.',
      );
    }

    await this.prisma.bulkDiscoveryRun.update({
      where: { id: runId },
      data: { status: 'RUNNING', errorMessage: null, cancelRequestedAt: null },
    });
    void this.runInBackground(runId);
    return this.getRunOrThrow(runId);
  }

  async cancel(runId: string): Promise<BulkDiscoveryRun> {
    const run = await this.getRunOrThrow(runId);
    if (run.status !== 'RUNNING' && run.status !== 'PENDING') {
      throw new ConflictException('Endast en pågående körning kan avbrytas.');
    }
    await this.prisma.bulkDiscoveryRun.update({
      where: { id: runId },
      data: { cancelRequestedAt: new Date() },
    });
    return this.getRunOrThrow(runId);
  }

  async list(query: ListBulkDiscoveryRunsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const [items, total] = await Promise.all([
      this.prisma.bulkDiscoveryRun.findMany({
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.bulkDiscoveryRun.count(),
    ]);
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async getOne(runId: string) {
    const run = await this.prisma.bulkDiscoveryRun.findUnique({
      where: { id: runId },
      include: {
        items: {
          include: { brf: { select: { id: true, name: true } } },
          orderBy: [{ status: 'asc' }, { startedAt: 'asc' }],
        },
      },
    });
    if (!run) {
      throw new NotFoundException(
        `Massdiscovery-körning ${runId} hittades inte.`,
      );
    }
    return run;
  }

  private async getRunOrThrow(runId: string): Promise<BulkDiscoveryRun> {
    const run = await this.prisma.bulkDiscoveryRun.findUnique({
      where: { id: runId },
    });
    if (!run) {
      throw new NotFoundException(
        `Massdiscovery-körning ${runId} hittades inte.`,
      );
    }
    return run;
  }

  private async resolveTargetBrfIds(
    dto: BulkDiscoverySelectionDto,
  ): Promise<string[]> {
    switch (dto.selectionMode) {
      case 'ALL': {
        const brfs = await this.prisma.brf.findMany({ select: { id: true } });
        return brfs.map((b) => b.id);
      }
      case 'SELECTED': {
        if (!dto.brfIds || dto.brfIds.length === 0) {
          throw new BadRequestException(
            'brfIds krävs för selectionMode=SELECTED.',
          );
        }
        const brfs = await this.prisma.brf.findMany({
          where: { id: { in: dto.brfIds } },
          select: { id: true },
        });
        return brfs.map((b) => b.id);
      }
      case 'NEVER_RUN':
        return this.resolveNeverRun(dto.type);
      case 'OLDER_THAN_DAYS':
        if (!dto.olderThanDays) {
          throw new BadRequestException(
            'olderThanDays krävs för selectionMode=OLDER_THAN_DAYS.',
          );
        }
        return this.resolveOlderThan(dto.type, dto.olderThanDays);
    }
  }

  private async resolveNeverRun(type: BulkDiscoveryType): Promise<string[]> {
    const allBrfIds = (
      await this.prisma.brf.findMany({ select: { id: true } })
    ).map((b) => b.id);
    const needsDocuments = type === 'DOCUMENTS' || type === 'BOTH';
    const needsExternal = type === 'EXTERNAL_SOURCES' || type === 'BOTH';

    const checkedDocuments = needsDocuments
      ? new Set(
          (await this.prisma.discoveryRun.groupBy({ by: ['brfId'] })).map(
            (r) => r.brfId,
          ),
        )
      : null;
    const checkedExternal = needsExternal
      ? new Set(
          (
            await this.prisma.externalSourceDiscoveryRun.groupBy({
              by: ['brfId'],
            })
          ).map((r) => r.brfId),
        )
      : null;

    // BOTH: en BRF räknas som "aldrig körd" om den saknar ÅTMINSTONE EN av
    // de två körningstyperna - annars skulle en BRF som redan har
    // dokumentdiscovery men ALDRIG external-sources aldrig plockas upp,
    // trots att den delen uttryckligen efterfrågades.
    return allBrfIds.filter((id) => {
      const missingDocuments = checkedDocuments
        ? !checkedDocuments.has(id)
        : false;
      const missingExternal = checkedExternal
        ? !checkedExternal.has(id)
        : false;
      return missingDocuments || missingExternal;
    });
  }

  private async resolveOlderThan(
    type: BulkDiscoveryType,
    days: number,
  ): Promise<string[]> {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const allBrfIds = (
      await this.prisma.brf.findMany({ select: { id: true } })
    ).map((b) => b.id);
    const needsDocuments = type === 'DOCUMENTS' || type === 'BOTH';
    const needsExternal = type === 'EXTERNAL_SOURCES' || type === 'BOTH';

    const recentDocuments = needsDocuments
      ? new Set(
          (
            await this.prisma.discoveryRun.findMany({
              where: { startedAt: { gte: cutoff } },
              select: { brfId: true },
            })
          ).map((r) => r.brfId),
        )
      : null;
    const recentExternal = needsExternal
      ? new Set(
          (
            await this.prisma.externalSourceDiscoveryRun.findMany({
              where: { startedAt: { gte: cutoff } },
              select: { brfId: true },
            })
          ).map((r) => r.brfId),
        )
      : null;

    return allBrfIds.filter((id) => {
      const documentsStale = recentDocuments ? !recentDocuments.has(id) : false;
      const externalStale = recentExternal ? !recentExternal.has(id) : false;
      return documentsStale || externalStale;
    });
  }

  private async loadExistingCandidateDomains(
    brfIds: string[],
  ): Promise<Map<string, string[]>> {
    const rows = await this.prisma.externalSourceCandidate.findMany({
      where: { brfId: { in: brfIds }, status: { in: ['APPROVED', 'CRAWLED'] } },
      select: { brfId: true, domain: true },
    });
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const list = map.get(row.brfId) ?? [];
      list.push(row.domain);
      map.set(row.brfId, list);
    }
    return map;
  }

  private async runInBackground(runId: string): Promise<void> {
    try {
      const run = await this.prisma.bulkDiscoveryRun.update({
        where: { id: runId },
        data: { status: 'RUNNING' },
      });

      const items = await this.prisma.bulkDiscoveryRunItem.findMany({
        where: { runId, status: { in: ['PENDING', 'FAILED'] } },
        include: { brf: { select: RUN_ITEM_BRF_SELECT } },
      });
      // FAILED-poster som återupptas ska räknas om (inte dubbelt) - dra
      // bort deras tidigare bidrag till failedCount innan de körs igen.
      const retryingFailedCount = items.filter(
        (i) => i.status === 'FAILED',
      ).length;
      if (retryingFailedCount > 0) {
        await this.prisma.bulkDiscoveryRun.update({
          where: { id: runId },
          data: { failedCount: { decrement: retryingFailedCount } },
        });
      }

      const domainsByBrf = await this.loadExistingCandidateDomains(
        items.map((i) => i.brfId),
      );

      await runWithConcurrency(items, run.concurrency, async (item) => {
        const fresh = await this.prisma.bulkDiscoveryRun.findUnique({
          where: { id: runId },
          select: { cancelRequestedAt: true },
        });
        if (fresh?.cancelRequestedAt) {
          // Avbrytning begärd - starta INGA nya poster (§18). Redan
          // påbörjade (RUNNING) poster som fångades av tidigare varv
          // fortsätter ostört (denna funktion anropas bara EN gång per
          // item, före start).
          return;
        }
        await this.processItem(
          runId,
          run.type,
          item,
          domainsByBrf.get(item.brfId) ?? [],
        );
      });

      await this.finalizeRun(runId);
    } catch (err) {
      this.logger.error(
        `BulkDiscoveryRun ${runId} misslyckades: ${(err as Error).message}`,
        (err as Error).stack,
      );
      await this.prisma.bulkDiscoveryRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: (err as Error).message,
        },
      });
    }
  }

  private async processItem(
    runId: string,
    type: BulkDiscoveryType,
    item: Prisma.BulkDiscoveryRunItemGetPayload<{
      include: { brf: { select: typeof RUN_ITEM_BRF_SELECT } };
    }>,
    existingCandidateDomains: string[],
  ): Promise<void> {
    await this.prisma.bulkDiscoveryRunItem.update({
      where: { id: item.id },
      data: { status: 'RUNNING', startedAt: new Date() },
    });

    if (!item.brf.website) {
      await this.completeItem(runId, item.id, 'SKIPPED', {
        errorReason: 'Ingen webbplats registrerad',
      });
      return;
    }

    const hosts = relevantHostnames({
      website: item.brf.website,
      existingCandidateDomains,
    });
    const release = await this.hostThrottle.acquireAll(hosts);
    try {
      let documentCandidatesFound = 0;
      let externalSourceCandidatesFound = 0;
      let boardContactFindingsFound = 0;

      if (type === 'DOCUMENTS' || type === 'BOTH') {
        const result = await withRetry(() =>
          this.documentDiscovery.runDiscovery(item.brfId),
        );
        documentCandidatesFound = result.candidatesFound;
      }
      if (type === 'EXTERNAL_SOURCES' || type === 'BOTH') {
        const esResult = await withRetry(() =>
          this.externalSources.runDiscovery(item.brfId),
        );
        externalSourceCandidatesFound = esResult.candidatesFound;

        // EXTERNAL_SOURCES kedjar automatiskt vidare till styrelse/kontakt
        // (se BulkDiscoveryType-kommentaren i schema.prisma) - runSearch()
        // letar BARA i redan godkända/crawlade kandidater, så den måste
        // köras EFTER runDiscovery() ovan för att kunna hitta något alls.
        const bcResult = await withRetry(() =>
          this.boardContact.runSearch(item.brfId),
        );
        boardContactFindingsFound =
          bcResult.boardMembersFound + bcResult.contactsFound;
      }

      await this.completeItem(runId, item.id, 'COMPLETED', {
        documentCandidatesFound,
        externalSourceCandidatesFound,
        boardContactFindingsFound,
      });
    } catch (err) {
      const reason = classifyItemError(err);
      this.logger.warn(
        `BulkDiscoveryRunItem ${item.id} (BRF ${item.brfId}) misslyckades: ${(err as Error).message}`,
      );
      await this.completeItem(runId, item.id, 'FAILED', {
        errorReason: reason,
      });
    } finally {
      release();
    }
  }

  private async completeItem(
    runId: string,
    itemId: string,
    status: BulkDiscoveryItemStatus,
    fields: {
      errorReason?: string;
      documentCandidatesFound?: number;
      externalSourceCandidatesFound?: number;
      boardContactFindingsFound?: number;
    },
  ): Promise<void> {
    await this.prisma.bulkDiscoveryRunItem.update({
      where: { id: itemId },
      data: {
        status,
        completedAt: new Date(),
        errorReason: fields.errorReason ?? null,
        documentCandidatesFound: fields.documentCandidatesFound ?? 0,
        externalSourceCandidatesFound:
          fields.externalSourceCandidatesFound ?? 0,
        boardContactFindingsFound: fields.boardContactFindingsFound ?? 0,
      },
    });

    const delta: CounterDelta = {
      documentCandidatesFound: fields.documentCandidatesFound ?? 0,
      externalSourceCandidatesFound: fields.externalSourceCandidatesFound ?? 0,
      boardContactFindingsFound: fields.boardContactFindingsFound ?? 0,
    };
    if (status === 'COMPLETED') delta.completed = 1;
    if (status === 'FAILED') delta.failed = 1;
    if (status === 'SKIPPED') delta.skipped = 1;

    await this.prisma.bulkDiscoveryRun.update({
      where: { id: runId },
      data: {
        completedCount: { increment: delta.completed ?? 0 },
        failedCount: { increment: delta.failed ?? 0 },
        skippedCount: { increment: delta.skipped ?? 0 },
        pendingCount: { decrement: 1 },
        documentCandidatesFound: {
          increment: delta.documentCandidatesFound ?? 0,
        },
        externalSourceCandidatesFound: {
          increment: delta.externalSourceCandidatesFound ?? 0,
        },
        boardContactFindingsFound: {
          increment: delta.boardContactFindingsFound ?? 0,
        },
      },
    });
  }

  private async finalizeRun(runId: string): Promise<void> {
    const run = await this.prisma.bulkDiscoveryRun.findUniqueOrThrow({
      where: { id: runId },
      include: { items: { select: { status: true } } },
    });
    const stillPending = run.items.some((i) => i.status === 'PENDING');
    const anyFailed = run.items.some((i) => i.status === 'FAILED');

    let status: BulkDiscoveryRunStatus;
    if (run.cancelRequestedAt && stillPending) {
      status = 'CANCELLED';
    } else if (stillPending) {
      status = 'PARTIAL';
    } else if (anyFailed) {
      status = 'PARTIAL';
    } else {
      status = 'COMPLETED';
    }

    await this.prisma.bulkDiscoveryRun.update({
      where: { id: runId },
      data: { status, completedAt: new Date() },
    });
  }
}
