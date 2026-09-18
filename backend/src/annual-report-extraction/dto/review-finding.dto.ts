import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/**
 * BRF-039 DEL 11: EXAKT tre tillåtna åtgärder - `@IsIn` gör att en
 * godtycklig status (t.ex. `"VERIFIED"` skickad rakt av) avvisas med 400
 * redan i valideringslagret, INNAN servicelogiken ens nås. Frontend kan
 * alltså inte skicka en egen, godtycklig verificationStatus.
 */
export type ReviewFindingAction = 'approve' | 'reject' | 'correct';

export class ReviewFindingDto {
  @IsIn(['approve', 'reject', 'correct'])
  action!: ReviewFindingAction;

  /**
   * BRF-039 DEL 4: krävs ENDAST för action="correct" - validerat i
   * servicen (inte här) mot fyndets EGNA, redan kända fältnamn (samma
   * princip som TV/bredbands `confirmedConflictFields`: ingen godtycklig
   * nyckel accepteras). Samma FORM som `proposedFields` (t.ex. ett helt
   * KeyMetricsResult), inte bara ett enskilt fält.
   */
  @IsOptional()
  @IsObject()
  correctedFields?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}
