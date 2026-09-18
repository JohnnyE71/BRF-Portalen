import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { WorkQueueService } from './work-queue.service';
import { WorkQueueExecutorService } from './work-queue-executor.service';
import { ListWorkQueueDto } from './dto/list-work-queue.dto';
import { CreateWorkItemDto } from './dto/create-work-item.dto';
import { CreateWorkItemsBatchDto } from './dto/create-work-items-batch.dto';
import { StartWorkItemsBatchDto } from './dto/start-work-items-batch.dto';

/**
 * BRF-022A/BRF-022B: den kontrollerade arbetskön. `list`/`createBatch`/
 * `cancel`/`create` skapar/hanterar ENDAST köposter (BRF-022A, exekverar
 * inget). `start`/`startBatch`/`retry` (BRF-022B) är de ENDA endpoints som
 * faktiskt kan trigga exekvering - och bara för de tre vitlistade
 * action-typerna (se WorkQueueExecutorService.EXECUTABLE_ACTION_TYPES).
 */
@Controller('work-queue')
export class WorkQueueController {
  constructor(
    private readonly service: WorkQueueService,
    private readonly executor: WorkQueueExecutorService,
  ) {}

  @Get()
  list(@Query() query: ListWorkQueueDto) {
    return this.service.list(query);
  }

  @Get('summary')
  getSummary() {
    return this.service.getSummary();
  }

  // DEL 12/13: skapar arbetsposter för FLERA BRF:er (multi-select på /brfs).
  @Post('batch')
  createBatch(@Body() dto: CreateWorkItemsBatchDto) {
    return this.service.createBatch(dto.brfIds, {
      actionType: dto.actionType,
      priority: dto.priority,
    });
  }

  // BRF-022B DEL 12: "Starta valda" - sekventiell exekvering (max concurrency 1).
  @Post('batch-start')
  startBatch(@Body() dto: StartWorkItemsBatchDto) {
    return this.executor.startBatch(dto.ids);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.service.cancel(id);
  }

  // BRF-022B DEL 11: explicit, bekräftad start av EN väntande arbetspost.
  @Post(':id/start')
  start(@Param('id') id: string) {
    return this.executor.start(id);
  }

  // BRF-022B DEL 17: skapar en NY post från en misslyckad - historik bevaras.
  @Post(':id/retry')
  retry(@Param('id') id: string) {
    return this.service.retry(id);
  }

  // Skapar EN arbetspost för en enskild BRF (BRF-detaljsidan, DEL 19).
  @Post()
  create(@Body() dto: CreateWorkItemDto) {
    return this.service.create(dto.brfId, {
      actionType: dto.actionType,
      priority: dto.priority,
    });
  }
}
