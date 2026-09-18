import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';

// BRF-022B DEL 12: samma gräns som CreateWorkItemsBatchDto (BRF-022A) - ett
// rimligt tak för en "Starta valda"-markering på /work-queue, ingen separat motivering behövs.
export const MAX_START_BATCH_SIZE = 200;

export class StartWorkItemsBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_START_BATCH_SIZE)
  @IsString({ each: true })
  ids!: string[];
}
