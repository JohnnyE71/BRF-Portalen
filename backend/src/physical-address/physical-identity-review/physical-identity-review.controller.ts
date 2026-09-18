import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  PhysicalIdentityReviewClassification,
  PhysicalIdentityReviewStatus,
  PhysicalIdentityReviewVerificationMode,
} from '../../../generated/prisma/client';
import { PhysicalIdentityReviewService } from './physical-identity-review.service';

/**
 * BRF-133 STEG 8 — REST-API för granskningskön.
 *
 *   GET  /physical-identity-reviews                filter+pagination (kölista)
 *   GET  /physical-identity-reviews/:id             full detalj (aktuell/föreslagen snapshot, audit-historik)
 *   GET  /physical-identity-reviews/brf/:brfId      alla objekt för EN förening (BRF-detaljsidans panel)
 *   POST /physical-identity-reviews/:id/approve     APPROVE_PROPOSED
 *   POST /physical-identity-reviews/:id/reject      KEEP_CURRENT
 *   POST /physical-identity-reviews/:id/defer       DEFER
 *
 * Ingen GET-väg kan någonsin utlösa en skarp resolution (STEG 8, sista raden).
 */
export class ListReviewItemsQueryDto {
  @IsOptional() @IsString() status?: PhysicalIdentityReviewStatus;
  @IsOptional()
  @IsString()
  classification?: PhysicalIdentityReviewClassification;
  @IsOptional()
  @IsString()
  verificationMode?: PhysicalIdentityReviewVerificationMode;
  @IsOptional() @IsString() brfId?: string;
  @IsOptional() @IsString() municipality?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class ReviewDecisionDto {
  @IsString() @MinLength(1) @MaxLength(128) reviewVersion!: string;
  @IsString() @MinLength(1) @MaxLength(2000) decisionNote!: string;
  @IsOptional() @IsString() @MaxLength(64) decidedById?: string;
}

@Controller('physical-identity-reviews')
export class PhysicalIdentityReviewController {
  constructor(private readonly service: PhysicalIdentityReviewService) {}

  @Get()
  list(@Query() query: ListReviewItemsQueryDto) {
    return this.service.listReviewItems({
      filter: {
        status: query.status,
        classification: query.classification,
        verificationMode: query.verificationMode,
        brfId: query.brfId,
        municipality: query.municipality,
      },
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('brf/:brfId')
  listForBrf(@Param('brfId') brfId: string) {
    return this.service.getReviewItemsForBrf(brfId);
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.service.getReviewItemDetail(id);
  }

  @Post(':id/approve')
  approve(@Param('id') id: string, @Body() dto: ReviewDecisionDto) {
    return this.service.approve(id, dto);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: ReviewDecisionDto) {
    return this.service.keepCurrent(id, dto);
  }

  @Post(':id/defer')
  defer(@Param('id') id: string, @Body() dto: ReviewDecisionDto) {
    return this.service.defer(id, dto);
  }
}
