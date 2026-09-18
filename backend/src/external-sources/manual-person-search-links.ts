/**
 * BRF-142 STEG 9 — externa genvägar för MANUELL personsökning. Bygger ALDRIG
 * ett eget nätverksanrop mot tjänsten, gör ALDRIG en automatisk hämtning/
 * scraping - ren, testbar länkbyggare. Operatören öppnar länken själv i en
 * ny flik (frontend: target="_blank").
 *
 * Källinventering (STEG 9, gjord FÖRE implementation, live 2026-09-16):
 * - Hitta.se: en riktig sökning ("Anna Andersson Stockholm") gav den
 *   stabila, klickbara URL:en `https://www.hitta.se/sök?vad=<fritext>`
 *   (parametern heter "vad"). Detta ÄR en fungerande, direkt söklänk.
 * - Mrkoll.se: sökformuläret (verifierat via DOM-inspektion av det riktiga
 *   formulärets `action`/`method`) är METHOD="POST" mot
 *   `https://mrkoll.se/requestSearch/` med fälten `n`/`c`. En POST-baserad
 *   sökning kan INTE representeras som en vanlig klickbar länk (en <a href>
 *   gör alltid GET), och ingen dokumenterad, stabil GET-variant hittades.
 *   Per sprintuppdragets uttryckliga regel ("Hårdkoda inte en sök-URL som
 *   inte fungerar... länka till tjänstens startsida istället") länkas
 *   Mrkoll.se därför till startsidan, INTE till en gissad/orimlig query-URL.
 */

export interface PersonSearchHint {
  /** VERIFIED fysisk gatuadress, ALDRIG en postal-/korrespondensadress - se board-member-search-hint.service.ts. */
  street: string | null;
  city: string | null;
}

export interface ManualPersonSearchLink {
  service: 'HITTA' | 'MRKOLL';
  label: string;
  url: string;
  /** false = tjänsten stödjer ingen stabil GET-sök-URL - länken går till startsidan, ingen förifylld sökning. */
  isDirectSearch: boolean;
}

function buildSearchQuery(personName: string, hint: PersonSearchHint): string {
  return [personName, hint.street, hint.city]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part && part.length > 0)
    .join(' ');
}

/**
 * STEG 10: `hint` är ett SÖKUNDERLAG - en fritextsträng som skickas till en
 * extern tjänst för att hjälpa operatören hitta rätt person bland flera
 * sökträffar. Detta är ALDRIG en lagrad slutsats om var personen bor - se
 * board-member-search-hint.service.ts för varifrån `hint` hämtas (uteslutande
 * VERIFIED fysisk adress eller kommun, aldrig en postadress/box/c-o).
 */
export function buildManualPersonSearchLinks(
  personName: string,
  hint: PersonSearchHint = { street: null, city: null },
): ManualPersonSearchLink[] {
  const query = buildSearchQuery(personName, hint) || personName.trim();
  return [
    {
      service: 'HITTA',
      label: 'Hitta.se',
      url: `https://www.hitta.se/s%C3%B6k?vad=${encodeURIComponent(query)}`,
      isDirectSearch: true,
    },
    {
      service: 'MRKOLL',
      label: 'Mrkoll.se',
      url: 'https://mrkoll.se/',
      isDirectSearch: false,
    },
  ];
}
