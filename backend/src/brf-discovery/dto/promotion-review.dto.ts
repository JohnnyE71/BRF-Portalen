import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { PromotionReviewDecision } from '../../../generated/prisma/client';

const POLICY_RESULTS = ['AUTO_READY', 'MANUAL_REVIEW', 'BLOCKED'] as const;
const SOURCES = ['SCB', 'SVENSKBRF', 'SCB_AND_SVENSKBRF', 'UNKNOWN'] as const;
const REVIEW_STATUSES = [
  'NOT_REVIEWED',
  'APPROVE_FOR_PROMOTION',
  'REJECT',
  'KEEP_REVIEW',
] as const;

/** BRF-081 DEL 7/8: filter-/paginationsparametrar för granskningskön, samma stil som `WebsiteReviewQueueQueryDto`. */
export class PromotionReviewQueueQueryDto {
  @IsOptional()
  @IsString()
  municipality?: string;

  @IsOptional()
  @IsIn(POLICY_RESULTS)
  policyResult?: (typeof POLICY_RESULTS)[number];

  @IsOptional()
  @IsString()
  scbResult?: string;

  @IsOptional()
  @IsString()
  activityStatus?: string;

  @IsOptional()
  @IsIn(SOURCES)
  source?: (typeof SOURCES)[number];

  @IsOptional()
  @IsIn(REVIEW_STATUSES)
  reviewStatus?: (typeof REVIEW_STATUSES)[number];

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 25;
}

/**
 * DEL 12: en explicit mänsklig åtgärd - `userId` är MEDVETET valfri och
 * ALDRIG fabricerad (samma "ingen fejkad identitet"-princip som
 * `ApplyWebsiteCandidateDto`/`board-contact.service.ts` tills riktig
 * autentisering finns).
 */
export class ReviewPromotionCandidateDto {
  @IsIn(['APPROVE_FOR_PROMOTION', 'REJECT', 'KEEP_REVIEW'])
  decision!: PromotionReviewDecision;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  userId?: string;
}
