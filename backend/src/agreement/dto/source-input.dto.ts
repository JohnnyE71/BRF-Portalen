import { IsEnum, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { DataQuality } from '../../../generated/prisma/client';

/**
 * Valfri provenance-input som kan bifogas när ett fält sätts/ändras (BRF-006
 * krav #15-16). Om `documentId` anges skapas en Source med type=DOCUMENT
 * (kopplad till det befintliga Document:et); annars type=MANUAL_ENTRY.
 * Återanvänder Source/SourceReference - inget parallellt källsystem.
 */
export class SourceInputDto {
  @IsOptional()
  @IsString()
  documentId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  pageNumber?: number;

  @IsOptional()
  @IsString()
  excerpt?: string;

  /** Standard: VERIFIED - en människa som skriver in värdet direkt intygar det. */
  @IsOptional()
  @IsEnum(DataQuality)
  dataQuality?: DataQuality;
}
