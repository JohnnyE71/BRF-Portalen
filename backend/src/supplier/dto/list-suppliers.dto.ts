import { IsOptional, IsString } from 'class-validator';

export class ListSuppliersDto {
  /** Enkel substräng-filtrering för en select/combobox - INTE fuzzy matching. */
  @IsOptional()
  @IsString()
  search?: string;
}
