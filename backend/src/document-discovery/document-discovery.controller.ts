import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { DocumentDiscoveryService } from './document-discovery.service';
import { ListDocumentCandidatesDto } from './dto/list-document-candidates.dto';
import { RejectDocumentCandidateDto } from './dto/reject-document-candidate.dto';

/**
 * Central granskningskö för dokumentkandidater ("Dokument →
 * Dokumentkandidater" i frontend), oavsett vilken BRF de tillhör.
 */
@Controller('document-candidates')
export class DocumentDiscoveryController {
  constructor(private readonly discoveryService: DocumentDiscoveryService) {}

  @Get()
  list(@Query() query: ListDocumentCandidatesDto) {
    return this.discoveryService.listCandidates(query);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.discoveryService.findOne(id);
  }

  @Post(':id/approve')
  approve(@Param('id') id: string) {
    return this.discoveryService.approveAndImport(id);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectDocumentCandidateDto) {
    return this.discoveryService.reject(id, undefined, dto.reason);
  }
}
