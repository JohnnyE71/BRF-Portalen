import * as http from 'node:http';
import * as https from 'node:https';
import * as dns from 'node:dns';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import { isForbiddenIp } from './ip-guard';
import {
  noteRedirectFollowed,
  noteRequestAttempted,
  noteRequestCompleted,
} from './request-accounting';
import {
  assertAllowedUrlShape,
  parseAllowedUrl,
  ForbiddenUrlError,
} from './url-guard';

const dnsLookup = promisify(dns.lookup);

export type SafeFetchFailureReason =
  | 'FORBIDDEN_URL'
  | 'DNS_RESOLUTION_FAILED'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'WRONG_CONTENT_TYPE'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR';

export class SafeFetchError extends Error {
  constructor(
    public readonly reason: SafeFetchFailureReason,
    message: string,
    // BRF-017: hur länge (i ms) en `Retry-After`-header bad om att vänta -
    // ENDAST satt för HTTP_ERROR där svaret faktiskt hade en tolkningsbar
    // sådan header (typiskt ett 429-svar). `undefined` för alla andra fel
    // och när headern saknas/inte gick att tolka - anroparen får då falla
    // tillbaka på sin egen konservativa backoff, se
    // bulk-discovery/retry-policy.ts.
    public readonly retryAfterMs?: number,
    // BRF-020A2: den faktiska HTTP-statuskoden - ENDAST satt för
    // `reason === 'HTTP_ERROR'`. Gör det möjligt för en anropare att skilja
    // t.ex. en uttrycklig blockering (401/403/429) från ett tekniskt fel
    // (5xx) utan att parsa statuskoden ur felmeddelandetexten.
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

/**
 * Tolkar en `Retry-After`-header (RFC 9110 §10.2.3): antingen ett heltal
 * sekunder eller ett HTTP-datum. Returnerar `undefined` (inte 0/negativt)
 * om headern saknas eller inte går att tolka - anroparen ska då falla
 * tillbaka på sin egen policy, aldrig anta "vänta 0 ms".
 */
export function parseRetryAfterMs(
  headerValue: string | string[] | undefined,
): number | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return undefined;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }

  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    const deltaMs = dateMs - Date.now();
    return deltaMs > 0 ? deltaMs : 0;
  }

  return undefined;
}

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD';
  maxRedirects?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** T.ex. ['application/pdf'] eller ['text/html']. Utelämnas = ingen kontroll. */
  allowedContentTypePrefixes?: string[];
  /**
   * BRF-067: när ett svar visar sig INTE vara text/* (t.ex. en CMS-
   * nedladdningslänk som svarar med application/pdf/octet-stream trots att
   * den köades som en vanlig sida att följa, inte en avsedd nedladdning),
   * behöver anroparen ofta bara headers plus några enstaka bytes
   * (Content-Disposition/magic bytes) - inte hela filen. Sätts detta värde
   * avbryts strömmen tidigt efter så många bytes istället för att fortsätta
   * buffra upp till `maxBytes` - annars kastas TOO_LARGE i onödan för en
   * legitimt stor PDF som anroparen aldrig ens behövde ladda ner fullt ut.
   * Påverkar ENDAST svar vars Content-Type inte börjar med "text/" - en
   * riktig HTML-sida läses som vanligt upp till `maxBytes`.
   */
  nonTextBodyPeekBytes?: number;
  /**
   * ENDAST för integrationstester mot en lokal http.createServer(). Har
   * bara effekt när NODE_ENV=test - kan aldrig aktiveras av yttre indata
   * eller i produktion, se resolveValidatedAddress().
   */
  allowLoopbackForTests?: boolean;
}

export interface SafeFetchResult {
  finalUrl: string;
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  /** BRF-020A2: antal omdirigeringar som faktiskt följdes (0 = inget hopp alls). */
  redirectCount: number;
}

const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 15_000;
// 25 MB täcker årsredovisningar/stadgar/ekonomiska planer med god marginal
// utan att tillåta orimligt stora nedladdningar från okontrollerade källor.
const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

export const DISCOVERY_USER_AGENT = 'BRF-Portalen-DocumentDiscovery/1.0';

