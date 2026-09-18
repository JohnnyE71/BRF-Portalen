/**
 * BRF-041A: förvaltare (ekonomisk/teknisk) omnämnd i en årsredovisning.
 * Samma deterministiska, regex-baserade filosofi som övriga extraktorer i
 * denna katalog ("hellre NOT_FOUND än fel gissning") - extraherar ENDAST
 * när texten TYDLIGT anger att ett namngivet bolag har en
 * förvaltningsrelation till föreningen, aldrig bara för att ett bolagsnamn
 * nämns någonstans i dokumentet (t.ex. i en kostnadsrad utan namn, eller i
 * ett ombud/juridiskt sammanhang).
 *
 * Samtliga fem mönster nedan är verifierade mot RIKTIG dokumenttext (DEL 3
 * i sprintrapporten) - inget är gissat:
 * - BITRADER: "X har biträtt styrelsen med föreningens [ekonomiska/
 *   tekniska] förvaltning" (Brf Grimberget: Riksbyggen; en annan HSB-BRF:
 *   Bredablick Förvaltning i Sverige AB).
 * - FORVALTARE_COMMA: "föreningens [ekonomiska/tekniska] förvaltare, X,"
 *   (Brf Blåvalen: Nabo).
 * - BYTTES_TILL: "[Ekonomisk/Teknisk] förvaltare byttes till X" (HSB Brf
 *   Lilla Le: HSB).
 * - AVTALET_MED: "Avtalet med X avseende [ekonomisk/teknisk] förvaltning"
 *   (Brf Blåvalen: Nabo).
 * - TABLE_ROW: en tvåkolumnstabell där raden "Ekonomisk och teknisk
 *   förvaltning"/"Ekonomisk förvaltning"/"Teknisk förvaltning" följs
 *   direkt av leverantörsnamnet på SAMMA rad, när PDF-textlagret råkat
 *   bevara en radbrytning mellan tabellraderna (Brf Antennen: SBC).
 *   Skyddad mot NYCKELTAL-förväxling (t.ex. "Ekonomisk förvaltning 20,53"
 *   i en kostnadstabell) genom att kräva att det fångade värdet BÖRJAR med
 *   en bokstav, aldrig en siffra.
 *
 * GENUIN BUGG HITTAD OCH FIXAD under utveckling (se sprintrapporten DEL 3):
 * TABLE_ROW:s ursprungliga `[^\n]+`-fångst antog att en radbrytning ALLTID
 * fanns nära - men de FLESTA dokument har INGEN bevarad radbrytning alls
 * mellan tabellrader (`pdf-text-extractor.ts` slår normalt ihop en hel
 * sidas rader till en enda, radbrytningsfri sträng - Antennen var
 * UNDANTAGET, inte regeln). Utan en radbrytning att stoppa vid svalde
 * fångsten HELA resten av dokumentet. Fixad genom att KRÄVA en verklig
 * `\n` inom en kort, begränsad distans (60 tecken) direkt efter det
 * fångade värdet - saknas en sådan radbrytning nära, matchar mönstret
 * inte alls (hellre NOT_FOUND än en korrupt fångst).
 *
 * "Uppsägning av X som förvaltare" hanteras MEDVETET INTE (X är på väg
 * BORT, inte den aktuella förvaltaren) - se DEL 3 i sprintrapporten.
 *
 * BRF-041B DEL 4 - SJÄTTE MÖNSTRET TILLAGT (TABLE_ROW_INLINE):
 * Ett sjätte, betydligt striktare tabellmönster för samma "Ekonomisk/
 * Teknisk förvaltning"-tabellrad som TABLE_ROW, men UTAN krav på en
 * bevarad radbrytning - istället krävs att en av de FYRA KÄNDA
 * kortformerna (HSB/Riksbyggen/SBC/Nabo) följer OMEDELBART efter
 * etiketten (endast mellanslag/komma däremellan, inget fritextmellanrum
 * alls). Verifierat mot HELA korpusen (61 dokument) via en dry run innan
 * mönstret aktiverades - se sprintrapporten DEL 4. Två konkreta faror
 * hittades och är anledningen till den strikta ankringen:
 * 1. Ett LÖST avstånd (upp till 50 tecken) matchade en generisk
 *    marknadsföringsmening om Riksbyggen som organisation
 *    ("...teknisk förvaltning, fastighetsservice och
 *    fastighetsutveckling. Riksbyggen genomför också gemensamma...")
 *    i Riksbyggens Brf Göteborgshus nr 38 - en mening om Riksbyggen i
 *    allmänhet, INTE ett påstående om DENNA förenings förvaltare.
 * 2. Ett löst avstånd hoppade förbi ett OKÄNT bolagsnamn och fångade
 *    fel bolag: "Teknisk förvaltning Bredablick Trappstädning HSB" i
 *    HSB Brf Lilla Le (2023) - rätt värde är "Bredablick", men ett löst
 *    mönster skulle ha hoppat förbi "Bredablick" (ej i den kända listan)
 *    och felaktigt fångat "HSB" ur en annan tabellrad
 *    ("Trappstädning HSB").
 * Med strikt omedelbar anknytning (endast mellanslag/komma) matchar
 * mönstret INTE något av dessa två fall - istället NOT_FOUND, i linje
 * med filens grundprincip. Kvarvarande, medvetet ej stödda fall (t.ex.
 * "Ekonomisk förvaltning inkl. lägenhetsförteckning SBC" i Brf Jakten,
 * där etiketten har en egen fritextutökning innan bolagsnamnet) lämnas
 * som kända begränsningar snarare än att luckra upp ankringen.
 */

