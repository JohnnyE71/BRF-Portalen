import {
  buildCachedToken,
  isTokenUsable,
  TOKEN_EXPIRY_SAFETY_MARGIN_MS,
} from './token-cache';

describe('token-cache', () => {
  it('isTokenUsable är false för null', () => {
    expect(isTokenUsable(null, Date.now())).toBe(false);
  });

  it('isTokenUsable är true god tid innan utgång', () => {
    const now = 1_000_000;
    const token = buildCachedToken('abc', 3600, now);
    expect(isTokenUsable(token, now + 1000)).toBe(true);
  });

  it('isTokenUsable är false inom säkerhetsmarginalen före faktisk utgång', () => {
    const now = 1_000_000;
    const token = buildCachedToken('abc', 60, now); // upphör om 60s
    const justInsideMargin = now + 60_000 - TOKEN_EXPIRY_SAFETY_MARGIN_MS + 1;
    expect(isTokenUsable(token, justInsideMargin)).toBe(false);
  });

  it('isTokenUsable är false efter faktisk utgång', () => {
    const now = 1_000_000;
    const token = buildCachedToken('abc', 60, now);
    expect(isTokenUsable(token, now + 61_000)).toBe(false);
  });

  it('buildCachedToken hanterar negativa expires_in defensivt (blir 0)', () => {
    const now = 1_000_000;
    const token = buildCachedToken('abc', -5, now);
    expect(token.expiresAtMs).toBe(now);
  });
});
