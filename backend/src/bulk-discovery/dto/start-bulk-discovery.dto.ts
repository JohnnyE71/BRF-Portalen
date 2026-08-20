import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  BulkDiscoveryType,
  BulkDiscoverySelectionMode,
} from '../../../generated/prisma/client';

const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 10;

/**
 * Delad av både `/discovery/bulk/preview` (endast läser) och
 * `/discovery/bulk` (skapar och startar en körning) - preview ska visa
 * EXAKT samma urval som en faktisk start skulle använda.
 */
export class BulkDiscoverySelectionDto {
  @IsEnum(BulkDiscoveryType)
  type!: BulkDiscoveryType;

  @IsEnum(BulkDiscoverySelectionMode)
  selectionMode!: BulkDiscoverySelectionMode;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @IsString({ each: true })
  brfIds?: string[];

  @ValidateIf(
    (o: BulkDiscoverySelectionDto) => o.selectionMode === 'OLDER_THAN_DAYS',
  )
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  olderThanDays?: number;
}

export class StartBulkDiscoveryDto extends BulkDiscoverySelectionDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_CONCURRENCY)
  concurrency?: number = DEFAULT_CONCURRENCY;
}
