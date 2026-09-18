import { Inject, Injectable } from '@nestjs/common';
import { buildPhysicalIdentity } from './physical-identity-resolver';
import { PhysicalIdentity } from './physical-identity-types';
import { PhysicalAddressService } from './physical-address.service';
import { AddressInput } from './physical-address-resolver';
import { LANTMATERIET_PROPERTY_LOOKUP } from './physical-address.tokens';
import type { LantmaterietPropertyLookup } from './lantmateriet-property-lookup';

/**
 * BRF-117B — orkestrerar BRF-117A:s adressupplösning + fastighets-/
 * byggnadskedjan till den kanoniska `PhysicalIdentity`. READ-ONLY: gör inga
 * Prisma-skrivningar, persisterar inget (§15 - ingen auto-apply).
 */
@Injectable()
export class PhysicalIdentityService {
  constructor(
    private readonly addressService: PhysicalAddressService,
    @Inject(LANTMATERIET_PROPERTY_LOOKUP)
    private readonly propertyLookup: LantmaterietPropertyLookup,
  ) {}

  // BRF-123 STEG 9: `documentEvidence` frivillig (default tom) - se
  // `PhysicalAddressService.resolve()`/`buildAddressInputs()` för varför
  // detta aldrig kan ensamt skapa VERIFIED (Lantmäteriet måste fortfarande
  // bekräfta exakt husnummer, och alla BRF-122A-guards gäller oförändrat).
  async resolve(
    brfId: string,
    documentEvidence: AddressInput[] = [],
  ): Promise<PhysicalIdentity> {
    const addressResolution = await this.addressService.resolve(
      brfId,
      documentEvidence,
    );
    return buildPhysicalIdentity(addressResolution, (id) =>
      this.propertyLookup.resolveChain(id),
    );
  }
}
