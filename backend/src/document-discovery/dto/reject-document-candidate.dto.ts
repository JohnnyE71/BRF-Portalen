import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RejectDocumentCandidateDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}
