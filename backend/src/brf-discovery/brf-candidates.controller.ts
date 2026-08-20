import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { BrfCandidateService } from './brf-candidate.service';
import {
  ListBrfCandidatesDto,
  MarkDuplicateBrfCandidateDto,
  RejectBrfCandidateDto,
} from './dto/population-discovery.dto';

/**
 * BRF-019B: central, sidoöverskridande granskningskö för BrfCandidate -
 * samma UX-mönster som DocumentDiscoveryController/
 * ExternalSourceCandidatesReviewController (BRF-016/018). Godkännande
 * skapar ALDRIG en Brf (§31) - se BrfCandidateService.approve().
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
}
