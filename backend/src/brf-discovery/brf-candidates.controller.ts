import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { BrfCandidateService } from './brf-candidate.service';
import {
  BatchApproveBrfCandidatesDto,
  BatchPromoteBrfCandidatesDto,
  BulkEligibilityQueryDto,
  ListBrfCandidatesDto,
  MarkDuplicateBrfCandidateDto,
  RejectBrfCandidateDto,
  StartBulkApprovalDto,
} from './dto/population-discovery.dto';

/**
 * BRF-019B: central, sidoöverskridande granskningskö för BrfCandidate -
 * samma UX-mönster som DocumentDiscoveryController/
 * ExternalSourceCandidatesReviewController (BRF-016/018). Godkännande
 * skapar ALDRIG en Brf (§31) - se BrfCandidateService.approve(). Den enda
 * åtgärd som skapar/länkar en Brf är den separata, explicita
 * BRF-021A-åtgärden promote() nedan.
 */
@Controller('brf-candidates')
export class BrfCandidatesController {
  constructor(private readonly service: BrfCandidateService) {}

  @Get()
  list(@Query() query: ListBrfCandidatesDto) {
    return this.service.list(query);
  }

  @Get('summary')
  summary() {
    return this.service.getSummary();
  }

  /**
   * BRF-024B DEL 6/7: batchgodkännande - server-sidig omvalidering per
   * kandidat (frontend-urvalet litas aldrig på). Registrerad FÖRE
   * `:id/...`-rutterna nedan/`:id` (samma lärdom som ScbCoverageController:
   * "global" måste registreras före ":municipalityCode") även om
   * segmentantalet redan skiljer dem åt (`batch-approve` är ETT segment,
   * `:id/approve` är TVÅ) - explicit ordning för tydlighetens skull.
   */
  @Post('batch-approve')
  batchApprove(@Body() dto: BatchApproveBrfCandidatesDto) {
    return this.service.batchApprove(dto.candidateIds);
  }

  /**
   * BRF-024B DEL 10/13: kontrollerad batch-wrapper runt den OFÖRÄNDRADE
   * promote() (BRF-021A) - se BrfCandidateService.batchPromote().
   */
  @Post('batch-promote')
  batchPromote(@Body() dto: BatchPromoteBrfCandidatesDto) {
    return this.service.batchPromote(dto.candidateIds);
  }

  /**
   * BRF-054 DEL 1-3: read-only förhandsvisning - beräknar
   * bulkApprovalEligible/blockReason över HELA det filtrerade urvalet
   * (samma filter som list()) och returnerar vilka kandidat-ID:n som är
   * "Markera säkra kandidater"-urvalet. Skriver ALDRIG något.
   */
  @Get('bulk-eligibility')
  bulkEligibility(@Query() query: BulkEligibilityQueryDto) {
    return this.service.computeBulkEligibility(query);
  }

  /**
   * BRF-054 DEL 5/9: startar ett asynkront, jobbstatusspårat
   * bulk-godkännande (approve()+promote() per kandidat, samma
   * fire-and-forget-mönster som BRF-053). Frontend skickar ENDAST
   * kandidat-ID:n - backend omvaliderar varje kandidat direkt före dess
   * faktiska promotion (DEL 7).
   */
  @Post('bulk-approval')
  startBulkApproval(@Body() dto: StartBulkApprovalDto) {
    return this.service.startBulkApproval(dto.candidateIds);
  }

  @Get('bulk-approval/runs/latest')
  getLatestBulkApprovalRun() {
    return this.service.getLatestBulkApprovalRun();
  }

  @Get('bulk-approval/runs/:runId')
  getBulkApprovalRun(@Param('runId') runId: string) {
    return this.service.getBulkApprovalRun(runId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Post(':id/approve')
  approve(@Param('id') id: string) {
    return this.service.approve(id);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectBrfCandidateDto) {
    return this.service.reject(id, dto.reason);
  }

  @Post(':id/duplicate')
  markDuplicate(
    @Param('id') id: string,
    @Body() dto: MarkDuplicateBrfCandidateDto,
  ) {
    return this.service.markDuplicate(id, dto.linkedBrfId);
  }

  /**
   * BRF-021A: skapar (eller länkar till en redan befintlig) Brf FRÅN en
   * godkänd, Bolagsverket-verifierad kandidat. SEPARAT från approve() -
   * en människas godkännande och den faktiska BRF-skapelsen är två olika
   * steg (se BrfCandidateService.promote()).
   */
  @Post(':id/promote')
  promote(@Param('id') id: string) {
    return this.service.promote(id);
  }
}
