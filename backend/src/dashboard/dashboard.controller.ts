import { Controller, Get, Query } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { DashboardService } from './dashboard.service';

export class GetDashboardOverviewDto {
  @IsOptional()
  @IsString()
  municipalityCode?: string;
}

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('summary')
  getSummary() {
    return this.dashboardService.getSummary();
  }

  /**
   * BRF-UI-DASHBOARD DEL 21: EN aggregerad, read-only endpoint för den nya
   * `/dashboard`-sidan - `municipalityCode` valfritt (utelämnad = "Alla
   * kommuner"). Gör ALDRIG ett SCB-anrop eller någon mutation.
   */
  @Get('overview')
  getOverview(@Query() query: GetDashboardOverviewDto) {
    return this.dashboardService.getOverview(query.municipalityCode);
  }

  /**
   * BRF-088 DEL 8: read-only granskningslista över verifierat inaktiva
   * BRF (`classifyBrfActivity()===VERIFIED_INACTIVE`). Ingen delete-/
   * bulk-clean-funktion finns eller får läggas till här (DEL 10).
   */
  @Get('inactive-brfs')
  getInactiveBrfs() {
    return this.dashboardService.getInactiveBrfs();
  }
}
