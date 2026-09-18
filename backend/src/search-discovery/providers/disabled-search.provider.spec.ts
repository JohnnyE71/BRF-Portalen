import { DisabledSearchProvider } from './disabled-search.provider';
import { SearchProviderError } from '../search-provider.interface';

describe('DisabledSearchProvider (BRF-024D DEL 7)', () => {
  it('isConfigured() är alltid false', () => {
    expect(new DisabledSearchProvider().isConfigured()).toBe(false);
  });

  it('search() kastar SearchProviderError med kod PROVIDER_NOT_CONFIGURED - kraschar aldrig applikationen', async () => {
    const provider = new DisabledSearchProvider();
    await expect(provider.search()).rejects.toThrow(SearchProviderError);
    await expect(provider.search()).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
    });
  });

  it('gissar aldrig en URL/domän - namnet är ofarligt ("disabled"), inget leverantörsnamn/nyckelfragment', () => {
    expect(new DisabledSearchProvider().name).toBe('disabled');
  });
});
