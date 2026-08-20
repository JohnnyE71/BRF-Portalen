import { Type } from 'class-transformer';
import {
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

export const EXTERNAL_SOURCE_CANDIDATE_SORT_FIELDS = [
  'discoveredAt',
  'brf',
  'domain',
  'identityConfidence',
  'status',
] as const;
export type ExternalSourceCandidateSortField =
  (typeof EXTERNAL_SOURCE_CANDIDATE_SORT_FIELDS)[number];

/**
 * BRF-018: central, sidoöverskridande listning av ExternalSourceCandidate.
 * Om `sortBy` UTELÄMNAS används det förvalda, deterministiska
 * arbetsordningen "väntande först, därefter äldst upptäckt först" (se
 * ExternalSourcesService.listCandidatesGlobal) - annars sorteras enbart på
 * det uttryckligen valda fältet.
 */
export class ListExternalSourceCandidatesDto {
  @IsOptional()
  @IsEnum(ExternalSourceCandidateStatus)
  status?: ExternalSourceCandidateStatus;

  @IsOptional()
  @IsEnum(IdentityConfidence)
  identityConfidence?: IdentityConfidence;

  @IsOptional()
  @IsEnum(DiscoveryMethod)
  discoveryMethod?: DiscoveryMethod;

  @IsOptional()
  @IsString()
  domain?: string;

  @IsOptional()
  @IsString()
  brfId?: string;

  /** Fritextsökning mot BRF-namn eller organisationsnummer. */
  @IsOptional()
  @IsString()
  brfSearch?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number = 25;

  @IsOptional()
  @IsIn(EXTERNAL_SOURCE_CANDIDATE_SORT_FIELDS)
  sortBy?: ExternalSourceCandidateSortField;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'asc';
}
