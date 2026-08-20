import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { DocumentsService } from './documents.service';
import { ListDocumentsDto } from './dto/list-documents.dto';
import { UpdateDocumentDto } from './dto/update-document.dto';
import { SearchDocumentTextDto } from './dto/search-document-text.dto';

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Get()
  list(@Query() query: ListDocumentsDto) {
    return this.documentsService.list(query);
  }

  @Get('search-text')
  searchText(@Query() query: SearchDocumentTextDto) {
    return this.documentsService.searchText(query);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.documentsService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateDocumentDto) {
    return this.documentsService.update(id, dto);
  }

  @Post(':id/reextract')
  reextract(@Param('id') id: string) {
    return this.documentsService.reextract(id);
  }

  @Get(':id/file')
  async getFile(@Param('id') id: string) {
    const { stream, document } =
      await this.documentsService.getFileForStreaming(id);
    if (!stream) {
      throw new NotFoundException();
    }
    return new StreamableFile(stream, {
      type: 'application/pdf',
      disposition: `inline; filename="${encodeURIComponent(document.originalFileName)}"`,
    });
  }
}
