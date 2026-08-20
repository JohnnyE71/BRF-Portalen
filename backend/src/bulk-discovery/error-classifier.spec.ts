import { SafeFetchError } from '../document-discovery/safe-fetch/safe-http-client';
import { classifyItemError } from './error-classifier';

describe('classifyItemError', () => {
  it.each([
    ['DNS_RESOLUTION_FAILED', 'DNS-fel'],
    ['TIMEOUT', 'Timeout'],
    ['FORBIDDEN_URL', 'Blockerad av SafeFetch (otillåten adress)'],
    ['TOO_MANY_REDIRECTS', 'För många omdirigeringar'],
    ['TOO_LARGE', 'Svaret var för stort'],
    ['WRONG_CONTENT_TYPE', 'Oväntad filtyp'],
    ['NETWORK_ERROR', 'Nätverksfel'],
  ] as const)('klassificerar SafeFetchError(%s) som %s', (reason, expected) => {
    expect(classifyItemError(new SafeFetchError(reason, 'detalj'))).toBe(
      expected,
    );
  });

  it('extraherar statuskoden ur ett HTTP_ERROR-meddelande', () => {
    expect(
      classifyItemError(
        new SafeFetchError('HTTP_ERROR', 'HTTP 403 för https://x.se'),
      ),
    ).toBe('HTTP 403');
    expect(
      classifyItemError(
        new SafeFetchError('HTTP_ERROR', 'HTTP 429 för https://x.se'),
      ),
    ).toBe('HTTP 429');
  });

  it('faller tillbaka på ett generiskt HTTP-fel om statuskoden inte kan tolkas', () => {
    expect(classifyItemError(new SafeFetchError('HTTP_ERROR', 'trasigt'))).toBe(
      'HTTP-fel',
    );
  });

  it('känner igen PDF-relaterade fel', () => {
    expect(classifyItemError(new Error('Ogiltig PDF-fil'))).toBe('Ogiltig PDF');
  });

  it('känner igen parser-relaterade fel', () => {
    expect(classifyItemError(new Error('parsning misslyckades'))).toBe(
      'Parserfel',
    );
  });

  it('ger ett säkert, generiskt fallback-meddelande för okända fel - ALDRIG en stack trace', () => {
    const err = new Error('något helt oväntat internt');
    const result = classifyItemError(err);
    expect(result).toBe('Okänt tekniskt fel');
    expect(result).not.toContain('at ');
    expect(result).not.toContain(err.stack ?? '__no_stack__');
  });

  it('hanterar icke-Error-kastade värden utan att krascha', () => {
    expect(classifyItemError('en sträng')).toBe('Okänt tekniskt fel');
    expect(classifyItemError(null)).toBe('Okänt tekniskt fel');
    expect(classifyItemError(undefined)).toBe('Okänt tekniskt fel');
  });
});
