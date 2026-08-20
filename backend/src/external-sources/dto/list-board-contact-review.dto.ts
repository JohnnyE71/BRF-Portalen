import { IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import {
  BoardRole,
  VerificationStatus,
} from '../../../generated/prisma/client';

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
}
