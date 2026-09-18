import {
  decidePhysicalIdentityPersistence,
  StoredPhysicalIdentitySummary,
} from './physical-identity-persistence';
import { PhysicalIdentity } from './physical-identity-types';

function stored(
  overrides: Partial<StoredPhysicalIdentitySummary>,
): StoredPhysicalIdentitySummary {
  return {
    status: 'VERIFIED',
    lantmaterietObjectId: 'obj-1',
    street: 'Växthusgatan 20 B',
    postalCode: '43160',
    city: 'Mölndal',
    firstVerifiedAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  };
}

function identity(overrides: Partial<PhysicalIdentity>): PhysicalIdentity {
  const primaryAddress = {
    street: 'Växthusgatan 20 B',
    postalCode: '43160',
    city: 'Mölndal',
    latitude: 57.66,
    longitude: 12.02,
    objectId: 'obj-1',
    isPrimary: true,
  };
  return {
    brfId: 'brf-1',
    status: 'VERIFIED',
    primaryAddress,
    properties: [],
    buildings: [],
    addresses: [primaryAddress],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: null,
      buildingSource: null,
      resolvedAt: '2026-09-09T00:00:00.000Z',
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('decidePhysicalIdentityPersistence — BRF-117D degraderingsskydd', () => {
  it('ingen tidigare rad + VERIFIED ⇒ skriver och sätter first/lastVerifiedAt', () => {
    const d = decidePhysicalIdentityPersistence(null, identity({}));
    expect(d.applyIdentity).toBe(true);
    expect(d.setFirstVerifiedAt).toBe(true);
    expect(d.setLastVerifiedAt).toBe(true);
    expect(d.lastCheckOutcome).toBe('VERIFIED');
  });

  it('ingen tidigare rad + UNRESOLVED ⇒ skriver, men sätter aldrig firstVerifiedAt', () => {
    const d = decidePhysicalIdentityPersistence(
      null,
      identity({ status: 'UNRESOLVED', primaryAddress: null }),
    );
    expect(d.applyIdentity).toBe(true);
    expect(d.setFirstVerifiedAt).toBe(false);
    expect(d.setLastVerifiedAt).toBe(false);
  });

  it('ingen tidigare rad + tekniskt fel ⇒ skriver ingenting, bara felet bokförs', () => {
    const d = decidePhysicalIdentityPersistence(
      null,
      null,
      'Timeout mot Lantmäteriet',
    );
    expect(d.applyIdentity).toBe(false);
    expect(d.lastCheckOutcome).toBeNull();
    expect(d.lastCheckError).toBe('Timeout mot Lantmäteriet');
  });

  // --- STEG 7: de sju scenarierna, ordagrant ---

  it('1. VERIFIED → ny VERIFIED, SAMMA adress ⇒ uppdaterar (lastVerifiedAt), firstVerifiedAt orört', () => {
    const d = decidePhysicalIdentityPersistence(stored({}), identity({}));
    expect(d.applyIdentity).toBe(true);
    expect(d.setFirstVerifiedAt).toBe(false);
    expect(d.setLastVerifiedAt).toBe(true);
    expect(d.lastCheckOutcome).toBe('VERIFIED');
    expect(d.lastCheckError).toBeNull();
  });

  it('2. VERIFIED → timeout ⇒ status/adress orörd, felet bokförs separat, lastCheckOutcome lämnas oförändrat (null)', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({}),
      null,
      'Timeout mot Lantmäteriet (15s)',
    );
    expect(d.applyIdentity).toBe(false);
    expect(d.setFirstVerifiedAt).toBe(false);
    expect(d.setLastVerifiedAt).toBe(false);
    expect(d.lastCheckOutcome).toBeNull();
    expect(d.lastCheckError).toBe('Timeout mot Lantmäteriet (15s)');
  });

  it('3. VERIFIED → CANDIDATE ⇒ degraderas INTE, men lastCheckOutcome=CANDIDATE bokförs', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({}),
      identity({
        status: 'CANDIDATE',
        primaryAddress: {
          street: 'Annan gata 1',
          postalCode: null,
          city: null,
          latitude: null,
          longitude: null,
          objectId: null,
          isPrimary: true,
        },
      }),
    );
    expect(d.applyIdentity).toBe(false);
    expect(d.lastCheckOutcome).toBe('CANDIDATE');
    expect(d.lastCheckError).toBeNull();
  });

  it('4. VERIFIED → UNRESOLVED ⇒ degraderas INTE, men lastCheckOutcome=UNRESOLVED bokförs', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({}),
      identity({ status: 'UNRESOLVED', primaryAddress: null }),
    );
    expect(d.applyIdentity).toBe(false);
    expect(d.lastCheckOutcome).toBe('UNRESOLVED');
  });

  it('5. VERIFIED → en ANNAN VERIFIED-adress ⇒ skrivs INTE över, flaggas som CONFLICT med en förklarande note', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({}),
      identity({
        primaryAddress: {
          street: 'Helt annan gata 5',
          postalCode: '41234',
          city: 'Göteborg',
          latitude: 57.7,
          longitude: 11.9,
          objectId: 'obj-2',
          isPrimary: true,
        },
      }),
    );
    expect(d.applyIdentity).toBe(false);
    expect(d.setLastVerifiedAt).toBe(false);
    expect(d.lastCheckOutcome).toBe('CONFLICT');
    expect(d.note).toMatch(/avvikande/i);
  });

  it('6. UNRESOLVED → VERIFIED ⇒ skrivs, firstVerifiedAt sätts (första gången verifierad)', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({
        status: 'UNRESOLVED',
        lantmaterietObjectId: null,
        firstVerifiedAt: null,
      }),
      identity({}),
    );
    expect(d.applyIdentity).toBe(true);
    expect(d.setFirstVerifiedAt).toBe(true);
    expect(d.setLastVerifiedAt).toBe(true);
  });

  it('7. CONFLICT → VERIFIED efter tydlig upplösning ⇒ skrivs, firstVerifiedAt sätts', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({
        status: 'CONFLICT',
        lantmaterietObjectId: null,
        firstVerifiedAt: null,
      }),
      identity({}),
    );
    expect(d.applyIdentity).toBe(true);
    expect(d.setFirstVerifiedAt).toBe(true);
    expect(d.setLastVerifiedAt).toBe(true);
  });

  it('en tidigare degraderad CANDIDATE-utfall som SEDAN blir VERIFIED igen sätter INTE om firstVerifiedAt (redan satt)', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({ firstVerifiedAt: new Date('2026-01-01T00:00:00.000Z') }),
      identity({}),
    );
    expect(d.setFirstVerifiedAt).toBe(false);
  });

  it('samma adress men objektid saknas på båda sidor ⇒ jämförs ändå via normaliserad adresstext (fallback), räknas som samma', () => {
    const d = decidePhysicalIdentityPersistence(
      stored({ lantmaterietObjectId: null }),
      identity({
        primaryAddress: {
          street: 'Växthusgatan 20 B',
          postalCode: '43160',
          city: 'Mölndal',
          latitude: null,
          longitude: null,
          objectId: null,
          isPrimary: true,
        },
      }),
    );
    expect(d.applyIdentity).toBe(true);
    expect(d.setLastVerifiedAt).toBe(true);
  });
});
