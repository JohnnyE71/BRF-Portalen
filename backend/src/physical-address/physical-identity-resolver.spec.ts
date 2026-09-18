import {
  buildPhysicalIdentity,
  buildPhysicalIdentityFromRegisterenhet,
} from './physical-identity-resolver';
import { PhysicalAddressResolution } from './physical-address-resolver';
import { PropertyChainOutcome } from './lantmateriet-property-lookup';
import { transformGeometryToWgs84 } from '../lantmateriet/geo/crs-transform';

function verifiedAddress(): PhysicalAddressResolution {
  const normalized = {
    streetName: 'Växthusgatan',
    houseNumber: '20',
    houseNumberSuffix: 'B',
    postalCode: '43160',
    postalCity: 'Mölndal',
    comparisonKey: 'växthusgatan|20|b|43160|mölndal',
    display: 'Växthusgatan 20 B, 431 60 Mölndal',
  };
  const candidate = {
    source: 'BRF_RECORD' as const,
    sourceReference: 'Brf.correspondence*',
    raw: {
      careOf: null,
      street: 'Växthusgatan 20B',
      postalCode: '43160',
      postalCity: 'Mölndal',
    },
    shape: 'PHYSICAL_ADDRESS' as const,
    normalized,
    eligible: true,
    rejectReason: null,
  };
  return {
    brfId: 'brf-dalen',
    status: 'VERIFIED',
    resolvedAt: '2026-09-08T00:00:00.000Z',
    resolutionMethod: 'LANTMATERIET_FRITEXT',
    confidence: 'HIGH',
    primary: candidate,
    candidates: [candidate],
    distinctPhysicalAddresses: [normalized.display],
    lantmateriet: {
      attempted: true,
      outcome: 'MATCHES',
      note: null,
      requests: 1,
      matches: [
        {
          objektidentitet: 'addr-1',
          adress: 'Mölndal Växthusgatan 20 B',
          exactHouseNumber: true,
        },
      ],
    },
    buildings: [],
    properties: [],
    conflicts: [],
    notes: ['Lantmäteriet bekräftar adressen (objektidentitet addr-1).'],
    applied: false,
  };
}