/**
 * url-guard.ts har sitt eget felslag (ForbiddenUrlError) eftersom det även
 * används fristående av providers för att förhandsfiltrera länkar utan att
 * göra någon nätverksanrop. Här normaliserar vi det till SafeFetchError så
 * att alla anrop till SafeHttpClient.fetch() bara behöver hantera EN feltyp.
 */
function toSafeFetchError(err: unknown): Error {
  if (err instanceof ForbiddenUrlError) {
    return new SafeFetchError('FORBIDDEN_URL', err.message);
  }
  return err instanceof Error ? err : new Error(String(err));
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

async function resolveValidatedAddress(
  url: URL,
  allowLoopback: boolean,
): Promise<{ address: string }> {
  const bareHostname = stripIpv6Brackets(url.hostname.toLowerCase());

  if (isIP(bareHostname)) {
    if (isForbiddenIp(bareHostname, { allowLoopback })) {
      throw new SafeFetchError(
        'FORBIDDEN_URL',
        `IP-adressen ${bareHostname} tillhör ett förbjudet adressintervall.`,
      );
    }
    return { address: bareHostname };
  }

  let records: dns.LookupAddress[];
  try {
    records = await dnsLookup(bareHostname, { all: true, verbatim: true });
  } catch {
    throw new SafeFetchError(
      'DNS_RESOLUTION_FAILED',
      `Kunde inte slå upp värdnamnet ${bareHostname}.`,
    );
  }
  if (records.length === 0) {
    throw new SafeFetchError(
      'DNS_RESOLUTION_FAILED',
      `Inga adresser hittades för ${bareHostname}.`,
    );
  }
  // Kontrollera SAMTLIGA svar, inte bara det första - annars kan en
  // DNS-post med både en offentlig och en privat adress användas för att
  // smyga förbi valideringen (DNS-rebinding-liknande trick).
  for (const record of records) {
    if (isForbiddenIp(record.address, { allowLoopback })) {
      throw new SafeFetchError(
        'FORBIDDEN_URL',
        `${bareHostname} pekar (delvis) mot en förbjuden adress (${record.address}).`,
      );
    }
  }
  return { address: records[0].address };
}

function performRequest(
  url: URL,
  address: string,
  options: { timeoutMs: number; userAgent: string; method: 'GET' | 'HEAD' },
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settleResolve = (value: {
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      stream: http.IncomingMessage;
    }) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const isHttps = url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const bareHostname = stripIpv6Brackets(url.hostname);
    const hostHeader = url.port ? `${url.hostname}:${url.port}` : url.hostname;
    const isIpLiteralHost = isIP(bareHostname) !== 0;

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: address, // pinnad, redan validerad IP - undviker DNS-rebinding mellan validering och anslutning
        port,
        path: `${url.pathname}${url.search}`,
        method: options.method,
        // SNI/certifikatkontroll ska ske mot det ursprungliga värdnamnet,
        // inte den pinnade IP:n, annars misslyckas TLS mot i princip alla
        // riktiga webbplatser.
        servername: isHttps && !isIpLiteralHost ? bareHostname : undefined,
        headers: {
          Host: hostHeader,
          'User-Agent': options.userAgent,
          Accept: '*/*',
        },
        timeout: options.timeoutMs,
      },
      (res) => {
        settleResolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          stream: res,
        });
      },
    );

    req.on('timeout', () => {
      settleReject(
        new SafeFetchError(
          'TIMEOUT',
          `Tidsgränsen (${options.timeoutMs} ms) överskreds mot ${url.hostname}.`,
        ),
      );
      req.destroy();
    });
    req.on('error', (err) => {
      settleReject(err instanceof Error ? err : new Error(String(err)));
    });
    req.end();
  });
}

function readBodyWithLimit(
  stream: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        stream.destroy();
        reject(
          new SafeFetchError(
            'TOO_LARGE',
            `Svaret överskrider maxstorleken på ${maxBytes} byte.`,
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    stream.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

function drainAndDiscard(stream: http.IncomingMessage): void {
  stream.resume();
  stream.destroy();
}

// BRF-067: läser ENDAST de första `peekBytes` av strömmen och avslutar den
// sedan - till skillnad från readBodyWithLimit() kastas ALDRIG TOO_LARGE
// (anroparen har uttryckligen sagt att den inte vill/behöver ha mer än
// detta lilla utdrag, se `nonTextBodyPeekBytes` ovan).
function readBodyPeek(
  stream: http.IncomingMessage,
  peekBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      stream.destroy();
      resolve(Buffer.concat(chunks).subarray(0, peekBytes));
    };

    stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= peekBytes) finish();
    });
    stream.on('end', finish);
    stream.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

