import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RejectExternalSourceCandidateDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}
