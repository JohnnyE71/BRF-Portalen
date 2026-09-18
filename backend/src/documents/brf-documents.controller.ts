import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { DocumentsService } from './documents.service';
import { UploadDocumentDto } from './dto/upload-document.dto';
import { MulterExceptionFilter } from './multer-exception.filter';
import { MAX_PDF_SIZE_BYTES } from './pdf/pdf-validation';
import { decodeMulterOriginalName } from '../document-inbox/multer-filename';

@Controller('brfs/:brfId/documents')
export class BrfDocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Get()
  listForBrf(@Param('brfId') brfId: string) {
    return this.documentsService.listForBrf(brfId);
  }

  @Post()
  @UseFilters(MulterExceptionFilter)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_PDF_SIZE_BYTES },
    }),
  )
  upload(
    @Param('brfId') brfId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: UploadDocumentDto,
  ) {
    // BRF-113B §24: samma latin1->UTF-8-avkodning som dokumentinkorgen
    // (BRF-113A). Filnamnet är aldrig identitet, men ska återges korrekt.
    return this.documentsService.uploadDocument(
      brfId,
      file
        ? { ...file, originalname: decodeMulterOriginalName(file.originalname) }
        : file,
      dto,
    );
  }
}
