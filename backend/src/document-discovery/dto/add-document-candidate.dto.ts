import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DocumentType } from '../../../generated/prisma/client';

/**
 * Manuell tillägg av en dokumentkälla-URL - samma mönster som
 * AddExternalSourceCandidateDto (BRF-018), av samma anledning (CLAUDE.md
 * §2: ingen sökmotorintegration byggs). Kandidaten identitetskontrolleras
 * på exakt samma sätt (PdfIdentityInspector) som en automatiskt funnen
 * kandidat innan den kan importeras (BRF-021B).
 */
export class AddDocumentCandidateDto {
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url!: string;

  @IsOptional()
  @IsEnum(DocumentType)
  suggestedDocumentType?: DocumentType;

  @IsOptional()
  @IsInt()
  @Min(1900)
  @Max(2100)
  suggestedFiscalYear?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string;
}
