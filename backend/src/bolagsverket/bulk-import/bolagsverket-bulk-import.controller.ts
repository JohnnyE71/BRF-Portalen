import { Controller, Get, Post } from '@nestjs/common';
import { BolagsverketBulkImportService } from './bolagsverket-bulk-import.service';

/**
 * Registeromfattande endpoints för massimport av Bolagsverket-snapshots
 * (BRF-005C). Skiljs medvetet från `bolagsverket/bulk-check` (som numera
 * bara läser redan importerade snapshots, utan nätverksanrop). Rör ALDRIG
 * Brf-fält - se BolagsverketBulkImportService.
 */
@Controller('bolagsverket')
export class BolagsverketBulkImportController {
  constructor(
    private readonly bulkImportService: BolagsverketBulkImportService,
  ) {}

  /** Startar en massimport i bakgrunden mot HELA registret. Ingen apply/skrivning till Brf sker. */
  @Post('bulk-import')
  start() {
    return this.bulkImportService.start();
  }

  @Get('bulk-import/latest')
  latest() {
    return this.bulkImportService.getLatest();
  }
}
