import { IsEnum, IsString } from 'class-validator';
import { OfficialStatisticMetric } from '../../../generated/prisma/client';

export class GetTimeSeriesDto {
  @IsEnum(OfficialStatisticMetric)
  metric!: OfficialStatisticMetric;

  @IsString()
  geographyCode!: string;
}
