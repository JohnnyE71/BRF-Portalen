import { parsePageContent } from './page-content-parser';
import {
  classifyWebsite,
  detectJsRendering,
  isRedirectedToOtherHost,
  ProbeOutcome,
} from './website-discovery-classification';

function fetchedOutcome(params: {
  originalUrl?: string;
  finalUrl?: string;
  html?: string;
}): ProbeOutcome {
  const originalUrl = params.originalUrl ?? 'http://www.example-brf.se/';
  const finalUrl = params.finalUrl ?? originalUrl;
  const html = params.html ?? '<html><body></body></html>';
  const parsed = parsePageContent(html, finalUrl);
  return {
    kind: 'FETCHED',
    originalUrl,
    finalUrl,
    statusCode: 200,
    contentType: 'text/html',
    redirectCount: 0,
    jsSignals: detectJsRendering(html, parsed),
  };
}

describe('detectJsRendering / classifyWebsite (BRF-020A2)', () => {
  it('STATIC_OR_SSR: en sida med rikligt riktigt innehåll klassificeras som statisk/SSR', () => {
    const html = `<html><body>
      <h1>Brf Exempel</h1>
      <p>Vi är en bostadsrättsförening med adress Exempelgatan 1, org.nr 769600-1234.</p>
      <p>Här finns information om styrelsen, stadgar och årsredovisningar för föreningen.</p>
      <a href="/dokument">Dokument</a>
      <a href="/styrelse">Styrelse</a>
      <a href="/kontakt">Kontakt</a>
      <a href="/om-oss">Om oss</a>
    </body></html>`;
    const result = classifyWebsite(fetchedOutcome({ html }));
    expect(result.primaryCategory).toBe('STATIC_OR_SSR');
    expect(result.renderingType).toBe('STATIC_OR_SSR');
    expect(result.hostingType).toBe('OWN_DOMAIN');
  });

  it('JS_RENDERED: tunt innehåll + en Angular-rotmarkör klassificeras som JS-renderad', () => {
    const html = `<html><body><app-root></app-root><script src="main.js"></script></body></html>`;
    const result = classifyWebsite(fetchedOutcome({ html }));
    expect(result.primaryCategory).toBe('JS_RENDERED');
    expect(result.renderingType).toBe('JS_RENDERED');
  });

  it('ett enda <script>-tag på en i övrigt innehållsrik, statisk sida ger ALDRIG JS_RENDERED', () => {
    const html = `<html><body>
      <h1>Brf Exempel</h1>
      <p>Vi är en bostadsrättsförening med adress Exempelgatan 1, org.nr 769600-1234.</p>
      <p>Här finns information om styrelsen, stadgar och årsredovisningar för föreningen.</p>
      <a href="/dokument">Dokument</a>
      <a href="/styrelse">Styrelse</a>
      <a href="/kontakt">Kontakt</a>
      <script src="/analytics.js"></script>
    </body></html>`;
    const result = classifyWebsite(fetchedOutcome({ html }));
    expect(result.primaryCategory).not.toBe('JS_RENDERED');
    expect(result.primaryCategory).toBe('STATIC_OR_SSR');
  });

  it('UNKNOWN: tunt innehåll UTAN igenkänd ramverksmarkör klassificeras som osäkert, inte som statiskt', () => {
    const html = `<html><body><div>Laddar...</div></body></html>`;
    const result = classifyWebsite(fetchedOutcome({ html }));
    expect(result.primaryCategory).toBe('UNKNOWN');
    expect(result.renderingType).toBe('UNKNOWN');
  });

  it('REDIRECTED_HOSTED: en omdirigering till en annan bas-domän ger REDIRECTED_HOSTED som primär kategori, även om sidan också är JS-renderad', () => {
    const html = `<html><body><app-root></app-root></body></html>`;
    const result = classifyWebsite(
      fetchedOutcome({
        originalUrl: 'http://www.brfexempel.se/',
        finalUrl: 'https://hemsida.sbc.se/brf-exempel',
        html,
      }),
    );
    expect(result.primaryCategory).toBe('REDIRECTED_HOSTED');
    expect(result.hostingType).toBe('REDIRECTED_HOSTED');
    expect(result.renderingType).toBe('JS_RENDERED'); // registrerat separat, se §DEL 3 OBS
  });

  it('en omdirigering INOM samma bas-domän (t.ex. http->https/www-normalisering) räknas INTE som REDIRECTED_HOSTED', () => {
    const result = classifyWebsite(
      fetchedOutcome({
        originalUrl: 'http://brfexempel.se/',
        finalUrl: 'https://www.brfexempel.se/',
      }),
    );
    expect(result.hostingType).toBe('OWN_DOMAIN');
  });

  it('UNREACHABLE: DNS-fel', () => {
    const result = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'DNS_RESOLUTION_FAILED',
      message: 'Kunde inte slå upp värdnamnet.',
    });
    expect(result.primaryCategory).toBe('UNREACHABLE');
  });

  it('UNREACHABLE: timeout', () => {
    const result = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'TIMEOUT',
      message: 'Tidsgränsen överskreds.',
    });
    expect(result.primaryCategory).toBe('UNREACHABLE');
  });

  it('UNREACHABLE: serverfel (5xx) är ett tekniskt fel, inte en uttrycklig blockering', () => {
    const result = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'HTTP_ERROR',
      httpStatus: 503,
      message: 'HTTP 503.',
    });
    expect(result.primaryCategory).toBe('UNREACHABLE');
  });

  it('BLOCKED: HTTP 403', () => {
    const result = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'HTTP_ERROR',
      httpStatus: 403,
      message: 'HTTP 403.',
    });
    expect(result.primaryCategory).toBe('BLOCKED');
  });

  it('BLOCKED: HTTP 429 (rate limiting)', () => {
    const result = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'HTTP_ERROR',
      httpStatus: 429,
      message: 'HTTP 429.',
    });
    expect(result.primaryCategory).toBe('BLOCKED');
  });

  it('BLOCKED: robots.txt förbjuder hämtning', () => {
    const result = classifyWebsite({ kind: 'ROBOTS_DISALLOWED' });
    expect(result.primaryCategory).toBe('BLOCKED');
  });

  it('NON_HTML: fel Content-Type', () => {
    const result = classifyWebsite({
      kind: 'FETCH_ERROR',
      reason: 'WRONG_CONTENT_TYPE',
      message: 'Oväntad Content-Type: "application/pdf".',
    });
    expect(result.primaryCategory).toBe('NON_HTML');
  });

  describe('isRedirectedToOtherHost', () => {
    it('true för olika bas-domäner', () => {
      expect(
        isRedirectedToOtherHost(
          'http://www.brfgaleasen.se',
          'https://hemsida.sbc.se/brf-galeasen-linnestaden',
        ),
      ).toBe(true);
    });

    it('false för samma bas-domän (bara www/protokoll skiljer)', () => {
      expect(
        isRedirectedToOtherHost(
          'http://brfexempel.se/',
          'https://www.brfexempel.se/',
        ),
      ).toBe(false);
    });
  });
});
