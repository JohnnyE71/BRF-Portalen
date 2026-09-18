import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
} from 'class-validator';

export class SearchDocumentTextDto {
  @IsString()
  @MinLength(1)
  q!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 25;

  // BRF-062A: valfritt scope-filter - sökningen är annars global (över ALLA
  // BRF:ers dokument), vilket är korrekt, avsett beteende för en riktig
  // sökanvändare men gör en enskild förenings egna, nyligen uppladdade
  // dokument sårbart för att trängas ut av en `LIMIT`-gräns i takt med att
  // den delade datamängden växer. Ändrar INGET för anropare som utelämnar
  // fältet (default oscopat, oförändrat API-kontrakt).
  @IsOptional()
  @IsString()
  brfId?: string;
}
