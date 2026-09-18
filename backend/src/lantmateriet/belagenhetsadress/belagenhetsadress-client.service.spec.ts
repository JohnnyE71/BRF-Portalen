import { BelagenhetsadressClient } from './belagenhetsadress-client.service';
import type { LantmaterietConfig } from '../config/lantmateriet-config';

function config(): LantmaterietConfig {
  return {
    environment: 'verification',
    consumerKey: 'k',
    consumerSecret: 's',
    tokenUrl: 'https://example.invalid/token',
    belagenhetsadressBaseUrl:
      'https://api-ver.example.invalid/distribution/produkter/belagenhetsadress/v4.2',
    byggnadBaseUrl: null,
    ogcFeaturesBaseUrl: null,
    scope: '',
    timeoutMs: 5000,
    maxRequestsPerMinute: 30,
  };
}

describe('BelagenhetsadressClient.getById (BRF-117B)', () => {
  it('anropar GET /{id}?srid=3006&includeData=total med url-encodad objektidentitet', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({
        data: { type: 'FeatureCollection', features: [] },
        trace: {},
      }),
    };
    const client = new BelagenhetsadressClient(config(), http as never);
    await client.getById('addr-1');
    expect(http.getJson).toHaveBeenCalledWith(
      'https://api-ver.example.invalid/distribution/produkter/belagenhetsadress/v4.2/addr-1?srid=3006&includeData=total',
    );
  });
});

describe('BelagenhetsadressClient.getByRegisterenhet (BRF-120B)', () => {
  it('anropar GET /registerenhet/{id}?srid=3006&includeData=total med url-encodad registerenhetsobjektidentitet', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({
        data: { type: 'FeatureCollection', features: [] },
        trace: {},
      }),
    };
    const client = new BelagenhetsadressClient(config(), http as never);
    await client.getByRegisterenhet('registerenhet-1');
    expect(http.getJson).toHaveBeenCalledWith(
      'https://api-ver.example.invalid/distribution/produkter/belagenhetsadress/v4.2/registerenhet/registerenhet-1?srid=3006&includeData=total',
    );
  });

  it('url-encodar en registerenhets-id med specialtecken korrekt', async () => {
    const http = {
      getJson: jest.fn().mockResolvedValue({
        data: { type: 'FeatureCollection', features: [] },
        trace: {},
      }),
    };
    const client = new BelagenhetsadressClient(config(), http as never);
    await client.getByRegisterenhet('a/b c');
    expect(http.getJson).toHaveBeenCalledWith(
      'https://api-ver.example.invalid/distribution/produkter/belagenhetsadress/v4.2/registerenhet/a%2Fb%20c?srid=3006&includeData=total',
    );
  });
});
