import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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

// BRF-019J DEL 14: `scopeValue` (inte `municipality`) - matchar sprintuppdragets
// egna API-exempel (`GET /brf-discovery/previews?scopeValue=...`) och gör det
// tydligt att detta filtrerar preview-jobbens scopeValue, inte nödvändigtvis
// en riktig kommun (kan vara en LOCALITY, se BrfPopulationScopeType).
export class ListPreviewRunsDto {
  @IsOptional()
  @IsString()
  @Transform(normalizeMunicipalityInput)
  scopeValue?: string;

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

// BRF-024B DEL 6/9: max 50 per anrop, samma konvention som BRF-024A:s
// CreateCandidatesFromMissingDto - en defensiv API-gräns, inte
// livepilotens egen "max 10"-regel (som är ett admin-urvalsbeslut, inte
// en teknisk spärr).
const MAX_BATCH_CANDIDATE_IDS = 50;

export class BatchApproveBrfCandidatesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_CANDIDATE_IDS)
  @IsString({ each: true })
  candidateIds!: string[];
}

export class BatchPromoteBrfCandidatesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_CANDIDATE_IDS)
  @IsString({ each: true })
  candidateIds!: string[];
}

// BRF-054 DEL 5: samma filter som ListBrfCandidatesDto (municipality m.fl.) -
// EXAKT samma urval som "Markera säkra kandidater" faktiskt visade, ingen
// separat filterimplementation. Ingen sidnumrering - eligibility beräknas
// alltid över HELA det filtrerade urvalet, inte en sida i taget (DEL 3).
export class BulkEligibilityQueryDto {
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
}

// BRF-054 DEL 5: en genuint större gräns än BatchApproveBrfCandidatesDto -
// detta är det ASYNKRONA, jobbstatusspårade flödet (inget HTTP-timeout-
// tak att skydda mot), avsett för exakt den "hundratals kandidater vid
// första populationsinläsningen"-situationen sprintuppdraget beskriver.
// Samma tak som BRF-053s StartBatchImportDto.
const MAX_BULK_APPROVAL_CANDIDATE_IDS = 500;

export class StartBulkApprovalDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_APPROVAL_CANDIDATE_IDS)
  @IsString({ each: true })
  candidateIds!: string[];
}
