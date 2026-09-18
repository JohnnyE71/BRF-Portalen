/**
 * BRF-021C DEL 15: normalisering för DEDUPLICERINGSJÄMFÖRELSE - används
 * ALDRIG för att skriva över det ursprungliga, faktiska värdet (det bevaras
 * oförändrat i email/phone/contactUrl-fälten och i evidence) - bara för att
 * avgöra om två fynd beskriver SAMMA kontaktväg.
 */

/** case-okänslig jämförelse - "Styrelsen@Brf.se" och "styrelsen@brf.se" är samma adress. */
export function normalizeEmailForComparison(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Tar bort allt utom siffror och ett eventuellt inledande '+' - "08-123 45
 * 67" och "08-1234567" jämförs då som samma nummer. Ingen landskodskonvertering
 * (inget befintligt mönster för det i kodbasen) - se filkommentaren i
 * generic-field-extractor.ts för varför landskodsnormalisering INTE görs.
 */
export function normalizePhoneForComparison(phone: string): string {
  const trimmed = phone.trim();
  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  return hasLeadingPlus ? `+${digits}` : digits;
}

/**
 * BRF-142 STEG 13: utökar normalizePhoneForComparison() med svensk
 * landskodshantering - ENDAST för denna sprints nya kontaktdedupe
 * (board-contact.service.ts's dedup vid en manuell kontaktregistrering).
 * Ändrar INTE normalizePhoneForComparison() ovan, som redan används brett i
 * systemet och medvetet INTE gör landskodskonvertering (se filkommentaren) -
 * en bred ändring där hade varit en oavsiktlig beteendeförändring för all
 * redan existerande dedupe, inte en ny, tillagd förmåga.
 *
 * "+46 70 123 45 67", "0046701234567" och "070-123 45 67" normaliseras alla
 * till samma jämförbara form ("0701234567") genom att ersätta en ledande
 * svensk landskod (+46/0046) med det inhemska 0:et. Ett nummer som INTE
 * börjar med en svensk landskod (t.ex. redan "0..." eller ett utländskt
 * nummer) lämnas oförändrat av normalizePhoneForComparison() - ingen gissning.
 */
export function normalizeSwedishPhoneForComparison(phone: string): string {
  const base = normalizePhoneForComparison(phone);
  if (base.startsWith('+46')) return `0${base.slice(3)}`;
  if (base.startsWith('0046')) return `0${base.slice(4)}`;
  return base;
}
