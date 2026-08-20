export type BolagsverketErrorReason =
  | 'NOT_CONFIGURED'
  | 'AUTH_FAILED'
  | 'NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR'
  | 'UNEXPECTED_RESPONSE';

/**
 * Enhetligt felslag för allt som kan gå fel i Bolagsverket-integrationen.
 * Meddelandet får ALDRIG innehålla client secret/access token (se
 * bolagsverket-http-client.ts där felmeddelanden byggs - de citerar bara
 * status/URL/reason, aldrig headers eller request-body).
 */
export class BolagsverketApiError extends Error {
  constructor(
    public readonly reason: BolagsverketErrorReason,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'BolagsverketApiError';
  }
}