export type ManagementType = 'ECONOMIC' | 'TECHNICAL' | 'BOTH' | 'UNKNOWN';

export type ManagementSourcePattern =
  | 'BITRADER'
  | 'FORVALTARE_COMMA'
  | 'BYTTES_TILL'
  | 'AVTALET_MED'
  | 'TABLE_ROW'
  | 'TABLE_ROW_INLINE';

/** Formen som faktiskt sparas i ExtractedFinding.proposedFields (matchIndex är ett internt extraktionsdetalj, sparas inte). */
export interface ManagementCompanyProposedFields {
  providerNameRaw: string;
  normalizedName: string;
  managementType: ManagementType;
  sourcePattern: ManagementSourcePattern;
}

export interface ManagementCompanyMention {
  /** Originalsträngen exakt som extraherad, INNAN normalisering (DEL 4: "bevara originalsträngen i provenance"). */
  providerNameRaw: string;
  /** Normaliserad, kanonisk form (t.ex. "HSB Göteborg" → "HSB") - se normalizeManagementCompanyName(). */
  normalizedName: string;
  managementType: ManagementType;
  sourcePattern: ManagementSourcePattern;
  /** Position i texten där mönstret matchade - används för att bygga en ankrad excerpt. */
  matchIndex: number;
}

// DEL 4: kanoniska kortformer för de fyra namngivna kedjorna i uppdraget.
// Ordningen spelar ingen roll (alla prefix är sinsemellan unika).
const CANONICAL_PREFIXES: { re: RegExp; canonical: string }[] = [
  { re: /^HSB\b/i, canonical: 'HSB' },
  { re: /^Riksbyggen\b/i, canonical: 'Riksbyggen' },
  { re: /^(SBC|Sveriges\s+BostadsrättsCentrum)\b/i, canonical: 'SBC' },
  { re: /^Nabo\b/i, canonical: 'Nabo' },
];

