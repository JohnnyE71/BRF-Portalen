/**
 * BRF-034: gemensam, konservativ talnormalisering för hela
 * annual-report-extraction-modulen - samma princip som
 * tv-broadband-field-proposal.ts:s normalizeNumber(), men extraherad hit
 * eftersom flera egna extraktorer (fastighetsfakta/nyckeltal/lån) behöver
 * den. Svenska belopp använder mellanslag som tusentalsavgränsare och
 * komma som decimaltecken (t.ex. "8 249 184" eller "2,79").
 */
export function normalizeSwedishNumber(raw: string): number {
  return Number(raw.trim().replace(/\s/g, '').replace(',', '.'));
}

/**
 * BRF-034/BRF-035: en flerårsöversikt (eller en tabell med flera kolumner
 * per rad) flattenas till EN textrad utan kolumngräns. När FLERA värden i
 * rad råkar ha exakt samma tresiffriga grupperingsbredd kan ett giriga
 * regex-fångst av typen `-?\d{1,3}(?:\s\d{3}){0,N}` omöjligt skilja "ett
 * tal med tusentalsgruppering" från "flera olika värden i följd" (bekräftat
 * mot en riktig kollision i BRF-034: "871 864 790" - tre års värden - blev
 * felaktigt 871864790). Krymper det girigt infångade talet grupp för grupp
 * från höger tills värdet blir rimligt. Ett äkta stort belopp behåller sin
 * gruppering eftersom HELA det girigt infångade värdet redan är rimligt
 * vid första försöket - krympningen slår bara till vid en faktisk kollision.
 */
export function shrinkToPlausible(
  raw: string,
  maxPlausible: number,
): string | undefined {
  const tokens = raw.trim().split(/\s+/);
  for (let take = tokens.length; take >= 1; take--) {
    const candidate = tokens.slice(0, take).join(' ');
    if (Math.abs(normalizeSwedishNumber(candidate)) <= maxPlausible) {
      return candidate;
    }
  }
  return undefined;
}

/** Provar en lista mönster i ordning, returnerar den FÖRSTA träffen vars (ev. krympta) värde är rimligt. */
export function firstPlausibleMatch(
  text: string,
  patterns: RegExp[],
  maxPlausible?: number,
): { raw: string } | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    if (maxPlausible === undefined) {
      return { raw: match[1] };
    }
    const shrunk = shrinkToPlausible(match[1], maxPlausible);
    if (shrunk !== undefined) {
      return { raw: shrunk };
    }
  }
  return undefined;
}
