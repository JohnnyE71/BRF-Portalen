import {
  ForbiddenUrlError,
  assertAllowedUrlShape,
  parseAllowedUrl,
} from './url-guard';

describe('url-guard', () => {
  describe('protokoll', () => {
    it('tillåter http och https', () => {
      expect(() => parseAllowedUrl('http://example.com/dok.pdf')).not.toThrow();
      expect(() =>
        parseAllowedUrl('https://example.com/dok.pdf'),
      ).not.toThrow();
    });

    it.each([
      'file:///etc/passwd',
      'ftp://example.com/dok.pdf',
      'javascript:alert(1)',
    ])('blockerar %s', (url) => {
      expect(() => parseAllowedUrl(url)).toThrow(ForbiddenUrlError);
    });

    it('blockerar file:// även med allowLoopback satt (schemakontrollen kan inte kringgås)', () => {
      expect(() =>
        parseAllowedUrl('file:///etc/passwd', { allowLoopback: true }),
      ).toThrow(ForbiddenUrlError);
    });
  });

  describe('localhost', () => {
    it('blockerar localhost och *.localhost som standard', () => {
      expect(() => parseAllowedUrl('http://localhost/dok.pdf')).toThrow(
        ForbiddenUrlError,
      );
      expect(() => parseAllowedUrl('http://foo.localhost/dok.pdf')).toThrow(
        ForbiddenUrlError,
      );
    });

    it('tillåter localhost när allowLoopback är satt', () => {
      expect(() =>
        parseAllowedUrl('http://localhost/dok.pdf', { allowLoopback: true }),
      ).not.toThrow();
    });
  });

  describe('literala IP-adresser som värdnamn', () => {
    it('blockerar en privat literal IPv4-adress', () => {
      expect(() => parseAllowedUrl('http://10.0.0.1/dok.pdf')).toThrow(
        ForbiddenUrlError,
      );
    });

    it('blockerar en loopback-literal (127.0.0.1) som standard', () => {
      expect(() => parseAllowedUrl('http://127.0.0.1/dok.pdf')).toThrow(
        ForbiddenUrlError,
      );
    });

    it('blockerar en ANNAN privat adress även med allowLoopback satt', () => {
      expect(() =>
        parseAllowedUrl('http://192.168.1.1/dok.pdf', { allowLoopback: true }),
      ).toThrow(ForbiddenUrlError);
    });

    it('tillåter en offentlig literal IP-adress', () => {
      expect(() => parseAllowedUrl('http://8.8.8.8/dok.pdf')).not.toThrow();
    });

    it('tillåter en IPv6-literal i hakparenteser när den är offentlig', () => {
      expect(() =>
        parseAllowedUrl('http://[2606:4700:4700::1111]/dok.pdf'),
      ).not.toThrow();
    });

    it('blockerar en IPv6-loopback-literal ([::1]) som standard', () => {
      expect(() => parseAllowedUrl('http://[::1]/dok.pdf')).toThrow(
        ForbiddenUrlError,
      );
    });
  });

  describe('ogiltig URL', () => {
    it('kastar ForbiddenUrlError för en URL som inte går att parsa', () => {
      expect(() => parseAllowedUrl('inte-en-url')).toThrow(ForbiddenUrlError);
    });
  });

  describe('assertAllowedUrlShape på ett redan konstruerat URL-objekt', () => {
    it('validerar samma sak som parseAllowedUrl', () => {
      expect(() => assertAllowedUrlShape(new URL('http://10.0.0.1/'))).toThrow(
        ForbiddenUrlError,
      );
      expect(() =>
        assertAllowedUrlShape(new URL('https://example.com/')),
      ).not.toThrow();
    });
  });
});
