import { IsArray, IsOptional, IsString } from 'class-validator';

/**
 * BRF-025D DEL 6: batch-executorns indata - antingen ett explicit
 * `documentIds`-urval (t.ex. ett golden-/regressionsunderlag) eller
 * `brfIds` (den normala vägen: en per BRF väljs deterministiskt av
 * `resolveBatchTargets()`, DEL 2/3). Anges båda tolkas `documentIds` som
 * det explicita, avsiktliga valet (se service-kommentaren).
 */
export class RunBatchDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  brfIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  documentIds?: string[];
}
