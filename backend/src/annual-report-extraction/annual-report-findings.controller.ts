import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { AnnualReportFindingsService } from './annual-report-findings.service';
import { ReviewFindingDto } from './dto/review-finding.dto';
import { ApplyFindingDto } from './dto/apply-finding.dto';

/**
 * BRF-036 DEL 5-13: read-only API för BRF-detaljsidans
 * årsredovisningsgranskning - se annual-report-findings.service.ts för
 * arkitekturmotivering (varför detta är EN EGEN, liten controller och inte
 * en utökning av /tv-broadband-findings).
 */
@Controller('annual-report-findings')
export class AnnualReportFindingsController {
  constructor(private readonly service: AnnualReportFindingsService) {}

  @Get('years')
  async years(@Query('brfId') brfId: string) {
    if (!brfId) throw new BadRequestException('brfId krävs.');
    const fiscalYears = await this.service.listAvailableFiscalYears(brfId);
    return { fiscalYears };
  }

  @Get('summary')
  async summary(
    @Query('brfId') brfId: string,
    @Query('fiscalYear') fiscalYear: string,
  ) {
    if (!brfId) throw new BadRequestException('brfId krävs.');
    const year = Number(fiscalYear);
    if (!fiscalYear || Number.isNaN(year)) {
      throw new BadRequestException('fiscalYear krävs och måste vara ett tal.');
    }
    return this.service.getSummary(brfId, year);
  }

  /**
   * BRF-039 DEL 11: EN liten, typad endpoint - `ReviewFindingDto` validerar
   * (via `@IsIn`) att `action` ENDAST kan vara approve/reject/correct innan
   * servicelogiken ens nås. Ingen `reviewerUserId` skickas ännu (`Autentisering:
   * INTE implementerad`) - servicen lämnar då granskarfältet null, aldrig fejkat.
   */
  @Patch(':id/review')
  async review(@Param('id') id: string, @Body() dto: ReviewFindingDto) {
    return this.service.reviewFinding(id, dto);
  }

  /**
   * BRF-040 DEL 9: frontend skickar ENDAST ett fältnamn (`ApplyFindingDto`),
   * ALDRIG ett värde - servern läser och validerar allt självständigt
   * (status/target-eligibility/konflikt/precedence, se
   * AnnualReportFindingsService.applyFinding). Ingen `appliedByUserId`
   * skickas ännu (`Autentisering: INTE implementerad`).
   */
  @Post(':id/apply')
  async apply(@Param('id') id: string, @Body() dto: ApplyFindingDto) {
    return this.service.applyFinding(id, dto);
  }
}
