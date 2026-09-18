/**
 * BRF-102 DEL 17/18/19/20/23 — från VERKLIG annonstext till observationer.
 *
 * Denna modul gör EN sak: den läser ut vad annonsen bokstavligen säger och
 * paketerar det som observationer med fältnivå-evidens. Den KLASSIFICERAR
 * inte - klassificeringen ägs sedan tidigare av
 * `broker-source-audit-logic.ts` (BRF-098) och `broker-telecom-audit-logic.ts`
 * (BRF-099A), som återanvänds rakt av. Ingen av deras regler upprepas här.
 *
 * Grundregeln genom hela filen: INGEN INFERENS. Står inte hastigheten i
 * texten finns ingen hastighet. Står inte tekniken finns ingen teknik. En
 * leverantör i ett TV-sammanhang blir aldrig också bredbandsleverantör.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

import {
  KNOWN_TELECOM_SUPPLIERS,
  TelecomTechnology,
  classifyTechnology,
} from '../document-discovery/broker-source-audit-logic';
import {
  NormalizedSpeed,
  SupplierObservation,
  SupplierRole,
  SurchargeObservation,
  TelecomServiceScope,
  normalizeSpeed,
} from '../document-discovery/broker-telecom-audit-logic';

/**
 * Svenska tusentalsavgränsare är MELLANSLAG ("1 000 Mb"), ofta hårda
 * blanksteg. `normalizeSpeed` (BRF-099A) förväntar sig ett sammanhängande
 * tal, så vi slår ihop siffergrupper INNAN vi lämnar över - annars läses
 * "1 000 Mb" som "000 Mb" = 0 Mbit/s. Vi ändrar medvetet INTE BRF-099A:s
 * redan testade funktion; normaliseringen hör hemma vid inläsningen av rå
 * text, inte i den generella hastighetstolkningen.
 */
export function normalizeDigitGroups(text: string): string {
  return text.replace(/\u00A0/g, ' ').replace(/(\d)[  ](?=\d{3}\b)/g, '$1');
}

/** Tjänsteord som avgör vilken tjänst en observation gäller. */
const TV_CUES = ['kabel-tv', 'kabeltv', 'tv', 'television'];
const BROADBAND_CUES = ['bredband', 'internet', 'fiberanslutning', 'wifi'];

/**
 * DEL 19. Ord som gör ett belopp till NÅGOT ANNAT än telekom. Piloten
 * (BRF-099A) hittade "68 kr städning", "589 kr värme" och "35 kr el" i exakt
 * samma stycken som telekomformuleringar - utan denna spärr hade de blivit
 * telekomkostnader.
 */
const NON_TELECOM_FEE_WORDS = [
  'värme',
  'varme',
  'vatten',
  'el',
  'hushållsel',
  'hushallsel',
  'städ',
  'stad',
  'städning',
  'parkering',
  'garage',
  'p-plats',
  'bilplats',
  'sophämtning',
  'försäkring',
  'forsakring',
  'laddbox',
  'laddstolpe',
  'kabel-tv-box',
];

function lower(text: string): string {
  return text.toLowerCase();
}

/**
 * DEL 20. Vilken tjänst ligger NÄRMAST en viss position i texten?
 *
 * Behövs för att hålla isär två tillägg i samma mening: i "42 kr TV och
 * 130 kr bredband" ligger båda tjänsteorden inom några tiotal tecken från
 * BÅDA beloppen. En "finns ordet någonstans i närheten"-regel gör då båda
 * till TV_AND_BROADBAND och suddar ut just den skillnad DEL 20 kräver att vi
 * behåller. Närmast vinner - och vid exakt lika avstånd blir det
 * TV_AND_BROADBAND, eftersom vi då genuint inte kan avgöra vilket som avses.
 */
