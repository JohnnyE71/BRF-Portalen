import { Controller, Get } from '@nestjs/common';
import { BolagsverketStatusService } from './bolagsverket-status.service';

/** Registeromfattande, READ-ONLY statussammanfattning för dashboardpanelen (BRF-005D). */
@Controller('bolagsverket')
export class BolagsverketStatusController {
  constructor(private readonly statusService: BolagsverketStatusService) {}

  @Get('status')
  getStatus() {
    return this.statusService.getSummary();
  }
}
