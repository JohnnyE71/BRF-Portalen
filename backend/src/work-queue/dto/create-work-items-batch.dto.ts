import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
} from 'class-validator';
import {
  BrfWorkItemActionType,
  BrfWorkItemPriority,
} from '../../../generated/prisma/client';

// BRF-022A DEL 12: ett tak på hur många BRF:er som kan köas i EN begäran -
// samma "litet och kontrollerat" princip som resten av sprintuppdraget
// (ingen massbatch), inte en teknisk skalningsgräns.
const MAX_BATCH_SIZE = 200;

export class CreateWorkItemsBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_SIZE)
  @IsString({ each: true })
  brfIds!: string[];

  @IsOptional()
  @IsEnum(BrfWorkItemActionType)
  actionType?: BrfWorkItemActionType;

  @IsOptional()
  @IsEnum(BrfWorkItemPriority)
  priority?: BrfWorkItemPriority;
}
