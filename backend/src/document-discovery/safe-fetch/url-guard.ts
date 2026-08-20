import { isIP } from 'node:net';
import { isForbiddenIp } from './ip-guard';

export const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

export class ForbiddenUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenUrlError';
  }
}

/** URL.hostname behåller hakparenteser för IPv6-literaler ("[::1]"). */
function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

export interface UrlGuardOptions {
  /**
   * ENDAST för integrationstester mot en lokal http.createServer() på
   * 127.0.0.1/::1/localhost. Undantar SPECIFIKT loopback - alla andra
   * förbjudna värdar (privata IP-intervall, link-local, etc.) förblir
   * blockerade, se ip-guard.ts. Anroparen (SafeHttpClient) ansvarar för att
   * bara sätta detta när NODE_ENV=test.
   */
  allowLoopback?: boolean;
}

/**
 * Grundläggande, DNS-oberoende validering: schema måste vara http/https,
 * värdnamnet får inte vara localhost/*.localhost (utom i testläge), och om
 * värdnamnet redan är en literal IP-adress måste den vara offentlig (eller
 * loopback i testläge). Detta fångar de enklaste SSRF-försöken innan vi ens
 * slår upp DNS.
 */
export function assertAllowedUrlShape(
  url: URL,
  options: UrlGuardOptions = {},
): void {
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new ForbiddenUrlError(
      `Protokollet "${url.protocol}" är inte tillåtet, endast http/https.`,
    );
  }

  const hostname = stripIpv6Brackets(url.hostname.toLowerCase());
  const isLocalhostName =
    hostname === 'localhost' || hostname.endsWith('.localhost');

  if (isLocalhostName && !options.allowLoopback) {
    throw new ForbiddenUrlError('localhost är inte en tillåten värd.');
  }

  if (
    !isLocalhostName &&
    isIP(hostname) &&
    isForbiddenIp(hostname, { allowLoopback: options.allowLoopback })
  ) {
    throw new ForbiddenUrlError(
      `IP-adressen ${hostname} tillhör ett förbjudet adressintervall.`,
    );
  }
}

export function parseAllowedUrl(
  rawUrl: string,
  options: UrlGuardOptions = {},
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ForbiddenUrlError(`"${rawUrl}" är inte en giltig URL.`);
  }
  assertAllowedUrlShape(url, options);
  return url;
}
