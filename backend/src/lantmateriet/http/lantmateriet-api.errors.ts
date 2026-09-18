export type LantmaterietErrorReason =
  | 'NOT_CONFIGURED'
  | 'AUTH_FAILED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR'
  | 'UNEXPECTED_RESPONSE';

/**
 * Enhetligt felslag för allt som kan gå fel i Lantmäteriet-integrationen.
 *
 * Meddelandet får ALDRIG innehålla consumer key, consumer secret eller
 * access token. Felmeddelanden byggs därför så att de bara citerar
 * status/URL/reason - aldrig headers eller request-body. Som ytterligare,
 * oberoende skyddsnivå körs varje meddelande genom `redactSecrets()` innan
 * det lagras, så att ett secret som ändå råkar hamna i en sträng (t.ex. via
 * ett API-svar som ekar tillbaka requesten) maskeras.
 */
export class LantmaterietApiError extends Error {
  constructor(
    public readonly reason: LantmaterietErrorReason,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'LantmaterietApiError';
  }
}
