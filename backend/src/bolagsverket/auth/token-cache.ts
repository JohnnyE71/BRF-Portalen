/**
 * Ren, nätverksfri logik för token-cache/expiration (BRF-004D krav #5:
 * "ska kunna hantera token-cache/expiration på ett rimligt sätt så att vi
 * inte begär ny token inför varje organisationsnummer"). Testbar utan HTTP
 * genom att injicera `now`.
 */
export interface CachedToken {
  accessToken: string;
  /** Unix-ms när token upphör att gälla (från expires_in i svaret). */
  expiresAtMs: number;
}

/**
 * Säkerhetsmarginal innan faktisk utgång - undviker att en token hinner gå
 * ut mitt under en pågående begäran (nätverkslatens, klockskillnad).
 */
export const TOKEN_EXPIRY_SAFETY_MARGIN_MS = 30_000;

export function isTokenUsable(
  token: CachedToken | null,
  nowMs: number,
): token is CachedToken {
  if (!token) return false;
  return nowMs < token.expiresAtMs - TOKEN_EXPIRY_SAFETY_MARGIN_MS;
}

export function buildCachedToken(
  accessToken: string,
  expiresInSeconds: number,
  nowMs: number,
): CachedToken {
  return {
    accessToken,
    expiresAtMs: nowMs + Math.max(0, expiresInSeconds) * 1000,
  };
}
