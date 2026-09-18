import {
  ADDRESS_BASED_SOURCE,
  REGISTER_UNIT_BASED_SOURCE,
  getPhysicalIdentityVerificationMode,
} from './physical-identity-verification-mode';
import { PhysicalIdentity } from './physical-identity-types';

function identity(addressSource: string): PhysicalIdentity {
  return {
    brfId: 'brf-1',
    status: 'VERIFIED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource,
      propertySource: null,
      buildingSource: null,
      resolvedAt: '2026-09-12T00:00:00.000Z',
    },
    notes: [],
    applied: false,
  };
}

describe('BRF-132 STEG 1: getPhysicalIdentityVerificationMode()', () => {
  it('adressbaserad källsträng ⇒ ADDRESS_BASED', () => {
    expect(
      getPhysicalIdentityVerificationMode(identity(ADDRESS_BASED_SOURCE)),
    ).toBe('ADDRESS_BASED');
  });

  it('registerenhetbaserad källsträng ⇒ REGISTER_UNIT_BASED', () => {
    expect(
      getPhysicalIdentityVerificationMode(identity(REGISTER_UNIT_BASED_SOURCE)),
    ).toBe('REGISTER_UNIT_BASED');
  });

  it('aldrig kontrollerad BRF ("(ingen kontroll gjord ännu)") ⇒ UNKNOWN, aldrig gissat', () => {
    expect(
      getPhysicalIdentityVerificationMode(
        identity('(ingen kontroll gjord ännu)'),
      ),
    ).toBe('UNKNOWN');
  });

  it('en okänd, framtida tredje källsträng ⇒ UNKNOWN, aldrig gissat', () => {
    expect(
      getPhysicalIdentityVerificationMode(identity('Någon annan källa')),
    ).toBe('UNKNOWN');
  });

  it('tom sträng ⇒ UNKNOWN', () => {
    expect(getPhysicalIdentityVerificationMode(identity(''))).toBe('UNKNOWN');
  });
});
