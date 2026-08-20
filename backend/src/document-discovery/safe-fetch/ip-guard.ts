import ipaddr from 'ipaddr.js';

export interface IpGuardOptions {
  /**
   * ENDAST för integrationstester mot en lokal http.createServer() på
   * 127.0.0.1/::1. Undantar SPECIFIKT loopback-kategorin - alla andra
   * förbjudna kategorier (private/linkLocal/uniqueLocal/reserved/...)
   * förblir blockerade även när detta är satt. Detta är medvetet ett
   * snävt undantag (inte en generell "stäng av SSRF-skyddet"-flagga), så
   * att t.ex. "en omdirigering till en privat adress blockeras" går att
   * testa på riktigt mot en lokal testserver.
   */
  allowLoopback?: boolean;
}

/**
 * Avgör om en IP-adress är privat/reserverad/loopback/link-local/multicast
 * etc. och därför INTE får kontaktas av den externa dokumentupptäckten
 * (SSRF-skydd). Adresser som inte går att tolka klassas som förbjudna
 * (fail closed) - vi litar aldrig på att en okänd form är säker.
 */
export function isForbiddenIp(
  ip: string,
  options: IpGuardOptions = {},
): boolean {
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(ip);
  } catch {
    return true;
  }

  if (addr.kind() === 'ipv6') {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      // ::ffff:10.0.0.1 etc - bedöm utifrån den inbäddade IPv4-adressen,
      // annars kan en riktig privat adress smygas förbi som "ipv4Mapped".
      return isForbiddenIp(v6.toIPv4Address().toString(), options);
    }
  }

  const range = addr.range();
  if (options.allowLoopback && range === 'loopback') {
    return false;
  }

  // ipaddr.js klassar allt som inte matchar en känd specialrange som
  // 'unicast' - det är den enda kategorin vi tillåter.
  return range !== 'unicast';
}
