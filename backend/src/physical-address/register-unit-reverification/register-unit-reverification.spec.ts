import {
  resolveRegisterUnitBased,
  RegisterUnitInput,
} from './register-unit-reverification';
import { PropertyChainOutcome } from '../lantmateriet-property-lookup';

const FIXED_NOW = () => new Date('2026-09-13T00:00:00.000Z');

function input(
  registerenhetId: string,
  overrides: Partial<RegisterUnitInput> = {},
): RegisterUnitInput {
  return {
    registerenhetId,
    designation: `Testkommun Test ${registerenhetId}`,
    source: 'PROPERTY_DESIGNATION_LOOKUP',
    lookedUpAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

function resolvedWithOneProperty(
  registerenhetId: string,
  addressObjectId = `addr-${registerenhetId}`,
): PropertyChainOutcome {
  return {
    kind: 'RESOLVED',
    chain: {
      addressPoint: null,
      registerenhet: { objektidentitet: registerenhetId, designation: null },
      municipality: 'Testkommun',
      properties: [
        {
          objektidentitet: `prop-${registerenhetId}`,
          designation: `Testkommun Test ${registerenhetId}`,
          municipality: 'Testkommun',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [12.0, 57.0],
                [12.001, 57.0],
                [12.001, 57.001],
                [12.0, 57.001],
                [12.0, 57.0],
              ],
            ],
          },
          arealSqm: null,
        },
      ],
      buildings: [
        {
          objektidentitet: `bld-${registerenhetId}`,
          propertyObjectId: registerenhetId,
          geometry: null,
          isMainBuilding: true,
          constructionYear: 1990,
        },
      ],
      addresses: [
        {
          objektidentitet: addressObjectId,
          street: `Testgatan ${registerenhetId}`,
          postalCode: '12345',
          city: 'Testköping',
          point: null,
        },
      ],
      warnings: [],
      requests: 3,
    },
  };
}

function resolvedEmpty(registerenhetId: string): PropertyChainOutcome {
  return {
    kind: 'RESOLVED',
    chain: {
      addressPoint: null,
      registerenhet: { objektidentitet: registerenhetId, designation: null },
      municipality: null,
      properties: [],
      buildings: [],
      addresses: [],
      warnings: [
        'Fastighetsindelning Direkt gav inga fastighetsytor för registerenheten.',
      ],
      requests: 1,
    },
  };
}

describe('BRF-132: resolveRegisterUnitBased()', () => {
  it('en registerenhet med en fastighet ⇒ VERIFIED fresh med exakt en property/building', async () => {
    const resolveChain = jest.fn(() =>
      Promise.resolve(resolvedWithOneProperty('r1')),
    );
    const result = await resolveRegisterUnitBased(
      'brf-1',
      [input('r1')],
      resolveChain,
      FIXED_NOW,
    );
    expect(result.checkError).toBeNull();
    expect(result.fresh?.status).toBe('VERIFIED');
    expect(result.fresh?.properties).toHaveLength(1);
    expect(result.fresh?.buildings).toHaveLength(1);
    expect(result.fresh?.provenance.addressSource).toBe(
      'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)',
    );
    expect(resolveChain).toHaveBeenCalledTimes(1);
  });

  it('två registerenheter (multi-property) ⇒ sammanfogade properties/buildings från BÅDA', async () => {
    const resolveChain = jest.fn((id: string) =>
      Promise.resolve(resolvedWithOneProperty(id)),
    );
    const result = await resolveRegisterUnitBased(
      'brf-1',
      [input('r1'), input('r2')],
      resolveChain,
      FIXED_NOW,
    );
    expect(result.fresh?.properties.map((p) => p.objectId).sort()).toEqual([
      'prop-r1',
      'prop-r2',
    ]);
    expect(result.fresh?.buildings).toHaveLength(2);
    expect(resolveChain).toHaveBeenCalledTimes(2);
  });

  it('en registerenhet ger tekniskt äkta men TOM Fastighetsindelning-yta ⇒ fortfarande VERIFIED (giltigt fynd, inte ett fel)', async () => {
    const resolveChain = jest.fn(() => Promise.resolve(resolvedEmpty('r1')));
    const result = await resolveRegisterUnitBased(
      'brf-1',
      [input('r1')],
      resolveChain,
      FIXED_NOW,
    );
    expect(result.checkError).toBeNull();
    expect(result.fresh?.status).toBe('VERIFIED');
    expect(result.fresh?.properties).toHaveLength(0);
  });

  it('en av flera registerenheter kastar ett tekniskt fel ⇒ HELA målet blir checkError, fresh=null (aldrig en delvis sammanfogning)', async () => {
    const resolveChain = jest.fn((id: string) => {
      if (id === 'r2')
        return Promise.reject(new Error('Timeout mot Lantmäteriet'));
      return Promise.resolve(resolvedWithOneProperty(id));
    });
    const result = await resolveRegisterUnitBased(
      'brf-1',
      [input('r1'), input('r2')],
      resolveChain,
      FIXED_NOW,
    );
    expect(result.fresh).toBeNull();
    expect(result.checkError).toContain('r2');
    expect(result.checkError).toContain('Timeout mot Lantmäteriet');
  });

  it('dedupelicerar adresser med samma objektidentitet över flera registerenheter', async () => {
    const resolveChain = jest.fn((id: string) =>
      Promise.resolve(resolvedWithOneProperty(id, 'shared-addr')),
    );
    const result = await resolveRegisterUnitBased(
      'brf-1',
      [input('r1'), input('r2')],
      resolveChain,
      FIXED_NOW,
    );
    expect(result.fresh?.addresses).toHaveLength(1);
  });

  it('väljer första hittade primaryAddress bland flera registerenheters delresultat', async () => {
    const resolveChain = jest.fn((id: string) =>
      Promise.resolve(resolvedWithOneProperty(id)),
    );
    const result = await resolveRegisterUnitBased(
      'brf-1',
      [input('r1'), input('r2')],
      resolveChain,
      FIXED_NOW,
    );
    expect(result.fresh?.primaryAddress).not.toBeNull();
  });
});
