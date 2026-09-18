import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { DocumentStatus, DocumentType } from '../../../generated/prisma/client';

// BRF-041A DEL 7: kurerad, sluten allowlist - de fyra namngivna kedjorna i
// uppdraget + "OTHER" (en identifierad men okänd förvaltare) + "UNKNOWN"
// (ingen förvaltare identifierad alls). Filtreringen sker server-side (se
// documents.service.ts) - frontend hämtar aldrig hela databasen för att
// filtrera lokalt.
export const MANAGING_AGENT_FILTER_VALUES = [
  'HSB',
  'Nabo',
  'Riksbyggen',
  'SBC',
  'OTHER',
  'UNKNOWN',
] as const;
export type ManagingAgentFilterValue =
  (typeof MANAGING_AGENT_FILTER_VALUES)[number];

export const DOCUMENT_SORT_FIELDS = [
  'brf',
  'documentType',
  'title',
  'fiscalYear',
  'status',
  'uploadedAt',
] as const;
export type DocumentSortField = (typeof DOCUMENT_SORT_FIELDS)[number];

export class ListDocumentsDto {
  /** Fritextsökning på dokumenttitel eller BRF-namn. */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  brfId?: string;

  @IsOptional()
  @IsEnum(DocumentType)
  documentType?: DocumentType;

  @IsOptional()
  @IsEnum(DocumentStatus)
  status?: DocumentStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  fiscalYear?: number;

  /** BRF-041A DEL 7: filtrerar på förvaltare identifierad från årsredovisningstext (se management-company-extractor.ts). */
  @IsOptional()
  @IsIn(MANAGING_AGENT_FILTER_VALUES)
  managingAgent?: ManagingAgentFilterValue;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number = 25;

  @IsOptional()
  @IsIn(DOCUMENT_SORT_FIELDS)
  sortBy?: DocumentSortField = 'uploadedAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}
