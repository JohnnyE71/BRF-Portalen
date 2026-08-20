import { IsBoolean, IsEnum, IsString, MinLength } from 'class-validator';
import { BrfPopulationSource } from '../../../generated/prisma/client';

export class ActivateDiscoveryScopeDto {
  @IsEnum(BrfPopulationSource)
  provider!: BrfPopulationSource;

  @IsString()
  @MinLength(2)
  scopeValue!: string;
}

export class SetDiscoveryScopeAuthorizationDto {
  @IsBoolean()
  productionEnabled!: boolean;
}
