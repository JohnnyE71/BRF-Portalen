import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import {
  BrfWorkItemActionType,
  BrfWorkItemPriority,
  BrfWorkItemStatus,
} from '../../../generated/prisma/client';

export class ListWorkQueueDto {
  @IsOptional()
  @IsEnum(BrfWorkItemStatus)
  status?: BrfWorkItemStatus;

  @IsOptional()
  @IsEnum(BrfWorkItemActionType)
  actionType?: BrfWorkItemActionType;

  @IsOptional()
  @IsEnum(BrfWorkItemPriority)
  priority?: BrfWorkItemPriority;

  @IsOptional()
  @IsString()
  municipality?: string;

  @IsOptional()
  @IsString()
  brfId?: string;

  /** Fritextsökning på BRF-namn/org.nummer - samma mönster som ListBrfsDto.search. */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number = 25;
}
