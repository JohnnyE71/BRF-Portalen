/**
 * BRF-122A — post-resolution property-collision guard (STEG 9). Ren logik,
 * defense-in-depth VID SIDAN AV `shared-address-risk.ts`s pre-resolution
 * signal - fångar bl.a. BRF-122:s "Mölndal Postmästaren 1"-fall, där två
 * BRF:er med HELT OLIKA administrativa adresser ändå matchades av
 * Lantmäteriets fritextsökning mot exakt samma registerenhet. Ett sådant
 * fall har ingen delad administrativ adress att upptäcka i förväg - det kan
 * bara fångas EFTER att Lantmäteriet redan svarat.
 *
 * Princip (uttrycklig projektinstruktion): en kollision FÅR INTE automatiskt
 * betyda att resultatet är fel (två föreningar kan legitimt dela en
 * fastighet), men utan ytterligare, tillförlitlig evidens ska den ALDRIG
 * tyst accepteras som VERIFIED för mer än en förening - "false negative är
 * bättre än false VERIFIED map". Se `physical-identity-persistence.service.ts`
 * för hur detta vävs in i skrivvägen.
 */

export interface ExistingPropertyClaimant {
  /** BRF-id som redan har denna Lantmäteriet-fastighet som VERIFIED. */
  brfId: string;
}

export interface PropertyCollisionCheck {
  hasCollision: boolean;
  /** Läsbar anteckning när `hasCollision` är sant, annars `null`. */
  note: string | null;
}

/**
 * @param currentBrfId Föreningen som just nu skulle bli VERIFIED.
 * @param existingClaimants Redan lagrade `brf_property`-rader med SAMMA
 *   `lantmaterietObjectId` och status VERIFIED, oavsett vilken förening de tillhör.
 */
export function checkPropertyCollision(
  currentBrfId: string,
  existingClaimants: readonly ExistingPropertyClaimant[],
): PropertyCollisionCheck {
  const others = existingClaimants.filter((c) => c.brfId !== currentBrfId);
  if (others.length === 0) {
    return { hasCollision: false, note: null };
  }
  return {
    hasCollision: true,
    note: `Denna fastighet är redan VERIFIED för ${others.length} annan/andra förening(ar) - accepteras inte automatiskt som denna förenings fastighet utan ytterligare granskning.`,
  };
}