describe('buildPhysicalIdentity', () => {
  it('VERIFIED + RESOLVED-kedja ⇒ full PhysicalIdentity med adress, fastighet, byggnad och provenance', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: { easting: 319050, northing: 6398050 },
        registerenhet: {
          objektidentitet: 'regenhet-1',
          designation: 'Dalen 26',
        },
        municipality: 'Mölndal',
        properties: [
          {
            objektidentitet: 'regenhet-1',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [319000, 6398000],
                  [319100, 6398000],
                  [319100, 6398100],
                  [319000, 6398000],
                ],
              ],
            },
            arealSqm: 1234,
          },
        ],
        buildings: [
          {
            objektidentitet: 'b-1',
            propertyObjectId: 'regenhet-1',
            isMainBuilding: true,
            constructionYear: 1929,
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [319010, 6398010],
                  [319020, 6398010],
                  [319020, 6398020],
                  [319010, 6398010],
                ],
              ],
            },
          },
        ],
        addresses: [],
        warnings: [],
        requests: 4,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), (id) => {
      expect(id).toBe('addr-1');
      return Promise.resolve(chain);
    });

    expect(identity.status).toBe('VERIFIED');
    expect(identity.primaryAddress).toMatchObject({
      street: 'Växthusgatan 20 B, 431 60 Mölndal',
      objectId: 'addr-1',
    });
    expect(identity.primaryAddress!.latitude).toBeGreaterThan(55);
    expect(identity.primaryAddress!.longitude).toBeGreaterThan(10);
    expect(identity.properties).toHaveLength(1);
    expect(identity.properties[0]).toMatchObject({
      objectId: 'regenhet-1',
      designation: 'Dalen 26',
      arealSqm: 1234,
    });
    expect(identity.properties[0].geometry?.type).toBe('Polygon');
    // BRF-130: fastighetens centroid beräknas från geometrin (samma
    // wgsGeometryCentroid() som byggnadens), aldrig kvar som null när en
    // riktig polygon finns.
    expect(identity.properties[0].centroid).not.toBeNull();
    expect(identity.buildings).toHaveLength(1);
    expect(identity.buildings[0].centroid).not.toBeNull();
    // BRF-130: Lantmäteriets EGET huvudbyggnad/nybyggnadsar trådas igenom
    // oförändrat - aldrig omtolkat eller gissat här.
    expect(identity.buildings[0].isMainBuilding).toBe(true);
    expect(identity.buildings[0].constructionYear).toBe(1929);
    expect(identity.provenance).toMatchObject({
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: 'Lantmäteriet Fastighetsindelning Direkt',
      buildingSource: 'Lantmäteriet Byggnad Direkt v3',
    });
    expect(typeof identity.provenance.resolvedAt).toBe('string');
    expect(identity.applied).toBe(false);
  });

  it('VERIFIED men kedjan NOT_ENABLED ⇒ status förblir VERIFIED, adress synlig, inga fastigheter/byggnader', async () => {
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve({ kind: 'NOT_ENABLED' }),
    );
    expect(identity.status).toBe('VERIFIED');
    expect(identity.primaryAddress?.objectId).toBe('addr-1');
    expect(identity.properties).toEqual([]);
    expect(identity.buildings).toEqual([]);
    expect(identity.notes.some((n) => n.includes('inte aktiverad'))).toBe(true);
  });

  it('VERIFIED men kedjan UNAVAILABLE ⇒ status förblir VERIFIED, felet syns i notes', async () => {
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve({
        kind: 'UNAVAILABLE',
        note: 'Belägenhetsadress GET /{id}: NETWORK_ERROR',
        requests: 1,
      }),
    );
    expect(identity.status).toBe('VERIFIED');
    expect(identity.notes).toContain(
      'Belägenhetsadress GET /{id}: NETWORK_ERROR',
    );
  });

  it('CONFLICT-adress ⇒ CONFLICT utan primaryAddress, ingen kedja anropas', async () => {
    const resolveChain = jest.fn();
    const conflict: PhysicalAddressResolution = {
      ...verifiedAddress(),
      status: 'CONFLICT',
      primary: null,
    };
    const identity = await buildPhysicalIdentity(conflict, resolveChain);
    expect(identity.status).toBe('CONFLICT');
    expect(identity.primaryAddress).toBeNull();
    expect(resolveChain).not.toHaveBeenCalled();
  });

  it('CANDIDATE-adress (inte externt verifierad) ⇒ status CANDIDATE, adress visas utan koordinat/objectId, ingen kedja', async () => {
    const resolveChain = jest.fn();
    const candidateResolution: PhysicalAddressResolution = {
      ...verifiedAddress(),
      status: 'CANDIDATE',
    };
    const identity = await buildPhysicalIdentity(
      candidateResolution,
      resolveChain,
    );
    expect(identity.status).toBe('CANDIDATE');
    expect(identity.primaryAddress).toMatchObject({
      latitude: null,
      longitude: null,
      objectId: null,
    });
    expect(resolveChain).not.toHaveBeenCalled();
  });

  it('UNRESOLVED/NOT_APPLICABLE ⇒ ingen kedja anropas, applied alltid false', async () => {
    const resolveChain = jest.fn();
    const unresolved: PhysicalAddressResolution = {
      ...verifiedAddress(),
      status: 'UNRESOLVED',
      primary: null,
    };
    const identity = await buildPhysicalIdentity(unresolved, resolveChain);
    expect(identity.status).toBe('UNRESOLVED');
    expect(identity.applied).toBe(false);
    expect(resolveChain).not.toHaveBeenCalled();
  });

  it('BRF-117C DEL 8: flera fastigheter (properties[]) förs igenom oförändrat - ingen "välj första"-logik i resolvern', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: {
          objektidentitet: 'regenhet-1',
          designation: 'Dalen 26',
        },
        municipality: 'Mölndal',
        properties: [
          {
            objektidentitet: 'yta-1',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [12.0, 57.6],
                  [12.01, 57.6],
                  [12.01, 57.61],
                  [12.0, 57.6],
                ],
              ],
            },
            arealSqm: null,
          },
          {
            objektidentitet: 'yta-2',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [12.1, 57.7],
                  [12.11, 57.7],
                  [12.11, 57.71],
                  [12.1, 57.7],
                ],
              ],
            },
            arealSqm: null,
          },
        ],
        buildings: [],
        addresses: [],
        warnings: [],
        requests: 5,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve(chain),
    );
    expect(identity.properties).toHaveLength(2);
    expect(identity.properties.map((p) => p.objectId)).toEqual([
      'yta-1',
      'yta-2',
    ]);
  });

  it('BRF-117C DEL 15: byggnadsgeometri (EPSG:3006) transformeras EXAKT en gång - resultatet matchar en oberoende, direkt beräknad transform', async () => {
    const rawBuildingGeometry = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [319000, 6398000],
          [319100, 6398000],
          [319100, 6398100],
          [319000, 6398000],
        ],
      ],
    };
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: { objektidentitet: 'regenhet-1', designation: null },
        municipality: null,
        properties: [],
        buildings: [
          {
            objektidentitet: 'b-1',
            propertyObjectId: 'regenhet-1',
            geometry: rawBuildingGeometry,
            isMainBuilding: null,
            constructionYear: null,
          },
        ],
        addresses: [],
        warnings: [],
        requests: 1,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve(chain),
    );
    const expected = transformGeometryToWgs84(rawBuildingGeometry)!;
    expect(identity.buildings[0].geometry).toEqual(expected);
    // Om geometrin råkade transformeras två gånger skulle koordinaterna INTE ligga i Sverige längre.
    const [lng, lat] = (
      identity.buildings[0].geometry as { coordinates: number[][][] }
    ).coordinates[0][0];
    expect(lat).toBeGreaterThan(55);
    expect(lat).toBeLessThan(69.5);
    expect(lng).toBeGreaterThan(10.5);
  });

  it('BRF-117C DEL 15: en fastighets CRS84-geometri (Fastighetsindelning) transformeras ALDRIG - felaktig dubbeltransform skulle ge uppenbart trasiga koordinater', async () => {
    // Samma verkliga koordinater som Dalen nr 26:s fastighetsyta (redan WGS84).
    const alreadyWgs84 = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [12.010526380696225, 57.65852616849468],
          [12.010846682262404, 57.65857861899266],
          [12.010526380696225, 57.65852616849468],
        ],
      ],
    };
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: {
          objektidentitet: 'regenhet-1',
          designation: 'Dalen 26',
        },
        municipality: 'Mölndal',
        properties: [
          {
            objektidentitet: 'yta-1',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: alreadyWgs84,
            arealSqm: null,
          },
        ],
        buildings: [],
        addresses: [],
        warnings: [],
        requests: 1,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve(chain),
    );
    const [lng, lat] = identity.properties[0].geometry!.coordinates[0][0];
    expect(lat).toBeCloseTo(57.65852616849468, 9);
    expect(lng).toBeCloseTo(12.010526380696225, 9);
  });

  it('BRF-120B STEG 5/7: primäradressen identifieras via objektidentitet - "20A ≡ 20 A" (olika textformat) spelar ingen roll för matchningen', async () => {
    // Ingångskandidatens display ("Växthusgatan 20 B, 431 60 Mölndal", mellanslag+ort)
    // skiljer sig textmässigt från Lantmäteriets EGNA registerenhet-svar
    // ("Växthusgatan 20B", inget mellanslag, ingen ort) - matchningen sker
    // ändå korrekt eftersom den avgörs av objektidentitet, aldrig textjämförelse.
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: {
          objektidentitet: 'regenhet-1',
          designation: 'Dalen 26',
        },
        municipality: 'Mölndal',
        properties: [],
        buildings: [],
        addresses: [
          {
            objektidentitet: 'addr-1',
            street: 'Växthusgatan 20B',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
          {
            objektidentitet: 'addr-2',
            street: 'Växthusgatan 20A',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
        ],
        warnings: [],
        requests: 2,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve(chain),
    );
    expect(identity.primaryAddress?.objectId).toBe('addr-1');
    expect(identity.primaryAddress?.isPrimary).toBe(true);
    // Lantmäteriets EGET canonical-värde behålls (STEG 5) - inte fritext-
    // svarets "Växthusgatan 20 B, 431 60 Mölndal".
    expect(identity.primaryAddress?.street).toBe('Växthusgatan 20B');
    expect(identity.addresses).toHaveLength(2);
    expect(
      identity.addresses.find((a) => a.objectId === 'addr-2')?.isPrimary,
    ).toBe(false);
  });

  it('BRF-120B STEG 5: dubblettadresser i registerenhet-svaret (samma objektidentitet två gånger) dedupliceras till EN rad', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: {
          objektidentitet: 'regenhet-1',
          designation: 'Dalen 26',
        },
        municipality: 'Mölndal',
        properties: [],
        buildings: [],
        addresses: [
          {
            objektidentitet: 'addr-1',
            street: 'Växthusgatan 20B',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
          // Samma objektidentitet förekommer två gånger (t.ex. en paginerad/
          // dubbelräknad Lantmäteriet-sida) - ska INTE ge två rader.
          {
            objektidentitet: 'addr-1',
            street: 'Växthusgatan 20B',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
        ],
        warnings: [],
        requests: 1,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve(chain),
    );
    expect(identity.addresses).toHaveLength(1);
    expect(identity.addresses[0].objectId).toBe('addr-1');
  });

  it('BRF-120B STEG 3/14: registerenhet-svaret saknar den redan verifierade ingångsadressen ⇒ den läggs ändå till (aldrig förlorad), flaggad primär', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: {
          objektidentitet: 'regenhet-1',
          designation: 'Dalen 26',
        },
        municipality: 'Mölndal',
        properties: [],
        buildings: [],
        // Endast en ANNAN adress i svaret - "addr-1" (ingångsadressen) saknas helt.
        addresses: [
          {
            objektidentitet: 'addr-2',
            street: 'Växthusgatan 20A',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
        ],
        warnings: [],
        requests: 1,
      },
    };
    const identity = await buildPhysicalIdentity(verifiedAddress(), () =>
      Promise.resolve(chain),
    );
    expect(identity.addresses).toHaveLength(2);
    const primary = identity.addresses.find((a) => a.isPrimary);
    expect(primary?.objectId).toBe('addr-1');
    expect(primary?.street).toBe('Växthusgatan 20 B, 431 60 Mölndal');
  });
});

