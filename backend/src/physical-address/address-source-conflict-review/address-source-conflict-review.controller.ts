import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AddressSourceConflictReviewService } from './address-source-conflict-review.service';

/**
 * BRF-145 — REST-API för adresskällkonflikt-granskningskön, samma mönster
 * som BRF-133s `physical-identity-reviews`:
 *
 *   GET  /address-source-conflict-reviews             filter+pagination (kölista)
 *   GET  /address-source-conflict-reviews/:id          full detalj + audit-historik
 *   GET  /address-source-conflict-reviews/brf/:brfId   alla objekt för EN förening
 *   POST /address-source-conflict-reviews/:id/use-brf-source-address
 *   POST /address-source-conflict-reviews/:id/use-bolagsverket-source-address
 *   POST /address-source-conflict-reviews/:id/keep-unresolved
 *
 * Ingen GET-väg kan någonsin utlösa ett beslut. Inget POST-beslut skriver
 * någonsin `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding` eller sätter
 * VERIFIED (STEG 16 - se service-moduldoc).
 */
export class ListAddressSourceConflictReviewsQueryDto {
  @IsOptional()
  @IsIn(['OPEN', 'RESOLVED', 'STALE', 'SUPERSEDED'])
  status?: 'OPEN' | 'RESOLVED' | 'STALE' | 'SUPERSEDED';
  @IsOptional() @IsString() municipality?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class AddressSourceConflictDecisionDto {
  @IsString() @MinLength(1) @MaxLength(128) reviewVersion!: string;
  @IsString() @MinLength(1) @MaxLength(2000) decisionNote!: string;
  @IsOptional() @IsString() @MaxLength(64) decidedById?: string;
}

@Controller('address-source-conflict-reviews')
export class AddressSourceConflictReviewController {
  constructor(private readonly service: AddressSourceConflictReviewService) {}

  @Get()
  list(@Query() query: ListAddressSourceConflictReviewsQueryDto) {
    return this.service.listReviews({
      status: query.status,
      municipality: query.municipality,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('brf/:brfId')
  listForBrf(@Param('brfId') brfId: string) {
    return this.service.getReviewsForBrf(brfId);
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.service.getReviewDetail(id);
  }

  @Post(':id/use-brf-source-address')
  useBrfSourceAddress(
    @Param('id') id: string,
    @Body() dto: AddressSourceConflictDecisionDto,
  ) {
    return this.service.useBrfSourceAddress(id, dto);
  }

  @Post(':id/use-bolagsverket-source-address')
  useBolagsverketSourceAddress(
    @Param('id') id: string,
    @Body() dto: AddressSourceConflictDecisionDto,
  ) {
    return this.service.useBolagsverketSourceAddress(id, dto);
  }

  @Post(':id/keep-unresolved')
  keepUnresolved(
    @Param('id') id: string,
    @Body() dto: AddressSourceConflictDecisionDto,
  ) {
    return this.service.keepUnresolved(id, dto);
  }
}
