import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { ServiceType } from '../../../generated/prisma/client';
import { SourceInputDto } from './source-input.dto';

/** Samma fält som vid skapande (redan valfria) - prissättning hanteras separat via addPrice(). */
export class UpdateAgreementServiceDto {
  @IsOptional()
  @IsEnum(ServiceType)
  serviceType?: ServiceType;

  @IsOptional()
  @IsString()
  supplierId?: string;

  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @IsOptional()
  @IsDateString()
  validTo?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  speedDownMbps?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  speedUpMbps?: number;

  @IsOptional()
  @IsString()
  tvPackageName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  tvBoxCount?: number;

  @IsOptional()
  @IsBoolean()
  groupAgreement?: boolean;

  @IsOptional()
  @IsBoolean()
  includedInFee?: boolean;

  @IsOptional()
  @IsBoolean()
  fiberToProperty?: boolean;

  @IsOptional()
  @IsBoolean()
  openNetwork?: boolean;

  @IsOptional()
  @IsString()
  networkOwnerId?: string;

  @IsOptional()
  @IsString()
  communicationsOperatorId?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SourceInputDto)
  source?: SourceInputDto;
}
