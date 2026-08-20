/**
 * BRF-019H DEL 2: normaliserar ENDAST mellanslag och versalisering - ALDRIG
 * bokstäverna/stavningen (ingen fuzzy-korrigering, som kan råka peka på fel
 * kommun). Svenska tecken (å/ä/ö) bevaras oförändrade eftersom de är den
 * korrekta stavningen ("Mölndal", inte "Molndal") - det är endast
 * `SvenskBrfPopulationProvider`s URL-slug som medvetet gör den omvandlingen,
 * separat och för ett annat syfte.
 *
 * Detta är den ENDA platsen kommunnamn normaliseras innan de används för
 * produktionsspärren (`PRODUCTION_ALLOWED_MUNICIPALITIES`), matchning och
 * lagring (`BrfCandidate.municipality`/`BrfPopulationDiscoveryRun.scopeValue`)
 * - annars kan t.ex. "mölndal" och "Mölndal " lagras som olika värden och
 * tappa bort varandra i filter, eller kringgå/missa produktionsspärren.
 * Tillämpas vid HTTP-gränsen (DTO:erna, se population-discovery.dto.ts) så
 * att tjänstens egna tester (som anropar service.preview()/start() direkt
 * med redan kända testkommunnamn) är opåverkade.
 */
export function normalizeMunicipalityName(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .split(/([ -])/)
    .map((segment) =>
      segment === '' || segment === ' ' || segment === '-'
        ? segment
        : segment.charAt(0).toLocaleUpperCase('sv-SE') +
          segment.slice(1).toLocaleLowerCase('sv-SE'),
    )
    .join('');
}
