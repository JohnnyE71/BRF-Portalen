/**
 * BRF-124 — konservativ, ren parsning av en svensk fastighetsbeteckning
 * (t.ex. "MÖLNDAL DALÉN 26" eller "GÖTEBORG JOHANNEBERG 16:1") till de
 * komponenter Fastighetsindelning Direkts `registerenhetsomradesytor`-
 * collection faktiskt filtrerar på (`kommunnamn`/`trakt`/`block`/`enhet`).
 *
 * Mappningen av SIFFERDELEN är empiriskt verifierad (BRF-124 STEG 9-11) mot
 * FEM kända, redan VERIFIED BRF:er i Lantmäteriets verifieringsmiljö - INTE
 * gissad ur dokumentationen ensam:
 *
 *   "TRAKT N"     (inget kolon) → block=null, enhet=N
 *   "TRAKT N1:N2" (kolon)       → block=N1 (sträng), enhet=N2 (heltal)
 *
 * VIKTIGT (BRF-124 STEG 7): en fritextsträng kan INTE tillförlitligt delas
 * upp i "kommun" + "trakt" (båda är versala ord/frasger utan syntaktisk
 * skillnad - en flerordig trakt som "INOM VALLGRAVEN" är omöjlig att skilja
 * från "en kommun följt av en enordig trakt" utan extern kunskap). Denna
 * modul GISSAR DÄRFÖR ALDRIG var kommunen slutar och trakten börjar. I
 * stället tar anroparen alltid `kommunnamn` från en REDAN KÄND, betrodd
 * källa (BRF:ens egen registrerade `municipality`) och skickar in den hit
 * ENDAST för att strippa ett eventuellt redundant, upprepat kommunnamn i
 * själva källtexten (t.ex. "Göteborg Tuve 10:120" när BRF:ens kommun redan
 * är känd som "Göteborg") - aldrig för att extrahera kommunen ur texten.
 */

export interface ParsedPropertyDesignation {
  /** Allt fram till sifferdelen, versalt, EFTER att ett ev. redundant kommunprefix strippats. Kan vara flera ord (t.ex. "INOM VALLGRAVEN"). */
  trakt: string;
  block: string | null;
  enhet: number;
}

const TRAILING_NUMBER_PATTERN = /^(.*?)\s+(\d{1,4})(?::(\d{1,4}))?\s*$/u;

/**
 * Parsar en redan extraherad fastighetsbeteckningssträng (utan kommun -
 * kommunen hanteras separat av anroparen, se moduldoc). Returnerar `null`
 * om strängen inte slutar med ett tal (ev. block:enhet) - kastar aldrig,
 * lägger aldrig till eller ändrar siffror som inte finns i källtexten.
 *
 * `knownMunicipality`, om angiven, strippas ENDAST om den förekommer som ett
 * exakt (skiftlägesokänsligt) PREFIX av den kvarvarande trakt-texten -
 * annars lämnas texten orörd (ingen gissning om var kommunen "borde" sluta).
 */
export function parsePropertyDesignation(
  raw: string,
  knownMunicipality?: string | null,
): ParsedPropertyDesignation | null {
  const m = TRAILING_NUMBER_PATTERN.exec(raw.trim());
  if (!m) return null;
  const [, leading, n1, n2] = m;
  let trakt = leading.trim();
  if (!trakt) return null;
  if (knownMunicipality) {
    const prefix = knownMunicipality.trim();
    if (prefix && trakt.toUpperCase().startsWith(`${prefix.toUpperCase()} `)) {
      trakt = trakt.slice(prefix.length).trim();
    }
  }
  if (!trakt) return null;
  if (n2 != null) {
    return { trakt: trakt.toUpperCase(), block: n1, enhet: Number(n2) };
  }
  return { trakt: trakt.toUpperCase(), block: null, enhet: Number(n1) };
}
