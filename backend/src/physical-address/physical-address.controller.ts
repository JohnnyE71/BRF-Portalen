import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  AddressInput,
  PhysicalAddressResolution,
} from './physical-address-resolver';
import { PhysicalAddressService } from './physical-address.service';
import { PhysicalIdentityPersistenceService } from './physical-identity-persistence.service';
import { PhysicalIdentity } from './physical-identity-types';
import { VerifyWithEvidenceDto } from './dto/verify-with-evidence.dto';

/** BRF-123 STEG 9 - explicit mappning DTO → AddressInput (aldrig en rå spread, BRF-102). */
function toDocumentEvidenceInputs(
  dto: VerifyWithEvidenceDto | undefined,
): AddressInput[] {
  if (!dto?.documentEvidence?.length) return [];
  return dto.documentEvidence.map((e) => ({
    source: 'DOCUMENT_EVIDENCE' as const,
    sourceReference: e.sourceReference,
    address: {
      careOf: null,
      street: e.street,
      postalCode: e.postalCode ?? null,
      postalCity: e.postalCity ?? null,
    },
  }));
}

/**
 * BRF-117A/B/D — fysisk identitet. `physical-address` förblir den
 * read-only, ALLTID live upplösta adressvyn (BRF-117A - används bl.a. av
 * "Fysisk adress"-raden och Street View-adaptern, se BRF-117D STEG 3/frontend
 * `AboutCard`). `physical-identity` (BRF-117D) är däremot uppdelad: GET
 * läser ENDAST den PERMANENT lagrade identiteten (aldrig ett Lantmäteriet-
 * anrop), och en explicit POST .../verify kör en NY, degraderingsskyddad
 * live-omkontroll. Se CLAUDE.md/BRF-117D DEL 4 ("READ vs VERIFY/REFRESH").
 */
@Controller('brfs')
export class PhysicalAddressController {
  constructor(
    private readonly service: PhysicalAddressService,
    private readonly persistence: PhysicalIdentityPersistenceService,
  ) {}

  /** BRF-117A: enbart adressupplösningen (VERIFIED/CANDIDATE/CONFLICT/UNRESOLVED). */
  @Get(':id/physical-address')
  resolve(@Param('id') id: string): Promise<PhysicalAddressResolution> {
    return this.service.resolve(id);
  }

  /**
   * BRF-117D: läser den PERMANENT lagrade fysiska identiteten - GÖR ALDRIG
   * ett Lantmäteriet-anrop. En BRF som aldrig kontrollerats returneras som
   * UNRESOLVED med en tydlig "inte kontrollerad ännu"-anteckning.
   */
  @Get(':id/physical-identity')
  getStoredIdentity(@Param('id') id: string): Promise<PhysicalIdentity> {
    return this.persistence.getStored(id);
  }

  /**
   * BRF-117D: kör en NY, live upplösning och tillämpar det centrala
   * degraderingsskyddet innan något skrivs - en redan VERIFIED rad kan
   * aldrig automatiskt försämras av detta anrop. Returnerar alltid den
   * (eventuellt oförändrade) lagrade identiteten efteråt.
   *
   * BRF-123 STEG 9: en frivillig `documentEvidence`-body låter en explicit,
   * redan importerad dokumentuppgift (t.ex. en fastighetsadress ur en
   * årsredovisning) delta som EN extra kandidat i EXAKT samma guardade
   * pipeline - ett anrop utan body är bit-för-bit oförändrat.
   */
  @Post(':id/physical-identity/verify')
  verifyIdentity(
    @Param('id') id: string,
    @Body() body?: VerifyWithEvidenceDto,
  ): Promise<PhysicalIdentity> {
    return this.persistence.verifyAndPersist(
      id,
      toDocumentEvidenceInputs(body),
    );
  }
}
