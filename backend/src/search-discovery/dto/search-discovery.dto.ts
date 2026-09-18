import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { SEARCH_METHODS } from '../search-method';
import type { SearchMethod } from '../search-method';

// Samma batchgräns/mönster som PreviewAnnualReportDiscoveryDto (BRF-024C).
const MAX_BATCH_BRF_IDS = 50;
const MAX_BATCH_URLS = 50;

// BRF-024E0 DEL 8: preflight-kostnadsgaten - brfIds är den FULLA listan
// (t.ex. samtliga BRF:er i en kommun); servern räknar själv ut hur många av
// dem som faktiskt utgör målgruppen (DEL 5).
export class SearchCostEstimateDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];

  @IsIn(SEARCH_METHODS)
  searchMethod!: SearchMethod;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  queriesPerBrf?: number;
}

export class PreviewSearchDiscoveryDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];
}

export class SearchDiscoveryBudgetEstimateDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];
}

export class CreateSearchCandidatesFromPreviewDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_URLS)
  @IsString({ each: true })
  urls!: string[];
}