export function scopeNearestTo(
  text: string,
  position: number,
): TelecomServiceScope {
  const haystack = lower(text);
  const nearest = (cues: readonly string[]): number | null => {
    let best: number | null = null;
    for (const cue of cues) {
      let from = 0;
      for (;;) {
        const index = haystack.indexOf(cue, from);
        if (index === -1) break;
        // Ett ensamt "tv" får inte träffa inuti ett annat ord.
        const before = index === 0 ? ' ' : haystack[index - 1];
        const after = haystack[index + cue.length] ?? ' ';
        const isWord = !/[a-zåäö0-9]/.test(before) && !/[a-zåäö]/.test(after);
        if (isWord) {
          const distance = Math.abs(index - position);
          if (best === null || distance < best) best = distance;
        }
        from = index + 1;
      }
    }
    return best;
  };
  const tv = nearest(TV_CUES);
  const broadband = nearest(BROADBAND_CUES);
  if (tv === null && broadband === null) return 'UNKNOWN_SCOPE';
  if (tv === null) return 'BROADBAND';
  if (broadband === null) return 'TV';
  if (tv < broadband) return 'TV';
  if (broadband < tv) return 'BROADBAND';
  return 'TV_AND_BROADBAND';
}

/**
 * Vilken tjänst avser ett textavsnitt? Nämns både TV och bredband räknas det
 * som TV_AND_BROADBAND; nämns inget alls blir det UNKNOWN_SCOPE - aldrig en
 * gissad standardtjänst.
 */
export function classifyScope(fragment: string): TelecomServiceScope {
  const text = lower(fragment);
  const hasTv = TV_CUES.some((cue) => text.includes(cue));
  const hasBroadband = BROADBAND_CUES.some((cue) => text.includes(cue));
  if (hasTv && hasBroadband) return 'TV_AND_BROADBAND';
  if (hasTv) return 'TV';
  if (hasBroadband) return 'BROADBAND';
  return 'UNKNOWN_SCOPE';
}

/**
 * DEL 18. Rollen måste framgå av texten. Standardrollen för ett namn som står
 * efter "via"/":" i ett tjänstesammanhang är tjänsteleverantör - men bara när
 * ingen annan roll uttryckligen anges. En kedja med TVÅ "via" ("bredband via
 * Bredband2 via IP-Only") betyder att det andra ledet upplåter nätet: det
 * blir kommunikationsoperatör, aldrig en andra leverantör.
 */
function classifyRoleFromContext(
  precedingText: string,
  isSecondViaInChain: boolean,
): SupplierRole {
  const text = lower(precedingText);
  if (
    /nät(et)?\s+(ägs|drivs)|nätägare|natagare|fastighetsnät(et)?\s+ägs/.test(
      text,
    )
  ) {
    return 'NETWORK_OWNER';
  }
  if (/kommunikationsoperat|stadsnät|stadsnat/.test(text)) {
    return 'COMMUNICATION_OPERATOR';
  }
  if (isSecondViaInChain) return 'COMMUNICATION_OPERATOR';
  if (/\bvia\b|:|\bgenom\b|\blevereras av\b/.test(text)) {
    return 'SERVICE_PROVIDER';
  }
  return 'UNKNOWN_ROLE';
}

export interface SupplierExtraction {
  observations: SupplierObservation[];
  /** Textavsnittet varje observation kom ur - fältnivå-evidens (DEL 23). */
  evidence: { name: string; excerpt: string }[];
}

/**
 * Delar texten i satser och letar efter ETT redan känt leverantörsnamn i
 * varje sats. Vi hittar aldrig på ett nytt namn: bara namn i
 * `KNOWN_TELECOM_SUPPLIERS` (BRF-098) eller ett namn som texten uttryckligen
 * pekar ut med "via <Namn>" räknas.
 */
