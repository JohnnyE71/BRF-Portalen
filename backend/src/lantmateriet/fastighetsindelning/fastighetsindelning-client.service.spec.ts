import {
  FastighetsindelningClient,
  FASTIGHETSINDELNING_ACCEPT,
} from './fastighetsindelning-client.service';
import type { LantmaterietConfig } from '../config/lantmateriet-config';

function config(ogcFeaturesBaseUrl: string | null): LantmaterietConfig {
  return {
    environment: 'verification',
    consumerKey: 'k',
    consumerSecret: 's',
    tokenUrl: 'https://example.invalid/token',
    belagenhetsadressBaseUrl: 'https://example.invalid/belagenhetsadress/v4.2',
    byggnadBaseUrl: null,
    ogcFeaturesBaseUrl,
    scope: '',
    timeoutMs: 5000,
    maxRequestsPerMinute: 30,
  };
}

describe('FastighetsindelningClient', () => {
  it('GET .../registerenhetsomradesytor/items?registerenhetsreferens={id} med Accept: application/geo+json', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({
        data: { type: 'FeatureCollection', features: [] },
        trace: {},
      }),
    };
    const client = new FastighetsindelningClient(
      config('https://api-ver.example.invalid/ogc-features/v1'),
      http as never,
    );
    await client.getParcelByRegisterenhet('regenhet-1');
    expect(http.getJson).toHaveBeenCalledWith(
      'https://api-ver.example.invalid/ogc-features/v1/fastighetsindelning/collections/registerenhetsomradesytor/items?registerenhetsreferens=regenhet-1&crs=http%3A%2F%2Fwww.opengis.net%2Fdef%2Fcrs%2FOGC%2F1.3%2FCRS84',
      'application/geo+json',
    );
    expect(FASTIGHETSINDELNING_ACCEPT).toBe('application/geo+json');
  });

  it('kastar ett tydligt fel om Fastighetsindelning Direkt inte är konfigurerat', async () => {
    const http = { getJson: jest.fn() };
    const client = new FastighetsindelningClient(config(null), http as never);
    await expect(client.getParcelByRegisterenhet('x')).rejects.toThrow(
      /inte konfigurerat/,
    );
    expect(http.getJson).not.toHaveBeenCalled();
  });

  describe('BRF-124: getParcelByDesignation() - fastighetsbeteckning → registerenhet', () => {
    it('kommunnamn/trakt versaliseras alltid, block utelämnas när det inte anges (kolon-fri beteckning)', async () => {
      let calledUrl = '';
      const getJson = (url: string) => {
        calledUrl = url;
        return Promise.resolve({
          data: { type: 'FeatureCollection', features: [] },
          trace: {},
        });
      };
      const client = new FastighetsindelningClient(
        config('https://api-ver.example.invalid/ogc-features/v1'),
        { getJson } as never,
      );
      await client.getParcelByDesignation('mölndal', 'dalén', 26, null);
      const parsed = new URL(calledUrl);
      expect(parsed.searchParams.get('kommunnamn')).toBe('MÖLNDAL');
      expect(parsed.searchParams.get('trakt')).toBe('DALÉN');
      expect(parsed.searchParams.get('enhet')).toBe('26');
      expect(parsed.searchParams.has('block')).toBe(false);
    });

    it('skickar block när det finns (kolon-beteckning)', async () => {
      let calledUrl = '';
      const getJson = (url: string) => {
        calledUrl = url;
        return Promise.resolve({
          data: { type: 'FeatureCollection', features: [] },
          trace: {},
        });
      };
      const client = new FastighetsindelningClient(
        config('https://api-ver.example.invalid/ogc-features/v1'),
        { getJson } as never,
      );
      await client.getParcelByDesignation('Göteborg', 'Johanneberg', 1, '16');
      const url = new URL(calledUrl);
      expect(url.searchParams.get('block')).toBe('16');
      expect(url.searchParams.get('enhet')).toBe('1');
    });

    it('kräver konfiguration precis som getParcelByRegisterenhet', async () => {
      const http = { getJson: jest.fn() };
      const client = new FastighetsindelningClient(config(null), http as never);
      await expect(
        client.getParcelByDesignation('Göteborg', 'X', 1, null),
      ).rejects.toThrow(/inte konfigurerat/);
      expect(http.getJson).not.toHaveBeenCalled();
    });
  });
});
