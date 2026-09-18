import { validatePreWrite } from './physical-identity-pre-write-validation';
import { PhysicalIdentity } from './physical-identity-types';

function baseIdentity(overrides: Partial<PhysicalIdentity> = {}): PhysicalIdentity {
  return {
    brfId: 'brf-1',
    status: 'VERIFIED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt',
      resolvedAt: new Date().toISOString(),
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('BRF-140 STEG 7: validatePreWrite()', () => {
  it('ger inga issues för ett välformat förslag', () => {
    const identity = baseIdentity({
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
          constructionYear: 1970,
        },
      ],
    });
    expect(validatePreWrite(identity)).toEqual([]);
  });

  it('flaggar dubbla fastighets-id', () => {
    const identity = baseIdentity({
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
          designation: 'B',
          municipality: null,
          geometry: null,
          centroid: null,
          arealSqm: null,
          addresses: [],
        },
      ],
    });
    const issues = validatePreWrite(identity);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe('DUPLICATE_PROPERTY_ID');
  });

  it('flaggar 2+ huvudbyggnader för samma fastighet', () => {
    const identity = baseIdentity({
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
      buildings: [
        {
          objectId: 'b1',
          propertyObjectId: 'p1',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: null,
        },
        {
          objectId: 'b2',
          propertyObjectId: 'p1',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: null,
        },
      ],
    });
    const issues = validatePreWrite(identity);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe('AMBIGUOUS_MAIN_BUILDING');
  });

  it('tillåter 2+ huvudbyggnader när de hör till OLIKA fastigheter', () => {
    const identity = baseIdentity({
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
          propertyObjectId: 'p1',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: null,
        },
        {
          objectId: 'b2',
          propertyObjectId: 'p2',
          geometry: null,
          centroid: null,
          isMainBuilding: true,
          constructionYear: null,
        },
      ],
    });
    expect(validatePreWrite(identity)).toEqual([]);
  });

  it('flaggar saknad addressSource för VERIFIED med minst en fastighet', () => {
    const identity = baseIdentity({
      provenance: {
        addressSource: '',
        propertySource: null,
        buildingSource: null,
        resolvedAt: new Date().toISOString(),
      },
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
    const issues = validatePreWrite(identity);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe('MISSING_PROVENANCE');
  });

  it('kräver INTE addressSource när status inte är VERIFIED', () => {
    const identity = baseIdentity({
      status: 'CANDIDATE',
      provenance: {
        addressSource: '',
        propertySource: null,
        buildingSource: null,
        resolvedAt: new Date().toISOString(),
      },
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
    expect(validatePreWrite(identity)).toEqual([]);
  });
});
