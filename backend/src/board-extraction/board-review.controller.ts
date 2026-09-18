import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { BoardRole } from '../../generated/prisma/client';
import { BoardObservationService } from './board-observation.service';

/**
 * BRF-114 - styrelseobservationer och granskning.
 *
 *   POST /documents/:id/board-observations/run   extraktion -> ExtractedFinding (aldrig BoardMember)
 *   GET  /documents/:id/board-observations        granskning för exakt detta dokument
 *   GET  /brfs/:brfId/board-review                årspolicyvald granskning ("Aktuellast verifierade styrelse")
 *   POST /brfs/:brfId/board-review/apply          explicit, server-låst godkännande
 *
 * Servern äger kontexten: payloaden kan bara peka på det dokument
 * granskningen avser och på observationer som tillhör det. Ingen radering.
 */

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

class BoardOverrideDto {
  @IsString() @MaxLength(64) findingId!: string;
  @IsOptional() @IsEnum(BoardRole) role?: BoardRole;
  @IsOptional() @IsString() @MaxLength(200) approvedName?: string;
  /**
   * BRF-139A - explicit korrigering av den extraherade styrelseperioden.
   * `null` rensar ett felaktigt extraherat datum (skiljs från "fältet
   * utelämnat" - se `BoardObservationService.apply()`s `in`-kontroll).
   * `@IsOptional()` hoppar över `@Matches()`-kontrollen för både `null` och
   * utelämnat fält - endast en FAKTISKT satt, ogiltig sträng avvisas.
   */
  @IsOptional() @Matches(DATE_ONLY_PATTERN) startDate?: string | null;
  @IsOptional() @Matches(DATE_ONLY_PATTERN) endDate?: string | null;
  @IsOptional() @IsString() @MaxLength(300) note?: string | null;
}

export class ApplyBoardReviewDto {
  @IsString() @MaxLength(64) documentId!: string;
  /** §16: granskningsversionen klienten såg (från GET board-review). */
  @IsString() @MaxLength(64) reviewVersion!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  findingIds!: string[];
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BoardOverrideDto)
  overrides?: BoardOverrideDto[];
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
  @IsOptional() @IsString() @MaxLength(64) reviewerUserId?: string;
}

@Controller()
export class BoardReviewController {
  constructor(private readonly service: BoardObservationService) {}

  @Post('documents/:documentId/board-observations/run')
  run(@Param('documentId') documentId: string) {
    return this.service.runForDocument(documentId);
  }

  @Get('documents/:documentId/board-observations')
  forDocument(@Param('documentId') documentId: string) {
    return this.service.getReviewForDocument(documentId);
  }

  @Get('brfs/:brfId/board-review')
  forBrf(@Param('brfId') brfId: string) {
    return this.service.getReviewForBrf(brfId);
  }

  @Post('brfs/:brfId/board-review/apply')
  apply(@Param('brfId') brfId: string, @Body() dto: ApplyBoardReviewDto) {
    return this.service.apply(brfId, dto);
  }
}
