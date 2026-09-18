import { IsOptional, IsString } from 'class-validator';

export class RejectWebsiteCandidateDto {
  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  userId?: string;
}
