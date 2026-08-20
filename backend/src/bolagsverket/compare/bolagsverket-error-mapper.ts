import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';

/**
 * Översätter ett BolagsverketApiError (transport-/domänlager, framework-
 * agnostiskt - se http/bolagsverket-api.errors.ts) till ett NestJS
 * HttpException med en rimlig statuskod. Meddelandet återanvänds oförändrat
 * - det innehåller redan aldrig secrets/tokens (se felkällan).
 */
export function mapBolagsverketApiError(
  err: BolagsverketApiError,
): HttpException {
  return buildHttpException(err);
}

function buildHttpException(err: BolagsverketApiError): HttpException {
  switch (err.reason) {
    case 'NOT_FOUND':
      return new NotFoundException(
        'Bolagsverket hittade ingen organisation för det angivna organisationsnumret.',
      );
    case 'INVALID_REQUEST':
      return new BadRequestException(
        `Bolagsverket avvisade begäran: ${err.message}`,
      );
    case 'RATE_LIMITED':
      return new HttpException(
        'Bolagsverket har tillfälligt begränsat antalet anrop - försök igen om en stund.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    case 'TIMEOUT':
      return new GatewayTimeoutException(
        'Tidsgränsen överskreds mot Bolagsverket.',
      );
    case 'AUTH_FAILED':
    case 'NETWORK_ERROR':
    case 'SERVER_ERROR':
    case 'UNEXPECTED_RESPONSE':
      return new BadGatewayException(
        `Bolagsverket-anropet misslyckades: ${err.message}`,
      );
    default:
      return new BadGatewayException(err.message);
  }
}
