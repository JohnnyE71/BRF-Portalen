import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';

// BRF-024C DEL 8/10: max 50 per anrop, samma konvention som BRF-024A/B:s
// batch-DTO:er (CreateCandidatesFromMissingDto/BatchApproveBrfCandidatesDto).
const MAX_BATCH_BRF_IDS = 50;
const MAX_BATCH_URLS = 50;

export class PreviewAnnualReportDiscoveryDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_BRF_IDS)
  @IsString({ each: true })
  brfIds!: string[];
}

export class CreateDocumentCandidatesFromPreviewDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_URLS)
  @IsString({ each: true })
  urls!: string[];
}
