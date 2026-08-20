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
import { CreatePriceRecordDto } from './create-price-record.dto';

export class CreateAgreementServiceDto {
  @IsEnum(ServiceType)
  serviceType!: ServiceType;

  @IsOptional()
  @IsString()
  supplierId?: string;

  /** Standard: avtalets startdatum, satt av service-lagret om utelämnat. */
  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @IsOptional()
  @IsDateString()
  validTo?: string;

  // Bredband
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

  // TV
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
  @IsString()
  notes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SourceInputDto)
  source?: SourceInputDto;

  /** Om angiven skapas en PriceRecord i SAMMA transaktion som tjänsten. */
  @IsOptional()
  @ValidateNested()
  @Type(() => CreatePriceRecordDto)
  price?: CreatePriceRecordDto;
}
