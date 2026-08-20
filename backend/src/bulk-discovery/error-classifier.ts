import { SafeFetchError } from '../document-discovery/safe-fetch/safe-http-client';

/**
 * BRF-017 §26: begriplig, ANVÄNDARSÄKER felklassificering för item-listan i
 * UI:t - ALDRIG en rå stack trace eller teknisk exception-text. Den fulla
 * tekniska detaljen loggas separat via Logger (se BulkDiscoveryOrchestrator),
 * inte i denna klassificerade text, som är det enda som lagras på
 * `BulkDiscoveryRunItem.errorReason` och visas i UI:t.
 */
export function classifyItemError(error: unknown): string {
  if (error instanceof SafeFetchError) {
    switch (error.reason) {
      case 'DNS_RESOLUTION_FAILED':
        return 'DNS-fel';
      case 'TIMEOUT':
        return 'Timeout';
      case 'FORBIDDEN_URL':
        return 'Blockerad av SafeFetch (otillåten adress)';
      case 'TOO_MANY_REDIRECTS':
        return 'För många omdirigeringar';
      case 'TOO_LARGE':
        return 'Svaret var för stort';
      case 'WRONG_CONTENT_TYPE':
        return 'Oväntad filtyp';
      case 'NETWORK_ERROR':
        return 'Nätverksfel';
      case 'HTTP_ERROR': {
        const match = /HTTP (\d{3})/.exec(error.message);
        return match ? `HTTP ${match[1]}` : 'HTTP-fel';
      }
    }
  }
  if (error instanceof Error) {
    if (/pdf/i.test(error.message)) return 'Ogiltig PDF';
    if (/parser|parsning/i.test(error.message)) return 'Parserfel';
  }
  return 'Okänt tekniskt fel';
}
