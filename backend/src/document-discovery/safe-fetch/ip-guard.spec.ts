import { isForbiddenIp } from './ip-guard';

describe('isForbiddenIp', () => {
  describe('IPv4', () => {
    it.each([
      ['127.0.0.1', 'loopback'],
      ['10.0.0.1', 'privat (10.0.0.0/8)'],
      ['172.16.0.1', 'privat (172.16.0.0/12)'],
      ['172.31.255.255', 'privat (172.16.0.0/12, övre gränsen)'],
      ['192.168.1.1', 'privat (192.168.0.0/16)'],
      ['169.254.1.1', 'link-local'],
      ['100.64.0.1', 'carrier-grade NAT (100.64.0.0/10)'],
      ['0.0.0.0', 'unspecified'],
      ['240.0.0.1', 'reserverat'],
      ['224.0.0.1', 'multicast'],
      ['255.255.255.255', 'broadcast'],
      ['192.0.2.1', 'TEST-NET-1'],
      ['198.51.100.1', 'TEST-NET-2'],
      ['203.0.113.1', 'TEST-NET-3'],
    ])('blockerar %s (%s)', (ip) => {
      expect(isForbiddenIp(ip)).toBe(true);
    });

    it.each([
      ['8.8.8.8', 'Google DNS'],
      ['1.1.1.1', 'Cloudflare DNS'],
      ['172.15.255.255', 'strax under det privata 172.16.0.0/12-intervallet'],
      ['172.32.0.0', 'strax över det privata 172.16.0.0/12-intervallet'],
    ])('tillåter %s (%s)', (ip) => {
      expect(isForbiddenIp(ip)).toBe(false);
    });
  });

  describe('IPv6', () => {
    it.each([
      ['::1', 'loopback'],
      ['::', 'unspecified'],
      ['fe80::1', 'link-local'],
      ['fc00::1', 'unique local (fc00::/7, lägre halvan)'],
      ['fd12:3456::1', 'unique local (fc00::/7, övre halvan)'],
      ['ff02::1', 'multicast'],
    ])('blockerar %s (%s)', (ip) => {
      expect(isForbiddenIp(ip)).toBe(true);
    });

    it('tillåter en offentlig IPv6-adress (Cloudflare DNS)', () => {
      expect(isForbiddenIp('2606:4700:4700::1111')).toBe(false);
    });

    it('avgör IPv4-mappade IPv6-adresser utifrån den inbäddade IPv4-adressen (privat -> blockerad)', () => {
      expect(isForbiddenIp('::ffff:10.0.0.1')).toBe(true);
    });

    it('avgör IPv4-mappade IPv6-adresser utifrån den inbäddade IPv4-adressen (offentlig -> tillåten)', () => {
      expect(isForbiddenIp('::ffff:8.8.8.8')).toBe(false);
    });
  });

  describe('ogiltig indata', () => {
    it.each(['inte-en-ip', '999.999.999.999', '', 'http://8.8.8.8'])(
      'blockerar det ej tolkbara värdet %p (fail closed)',
      (value) => {
        expect(isForbiddenIp(value)).toBe(true);
      },
    );
  });

  describe('allowLoopback-undantaget (endast integrationstester)', () => {
    it('tillåter loopback när allowLoopback är satt', () => {
      expect(isForbiddenIp('127.0.0.1', { allowLoopback: true })).toBe(false);
      expect(isForbiddenIp('::1', { allowLoopback: true })).toBe(false);
    });

    it('fortsätter blockera ANDRA förbjudna kategorier även med allowLoopback satt - detta är INTE en generell "stäng av SSRF-skyddet"-flagga', () => {
      expect(isForbiddenIp('10.0.0.1', { allowLoopback: true })).toBe(true);
      expect(isForbiddenIp('192.168.1.1', { allowLoopback: true })).toBe(true);
      expect(isForbiddenIp('169.254.1.1', { allowLoopback: true })).toBe(true);
      expect(isForbiddenIp('fc00::1', { allowLoopback: true })).toBe(true);
    });
  });
});
