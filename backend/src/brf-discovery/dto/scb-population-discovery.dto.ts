import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from 'class-validator';
import { normalizeMunicipalityName } from '../municipality-normalize';

/** BRF-023B DEL 3/13: samma normalisering vid HTTP-gränsen som population-discovery.dto.ts (municipality-normalize.ts) - SCB-scopet är alltid ett kommunnamn (BrfPopulationScopeType.MUNICIPALITY, se classifyScope). */
const normalizeMunicipalityInput = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeMunicipalityName(value) : value;

export class PreviewScbPopulationDiscoveryDto {
  @IsString()
  @MinLength(2)
  @Transform(normalizeMunicipalityInput)
  municipality!: string;
}

export class StartScbPopulationDiscoveryDto {
  @IsString()
  @MinLength(2)
  @Transform(normalizeMunicipalityInput)
  municipality!: string;
}

export class ListScbPreviewRunsDto {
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

// BRF-024A DEL 9/22: max 50 - en generell administrativ gräns ("litet och
// kontrollerat", samma princip som CreateWorkItemsBatchDto), INTE
// Partille-pilotens egen, striktare 10-gräns.
const MAX_MISSING_CANDIDATE_SELECTION = 50;

export class CreateCandidatesFromMissingDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_MISSING_CANDIDATE_SELECTION)
  @IsString({ each: true })
  organisationNumbers!: string[];
}

export class ListScbPopulationRunsDto {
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
