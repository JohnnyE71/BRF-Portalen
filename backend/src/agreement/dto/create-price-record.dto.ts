import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  ValidateNested,
} from 'class-validator';
import { DataQuality, PriceUnit } from '../../../generated/prisma/client';
import { SourceInputDto } from './source-input.dto';

export class CreatePriceRecordDto {
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  amount!: number;

  @IsEnum(PriceUnit)
  unit!: PriceUnit;

  @IsEnum(DataQuality)
  dataQuality!: DataQuality;

  @IsOptional()
  @IsBoolean()
  vatIncluded?: boolean;

  @IsOptional()
  @IsString()
  currency?: string;

  /** Standard: idag. */
  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @IsOptional()
  @IsDateString()
  validTo?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SourceInputDto)
  source?: SourceInputDto;
}
