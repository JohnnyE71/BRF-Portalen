/**
 * BRF-145 — ren, testbar kärna (inga Prisma-/Nest-beroenden) för fingerprint-
 * och reviewVersion-beräkning i adresskällkonflikt-granskningskön. Samma
 * princip som BRF-133s `physical-identity-review-fingerprint.ts`: en
 * deterministisk hash över exakt det underlag en operatör faktiskt bedömde.
 */
import { createHash } from 'crypto';
import { AdministrativeAddress } from '../address-shape';

/**
 * Fångar de fält som är MENINGSFULLA för att avgöra om källadresserna har
 * ändrats sedan granskningsobjektet skapades. Inkluderar samtliga fyra
 * `AdministrativeAddress`-fält (careOf/street/postalCode/postalCity) - en
 * ändring av NÅGOT av dem (inklusive en tidigare c/o-markering som
 * försvinner) är en materiell förändring, aldrig kosmetisk brus.
 */
export function computeAddressSourceFingerprint(input: {
  brfSourceAddress: AdministrativeAddress;
  bolagsverketSourceAddress: AdministrativeAddress;
}): string {
  const canonical = JSON.stringify({
    brf: {
      careOf: input.brfSourceAddress.careOf,
      street: input.brfSourceAddress.street,
      postalCode: input.brfSourceAddress.postalCode,
      postalCity: input.brfSourceAddress.postalCity,
    },
    bolagsverket: {
      careOf: input.bolagsverketSourceAddress.careOf,
      street: input.bolagsverketSourceAddress.street,
      postalCode: input.bolagsverketSourceAddress.postalCode,
      postalCity: input.bolagsverketSourceAddress.postalCity,
    },
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

export interface ReviewVersionInput {
  fingerprint: string;
  status: string;
}

/**
 * reviewVersion-token - ändras om ANTINGEN fingerprinten ändras (källdata
 * har hunnit ändras) ELLER statusen ändras (t.ex. ett konkurrerande beslut
 * redan hunnit lösa/superseda objektet). Samma tvålagersprincip som
 * BRF-114/129/133.
 */
export function computeAddressSourceReviewVersion(
  input: ReviewVersionInput,
): string {
  return createHash('sha256')
    .update([input.fingerprint, input.status].join('|'))
    .digest('hex')
    .slice(0, 24);
}
