import { IsOptional, IsString } from 'class-validator';

/** Manuell, explicit förtida uppsägning - se agreement-status.ts. */
export class TerminateAgreementDto {
  @IsOptional()
  @IsString()
  comment?: string;
}
