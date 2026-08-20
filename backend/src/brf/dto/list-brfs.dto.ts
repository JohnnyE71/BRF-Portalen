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
}
