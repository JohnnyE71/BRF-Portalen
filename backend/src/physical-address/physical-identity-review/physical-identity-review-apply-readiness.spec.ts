import { classifyApplyReadiness } from './physical-identity-review-apply-readiness';
import { computeIdentityFingerprint } from './physical-identity-review-fingerprint';
import { PhysicalIdentity } from '../physical-identity-types';

function identity(overrides: Partial<PhysicalIdentity> = {}): PhysicalIdentity {
  return {
    brfId: 'brf-1',
    status: 'VERIFIED',
    primaryAddress: null,
    properties: [
      {
        objectId: 'p1',
        designation: 'Testtrakt 1:1',
        municipality: 'Göteborg',
        geometry: null,
        centroid: null,
        arealSqm: null,
        addresses: [],
      },
    ],
    buildings: [
      {
        objectId: 'b1',
        propertyObjectId: 'p1',
        geometry: null,
        centroid: null,
        isMainBuilding: true,
        constructionYear: null,
      },
    ],
    addresses: [],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: null,
      buildingSource: null,
      resolvedAt: new Date().toISOString(),
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('BRF-140 STEG 18: classifyApplyReadiness()', () => {
  it('SAFE_TO_APPLY när fingerprint matchar och byggnadsmatchningen är entydig', () => {
    const current = identity();
    const proposed = identity({ notes: ['ändrat'] });
    const result = classifyApplyReadiness(current, {
      currentFingerprint: computeIdentityFingerprint(current),
      proposedSnapshot: proposed,
    });
    expect(result.classification).toBe('SAFE_TO_APPLY');
  });

  it('STALE när live fingerprint inte matchar lagrad currentFingerprint', () => {
    const current = identity();
    const proposed = identity();
    const result = classifyApplyReadiness(current, {
      currentFingerprint: 'stale-hash-som-inte-matchar',
      proposedSnapshot: proposed,
    });
    expect(result.classification).toBe('STALE');
  });

  it('AMBIGUOUS_MAPPING när förslagets byggnader inte kan kopplas entydigt', () => {
    const current = identity();
    const proposed = identity({
      properties: [
        {
          objectId: 'p1',
          designation: 'A',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
        {
          objectId: 'p2',
          designation: 'B',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
      buildings: [
        {
          objectId: 'b1',
          propertyObjectId: 'okänd-relation',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: null,
        },
      ],
    });
    const result = classifyApplyReadiness(current, {
      currentFingerprint: computeIdentityFingerprint(current),
      proposedSnapshot: proposed,
    });
    expect(result.classification).toBe('AMBIGUOUS_MAPPING');
  });

  it('PROPERTY_COUNT_DECREASED när förslaget har FÄRRE fastigheter än den lagrade identiteten (BRF-142-mönstret)', () => {
    const current = identity({
      properties: [
        {
          objectId: 'p1',
          designation: 'A',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
        {
          objectId: 'p2',
          designation: 'B',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    const proposed = identity({
      properties: [
        {
          objectId: 'p1',
          designation: 'A',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    const result = classifyApplyReadiness(current, {
      currentFingerprint: computeIdentityFingerprint(current),
      proposedSnapshot: proposed,
    });
    expect(result.classification).toBe('PROPERTY_COUNT_DECREASED');
  });

  it('OTHER_BLOCKER när förslaget har en dubblerad fastighet', () => {
    const current = identity();
    const proposed = identity({
      properties: [
        {
          objectId: 'p1',
          designation: 'A',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
        {
          objectId: 'p1',
          designation: 'A (dubblett)',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
      buildings: [],
    });
    const result = classifyApplyReadiness(current, {
      currentFingerprint: computeIdentityFingerprint(current),
      proposedSnapshot: proposed,
    });
    expect(result.classification).toBe('OTHER_BLOCKER');
  });
});
