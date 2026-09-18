import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  PhysicalIdentityExceptionDecision,
  PhysicalIdentityExceptionReason,
} from '../../../generated/prisma/client';
import { PhysicalIdentityExceptionService } from './physical-identity-exception.service';

/**
 * BRF-129 — granskningsflöde för fysiska identitetsundantag
 * (AMBIGUOUS/NO_MATCH/CONFLICT/m.fl. från `PropertyDesignationLookup`).
 *
 *   GET  /physical-identity-exceptions                                  inventeringslista (STEG 2)
 *   GET  /physical-identity-exceptions/:brfId/:normalizedDesignation     full kontext (STEG 2)
 *   POST /physical-identity-exceptions/:brfId/:normalizedDesignation/decision   granskningsbeslut (STEG 6/7)
 *
 * `normalizedDesignation` kan innehålla mellanslag/kolon - skickas
 * URL-encoded av klienten, avkodas automatiskt av Nest/Express route-parsern.
 */
export class SubmitExceptionDecisionDto {
  @IsString() @MinLength(1) @MaxLength(128) reviewVersion!: string;
  @IsEnum(PhysicalIdentityExceptionDecision)
  decision!: PhysicalIdentityExceptionDecision;
  @IsEnum(PhysicalIdentityExceptionReason)
  reason!: PhysicalIdentityExceptionReason;
  @IsString() @MinLength(1) @MaxLength(2000) decisionNote!: string;
  @IsOptional()
  @IsString()
  @MaxLength(200)
  resolvedRegisterenhetsreferens?: string;
  @IsOptional() @IsString() @MaxLength(200) canonicalDesignation?: string;
  @IsOptional() @IsString() @MaxLength(64) decidedById?: string;
}

@Controller('physical-identity-exceptions')
export class PhysicalIdentityExceptionController {
  constructor(private readonly service: PhysicalIdentityExceptionService) {}

  @Get()
  list() {
    return this.service.listExceptions();
  }

  @Get(':brfId/:normalizedDesignation')
  detail(
    @Param('brfId') brfId: string,
    @Param('normalizedDesignation') normalizedDesignation: string,
  ) {
    return this.service.getExceptionDetail(brfId, normalizedDesignation);
  }

  @Post(':brfId/:normalizedDesignation/decision')
  decide(
    @Param('brfId') brfId: string,
    @Param('normalizedDesignation') normalizedDesignation: string,
    @Body() dto: SubmitExceptionDecisionDto,
  ) {
    return this.service.submitDecision({
      brfId,
      normalizedDesignation,
      ...dto,
    });
  }
}
