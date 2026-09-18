import { IsIn, IsOptional, IsString } from 'class-validator';
import {
  FindingType,
  VerificationStatus,
} from '../../../generated/prisma/client';

export class ListFindingsDto {
  @IsOptional()
  @IsString()
  brfId?: string;

  @IsOptional()
  @IsIn(['UNVERIFIED', 'VERIFIED', 'REJECTED', 'OUTDATED'])
  status?: VerificationStatus;

  @IsOptional()
  @IsString()
  findingType?: FindingType;
}