/**
 * SSRF-säker HTTP-klient för dokumentupptäckt (BRF-004). Validerar schema,
 * värdnamn och samtliga upplösta IP-adresser innan anslutning, pinnar
 * anslutningen till den validerade adressen (skydd mot DNS-rebinding),
 * omvaliderar varje omdirigeringssteg, samt begränsar antal omdirigeringar,
 * svarsstorlek och tid. Content-Type kontrolleras på ett tidigt, indikativt
 * sätt - den auktoritativa kontrollen av att en hämtad fil verkligen är en
 * PDF (magic bytes) görs av documents/pdf/pdf-validation.ts efter hämtning.
 */
@Injectable()
export class SafeHttpClient {
  async fetch(
    rawUrl: string,
    options: SafeFetchOptions = {},
  ): Promise<SafeFetchResult> {
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const method = options.method ?? 'GET';
    const allowLoopback =
      options.allowLoopbackForTests === true && process.env.NODE_ENV === 'test';

    let currentUrl: URL;
    try {
      currentUrl = parseAllowedUrl(rawUrl, { allowLoopback });
    } catch (err) {
      throw toSafeFetchError(err);
    }
    const deadline = Date.now() + timeoutMs * (maxRedirects + 1);

    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (Date.now() > deadline) {
        throw new SafeFetchError(
          'TIMEOUT',
          'Den totala tidsgränsen för hämtningen (inklusive omdirigeringar) överskreds.',
        );
      }

      // Omvalidera VARJE hopp, inte bara den ursprungliga URL:en - en
      // omdirigering kan peka mot localhost/en privat adress/ett annat schema.
      try {
        assertAllowedUrlShape(currentUrl, { allowLoopback });
      } catch (err) {
        throw toSafeFetchError(err);
      }
      const resolved = await resolveValidatedAddress(currentUrl, allowLoopback);

      // BRF-112: exakt räkning av sända requests (AsyncLocalStorage-scope,
      // se request-accounting.ts). Räknas FÖRE sändning så att ett timeout
      // efter påbörjad förfrågan också räknas - det var ett verkligt anrop.
      noteRequestAttempted(currentUrl.hostname);
      const { statusCode, headers, stream } = await performRequest(
        currentUrl,
        resolved.address,
        { timeoutMs, userAgent: DISCOVERY_USER_AGENT, method },
      );
      noteRequestCompleted();

      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        drainAndDiscard(stream);
        noteRedirectFollowed();
        currentUrl = new URL(headers.location, currentUrl);
        continue;
      }

      const contentType = String(headers['content-type'] ?? '').toLowerCase();

      if (
        options.allowedContentTypePrefixes &&
        options.allowedContentTypePrefixes.length > 0
      ) {
        const matches = options.allowedContentTypePrefixes.some((prefix) =>
          contentType.startsWith(prefix),
        );
        if (!matches) {
          drainAndDiscard(stream);
          throw new SafeFetchError(
            'WRONG_CONTENT_TYPE',
            `Oväntad Content-Type: "${contentType || '(saknas)'}".`,
          );
        }
      }

      if (statusCode >= 400) {
        drainAndDiscard(stream);
        throw new SafeFetchError(
          'HTTP_ERROR',
          `HTTP ${statusCode} för ${currentUrl.toString()}.`,
          statusCode === 429
            ? parseRetryAfterMs(headers['retry-after'])
            : undefined,
          statusCode,
        );
      }

      const body =
        options.nonTextBodyPeekBytes !== undefined &&
        !contentType.startsWith('text/')
          ? await readBodyPeek(stream, options.nonTextBodyPeekBytes)
          : await readBodyWithLimit(stream, maxBytes);
      return {
        finalUrl: currentUrl.toString(),
        statusCode,
        headers,
        redirectCount: hop,
        body,
      };
    }

    throw new SafeFetchError(
      'TOO_MANY_REDIRECTS',
      `Fler än ${maxRedirects} omdirigeringar följdes.`,
    );
  }
}
