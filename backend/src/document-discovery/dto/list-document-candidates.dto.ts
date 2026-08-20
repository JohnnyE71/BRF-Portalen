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
import { DocumentCandidateStatus } from '../../../generated/prisma/client';

export const DOCUMENT_CANDIDATE_SORT_FIELDS = [
  'discoveredAt',
  'relevanceScore',
  'status',
  'brf',
  'identityConfidence',
] as const;
export type DocumentCandidateSortField =
  (typeof DOCUMENT_CANDIDATE_SORT_FIELDS)[number];

export class ListDocumentCandidatesDto {
  @IsOptional()
  @IsString()
  brfId?: string;

  @IsOptional()
  @IsEnum(DocumentCandidateStatus)
  status?: DocumentCandidateStatus;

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
  @IsIn(DOCUMENT_CANDIDATE_SORT_FIELDS)
  sortBy?: DocumentCandidateSortField = 'discoveredAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}
