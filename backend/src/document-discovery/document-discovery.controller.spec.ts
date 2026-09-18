import { GoneException } from '@nestjs/common';
import { DocumentDiscoveryController } from './document-discovery.controller';
import type { DocumentDiscoveryService } from './document-discovery.service';

/**
 * BRF-113B §20/§21: de gamla skrivande import-endpointsen får ALDRIG nå
 * `approveAndImport()`/`startBatchImport()` - de skulle annars importera
 * utan preview, kandidatlås, audit och explicit commit (och den gamla
 * robots-spärren skrev dessutom FAILED/notes på kandidaten).
 */
describe('DocumentDiscoveryController - legacy import är avvecklad', () => {
  function build() {
    const service = {
      approveAndImport: jest.fn(),
      startBatchImport: jest.fn(),
      reject: jest.fn().mockResolvedValue({ id: 'c1', status: 'REJECTED' }),
      listCandidates: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    };
    return {
      service,
      controller: new DocumentDiscoveryController(
        service as unknown as DocumentDiscoveryService,
      ),
    };
  }

  it('POST :id/approve -> 410 LEGACY_IMPORT_DEPRECATED med pekare till Dokumentfynd; approveAndImport anropas aldrig', () => {
    const { controller, service } = build();
    let thrown: unknown;
    try {
      controller.approve('cand-blocked-1');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(GoneException);
    expect((thrown as GoneException).getResponse()).toMatchObject({
      code: 'LEGACY_IMPORT_DEPRECATED',
      inboxPath: '/documents/inbox?candidate=cand-blocked-1',
    });
    expect(service.approveAndImport).not.toHaveBeenCalled();
  });

  it('POST batch-import -> 410; startBatchImport anropas aldrig', () => {
    const { controller, service } = build();
    expect(() =>
      controller.startBatchImport({ candidateIds: ['a', 'b'] }),
    ).toThrow(GoneException);
    expect(service.startBatchImport).not.toHaveBeenCalled();
  });

  it('läsande/avvisande endpoints är oförändrade', async () => {
    const { controller, service } = build();
    await controller.list({});
    expect(service.listCandidates).toHaveBeenCalled();
    await controller.reject('c1', { reason: 'fel BRF' });
    expect(service.reject).toHaveBeenCalledWith('c1', undefined, 'fel BRF');
  });
});
