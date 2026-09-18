import {
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';

export enum ManualContactValueType {
  PHONE = 'PHONE',
  EMAIL = 'EMAIL',
}

/**
 * BRF-142 STEG 12 — "Lägg till kontaktuppgift" efter en manuell extern
 * personsökning. `type`/`value` styr om det skrivs till `phone` eller
 * `email` (server-sidig validering av VILKET fält som faktiskt uppdateras -
 * se BoardContactService.setBoardMemberManualContact()). `sourceLabel`/
 * `sourceUrl`/`comment` är fria fält för operatörens angivna källa - ingen
 * av dem accepterar/kräver en personsöktjänsts faktiska svarssida (ingen
 * automatisk hämtning görs någonsin, se STEG 6).
 */
export class AddBoardMemberManualContactDto {
  @IsEnum(ManualContactValueType)
  type!: ManualContactValueType;

  @IsString()
  @MaxLength(200)
  value!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  sourceLabel?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(2000)
  sourceUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}
