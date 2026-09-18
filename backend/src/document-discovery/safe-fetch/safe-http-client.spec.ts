import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  SafeFetchError,
  SafeHttpClient,
  parseRetryAfterMs,
} from './safe-http-client';

/**
 * Lokal testserver (http.createServer) på 127.0.0.1 - inga riktiga
 * nätverksanrop görs i dessa tester. Kräver allowLoopbackForTests (och
 * NODE_ENV=test, som Jest sätter automatiskt) för att SafeHttpClient
 * överhuvudtaget ska tillåta att ansluta till den.
 */
function startTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('SafeHttpClient', () => {
  let client: SafeHttpClient;

  beforeEach(() => {
    client = new SafeHttpClient();
  });

  it('blockerar en lokal server UTAN allowLoopbackForTests (skydd mot SSRF/localhost)', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('hemligt');
    });
    try {
      await expect(client.fetch(baseUrl)).rejects.toMatchObject({
        reason: 'FORBIDDEN_URL',
      } satisfies Partial<SafeFetchError>);
    } finally {
      await closeServer(server);
    }
  });

  it('allowLoopbackForTests har ingen effekt om NODE_ENV inte är "test" (skydd mot att flaggan läcker till produktion)', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true }),
      ).rejects.toMatchObject({ reason: 'FORBIDDEN_URL' });
    } finally {
      process.env.NODE_ENV = original;
      await closeServer(server);
    }
  });

  it('hämtar innehåll korrekt från en lokal server med allowLoopbackForTests', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end('%PDF-1.4 test');
    });
    try {
      const result = await client.fetch(baseUrl, {
        allowLoopbackForTests: true,
      });
      expect(result.statusCode).toBe(200);
      expect(result.body.toString()).toBe('%PDF-1.4 test');
    } finally {
      await closeServer(server);
    }
  });

  it('följer en omdirigering och returnerar slutmålets innehåll och finalUrl', async () => {
    const { server, baseUrl } = await startTestServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/final' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end('slutinnehall');
    });
    try {
      const result = await client.fetch(`${baseUrl}/start`, {
        allowLoopbackForTests: true,
      });
      expect(result.body.toString()).toBe('slutinnehall');
      expect(result.finalUrl).toBe(`${baseUrl}/final`);
    } finally {
      await closeServer(server);
    }
  });

  it('stoppar med TOO_MANY_REDIRECTS när maxRedirects överskrids', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(302, { Location: '/' }); // omdirigerar till sig själv i all oändlighet
      res.end();
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true, maxRedirects: 2 }),
      ).rejects.toMatchObject({ reason: 'TOO_MANY_REDIRECTS' });
    } finally {
      await closeServer(server);
    }
  });

  it('blockerar en omdirigering till en förbjuden PRIVAT adress, även med allowLoopbackForTests satt', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      // 10.255.255.1 är en privat adress (10.0.0.0/8) - INTE loopback, så det
      // snäva allowLoopback-undantaget ska inte tillåta detta.
      res.writeHead(302, { Location: 'http://10.255.255.1/hemligt' });
      res.end();
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true }),
      ).rejects.toMatchObject({ reason: 'FORBIDDEN_URL' });
    } finally {
      await closeServer(server);
    }
  });

  it('blockerar en omdirigering till ett otillåtet schema (file://)', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(302, { Location: 'file:///etc/passwd' });
      res.end();
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true }),
      ).rejects.toMatchObject({ reason: 'FORBIDDEN_URL' });
    } finally {
      await closeServer(server);
    }
  });

  it('stoppar nedladdningen med TOO_LARGE när svaret överskrider maxBytes', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(Buffer.alloc(1000, 'x'));
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true, maxBytes: 100 }),
      ).rejects.toMatchObject({ reason: 'TOO_LARGE' });
    } finally {
      await closeServer(server);
    }
  });

  it('BRF-067: nonTextBodyPeekBytes förhindrar TOO_LARGE för ett stort, icke-text/*-svar och läser bara ett litet utdrag', async () => {
    // Simulerar det verkliga fallet (HSB Brf Lustgården): en riktig PDF på
    // 5,5 MB - STÖRRE än den vanliga sid-maxBytes-gränsen (5 MB) som
    // BrfWebsiteProvider annars använder för att läsa in en HTML-sida.
    const bigBody = Buffer.concat([
      Buffer.from('%PDF-1.4 '),
      Buffer.alloc(6 * 1024 * 1024, 'x'),
    ]);
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(bigBody);
    });
    try {
      const result = await client.fetch(baseUrl, {
        allowLoopbackForTests: true,
        maxBytes: 5 * 1024 * 1024,
        nonTextBodyPeekBytes: 64,
      });
      expect(result.statusCode).toBe(200);
      expect(result.body.length).toBeLessThanOrEqual(64);
      expect(result.body.toString('latin1').startsWith('%PDF-')).toBe(true);
    } finally {
      await closeServer(server);
    }
  });

  it('BRF-067: nonTextBodyPeekBytes påverkar INTE en riktig text/html-sida - den läses fullt ut som vanligt', async () => {
    const html = `<html><body>${'x'.repeat(1000)}</body></html>`;
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    });
    try {
      const result = await client.fetch(baseUrl, {
        allowLoopbackForTests: true,
        maxBytes: 5 * 1024 * 1024,
        nonTextBodyPeekBytes: 64,
      });
      expect(result.body.toString('utf-8')).toBe(html);
    } finally {
      await closeServer(server);
    }
  });

  it('avvisar svaret med WRONG_CONTENT_TYPE när Content-Type inte matchar det förväntade', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>inte en PDF</html>');
    });
    try {
      await expect(
        client.fetch(baseUrl, {
          allowLoopbackForTests: true,
          allowedContentTypePrefixes: ['application/pdf'],
        }),
      ).rejects.toMatchObject({ reason: 'WRONG_CONTENT_TYPE' });
    } finally {
      await closeServer(server);
    }
  });

  it('avbryter med TIMEOUT när servern inte svarar i tid', async () => {
    const { server, baseUrl } = await startTestServer(() => {
      // Svarar medvetet aldrig - klienten ska ge upp pga. timeoutMs istället
      // för att hänga kvar. Ingen server-side timer schemaläggs här (skulle
      // annars hålla Jest-processen vid liv efter att testet är klart).
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true, timeoutMs: 200 }),
      ).rejects.toMatchObject({ reason: 'TIMEOUT' });
    } finally {
      await closeServer(server);
    }
  }, 10000);

  it('kastar HTTP_ERROR för 404-svar', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(404);
      res.end('not found');
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true }),
      ).rejects.toMatchObject({ reason: 'HTTP_ERROR' });
    } finally {
      await closeServer(server);
    }
  });

  it('kastar HTTP_ERROR för 500-svar', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(500);
      res.end('internal error');
    });
    try {
      await expect(
        client.fetch(baseUrl, { allowLoopbackForTests: true }),
      ).rejects.toMatchObject({ reason: 'HTTP_ERROR' });
    } finally {
      await closeServer(server);
    }
  });

  it('BRF-017: tolkar Retry-After (sekunder) på ett 429-svar till retryAfterMs', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(429, { 'Retry-After': '2' });
      res.end('too many requests');
    });
    try {
      await client.fetch(baseUrl, { allowLoopbackForTests: true });
      fail('förväntade att fetch skulle kasta');
    } catch (err) {
      expect(err).toBeInstanceOf(SafeFetchError);
      expect((err as SafeFetchError).reason).toBe('HTTP_ERROR');
      expect((err as SafeFetchError).retryAfterMs).toBe(2000);
    } finally {
      await closeServer(server);
    }
  });

  it('BRF-017: retryAfterMs är undefined för ett 429-svar utan Retry-After-header', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(429);
      res.end('too many requests');
    });
    try {
      await client.fetch(baseUrl, { allowLoopbackForTests: true });
      fail('förväntade att fetch skulle kasta');
    } catch (err) {
      expect((err as SafeFetchError).retryAfterMs).toBeUndefined();
    } finally {
      await closeServer(server);
    }
  });

  it('BRF-017: retryAfterMs sätts INTE för andra HTTP-fel (t.ex. 500)', async () => {
    const { server, baseUrl } = await startTestServer((_req, res) => {
      res.writeHead(500, { 'Retry-After': '5' });
      res.end('internal error');
    });
    try {
      await client.fetch(baseUrl, { allowLoopbackForTests: true });
      fail('förväntade att fetch skulle kasta');
    } catch (err) {
      expect((err as SafeFetchError).retryAfterMs).toBeUndefined();
    } finally {
      await closeServer(server);
    }
  });
});

describe('parseRetryAfterMs', () => {
  it('tolkar ett heltal som sekunder', () => {
    expect(parseRetryAfterMs('3')).toBe(3000);
  });

  it('tolkar 0 som 0 ms (giltigt - inte "saknas")', () => {
    expect(parseRetryAfterMs('0')).toBe(0);
  });

  it('tolkar ett HTTP-datum i framtiden som en positiv delta', () => {
    const future = new Date(Date.now() + 10_000).toUTCString();
    const result = parseRetryAfterMs(future);
    expect(result).toBeGreaterThan(8000);
    expect(result).toBeLessThanOrEqual(10_000);
  });

  it('tolkar ett HTTP-datum i det förflutna som 0 (inte negativt)', () => {
    const past = new Date(Date.now() - 10_000).toUTCString();
    expect(parseRetryAfterMs(past)).toBe(0);
  });

  it('returnerar undefined för saknad header', () => {
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
  });

  it('returnerar undefined för ett otolkbart värde', () => {
    expect(parseRetryAfterMs('inte-ett-datum-eller-tal')).toBeUndefined();
  });

  it('hanterar header som array (tar första värdet)', () => {
    expect(parseRetryAfterMs(['4', '9'])).toBe(4000);
  });
});