export function extractSupplierObservations(
  telecomText: string | null,
): SupplierExtraction {
  if (!telecomText) return { observations: [], evidence: [] };
  const normalized = normalizeDigitGroups(telecomText);
  const clauses = normalized.split(/[,;.]|\boch\b/i);
  const observations: SupplierObservation[] = [];
  const evidence: { name: string; excerpt: string }[] = [];

  // Tjänsteordet kan stå i en tidigare sats än leverantörsnamnet
  // ("Internet: Fiber via Bahnhof"). Vi bär därför med senast sedda scope.
  let carriedScope: TelecomServiceScope = 'UNKNOWN_SCOPE';

  for (const clause of clauses) {
    if (!clause.trim()) continue;
    const clauseScope = classifyScope(clause);
    if (clauseScope !== 'UNKNOWN_SCOPE') carriedScope = clauseScope;

    const viaMatches = [
      ...clause.matchAll(/\bvia\s+([A-ZÅÄÖ][\w&.-]*(?:\s+[A-ZÅÄÖ][\w&.-]*)?)/g),
    ];
    const seenInClause = new Set<string>();

    viaMatches.forEach((match, index) => {
      const name = match[1].trim().replace(/\s+(basic|bas|premium)$/i, '');
      if (!name || seenInClause.has(lower(name))) return;
      seenInClause.add(lower(name));
      const preceding = clause.slice(0, match.index ?? 0);
      observations.push({
        name,
        role: classifyRoleFromContext(
          preceding + ' via',
          index > 0 && viaMatches.length > 1,
        ),
        scope: clauseScope !== 'UNKNOWN_SCOPE' ? clauseScope : carriedScope,
      });
      evidence.push({ name, excerpt: clause.trim() });
    });

    // Ett känt leverantörsnamn utan "via" (t.ex. "Bredband: Telia 250/100",
    // eller "Fastighetsnätet ägs av Zitius"). Rollen måste bedömas ur
    // sammanhanget även här - annars hade en uttryckligt utpekad NÄTÄGARE
    // felaktigt hamnat i tjänsteleverantörsfältet.
    if (viaMatches.length === 0) {
      for (const known of KNOWN_TELECOM_SUPPLIERS) {
        const pattern = new RegExp(`\\b${known}\\b`, 'i');
        const found = pattern.exec(clause);
        if (!found) continue;
        if (seenInClause.has(lower(known))) continue;
        seenInClause.add(lower(known));
        const preceding = clause.slice(0, found.index);
        const role = classifyRoleFromContext(preceding, false);
        observations.push({
          name: known,
          // Utan någon rollmarkör alls är ett namn i en telekomtext en
          // tjänsteleverantör; med en markör vinner alltid markören.
          role: role === 'UNKNOWN_ROLE' ? 'SERVICE_PROVIDER' : role,
          scope: clauseScope !== 'UNKNOWN_SCOPE' ? clauseScope : carriedScope,
        });
        evidence.push({ name: known, excerpt: clause.trim() });
      }
    }
  }
  return { observations, evidence };
}

const TECHNOLOGY_WORDS =
  /(fiber|kabel-?tv|coax|ethernet|\blan\b|adsl|vdsl|dsl|trådlös|tradlos|radiolänk)/i;

/**
 * Returnerar det tekniska ORD som faktiskt står i texten (evidensen), inte en
 * slutsats. `classifyTechnology` (BRF-098) gör klassificeringen.
 */
export function extractTechnologyEvidence(telecomText: string | null): {
  evidence: string | null;
  technology: TelecomTechnology;
} {
  if (!telecomText) return { evidence: null, technology: 'UNKNOWN' };
  const match = TECHNOLOGY_WORDS.exec(telecomText);
  const evidence = match ? match[1] : null;
  return { evidence, technology: classifyTechnology(evidence) };
}

const SPEED_EXPRESSION =
  /(\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?\s*(?:gbit|gb|mbit|mb)?|\d+(?:[.,]\d+)?\s*(?:gbit|gb|mbit|mb))\b/i;

/**
 * DEL 17. Plockar ut det bokstavliga hastighetsuttrycket och låter
 * `normalizeSpeed` (BRF-099A) tolka det. Ett ensamt tal utan enhet returneras
 * aldrig - det kan lika gärna vara ett belopp eller ett lägenhetsnummer.
 */
export function extractSpeed(telecomText: string | null): {
  evidence: string | null;
  speed: NormalizedSpeed;
} {
  if (!telecomText) {
    return {
      evidence: null,
      speed: { downMbit: null, upMbit: null, symmetricStated: false },
    };
  }
  const normalized = normalizeDigitGroups(telecomText);
  const match = SPEED_EXPRESSION.exec(normalized);
  if (!match) {
    return {
      evidence: null,
      speed: { downMbit: null, upMbit: null, symmetricStated: false },
    };
  }
  return { evidence: match[1].trim(), speed: normalizeSpeed(match[1]) };
}

export interface FeeSemantics {
  /** Tjänster som avgiften bevisligen INNEHÅLLER enligt fotnoten. */
  includedScopes: TelecomServiceScope[];
  statedIncludedInFee: boolean;
  /** Fotnotstexten som stödjer slutsatsen - eller null. */
  evidence: string | null;
  /**
   * DEL 19. Icke-telekomposter som fotnoten också räknar upp. Bevaras enbart
   * för att kunna VISA att de identifierats och medvetet uteslutits.
   */
  excludedNonTelecomItems: string[];
}

