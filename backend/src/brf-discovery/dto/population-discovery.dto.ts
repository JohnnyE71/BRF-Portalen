import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from 'class-validator';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  BrfPopulationSource,
  IdentityConfidence,
} from '../../../generated/prisma/client';
import { normalizeMunicipalityName } from '../municipality-normalize';

// BRF-019H DEL 2: normaliseras HÄR, vid HTTP-gränsen (se
// municipality-normalize.ts för varför) - alla tre DTO:er nedan som tar
// emot ett kommunnamn från en riktig HTTP-förfrågan använder samma
// transform, så att t.ex. "mölndal"/"Mölndal "/"MÖLNDAL" alltid blir
// samma lagrade/jämförda värde.
const normalizeMunicipalityInput = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeMunicipalityName(value) : value;

export class PreviewPopulationDiscoveryDto {
  @IsString()
  @MinLength(2)
  @Transform(normalizeMunicipalityInput)
  municipality!: string;
}

export class StartPopulationDiscoveryDto {
  @IsString()
  @MinLength(2)
  @Transform(normalizeMunicipalityInput)
  municipality!: string;
}

export class ListPopulationRunsDto {
  // BRF-019H DEL 11: valfritt filter för körningshistorik per kommun -
  // ingen ny historikmodell, `BrfPopulationDiscoveryRun.scopeValue` finns
  // redan.
  @IsOptional()
  @IsString()
  @Transform(normalizeMunicipalityInput)
  municipality?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number = 25;
}

export const BRF_CANDIDATE_SORT_FIELDS = [
  'discoveredAt',
  'name',
  'municipality',
  'identityConfidence',
  'candidateStatus',
] as const;
export type BrfCandidateSortField = (typeof BRF_CANDIDATE_SORT_FIELDS)[number];

export class ListBrfCandidatesDto {
  @IsOptional()
  @IsEnum(BrfCandidateStatus)
  status?: BrfCandidateStatus;

  @IsOptional()
  @IsString()
  municipality?: string;

  @IsOptional()
  @IsEnum(IdentityConfidence)
  identityConfidence?: IdentityConfidence;

  @IsOptional()
  @IsEnum(BrfPopulationSource)
  source?: BrfPopulationSource;

  // BRF-019G §4: verifieringsutfall och namnkonflikt-flaggan filtreras
  // som EGNA query-parametrar - medvetet skilda från status/
  // identityConfidence ovan (samma begreppsseparation som BRF-019E §1).
  @IsOptional()
  @IsEnum(BrfCandidateVerificationOutcome)
  verificationOutcome?: BrfCandidateVerificationOutcome;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  nameConflict?: boolean;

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
  pageSize?: number = 25;

  @IsOptional()
  @IsIn(BRF_CANDIDATE_SORT_FIELDS)
  sortBy?: BrfCandidateSortField;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}

export class RejectBrfCandidateDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class MarkDuplicateBrfCandidateDto {
  @IsString()
  linkedBrfId!: string;
}
