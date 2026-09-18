import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  Min,
} from 'class-validator';

const MAX_BATCH_BRF_IDS = 50;

/** BRF-024E1: Steg 1/2 - webbplatssökning + lokal crawl. Delad av kostnadsestimatet och den faktiska körningen (samma urval). */
export class PipelineWebsiteStageDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];
}

/**
 * BRF-024E1 DEL 11: Steg 4 - `brfIds` är HÄR den redan exakta,
 * kostnadsbekräftade listan (från Steg 1+3:s `needsExternalDocumentSearch`)
 * - ingen ny serverbaserad "vilka behöver det"-filtrering.
 */
export class PipelineExternalDocumentSearchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  queriesPerBrf?: number;
}

/**
 * BRF-030 DEL 1: kombinerad preflight för en HEL batchkörning - summerar
 * samtliga kostnadsbärande stegs (Steg 2 webbplats + Steg 4 extern
 * dokumentsökning + BRF-026B kompletterande källor) redan befintliga,
 * individuellt korrekta `estimatedMaxCostSek` mot en satt budget INNAN
 * något steg körs. Föranleddes av BRF-029, där Steg 2 inte
 * kostnadsestimerades separat inför varje batch och budgeten därför
 * överskreds. Ingen ny kostnadsberäkningslogik - ren summering av redan
 * existerande, testade estimat.
 */
export class CombinedBatchCostEstimateDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];

  @IsNumber()
  @IsPositive()
  budgetSek!: number;
}
