/**
 * BRF-086 DEL A5/A8: den minimala hårdningen av `BrfCandidate.sourceStatus`s
 * dubbla ursprung. SPÅR A:s inventering (BRF-085/086) visade att fältet
 * skrivs av TVÅ helt oberoende processer med motsatt konvention, utan något
 * fält som registrerar vilken som skrev senast:
 *  - Bolagsverket (`applyActivityVerification()`, BRF-078): `null`=aktiv,
 *    en satt sträng är Bolagsverkets RÅA avregistreringstext.
 *  - SCB (`scb-business-registry-population.provider.ts`): skriver SCB:s
 *    `Företagsstatus`-fält VERBATIM - för en aktiv förening är detta
 *    LITERALT strängen "Är verksam", en POSITIV markör.
 *
 * En fullständig, empirisk genomgång av HELA den lagrade populationen
 * (BRF-086 DEL A2, 2026-09-03) visade att EXAKT fyra distinkta icke-null
 * värden förekommer: "Är verksam" (694, uteslutande SCB-ursprung) samt tre
 * värden som EXAKT matchar Bolagsverkets redan etablerade, kända
 * avregistreringsvokabulär (`bolagsverket/activity-classification.ts`s
 * `bucketDeregistrationReason()`): "Ingen verksamhet de senaste tio åren"
 * (342), "Konkurs" (25), "Likvidation" (13) - samtliga `linkedBrfId=null`
 * (korrekt aldrig promoverade). INGA andra, ännu oobserverade värden finns.
 *
 * Lösningen är DÄRFÖR en smal, EXPLICIT, EMPIRISKT GRUNDAD allowlist av
 * kända SCB-ursprungsmarkörer (samma "narrow, verified allowlist"-princip
 * som BRF-072B, se CLAUDE.md) - INTE en gissning om vad SCB:s fulla
 * statusvokabulär kan innehålla. Ett värde som INTE finns i denna lista
 * behandlas KONSERVATIVT som genuin Bolagsverket-evidens (den redan
 * etablerade, säkra tolkningen) - denna guard gör ALDRIG en positiv gissning
 * åt något håll, den identifierar bara ett REDAN KÄNT, bekräftat SCB-värde.
 */

/**
 * Kända SCB Företagsregister-`Företagsstatus`-strängar som INTE ska tolkas
 * som Bolagsverket-avregistreringstext. Utökas ENDAST efter en ny, verifierad
 * observation (samma allowlist-disciplin som `verified-hosted-websites.ts`).
 */
export const KNOWN_SCB_ORIGIN_STATUS_TEXT: ReadonlySet<string> = new Set([
  'Är verksam',
]);

/**
 * True om `sourceStatus` är ett KÄNT, verifierat SCB-ursprungsvärde - dvs.
 * INTE tillförlitlig Bolagsverket-aktivitetsevidens, oavsett att fältet är
 * icke-null. Ett okänt, icke-null värde returnerar FALSE (konservativt
 * tolkat som genuin Bolagsverket-text, den redan etablerade säkra
 * defaulten) - denna funktion UTESLUTER bara REDAN KÄNDA SCB-strängar, den
 * gissar aldrig att ett nytt, oobserverat värde också är SCB-ursprung.
 */
export function isKnownScbOriginStatusText(
  sourceStatus: string | null,
): boolean {
  return (
    sourceStatus !== null && KNOWN_SCB_ORIGIN_STATUS_TEXT.has(sourceStatus)
  );
}
