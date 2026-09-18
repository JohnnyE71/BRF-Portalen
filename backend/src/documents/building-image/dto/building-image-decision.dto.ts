import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class ApproveBuildingImageDto {
  @IsOptional() @IsBoolean() replaceExisting?: boolean;
  @IsOptional() @IsString() @MaxLength(64) reviewedById?: string;
  @IsOptional() @IsString() @MaxLength(500) reviewNote?: string;
}

export class RejectBuildingImageDto {
  @IsOptional() @IsString() @MaxLength(64) reviewedById?: string;
  @IsOptional() @IsString() @MaxLength(500) reviewNote?: string;
}

export class DeferBuildingImageDto {
  @IsOptional() @IsString() @MaxLength(64) reviewedById?: string;
  @IsOptional() @IsString() @MaxLength(500) reviewNote?: string;
}
