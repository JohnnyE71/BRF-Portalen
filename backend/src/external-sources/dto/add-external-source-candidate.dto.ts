import {
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { ExternalSourceKind } from '../../../generated/prisma/client';

/**
 * Manuell tillägg av en kandidat-URL (t.ex. en mäklarsida eller
 * förvaltarsida) - sprintens ersättning för automatisk sökmotor-baserad
 * upptäckt av sådana källor (se CLAUDE.md §2: "Ingen extern sökmotor ska
 * införas utan konkret behov och godkännande" - ingen sådan integration
 * byggs i denna sprint). Kandidaten identitetskontrolleras på samma sätt
 * som en automatiskt hittad.
 */
export class AddExternalSourceCandidateDto {
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url!: string;

  @IsEnum(ExternalSourceKind)
  kind!: ExternalSourceKind;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string;
}