/**
 * DEL 4: normaliserar ENDAST de fyra kända kedjorna till sin korta,
 * kanoniska form ("HSB Göteborg ekonomisk förening" → "HSB"). För alla
 * andra bolag (t.ex. "Bredablick Förvaltning i Sverige AB") görs INGEN
 * generell suffix-strippning - de befintliga ManagingAgent-raderna i
 * databasen ("PRIMÄR Fastighetsförvaltning AB" m.fl.) visar att etablerad
 * praxis i detta projekt är att behålla den fulla, faktiska
 * organisationsformen för mindre vanliga förvaltare, inte gissa en
 * kortform som saknar stöd.
 */
export function normalizeManagementCompanyName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  for (const { re, canonical } of CANONICAL_PREFIXES) {
    if (re.test(trimmed)) return canonical;
  }
  return trimmed;
}

function typeFromSwedishWord(word: string | undefined): ManagementType {
  if (!word) return 'UNKNOWN';
  const w = word.toLowerCase();
  if (w.includes('ekonomisk') && w.includes('teknisk')) return 'BOTH';
  if (w.includes('ekonomisk')) return 'ECONOMIC';
  if (w.includes('teknisk')) return 'TECHNICAL';
  return 'UNKNOWN';
}

/**
 * Går bakåt från `anchorIndex` i `text` och samlar in token som ser ut som
 * DEL av ett bolagsnamn - stannar vid det FÖRSTA token (räknat bakifrån)
 * som varken är versalinlett eller ett känt bindeord. Procedurell
 * fönster-gång istället för en enda stor regex (samma princip som
 * ankarcentrerad fönstring i tv-broadband-observation-finder.ts) - lättare
 * att verifiera mot riktiga exempel, se testfilen.
 */
const NAME_CONNECTORS = new Set(['i', 'och', '&', 'AB', 'Sverige']);
const MAX_NAME_WORDS = 6;

function walkNameBackward(
  text: string,
  anchorIndex: number,
): string | undefined {
  const before = text
    .slice(Math.max(0, anchorIndex - 120), anchorIndex)
    .trimEnd();
  const tokens = before.split(/\s+/).filter(Boolean);
  const nameTokens: string[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = tokens[i];
    const isCapitalized = /^[A-ZÅÄÖ]/.test(tok);
    const isConnector = nameTokens.length > 0 && NAME_CONNECTORS.has(tok);
    if (isCapitalized || isConnector) {
      nameTokens.unshift(tok);
      if (nameTokens.length >= MAX_NAME_WORDS) break;
    } else {
      break;
    }
  }
  return nameTokens.length > 0 ? nameTokens.join(' ') : undefined;
}

/** Samma princip som walkNameBackward, men FRAMÅT från en ankarposition. */
function walkNameForward(text: string, startIndex: number): string | undefined {
  const after = text.slice(startIndex, startIndex + 120);
  const tokens = after.split(/\s+/).filter(Boolean);
  const nameTokens: string[] = [];
  for (const tok of tokens) {
    // "den" (som i "...byttes till HSB den 1 januari 2024") avslutar alltid namnet.
    if (/^den$/i.test(tok)) break;
    const cleaned = tok.replace(/[.,]$/, '');
    const isCapitalized = /^[A-ZÅÄÖ]/.test(cleaned);
    const isConnector = nameTokens.length > 0 && NAME_CONNECTORS.has(cleaned);
    if (isCapitalized || isConnector) {
      nameTokens.push(cleaned);
      if (tok.endsWith('.') || tok.endsWith(',')) break;
      if (nameTokens.length >= MAX_NAME_WORDS) break;
    } else {
      break;
    }
  }
  return nameTokens.length > 0 ? nameTokens.join(' ') : undefined;
}

function isPlausibleCompanyName(name: string | undefined): name is string {
  if (!name) return false;
  // Skyddar TABLE_ROW mot nyckeltalsförväxling (DEL 3) - ett belopp/procenttal
  // börjar aldrig med en bokstav.
  return /^[A-ZÅÄÖ]/.test(name);
}

const BITRADER_RE =
  /har biträtt styrelsen med föreningens\s*(ekonomiska och tekniska|ekonomiska|tekniska)?\s*förvaltning/gi;
