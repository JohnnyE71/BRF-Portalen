/**
 * BRF-023A: egna, typade fel för SCB Företagsregister - MEDVETET en egen
 * klass, inte återanvänd `ScbApiError` (statistics/scb/) eller
 * `BolagsverketApiError`, trots att formen är snarlik. De tre
 * integrationerna har olika felkällor (mTLS-certifikat är unikt för denna)
 * och ska kunna utvecklas oberoende av varandra - se DEL 3/isoleringskravet.
 */
export type ScbBusinessRegistryErrorReason =
  | 'NOT_CONFIGURED'
  | 'CERT_READ_ERROR'
  | 'TLS_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'UNEXPECTED_RESPONSE';

export class ScbBusinessRegistryError extends Error {
  constructor(
    public readonly reason: ScbBusinessRegistryErrorReason,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ScbBusinessRegistryError';
  }
}
