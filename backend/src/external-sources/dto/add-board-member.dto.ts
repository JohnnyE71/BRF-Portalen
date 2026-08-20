import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { BoardRole } from '../../../generated/prisma/client';

export class AddBoardMemberDto {
  @IsString()
  @MaxLength(200)
  name!: string;

  @IsEnum(BoardRole)
  role!: BoardRole;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  termYear?: string;
}
