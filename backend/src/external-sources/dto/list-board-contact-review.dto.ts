import { Transform } from 'class-transformer';
import { IsArray, IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import {
  BoardRole,
  RecencyLevel,
  VerificationStatus,
} from '../../../generated/prisma/client';

/** "CURRENT_STRONG,CURRENT_PLAUSIBLE" (query-sträng) -> string[] - class-validator validerar sedan varje element mot RecencyLevel. */
function splitCommaList({ value }: { value: unknown }): string[] | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.split(',').map((v) => v.trim());
}

export const CONTACT_CLASS_VALUES = [
  'PERSON',
  'BOARD_ROLE',
  'BRF_GENERAL',
] as const;

export const BOARD_CONTACT_REVIEW_TYPES = [
  'BOARD_MEMBER',
  'BRF_CONTACT',
] as const;
export const BOARD_CONTACT_REVIEW_SORT_FIELDS = [
  'lastObservedAt',
  'firstObservedAt',
  'brfName',
  'status',
] as const;

export class ListBoardContactReviewDto {
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  @IsOptional()
  @IsIn(BOARD_CONTACT_REVIEW_TYPES)
  type?: (typeof BOARD_CONTACT_REVIEW_TYPES)[number];

  @IsOptional()
  @IsString()
  brfId?: string;

  @IsOptional()
  @IsEnum(BoardRole)
  role?: BoardRole;

  // Sträng, inte boolean: class-transformers naiva Boolean()-cast tolkar
  // ALLA icke-tomma query-strängar (inkl. "false") som true. Kontrollern
  // jämför explicit mot 'true' istället.
  @IsOptional()
  @IsIn(['true', 'false'])
  conflictOnly?: string;

  @IsOptional()
  @IsString()
  sourceDomain?: string;

  @IsOptional()
  @IsIn(BOARD_CONTACT_REVIEW_SORT_FIELDS)
  sortBy?: (typeof BOARD_CONTACT_REVIEW_SORT_FIELDS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';

  @IsOptional()
  @Transform(splitCommaList)
  @IsArray()
  @IsEnum(RecencyLevel, { each: true })
  recencyLevel?: RecencyLevel[];

  // Sträng, inte boolean - samma motivering som conflictOnly ovan.
  @IsOptional()
  @IsIn(['true', 'false'])
  includeHistorical?: string;

  @IsOptional()
  @IsIn(CONTACT_CLASS_VALUES)
  contactClass?: (typeof CONTACT_CLASS_VALUES)[number];

  @IsOptional()
  @IsString()
  municipality?: string;
}
