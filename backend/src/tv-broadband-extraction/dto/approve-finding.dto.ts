import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { PriceUnit, ServiceType } from '../../../generated/prisma/client';

/**
 * BRF-025B DEL 24/25/26: den mänskliga granskaren väljer EXPLICIT vilka
 * fält av ExtractedFinding.proposedFields som faktiskt ska skrivas till
 * AgreementService - inget fält skrivs "automatiskt" bara för att
 * extraktionen föreslog det (DEL 25: delvis godkännande är förstahandsvalet,
 * inte ett specialfall).
 */
export class ApprovedFieldsDto {
  @IsOptional()
  @IsIn(['BROADBAND', 'TV'])
  serviceType?: ServiceType;

  /** DEL 26: rått, mänskligt bekräftat namn - löses till en Supplier via SupplierService.findOrCreate() i approve-steget, ALDRIG i extraktionen. */
  @IsOptional()
  @IsString()
  supplierName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  speedDownMbps?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  speedUpMbps?: number;

  @IsOptional()
  @IsBoolean()
  groupAgreement?: boolean;

  @IsOptional()
  @IsBoolean()
  includedInFee?: boolean;

  @IsOptional()
  @IsBoolean()
  fiberToProperty?: boolean;

  @IsOptional()
  @IsBoolean()
  openNetwork?: boolean;

  @IsOptional()
  @IsString()
  networkOwnerName?: string;

  @IsOptional()
  @IsString()
  communicationsOperatorName?: string;

  @IsOptional()
  @IsString()
  tvPackageName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  tvBoxCount?: number;

  @IsOptional()
  @IsDateString()
  validTo?: string;
}

/**
 * DEL 11/12/36: pris skrivs UTESLUTANDE när granskaren EXPLICIT bekräftar
 * att beloppet faktiskt är ett tjänstepris (inte bara en kostnadsrad) OCH
 * själv anger enheten - aldrig härlett/gissat av extraktionen.
 */
export class ApprovedPriceDto {
  @Type(() => Number)
  amount!: number;

  @IsIn(['PER_APARTMENT_MONTH', 'TOTAL_MONTH', 'TOTAL_YEAR'])
  unit!: PriceUnit;
}

export class ApproveFindingDto {
  @ValidateNested()
  @Type(() => ApprovedFieldsDto)
  approvedFields!: ApprovedFieldsDto;

  /** DEL 24: BRF:en kan redan ha ett relevant Agreement - anges av granskaren efter att UI visat befintliga avtal, aldrig gissat av servern. */
  @IsOptional()
  @IsString()
  agreementId?: string;

  /** DEL 24/25 komplettering: en redan existerande AgreementService att UPPDATERA istället för att skapa en ny. */
  @IsOptional()
  @IsString()
  existingAgreementServiceId?: string;

  /** Krävs ENDAST när en HELT NY AgreementService skapas (DEL 15: aldrig gissat av systemet - "avtalets startdatum" defaultar annars till dagens datum). */
  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovedPriceDto)
  approvedPrice?: ApprovedPriceDto;

  /**
   * BRF-025C DEL 10/14/15: exakt vilka fältnamn (samma nycklar som
   * `ApprovedFieldsDto`, t.ex. "supplierName") granskaren EXPLICIT
   * bekräftat ska skriva över ett befintligt, avvikande värde - trots att
   * jämförelsen visade KONFLIKT/SVAGARE_EVIDENS/STARKARE_NYARE_EVIDENS.
   * Ett godkänt fält som INTE finns här och som avviker från ett
   * befintligt värde skrivs ALDRIG (DEL 10: default är "behåll
   * befintligt") - se `TvBroadbandExtractionService.approveFinding()`.
   */
  @IsOptional()
  @IsString({ each: true })
  confirmedConflictFields?: string[];

  /**
   * BRF-025C DEL 17/18: explicit bekräftelse att en NY tjänst ska skapas
   * trots att en EXACT matchande befintlig tjänst redan hittades - utan
   * denna flagga blockerar `approveFinding()` skapandet (duplicate guard).
   */
  @IsOptional()
  @IsBoolean()
  confirmDuplicateCreate?: boolean;
}
