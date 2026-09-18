import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { MAX_PDF_SIZE_BYTES } from '../documents/pdf/pdf-validation';
import { MulterExceptionFilter } from '../documents/multer-exception.filter';
import { DocumentInboxService } from './document-inbox.service';
import { decodeMulterOriginalName } from './multer-filename';
import {
  CancelInboxPreviewDto,
  CommitInboxImportDto,
  ListInboxDto,
  RejectInboxCandidateDto,
} from './dto/document-inbox.dto';

/**
 * BRF-113/113A - Dokumentinkorgen.
 *
 * Separata handlingar, separata endpoints:
 *   POST :id/preview        - tar emot en LOKAL FIL (multipart). Ingen URL-
 *                             parameter finns och ingen server-hämtning sker.
 *   POST :id/fetch-preview  - BRF-113A §9: servern hämtar EXAKT kandidatens
 *                             redan lagrade URL, ENDAST när fetchStatus är
 *                             ALLOWED. Ingen URL i requesten.
 *   POST :id/commit         - explicit godkännande med serverns preview-id.
 *   POST :id/cancel         - avbryt: buffert släpps, audit CANCELLED.
 *   GET  :id/attempts       - audit (aldrig binärdata).
 *   POST :id/reject         - granskningsutfall.
 *
 * Det finns avsiktligt INGEN endpoint som tar en URL från klienten och
 * hämtar den - "Öppna original" är en länk i användarens webbläsare.
 */
@Controller('document-inbox')
export class DocumentInboxController {
  constructor(private readonly inbox: DocumentInboxService) {}

  @Get()
  list(@Query() query: ListInboxDto) {
    return this.inbox.list({
      page: query.page,
      pageSize: query.pageSize,
      brfId: query.brfId,
      candidateId: query.candidateId,
      fiscalYear: query.fiscalYear,
      municipality: query.municipality,
      sourceKind: query.sourceKind,
      provider: query.provider,
      state: query.state,
      documentType: query.documentType,
      onlyNotImported: query.onlyNotImported,
      onlyFetchBlocked: query.onlyFetchBlocked,
      search: query.search,
    });
  }

  @Get(':candidateId')
  get(@Param('candidateId') candidateId: string) {
    return this.inbox.getTaskForCandidate(candidateId);
  }

  @Get(':candidateId/attempts')
  attempts(@Param('candidateId') candidateId: string) {
    return this.inbox.listAttempts(candidateId);
  }

  @Post(':candidateId/preview')
  @UseFilters(MulterExceptionFilter)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_PDF_SIZE_BYTES },
    }),
  )
  preview(
    @Param('candidateId') candidateId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.inbox.uploadPreview(
      candidateId,
      file
        ? {
            buffer: file.buffer,
            mimetype: file.mimetype,
            originalname: decodeMulterOriginalName(file.originalname),
          }
        : undefined,
    );
  }

  /** BRF-113B §13: PDF-bytes ur den giltiga previewen - för visuell kontroll före commit. */
  @Get(':candidateId/preview/:previewId/file')
  previewFile(
    @Param('candidateId') candidateId: string,
    @Param('previewId') previewId: string,
    @Res() res: Response,
  ) {
    const f = this.inbox.getPreviewFile(candidateId, previewId);
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader(
      'Content-Disposition',
      "inline; filename*=UTF-8''" + encodeURIComponent(f.fileName),
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.buffer);
  }

  /** BRF-113B §15: robots-only-kontroll (ett anrop, aldrig PDF:en) så att rätt åtgärd kan visas direkt. */
  @Post(':candidateId/check-fetch-status')
  checkFetchStatus(@Param('candidateId') candidateId: string) {
    return this.inbox.checkFetchStatus(candidateId);
  }

  @Post(':candidateId/fetch-preview')
  fetchPreview(@Param('candidateId') candidateId: string) {
    return this.inbox.fetchPreview(candidateId);
  }

  @Post(':candidateId/commit')
  commit(
    @Param('candidateId') candidateId: string,
    @Body() dto: CommitInboxImportDto,
  ) {
    return this.inbox.commit(candidateId, dto.previewId, dto.reviewerUserId);
  }

  @Post(':candidateId/cancel')
  cancel(
    @Param('candidateId') candidateId: string,
    @Body() dto: CancelInboxPreviewDto,
  ) {
    return this.inbox.cancel(candidateId, {
      previewId: dto.previewId,
      attemptId: dto.attemptId,
    });
  }

  @Post(':candidateId/reject')
  reject(
    @Param('candidateId') candidateId: string,
    @Body() dto: RejectInboxCandidateDto,
  ) {
    return this.inbox.reject(
      candidateId,
      dto.outcome,
      dto.note,
      dto.reviewerUserId,
    );
  }
}