/**
 * DEL 19/20. Månadsavgiften är ALDRIG en telekomkostnad i sig.
 *
 * Den verkliga annons som drev fram denna funktion anger "Avgift: 4 378 kr*"
 * med fotnoten "*Inkl värme, vatten, parkering med laddbox (exklusive
 * laddning) och fiber." Rätt slutsats är att bredband INGÅR i avgiften - inte
 * att bredband kostar 4 378 kr. Beloppet får aldrig följa med.
 */
export function classifyFeeSemantics(feeFootnote: string | null): FeeSemantics {
  if (!feeFootnote) {
    return {
      includedScopes: [],
      statedIncludedInFee: false,
      evidence: null,
      excludedNonTelecomItems: [],
    };
  }
  const text = lower(feeFootnote);
  const includedScopes: TelecomServiceScope[] = [];
  if (
    BROADBAND_CUES.some((cue) => text.includes(cue)) ||
    text.includes('fiber')
  ) {
    includedScopes.push('BROADBAND');
  }
  // "kabel-tv" innehåller "tv"; ett ensamt "tv" måste stå som eget ord för
  // att inte träffa mitt inne i ett annat ord.
  if (/\bkabel-?tv\b|\btv\b/.test(text)) includedScopes.push('TV');
  return {
    includedScopes,
    statedIncludedInFee: includedScopes.length > 0,
    evidence: feeFootnote,
    excludedNonTelecomItems: NON_TELECOM_FEE_WORDS.filter((word) =>
      text.includes(word),
    ),
  };
}

/**
 * DEL 19/20. Obligatoriska tillägg med belopp OCH tjänsteomfattning.
 *
 * Två regler bär funktionen:
 *  1. Ett belopp vars närmaste sammanhang är städ/värme/el/parkering är
 *     ALDRIG telekom - det utesluts helt, det blir inte "okänd telekom".
 *  2. "42 kr TV" och "130 kr bredband" förblir TVÅ observationer med varsin
 *     scope. De summeras aldrig till "172 kr telekom" - en sådan summa har
 *     ingen källa och kan inte verifieras mot något.
 */
export function extractTelecomSurcharges(text: string | null): {
  surcharges: SurchargeObservation[];
  rejectedNonTelecom: string[];
} {
  if (!text) return { surcharges: [], rejectedNonTelecom: [] };
  const normalized = normalizeDigitGroups(text);
  const surcharges: SurchargeObservation[] = [];
  const rejectedNonTelecom: string[] = [];
  const amountPattern =
    /(\d[\d ]*)\s*kr\s*(?:\/\s*(mån|manad|månad|kvartal|år)\b)?/gi;
  let match: RegExpExecArray | null;
  while ((match = amountPattern.exec(normalized)) !== null) {
    const amount = Number.parseInt(match[1].replace(/\s/g, ''), 10);
    if (!Number.isFinite(amount)) continue;
    // Sammanhanget är texten närmast före och efter beloppet.
    const start = Math.max(0, (match.index ?? 0) - 40);
    const end = Math.min(
      normalized.length,
      (match.index ?? 0) + match[0].length + 40,
    );
    const context = normalized.slice(start, end);
    const contextLower = lower(context);
    const nonTelecom = NON_TELECOM_FEE_WORDS.find((word) =>
      contextLower.includes(word),
    );
    if (nonTelecom) {
      rejectedNonTelecom.push(`${amount} kr (${nonTelecom})`);
      continue;
    }
    // Tjänsten avgörs av det NÄRMASTE tjänsteordet, räknat från beloppets
    // slut - inte av att ett tjänsteord råkar finnas i närheten (DEL 20).
    const scope = scopeNearestTo(
      normalized,
      (match.index ?? 0) + match[0].length,
    );
    if (scope === 'UNKNOWN_SCOPE') continue;
    const periodWord = match[2] ? lower(match[2]) : 'mån';
    surcharges.push({
      amountSek: amount,
      currency: 'SEK',
      period:
        periodWord === 'kvartal'
          ? 'QUARTER'
          : periodWord === 'år'
            ? 'YEAR'
            : 'MONTH',
      scope,
    });
  }
  return { surcharges, rejectedNonTelecom };
}
