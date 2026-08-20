import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { BulkDiscoveryService } from './bulk-discovery.service';
import {
  BulkDiscoverySelectionDto,
  StartBulkDiscoveryDto,
} from './dto/start-bulk-discovery.dto';
import { ListBulkDiscoveryRunsDto } from './dto/list-bulk-discovery.dto';

/**
 * BRF-017 §19. Route-prefix `discovery/bulk` (inte under `/brfs/:brfId/...`
 * som de befintliga per-BRF-discovery-endpointsen) eftersom en bulk-run
 * uttryckligen INTE hör till en enskild BRF, utan till valfritt många.
 */
@Controller('discovery/bulk')
export class BulkDiscoveryController {
  constructor(private readonly service: BulkDiscoveryService) {}

  @Post('preview')
  preview(@Body() dto: BulkDiscoverySelectionDto) {
    return this.service.preview(dto);
  }

  @Post()
  start(@Body() dto: StartBulkDiscoveryDto) {
    return this.service.start(dto);
  }

  @Get()
  list(@Query() query: ListBulkDiscoveryRunsDto) {
    return this.service.list(query);
  }

  @Get(':id')
  getOne(@Param('id') id: string) {
    return this.service.getOne(id);
  }

  @Post(':id/resume')
  resume(@Param('id') id: string) {
    return this.service.resume(id);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.service.cancel(id);
  }
}
