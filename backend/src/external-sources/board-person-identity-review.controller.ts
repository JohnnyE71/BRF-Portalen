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
import { BoardPersonIdentityReviewService } from './board-person-identity-review.service';

/**
 * BRF-145 (Board Person Identity Review) STEG 10 — REST-API, samma mönster
 * som AddressSourceConflictReviewController:
 *
 *   GET  /board-person-identity-reviews             filter+pagination (kölista)
 *   GET  /board-person-identity-reviews/:id          full detalj + audit-historik
 *   GET  /board-person-identity-reviews/brf/:brfId   alla objekt för EN förening
 *   POST /board-person-identity-reviews/:id/same-person
 *   POST /board-person-identity-reviews/:id/different-persons
 *   POST /board-person-identity-reviews/:id/keep-separate-unresolved
 *   POST /board-person-identity-reviews/:id/reject-review
 *   POST /board-person-identity-reviews/:id/apply    (SEPARAT från beslutet - STEG 10/11)
 *
 * Ingen GET-väg kan utlösa ett beslut eller en apply. `same-person` sätter
 * ENDAST status → PENDING_APPLY - `BoardMember.personKey` skrivs uteslutande
 * av `apply`, som kör sina EGNA, fristående guards (STEG 11).
 */
export class ListBoardPersonIdentityReviewsQueryDto {
  @IsOptional()
  @IsIn(['OPEN', 'PENDING_APPLY', 'RESOLVED', 'STALE', 'SUPERSEDED'])
  status?: 'OPEN' | 'PENDING_APPLY' | 'RESOLVED' | 'STALE' | 'SUPERSEDED';
  @IsOptional() @IsString() brfId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class BoardPersonIdentityDecisionDto {
  @IsString() @MinLength(1) @MaxLength(128) reviewVersion!: string;
  @IsString() @MinLength(1) @MaxLength(2000) decisionNote!: string;
  @IsOptional() @IsString() @MaxLength(64) decidedById?: string;
}

export class BoardPersonIdentityApplyDto {
  @IsString() @MinLength(1) @MaxLength(128) reviewVersion!: string;
  @IsOptional() @IsString() @MaxLength(64) appliedById?: string;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

@Controller('board-person-identity-reviews')
export class BoardPersonIdentityReviewController {
  constructor(private readonly service: BoardPersonIdentityReviewService) {}

  @Get()
  list(@Query() query: ListBoardPersonIdentityReviewsQueryDto) {
    return this.service.listReviews({
      status: query.status,
      brfId: query.brfId,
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

  @Post(':id/same-person')
  samePerson(
    @Param('id') id: string,
    @Body() dto: BoardPersonIdentityDecisionDto,
  ) {
    return this.service.decideSamePerson(id, dto);
  }

  @Post(':id/different-persons')
  differentPersons(
    @Param('id') id: string,
    @Body() dto: BoardPersonIdentityDecisionDto,
  ) {
    return this.service.decideDifferentPersons(id, dto);
  }

  @Post(':id/keep-separate-unresolved')
  keepSeparateUnresolved(
    @Param('id') id: string,
    @Body() dto: BoardPersonIdentityDecisionDto,
  ) {
    return this.service.decideKeepSeparateUnresolved(id, dto);
  }

  @Post(':id/reject-review')
  rejectReview(
    @Param('id') id: string,
    @Body() dto: BoardPersonIdentityDecisionDto,
  ) {
    return this.service.decideRejectReview(id, dto);
  }

  @Post(':id/apply')
  apply(@Param('id') id: string, @Body() dto: BoardPersonIdentityApplyDto) {
    return this.service.apply(id, dto);
  }
}
