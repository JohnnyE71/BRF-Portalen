import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import {
  BoardRole,
  BrfContactCategory,
  ManagingAgentContactType,
} from '../../../generated/prisma/client';

export class AddBrfContactDto {
  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  contactUrl?: string;

  // BRF-021C DEL 2/21: default BRF_GENERAL i service-lagret om utelämnat.
  @IsOptional()
  @IsEnum(BrfContactCategory)
  category?: BrfContactCategory;

  @IsOptional()
  @IsEnum(BoardRole)
  role?: BoardRole;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;

  @IsOptional()
  @IsString()
  managingAgentId?: string;

  @IsOptional()
  @IsEnum(ManagingAgentContactType)
  agentType?: ManagingAgentContactType;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contactPersonName?: string;
}
