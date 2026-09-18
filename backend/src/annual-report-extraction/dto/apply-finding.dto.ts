import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';

/**
 * BRF-040 DEL 9: frontend skickar ENDAST fältnamnet som ska appliceras -
 * ALDRIG ett värde (samma säkerhetsprincip som Bolagsverket-applyn, se
 * bolagsverket/apply/apply-bolagsverket-fields.dto.ts). Backend läser
 * värdet självständigt från den redan granskade `ExtractedFinding`-raden.
 */
export class ApplyFindingDto {
  @IsString()
  @MinLength(1)
  field!: string;

  /**
   * BRF-040 DEL 6: krävs ENDAST för att skriva över ett redan satt
   * Brf-målfält (precedence-spärren). Ingen UI-knapp erbjuder detta i denna
   * sprint (se DEL 10) - fältet finns för att mekanismen ska vara byggd och
   * testad, inte för att uppmuntra oövervakad överskrivning.
   */
  @IsOptional()
  @IsBoolean()
  confirmOverwrite?: boolean;
}
