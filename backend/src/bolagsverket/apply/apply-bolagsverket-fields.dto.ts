import { ArrayNotEmpty, ArrayUnique, IsArray, IsString } from 'class-validator';

/**
 * Säkerhetsprincip: frontend skickar ENDAST fältnamn (en allowlist-nyckel
 * per markerat fält), ALDRIG värden. Backend hämtar alltid fräscha värden
 * direkt från Bolagsverket vid apply - se `brf-bolagsverket-apply.service.ts`.
 */
export class ApplyBolagsverketFieldsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  fields!: string[];
}
