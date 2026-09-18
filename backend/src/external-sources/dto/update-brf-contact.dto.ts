import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { ManagingAgentContactType } from '../../../generated/prisma/client';

export class UpdateBrfContactDto {
  @IsOptional()
  @IsEmail()
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string | null;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  contactUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contactPersonName?: string | null;

  @IsOptional()
  @IsEnum(ManagingAgentContactType)
  agentType?: ManagingAgentContactType | null;
}
