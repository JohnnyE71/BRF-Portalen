import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  DocumentCandidateReviewOutcome,
  DocumentType,
} from '../../../generated/prisma/client';

const SOURCE_KINDS = [
  'WEBSITE',
  'MANAGER_HOSTED',
  'BROKER',
  'SVENSKBRF',
  'SEARCH',
  'MANUAL',
  'OTHER',
] as const;

const TASK_STATES = [
  'PENDING_REVIEW',
  'VERIFIED_REFERENCE',
  'FETCH_BLOCKED',
  'NEEDS_MANUAL_UPLOAD',
  'READY_TO_IMPORT',
  'IMPORTED',
  'ALREADY_EXISTS',
  'LINK_UNAVAILABLE',
  'CONFLICT',
  'REJECTED',
] as const;

const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1'
    ? true
    : value === false || value === 'false' || value === '0'
      ? false
      : value;

export class ListInboxDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(2200)
  fiscalYear?: number;
  @IsOptional() @IsString() @MaxLength(64) brfId?: string;
  @IsOptional() @IsString() @MaxLength(64) candidateId?: string;
  @IsOptional() @IsString() @MaxLength(80) municipality?: string;
  @IsOptional() @IsIn(SOURCE_KINDS) sourceKind?: (typeof SOURCE_KINDS)[number];
  @IsOptional() @IsString() @MaxLength(60) provider?: string;
  @IsOptional() @IsIn(TASK_STATES) state?: (typeof TASK_STATES)[number];
  @IsOptional() @IsEnum(DocumentType) documentType?: DocumentType;
  @IsOptional() @Transform(toBool) @IsBoolean() onlyNotImported?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() onlyFetchBlocked?: boolean;
  @IsOptional() @IsString() @MaxLength(120) search?: string;
}

/**
 * BRF-113A §4: commit tar ENDAST serverns preview-id. Det finns avsiktligt
 * inga fält för brfId/år/typ - de ligger låsta i previewen, och den globala
 * ValidationPipe (whitelist: true) stryker varje okänt fält en klient skulle
 * försöka skicka med.
 */
export class CommitInboxImportDto {
  @IsString() @MaxLength(128) previewId!: string;
  @IsOptional() @IsString() @MaxLength(64) reviewerUserId?: string;
}

/** Avbryt: previewId (READY-preview) eller attemptId (blockerad preview utan biljett). */
export class CancelInboxPreviewDto {
  @IsOptional() @IsString() @MaxLength(128) previewId?: string;
  @IsOptional() @IsString() @MaxLength(64) attemptId?: string;
}

export class RejectInboxCandidateDto {
  @IsEnum(DocumentCandidateReviewOutcome)
  outcome!: DocumentCandidateReviewOutcome;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(64) reviewerUserId?: string;
}
