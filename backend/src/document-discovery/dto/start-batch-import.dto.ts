import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';

export class StartBatchImportDto {
  @IsArray()
  @ArrayMinSize(1)
  // BRF-053 DEL 11: samma rimlighetstak som andra batchflöden i kodbasen
  // (t.ex. BulkDiscoveryRun) - skyddar mot ett orimligt stort, oavsiktligt
  // urval snarare än en verklig, uppmätt gräns.
  @ArrayMaxSize(500)
  @IsString({ each: true })
  candidateIds!: string[];
}