describe('BRF-125: buildPhysicalIdentityFromRegisterenhet()', () => {
  it('RESOLVED med minst en fastighetsyta ⇒ VERIFIED, korrekt provenance (fastighetsbeteckning, inte belägenhetsadress)', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: { objektidentitet: 'reg-1', designation: 'Dalen 26' },
        municipality: 'Mölndal',
        properties: [
          {
            objektidentitet: 'reg-1',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: { type: 'Polygon', coordinates: [] },
            arealSqm: null,
          },
        ],
        buildings: [],
        addresses: [],
        warnings: [],
        requests: 2,
      },
    };
    const identity = await buildPhysicalIdentityFromRegisterenhet(
      'brf-1',
      'reg-1',
      'Dalen 26',
      () => Promise.resolve(chain),
    );
    expect(identity.status).toBe('VERIFIED');
    expect(identity.properties).toHaveLength(1);
    expect(identity.provenance.addressSource).toBe(
      'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)',
    );
    expect(identity.provenance.propertySource).toBe(
      'Lantmäteriet Fastighetsindelning Direkt',
    );
    expect(identity.applied).toBe(false);
  });

  it('0 fastighetsytor ⇒ UNRESOLVED (tvingar aldrig fram VERIFIED utan stöd)', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: { objektidentitet: 'reg-1', designation: 'Dalen 26' },
        municipality: 'Mölndal',
        properties: [],
        buildings: [],
        addresses: [],
        warnings: [
          'Fastighetsindelning Direkt gav inga fastighetsytor för registerenheten.',
        ],
        requests: 1,
      },
    };
    const identity = await buildPhysicalIdentityFromRegisterenhet(
      'brf-1',
      'reg-1',
      'Dalen 26',
      () => Promise.resolve(chain),
    );
    expect(identity.status).toBe('UNRESOLVED');
    expect(identity.properties).toEqual([]);
  });

  it('NOT_ENABLED ⇒ UNRESOLVED med förklarande anteckning', async () => {
    const identity = await buildPhysicalIdentityFromRegisterenhet(
      'brf-1',
      'reg-1',
      'Dalen 26',
      () => Promise.resolve({ kind: 'NOT_ENABLED' }),
    );
    expect(identity.status).toBe('UNRESOLVED');
    expect(identity.notes.some((n) => n.includes('inte aktiverad'))).toBe(true);
  });

  it('UNAVAILABLE ⇒ UNRESOLVED, felet syns i notes', async () => {
    const identity = await buildPhysicalIdentityFromRegisterenhet(
      'brf-1',
      'reg-1',
      'Dalen 26',
      () =>
        Promise.resolve({
          kind: 'UNAVAILABLE',
          note: 'Fastighetsindelning Direkt: NETWORK_ERROR',
          requests: 1,
        }),
    );
    expect(identity.status).toBe('UNRESOLVED');
    expect(identity.notes).toContain(
      'Fastighetsindelning Direkt: NETWORK_ERROR',
    );
  });

  it('flera adresser ⇒ alfabetiskt först sorterad blir primär (ingen belägenhetsadress att förankra mot)', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: { objektidentitet: 'reg-1', designation: 'Dalen 26' },
        municipality: 'Mölndal',
        properties: [
          {
            objektidentitet: 'reg-1',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
          },
        ],
        buildings: [],
        addresses: [
          {
            objektidentitet: 'addr-b',
            street: 'Växthusgatan 20B',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
          {
            objektidentitet: 'addr-a',
            street: 'Växthusgatan 20A',
            postalCode: '43160',
            city: 'Mölndal',
            point: null,
          },
        ],
        warnings: [],
        requests: 3,
      },
    };
    const identity = await buildPhysicalIdentityFromRegisterenhet(
      'brf-1',
      'reg-1',
      'Dalen 26',
      () => Promise.resolve(chain),
    );
    expect(identity.primaryAddress?.objectId).toBe('addr-a');
    expect(identity.addresses).toHaveLength(2);
    expect(
      identity.notes.some((n) => n.includes('2 belägenhetsadresser')),
    ).toBe(true);
  });

  it('inga adresser alls ⇒ primaryAddress null, men VERIFIED (fastigheten finns, adressen okänd)', async () => {
    const chain: PropertyChainOutcome = {
      kind: 'RESOLVED',
      chain: {
        addressPoint: null,
        registerenhet: { objektidentitet: 'reg-1', designation: 'Dalen 26' },
        municipality: 'Mölndal',
        properties: [
          {
            objektidentitet: 'reg-1',
            designation: 'Dalen 26',
            municipality: 'Mölndal',
            geometry: null,
            arealSqm: null,
          },
        ],
        buildings: [],
        addresses: [],
        warnings: [],
        requests: 2,
      },
    };
    const identity = await buildPhysicalIdentityFromRegisterenhet(
      'brf-1',
      'reg-1',
      'Dalen 26',
      () => Promise.resolve(chain),
    );
    expect(identity.status).toBe('VERIFIED');
    expect(identity.primaryAddress).toBeNull();
    expect(identity.addresses).toEqual([]);
  });
});
