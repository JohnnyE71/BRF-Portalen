import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export const BRF_SORT_FIELDS = [
  'name',
  'organisationNumber',
  'municipality',
  'apartmentCount',
  'buildYear',
  'managingAgent',
  'website',
  'email',
] as const;

export type BrfSortField = (typeof BRF_SORT_FIELDS)[number];

export class ListBrfsDto {
  /** Fritextsökning på namn eller organisationsnummer. */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  municipality?: string;

  @IsOptional()
  @IsString()
  managingAgentId?: string;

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
  @IsIn(BRF_SORT_FIELDS)
  sortBy?: BrfSortField = 'name';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'asc';

  // BRF-021D DEL 7: "behöver arbete"-filter - se brf-completeness-filters.ts
  // för den delade regeln bakom varje flagga (samma logik som
  // Dashboard-räkningarna). Sträng, inte boolean: class-transformers naiva
  // Boolean()-cast tolkar ALLA icke-tomma query-strängar (inkl. "false")
  // som true (samma kända fälla som ListBoardContactReviewDto.conflictOnly)
  // - kontrollern jämför explicit mot 'true' istället.
  @IsOptional()
  @IsIn(['true'])
  missingAnnualReport?: string;

  @IsOptional()
  @IsIn(['true'])
  needsOcr?: string;

  @IsOptional()
  @IsIn(['true'])
  missingBoard?: string;

  @IsOptional()
  @IsIn(['true'])
  boardNeedsReview?: string;

  @IsOptional()
  @IsIn(['true'])
  missingContact?: string;

  @IsOptional()
  @IsIn(['true'])
  contactNeedsReview?: string;

  @IsOptional()
  @IsIn(['true'])
  missingTvBroadband?: string;

  // BRF-025A DEL 25
  @IsOptional()
  @IsIn(['true'])
  hasBroadband?: string;

  @IsOptional()
  @IsIn(['true'])
  hasTv?: string;

  @IsOptional()
  @IsIn(['true'])
  hasGroupAgreement?: string;
}
