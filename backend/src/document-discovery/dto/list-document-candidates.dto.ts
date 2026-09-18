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
  DocumentCandidateStatus,
  DocumentType,
  IdentityConfidence,
} from '../../../generated/prisma/client';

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

  // BRF-028 DEL 3: kommun/typ/år/källa/identitet - filter för att kunna
  // prioritera HIGH/VERY_HIGH + ANNUAL_REPORT + senaste åren före resten
  // av kön, utan att bygga en ny granskningsvy.
  @IsOptional()
  @IsString()
  municipality?: string;

  @IsOptional()
  @IsEnum(DocumentType)
  documentType?: DocumentType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  fiscalYear?: number;

  @IsOptional()
  @IsEnum(IdentityConfidence)
  identityConfidence?: IdentityConfidence;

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
  @Max(200)
  pageSize?: number = 25;

  @IsOptional()
  @IsIn(DOCUMENT_CANDIDATE_SORT_FIELDS)
  sortBy?: DocumentCandidateSortField = 'discoveredAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}
