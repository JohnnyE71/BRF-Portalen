import { ByggnadClient } from './byggnad-client.service';
import type { LantmaterietConfig } from '../config/lantmateriet-config';

function config(byggnadBaseUrl: string | null): LantmaterietConfig {
  return {
    environment: 'verification',
    consumerKey: 'k',
    consumerSecret: 's',
    tokenUrl: 'https://example.invalid/token',
    belagenhetsadressBaseUrl: 'https://example.invalid/belagenhetsadress/v4.2',
    byggnadBaseUrl,
    ogcFeaturesBaseUrl: null,
    scope: '',
    timeoutMs: 5000,
    maxRequestsPerMinute: 30,
  };
}

describe('ByggnadClient', () => {
  it('GET /health använder den dokumenterade hälsokontrollen', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({ data: { up: true }, trace: {} }),
    };
    const client = new ByggnadClient(
      config(
        'https://api-ver.example.invalid/distribution/produkter/byggnad/v3',
      ),
      http as never,
    );
    await client.health();
    expect(http.getJson).toHaveBeenCalledWith(
      'https://api-ver.example.invalid/distribution/produkter/byggnad/v3/health',
    );
  });

  it('GET /referens/beror/{id} url-encodar registerenhetens objektidentitet', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({ data: [], trace: {} }),
    };
    const client = new ByggnadClient(
      config(
        'https://api-ver.example.invalid/distribution/produkter/byggnad/v3',
      ),
      http as never,
    );
    await client.findByRegisterenhet('abc-123');
    expect(http.getJson).toHaveBeenCalledWith(
      'https://api-ver.example.invalid/distribution/produkter/byggnad/v3/referens/beror/abc-123',
    );
  });

  it('GET /{id} begär ENDAST basinformation+geometri - aldrig lagenhet', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({
        data: { type: 'FeatureCollection', features: [] },
        trace: {},
      }),
    };
    const client = new ByggnadClient(
      config(
        'https://api-ver.example.invalid/distribution/produkter/byggnad/v3',
      ),
      http as never,
    );
    await client.getById('bygg-1');
    const [calledUrl] = http.getJson.mock.calls[0] as [string];
    expect(calledUrl).toContain('/byggnad/v3/bygg-1?');
    expect(calledUrl).toMatch(/includeData=basinformation%2Cgeometri/);
    expect(calledUrl).not.toContain('lagenhet');
    expect(calledUrl).toContain('srid=3006');
  });

  it('kastar ett tydligt fel om Byggnad Direkt inte är konfigurerat', async () => {
    const http = { getJson: jest.fn() };
    const client = new ByggnadClient(config(null), http as never);
    await expect(client.health()).rejects.toThrow(/inte konfigurerat/);
    expect(http.getJson).not.toHaveBeenCalled();
  });
});
