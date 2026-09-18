import {
  computeIdentityFingerprint,
  computeReviewVersion,
} from './physical-identity-review-fingerprint';
import { PhysicalIdentity } from '../physical-identity-types';

function identity(overrides: Partial<PhysicalIdentity> = {}): PhysicalIdentity {
  return {
    brfId: 'brf-1',
    status: 'VERIFIED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: null,
      buildingSource: null,
      resolvedAt: '2026-09-13T00:00:00.000Z',
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('BRF-133: computeIdentityFingerprint()', () => {
  it('två identiska identiteter ger samma fingerprint', () => {
    const a = identity({
      properties: [
        {
          objectId: 'p1',
          designation: 'X 1:1',
          municipality: 'M',
          geometry: null,
          centroid: { lat: 1, lng: 1 },
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    const b = identity({
      properties: [
        {
          objectId: 'p1',
          designation: 'X 1:1',
          municipality: 'M',
          geometry: null,
          centroid: { lat: 1, lng: 1 },
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    expect(computeIdentityFingerprint(a)).toBe(computeIdentityFingerprint(b));
  });

  it('property-ordning påverkar aldrig fingerprinten (sorterad internt)', () => {
    const a = identity({
      properties: [
        {
          objectId: 'p2',
          designation: null,
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
        {
          objectId: 'p1',
          designation: null,
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    const b = identity({
      properties: [
        {
          objectId: 'p1',
          designation: null,
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
        {
          objectId: 'p2',
          designation: null,
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    expect(computeIdentityFingerprint(a)).toBe(computeIdentityFingerprint(b));
  });

  it('ett ändrat byggår ger en ANNAN fingerprint', () => {
    const base = identity({
      buildings: [
        {
          objectId: 'b1',
          propertyObjectId: 'p1',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: 1990,
        },
      ],
    });
    const changed = identity({
      buildings: [
        {
          objectId: 'b1',
          propertyObjectId: 'p1',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: 1991,
        },
      ],
    });
    expect(computeIdentityFingerprint(base)).not.toBe(
      computeIdentityFingerprint(changed),
    );
  });

  it('notes/resolvedAt påverkar ALDRIG fingerprinten (volatila fält)', () => {
    const a = identity({
      notes: ['A'],
      provenance: {
        addressSource: 'X',
        propertySource: null,
        buildingSource: null,
        resolvedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const b = identity({
      notes: ['B', 'C'],
      provenance: {
        addressSource: 'X',
        propertySource: null,
        buildingSource: null,
        resolvedAt: '2026-06-01T00:00:00.000Z',
      },
    });
    expect(computeIdentityFingerprint(a)).toBe(computeIdentityFingerprint(b));
  });

  it('en ändrad status ger en ANNAN fingerprint', () => {
    const a = identity({ status: 'VERIFIED' });
    const b = identity({ status: 'CONFLICT' });
    expect(computeIdentityFingerprint(a)).not.toBe(
      computeIdentityFingerprint(b),
    );
  });
});

describe('BRF-133: computeReviewVersion()', () => {
  const base = {
    currentFingerprint: 'aaa',
    proposedFingerprint: 'bbb',
    classification: 'STRUCTURAL_CHANGE' as const,
    status: 'OPEN',
  };

  it('samma indata ger samma version', () => {
    expect(computeReviewVersion(base)).toBe(computeReviewVersion({ ...base }));
  });

  it('en ändrad currentFingerprint (canonical data ändrad) ger en ANNAN version', () => {
    expect(computeReviewVersion(base)).not.toBe(
      computeReviewVersion({ ...base, currentFingerprint: 'ccc' }),
    );
  });

  it('en ändrad status (t.ex. ett samtidigt beslut) ger en ANNAN version', () => {
    expect(computeReviewVersion(base)).not.toBe(
      computeReviewVersion({ ...base, status: 'APPROVED' }),
    );
  });
});
