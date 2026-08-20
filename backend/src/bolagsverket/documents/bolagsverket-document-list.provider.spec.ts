import { DiscoveryMethod } from '../../../generated/prisma/client';
import { BolagsverketDocumentListProvider } from './bolagsverket-document-list.provider';

describe('BolagsverketDocumentListProvider (medveten stub, BRF-004D)', () => {
  it('har method=BOLAGSVERKET', () => {
    const provider = new BolagsverketDocumentListProvider();
    expect(provider.method).toBe(DiscoveryMethod.BOLAGSVERKET);
  });

  it('returnerar alltid en tom lista, oavsett BRF', async () => {
    const provider = new BolagsverketDocumentListProvider();
    const result = await provider.discover();
    expect(result).toEqual([]);
  });
});
