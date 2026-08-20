import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { BrfBolagsverketCompareService } from './brf-bolagsverket-compare.service';
import { BrfBolagsverketApplyService } from '../apply/brf-bolagsverket-apply.service';
import { ApplyBolagsverketFieldsDto } from '../apply/apply-bolagsverket-fields.dto';

@Controller('brfs/:brfId/bolagsverket')
export class BrfBolagsverketController {
  constructor(
    private readonly compareService: BrfBolagsverketCompareService,
    private readonly applyService: BrfBolagsverketApplyService,
  ) {}

  /**
   * READ-ONLY och GÖR INGET NÄTVERKSANROP (BRF-005C) - jämför bara lokal Brf
   * mot den redan importerade Bolagsverket-snapshoten. Skriver INGET till
   * Brf; skriver bara kontrollhistorik (BolagsverketCheckResult) om en
   * snapshot faktiskt finns.
   */
  @Get('compare')
  compare(@Param('brfId') brfId: string) {
    return this.compareService.compare(brfId);
  }

  /**
   * Det enda stället en NY hämtning från Bolagsverket triggas från denna
   * BRF:s dialog ("Uppdatera från Bolagsverket") - hämtar en färsk snapshot
   * och returnerar den uppdaterade jämförelsen. Skriver INGET till Brf.
   */
  @Post('refresh')
  refresh(@Param('brfId') brfId: string) {
    return this.compareService.refresh(brfId);
  }

  /**
   * Skriver ENDAST de fält som anges i `dto.fields` (allowlist-validerad
   * fältnamnslista, ALDRIG värden från klienten - se
   * BrfBolagsverketApplyService för säkerhetsprincipen och transaktionen).
   */
  @Post('apply')
  apply(
    @Param('brfId') brfId: string,
    @Body() dto: ApplyBolagsverketFieldsDto,
  ) {
    return this.applyService.apply(brfId, dto.fields);
  }
}
