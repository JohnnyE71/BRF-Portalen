import { IsBoolean, IsOptional, IsString } from 'class-validator';

/**
 * BRF-069 DEL 5/7: `replace` MÅSTE skickas explicit (`true`) av frontend när
 * `Brf.website` redan är satt till ett ANNAT värde - se DEL 7 (ingen tyst
 * overwrite). `userId` är valfri tills en riktig autentisering finns (samma
 * "ingen fejkad identitet"-princip som `applyBoardMember` m.fl., se
 * BoardContactService).
 */
export class ApplyWebsiteCandidateDto {
  @IsOptional()
  @IsBoolean()
  replace?: boolean;

  @IsOptional()
  @IsString()
  userId?: string;
}
