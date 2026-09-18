import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import {
  DiscoveryMethod,
  ExternalSourceCandidateStatus,
  IdentityConfidence,
} from '../../../generated/prisma/client';

/** BRF-069 DEL 2: filterparametrar för website-review-kön. */
export class WebsiteReviewQueueQueryDto {
  // BRF-072A DEL 17: ?status=APPROVED&status=SAME_AS_CURRENT (qs/Express
  // radar automatiskt upp upprepade query-nycklar till en array) - en
  // enskild förekomst ("Väntar på granskning"/"Avvisade") förblir ett
  // enkelt värde precis som tidigare. Transformen normaliserar ALLTID till
  // en array FÖRE validering, så `@IsEnum(..., {each:true})` aldrig råkar
  // validera en enskild sträng tecken-för-tecken.
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsEnum(ExternalSourceCandidateStatus, { each: true })
  status?: ExternalSourceCandidateStatus | ExternalSourceCandidateStatus[];

  // BRF-072A DEL 16/18 (bugfix): se WebsiteReviewQueueFilters.pendingReviewOnly
  // i website-review.service.ts för varför "Väntar på granskning" inte kan
  // uttryckas som ett status-filter.
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  pendingReviewOnly?: boolean;

  @IsOptional()
  @IsEnum(IdentityConfidence)
  identityConfidence?: IdentityConfidence;

  @IsOptional()
  @IsString()
  municipality?: string;

  @IsOptional()
  @IsIn(['NULL', 'SET'])
  websiteState?: 'NULL' | 'SET';

  // Query-strängbooleaner kommer alltid som text ("true"/"false") - ett rått
  // @Type(() => Boolean) skulle göra "false" sant (varje icke-tom sträng är
  // truthy), därför en explicit strängjämförelse här.
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  directoryOnly?: boolean;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  excludeDirectory?: boolean;

  @IsOptional()
  @IsEnum(DiscoveryMethod)
  discoveryMethod?: DiscoveryMethod;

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
