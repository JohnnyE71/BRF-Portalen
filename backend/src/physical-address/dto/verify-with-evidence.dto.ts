import { Type } from 'class-transformer';
import {
  IsArray,
  IsOptional,
  IsString,
  MinLength,
  ValidateNested,
} from 'class-validator';

/**
 * BRF-123 STEG 9 — ett enskilt, explicit dokumentbevis för en fysisk adress
 * (t.ex. "Föreningens fastigheter är belägna på X" i en redan importerad
 * årsredovisning). ALDRIG en kontakt-/postadress. `sourceReference` ska
 * peka på det konkreta dokumentet/sidan beviset kommer ifrån (provenance).
 * Detta bevis är BARA ett extra kandidatvärde i den redan existerande,
 * oförändrade `resolvePhysicalAddress()`-pipelinen - svag/felaktig evidens
 * kan aldrig ensam skapa VERIFIED, eftersom Lantmäteriets oberoende
 * bekräftelse fortfarande krävs (se `physical-address-resolver.ts`).
 */
export class DocumentEvidenceAddressDto {
  @IsString()
  @MinLength(1)
  sourceReference!: string;

  @IsString()
  @MinLength(1)
  street!: string;

  @IsOptional()
  @IsString()
  postalCode?: string;

  @IsOptional()
  @IsString()
  postalCity?: string;
}

/**
 * Frivillig request-body för `POST .../physical-identity/verify`. Ett
 * anrop utan body (eller med en tom/utelämnad `documentEvidence`) är
 * bit-för-bit identiskt med det ursprungliga, redan produktionsverifierade
 * anropet (BRF-117D) - denna DTO lägger ALDRIG till ett obligatoriskt fält.
 */
export class VerifyWithEvidenceDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DocumentEvidenceAddressDto)
  documentEvidence?: DocumentEvidenceAddressDto[];
}
