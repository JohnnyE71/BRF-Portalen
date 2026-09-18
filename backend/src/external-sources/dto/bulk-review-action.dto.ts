import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { BOARD_CONTACT_REVIEW_TYPES } from './list-board-contact-review.dto';

// BRF-051 DEL 7: en gruppåtgärd rör ALDRIG en hel obegränsad kö i ett enda
// anrop - en rimlig, hård övre gräns (matchar gott och väl en enskild BRFs
// styrelse+kontakter, se sprintrapporten DEL 3) skyddar mot ett
// frontend-fel som råkar skicka med hela den orenade kön.
const MAX_BULK_ITEMS = 50;

export class BulkReviewItemDto {
  @IsString()
  id!: string;

  @IsIn(BOARD_CONTACT_REVIEW_TYPES)
  type!: (typeof BOARD_CONTACT_REVIEW_TYPES)[number];
}

export class BulkReviewActionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => BulkReviewItemDto)
  items!: BulkReviewItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
