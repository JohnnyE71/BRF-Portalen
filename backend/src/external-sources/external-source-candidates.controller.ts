import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ExternalSourcesService } from './external-sources.service';
import { RejectExternalSourceCandidateDto } from './dto/reject-external-source-candidate.dto';

/** Id-skopade granskningsåtgärder för en enskild källkandidat. */
@Controller('external-source-candidates')
export class ExternalSourceCandidatesController {
  constructor(private readonly service: ExternalSourcesService) {}

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Post(':id/approve')
  approve(@Param('id') id: string) {
    return this.service.approveAndCrawl(id);
  }

  @Post(':id/reject')
  reject(
    @Param('id') id: string,
    @Body() dto: RejectExternalSourceCandidateDto,
  ) {
    return this.service.reject(id, undefined, dto.reason);
  }

  @Post(':id/recrawl')
  recrawl(@Param('id') id: string) {
    return this.service.recrawl(id);
  }
}
