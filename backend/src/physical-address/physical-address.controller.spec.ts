import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PhysicalAddressController } from './physical-address.controller';
import { PhysicalIdentity } from './physical-identity-types';

/**
 * BRF-119 STEG 3 — bevisar på API-nivå att en normal sidvisning
 * (`GET .../physical-identity`) ALDRIG rör Lantmäteriet: endpointen
 * anropar uteslutande `PhysicalIdentityPersistenceService.getStored()`
 * (en ren databasläsning), aldrig `.verifyAndPersist()` och aldrig
 * `PhysicalAddressService.resolve()` (den live adressupplösningen).
 *
 * Detta är en PERMANENT arkitekturregel (CLAUDE.md/BRF-119): kartans
 * tillgänglighet vid en normal sidladdning får aldrig bero på
 * Lantmäteriets driftsstatus just då.
 */
describe('PhysicalAddressController — GET physical-identity rör aldrig Lantmäteriet (BRF-119 STEG 3)', () => {
  it('getStoredIdentity() anropar ENDAST persistence.getStored() - aldrig verifyAndPersist, aldrig service.resolve', async () => {
    const calls: string[] = [];
    const fakePersistence = {
      getStored: (id: string) => {
        calls.push(`getStored:${id}`);
        return Promise.resolve({
          brfId: id,
          status: 'VERIFIED',
        } as unknown as PhysicalIdentity);
      },
      verifyAndPersist: () => {
        calls.push('verifyAndPersist');
        return Promise.reject(
          new Error('verifyAndPersist ska ALDRIG anropas av GET-vägen'),
        );
      },
    };
    const fakeAddressService = {
      resolve: () => {
        calls.push('addressService.resolve');
        return Promise.reject(
          new Error(
            'PhysicalAddressService.resolve ska ALDRIG anropas av physical-identity GET',
          ),
        );
      },
    };

    const controller = new PhysicalAddressController(
      fakeAddressService as never,
      fakePersistence as never,
    );

    const result = await controller.getStoredIdentity('brf-1');

    expect(result.status).toBe('VERIFIED');
    expect(calls).toEqual(['getStored:brf-1']);
  });

  it('verifyIdentity() (POST) är den ENDA vägen som får trigga en live-omkontroll', async () => {
    const calls: string[] = [];
    const fakePersistence = {
      getStored: () => {
        calls.push('getStored');
        return Promise.reject(
          new Error('getStored ska inte anropas av POST-vägen'),
        );
      },
      verifyAndPersist: (id: string) => {
        calls.push(`verifyAndPersist:${id}`);
        return Promise.resolve({
          brfId: id,
          status: 'VERIFIED',
        } as unknown as PhysicalIdentity);
      },
    };
    const controller = new PhysicalAddressController(
      {} as never,
      fakePersistence as never,
    );

    await controller.verifyIdentity('brf-1');

    expect(calls).toEqual(['verifyAndPersist:brf-1']);
  });

  it('BRF-123 STEG 9: verifyIdentity() UTAN body ⇒ verifyAndPersist() anropas med en tom evidenslista (bakåtkompatibelt)', async () => {
    let capturedEvidence: unknown;
    const fakePersistence = {
      verifyAndPersist: (id: string, evidence: unknown) => {
        capturedEvidence = evidence;
        return Promise.resolve({
          brfId: id,
          status: 'VERIFIED',
        } as unknown as PhysicalIdentity);
      },
    };
    const controller = new PhysicalAddressController(
      {} as never,
      fakePersistence as never,
    );
    await controller.verifyIdentity('brf-1');
    expect(capturedEvidence).toEqual([]);
  });

  it('BRF-123 STEG 9: verifyIdentity() MED documentEvidence-body mappas till AddressInput[] med source DOCUMENT_EVIDENCE - aldrig en rå DTO-spread', async () => {
    let capturedEvidence: unknown;
    const fakePersistence = {
      verifyAndPersist: (id: string, evidence: unknown) => {
        capturedEvidence = evidence;
        return Promise.resolve({
          brfId: id,
          status: 'VERIFIED',
        } as unknown as PhysicalIdentity);
      },
    };
    const controller = new PhysicalAddressController(
      {} as never,
      fakePersistence as never,
    );
    await controller.verifyIdentity('brf-1', {
      documentEvidence: [
        {
          sourceReference: 'Årsredovisning 2025, doc-1, sida 3',
          street: 'Flöjtgatan 5',
          postalCode: '41234',
          postalCity: 'Göteborg',
        },
      ],
    });
    expect(capturedEvidence).toEqual([
      {
        source: 'DOCUMENT_EVIDENCE',
        sourceReference: 'Årsredovisning 2025, doc-1, sida 3',
        address: {
          careOf: null,
          street: 'Flöjtgatan 5',
          postalCode: '41234',
          postalCity: 'Göteborg',
        },
      },
    ]);
  });

  it('strukturellt: controllerns källkod nämner inte `resolve(` i getStoredIdentity-metoden (grep-nivå, komplement till spy-testet ovan)', () => {
    const text = readFileSync(
      join(__dirname, 'physical-address.controller.ts'),
      'utf8',
    );
    const methodMatch = /getStoredIdentity\([^)]*\)[^{]*\{([^}]*)\}/.exec(text);
    expect(methodMatch).not.toBeNull();
    const body = methodMatch![1];
    expect(body).not.toMatch(/\.resolve\(/);
    expect(body).toMatch(/this\.persistence\.getStored\(/);
  });
});
