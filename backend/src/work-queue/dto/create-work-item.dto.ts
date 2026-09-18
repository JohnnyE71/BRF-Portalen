import { IsEnum, IsOptional, IsString } from 'class-validator';
import {
  BrfWorkItemActionType,
  BrfWorkItemPriority,
} from '../../../generated/prisma/client';

/**
 * BRF-022A DEL 14: `actionType` är valfri - utelämnad betyder "lägg
 * systemets rekommenderade åtgärd" (se WorkQueueService.resolveAction()),
 * satt betyder ett EXPLICIT, av användaren valt override - backend
 * validerar ALLTID att den faktiskt är tillämplig (DEL 15), oavsett väg.
 */
export class CreateWorkItemDto {
  @IsString()
  brfId!: string;

  @IsOptional()
  @IsEnum(BrfWorkItemActionType)
  actionType?: BrfWorkItemActionType;

  @IsOptional()
  @IsEnum(BrfWorkItemPriority)
  priority?: BrfWorkItemPriority;
}
