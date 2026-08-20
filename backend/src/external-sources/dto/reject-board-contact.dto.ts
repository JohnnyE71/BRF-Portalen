import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Fri text (BRF-016 §11) - sprintuppdragets exempel ("fel person", "fel
 * BRF", "gammal uppgift", "parserfel", "kontakt tillhör förvaltaren",
 * "annan anledning") är UI-förslag, inte en sluten backend-enum.
 */
export class RejectBoardContactDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
