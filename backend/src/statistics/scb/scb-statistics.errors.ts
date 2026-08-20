export type ScbApiErrorReason =
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'UNEXPECTED_RESPONSE';

/** Samma stil som BolagsverketApiError - ett strukturerat, typat fel istället för att låta ett rått fetch-fel läcka ut. */
export class ScbApiError extends Error {
  constructor(
    public readonly reason: ScbApiErrorReason,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ScbApiError';
  }
}