const FORVALTARE_COMMA_RE =
  /föreningens\s+(ekonomiska|tekniska)\s+förvaltare,\s*([^,]+),/gi;
const BYTTES_TILL_RE = /(ekonomisk|teknisk)\s+förvaltare\s+byttes\s+till\s+/gi;
const AVTALET_MED_RE =
  /Avtalet med\s+([A-ZÅÄÖ][^\n]*?)\s+avseende\s+(ekonomisk|teknisk)\s+förvaltning/gi;
// Kräver en VERKLIG radbrytning inom 60 tecken direkt efter det fångade
// värdet - se filkommentaren ovan ("GENUIN BUGG HITTAD OCH FIXAD") för
// varför detta är nödvändigt. Utan `\n` som ett riktigt, obligatoriskt
// höger-ankare matchar mönstret helt enkelt inte, istället för att svälja
// resten av dokumentet.
const TABLE_ROW_RE =
  /(Ekonomisk och teknisk förvaltning|Ekonomisk förvaltning|Teknisk förvaltning)[ \t]+([^\n]{1,60}?)\n/gi;
// BRF-041B DEL 4: samma etikett, men utan krav på radbrytning - kräver
// istället att en av de FYRA KÄNDA kortformerna följer OMEDELBART (endast
// mellanslag/komma emellan). Se filkommentaren ovan för de två konkreta
// felfällor (marknadsföringstext, fel bolag efter ett hopp) som denna
// strikta ankring skyddar mot.
const TABLE_ROW_INLINE_RE =
  /(Ekonomisk och teknisk förvaltning|Ekonomisk förvaltning|Teknisk förvaltning)[ \t]*,?[ \t]+(HSB|Riksbyggen|SBC|Nabo)\b/gi;

/**
 * Extraherar samtliga distinkta (leverantör, typ)-par från EN sida.
 * Dedupliceras internt på (normalizedName, managementType) - samma par
 * hittat av flera mönster på samma sida räknas en gång.
 */
export function extractManagementCompanyMentions(
  text: string,
): ManagementCompanyMention[] {
  const results: ManagementCompanyMention[] = [];
  const seen = new Set<string>();

  function add(
    rawName: string | undefined,
    managementType: ManagementType,
    sourcePattern: ManagementSourcePattern,
    matchIndex: number,
  ) {
    if (!isPlausibleCompanyName(rawName)) return;
    const normalizedName = normalizeManagementCompanyName(rawName);
    const key = `${normalizedName}::${managementType}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({
      providerNameRaw: rawName.trim(),
      normalizedName,
      managementType,
      sourcePattern,
      matchIndex,
    });
  }

  for (const m of text.matchAll(BITRADER_RE)) {
    const name = walkNameBackward(text, m.index);
    add(name, typeFromSwedishWord(m[1]), 'BITRADER', m.index);
  }

  for (const m of text.matchAll(FORVALTARE_COMMA_RE)) {
    add(m[2], typeFromSwedishWord(m[1]), 'FORVALTARE_COMMA', m.index);
  }

  for (const m of text.matchAll(BYTTES_TILL_RE)) {
    const afterIndex = m.index + m[0].length;
    const name = walkNameForward(text, afterIndex);
    add(name, typeFromSwedishWord(m[1]), 'BYTTES_TILL', m.index);
  }

  for (const m of text.matchAll(AVTALET_MED_RE)) {
    add(m[1], typeFromSwedishWord(m[2]), 'AVTALET_MED', m.index);
  }

  for (const m of text.matchAll(TABLE_ROW_RE)) {
    const captured = m[2].trim();
    add(captured, typeFromSwedishWord(m[1]), 'TABLE_ROW', m.index);
  }

  for (const m of text.matchAll(TABLE_ROW_INLINE_RE)) {
    add(m[2], typeFromSwedishWord(m[1]), 'TABLE_ROW_INLINE', m.index);
  }

  return results;
}
