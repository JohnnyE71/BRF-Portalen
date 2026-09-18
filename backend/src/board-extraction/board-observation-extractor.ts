import { BoardRole } from '../../generated/prisma/client';
import {
  collectAnnualReportBoardMatches,
  type AnnualReportBoardMember,
  type BoardMatchKind,
  type BoardSectionMatch,
} from './annual-report-board-extractor';
import { MANAGING_AGENT_WORDS_REGEX_SOURCE } from '../external-sources/managing-agent-words';

/**
 * BRF-114 - deterministisk STYRELSEOBSERVATION från en textextraherad
 * årsredovisning. Ingen AI/LLM (projektet har ingen sådan integration, och
 * för styrelseavsnittet räcker regelmotorn - se sprintrapporten §9-§12).
 *
 * Bygger ovanpå den befintliga motorn (annual-report-board-extractor.ts:
 * grupp-rollsatser, "Namn Roll", "Namn, Roll"/"Roll: Namn") och lägger till:
 *
 *  1. RUBRIKLISTOR ("Ledamöter Thomas Söderberg Ordförande Krister
 *     Mattsson … Suppleanter Niclas Jacobsson …") - det platta Fastum-/
 *     Nabo-liknande formatet där en gruppRUBRIK följs av bara namn. Den
 *     befintliga motorn tilldelar MEDVETET inte roller till bara namn
 *     (se dess filkommentar); här är rubriken själv den EXPLICITA
 *     grupprollen, så tilldelningen är belagd - men namnsplittringen i en
 *     separatorlös lista är strukturellt tvetydig (två- eller
 *     treordsnamn?) och ger därför MEDIUM, aldrig HIGH.
 *  2. EXKLUDERINGAR: revisor/revisorssuppleant/valberedning/förvaltare/
 *     stämmoordförande/stämmosekreterare/firmatecknare klassas som
 *     "identifierad men ej styrelse" med orsak - de försvinner inte tyst.
 *  3. KONFIDENS enligt §13 (VERY_HIGH/HIGH/MEDIUM/LOW/CONFLICT) med en
 *     bump när namnet återkommer på fler sidor (t.ex. signatursidan) och
 *     CONFLICT när samma namn får två olika styrelseroller.
 *  4. EVIDENS: varje observation bär sida + textutdrag som ORDAGRANT
 *     (whitespace-normaliserat) återfinns i sidtexten - verifieras av
 *     anroparen (`verifyEvidence`) innan något persisteras.
 *
 * Namn extraheras exakt som texten visar (endast whitespace-normalisering).
 * Ingen inferens av kön/ålder/personnummer/period.
 */

export type CanonicalBoardRole =
  | 'CHAIR'
  | 'VICE_CHAIR'
  | 'TREASURER'
  | 'SECRETARY'
  | 'MEMBER'
  | 'DEPUTY'
  | 'OTHER_BOARD_ROLE';

export const CANONICAL_ROLE_BY_BOARD_ROLE: Record<
  BoardRole,
  CanonicalBoardRole | null
> = {
  ORDFORANDE: 'CHAIR',
  VICE_ORDFORANDE: 'VICE_CHAIR',
  KASSOR: 'TREASURER',
  SEKRETERARE: 'SECRETARY',
  LEDAMOT: 'MEMBER',
  SUPPLEANT: 'DEPUTY',
  OVRIG: 'OTHER_BOARD_ROLE',
  REVISOR: null,
  VALBEREDNING: null,
};

export type BoardObservationConfidence =
  'VERY_HIGH' | 'HIGH' | 'MEDIUM' | 'LOW' | 'CONFLICT';

export type BoardObservationClassification = 'BOARD' | 'REVIEW_REQUIRED';

export type ExclusionReason =
  | 'AUDITOR'
  | 'AUDITOR_DEPUTY'
  | 'NOMINATION_COMMITTEE'
  | 'MANAGER'
  | 'MEETING_CHAIR'
  | 'MEETING_SECRETARY'
  | 'MEETING_ADJUSTER'
  | 'CONTACT_PERSON'
  | 'SIGNATORY_ONLY'
  | 'OTHER';

export type ObservationMatchKind = BoardMatchKind | 'HEADING_LIST';

/**
 * BRF-114 (hardening): versionsstämpel för extraktionsregler. Ändras när
 * reglerna ändras så att en granskning kan låsas mot exakt den version
 * som producerade observationerna (review-versionering, §12/§16).
 */
export const BOARD_EXTRACTOR_VERSION = 'BRF-114.1';

export interface BoardObservation {
  name: string;
  role: BoardRole;
  canonicalRole: CanonicalBoardRole;
  sourceRoleText: string;
  pageNumber: number;
  sectionHeading: string;
  evidenceText: string;
  matchKind: ObservationMatchKind;
  confidence: BoardObservationConfidence;
  classification: BoardObservationClassification;
  /** Dokumentets egna anmärkningar, t.ex. "(Avgått 2026)" - aldrig tolkade, bara bevarade. */
  notes: string[];
  /** Antal sidor i dokumentet där namnet förekommer (confidence-underlag). */
  pagesMentioningName: number;
  /**
   * BRF-120D: personens styrelseperiod, om dokumentet uttryckligen anger
   * den (tabellform eller löptext - "Från"/"Till" krävs ALDRIG som
   * kolumnrubrik). `null` = inte angivet i dokumentet, ALDRIG en gissning.
   */
  startDate: string | null;
  endDate: string | null;
  /** BRF-120D: dokumentets sakliga notering, ordagrant (whitespace-normaliserad) bevarad. Skild från `notes` (interna gransknings-/konfliktflaggor). */
  periodNote: string | null;
}

export interface ExcludedPersonObservation {
  name: string;
  reason: ExclusionReason;
  sourceRoleText: string;
  pageNumber: number;
  sectionHeading: string;
  evidenceText: string;
  /** BRF-120D (STEG 9, "får gärna läsas diagnostiskt"): period/notering om dokumentet anger den - påverkar ALDRIG klassificeringen (en exkluderad roll blir aldrig styrelse bara för att den har ett datum). Valfritt - flertalet exkluderingsvägar sätter inte detta. */
  startDate?: string | null;
  endDate?: string | null;
  periodNote?: string | null;
}

export interface BoardObservationResult {
  sections: BoardSectionMatch[];
  /** Sidor som faktiskt bidrog med text till parsningen. */
  pagesConsidered: number[];
  /** Antal tecken som deterministiskt valdes ut (det som en AI i så fall hade fått). */
  candidateTextChars: number;
  /** Om dokumentet uttryckligen anger stämmodatum/period för styrelsen - bevarad ordagrant. */
  boardContext: string | null;
  members: BoardObservation[];
  excluded: ExcludedPersonObservation[];
  warnings: string[];
}

// ---------------------------------------------------------------------
// Rubriklistor
// ---------------------------------------------------------------------

interface HeadingSpec {
  pattern: RegExp;
  role: BoardRole | null;
  exclusion: ExclusionReason | null;
  label: string;
}

// Ordning: mest specifika först (så "Styrelsesuppleanter" inte matchas som
// "Suppleanter" halvvägs in i ordet - \b-gränser hanterar det, men ordningen
// ger också rätt `label`).
const HEADINGS: HeadingSpec[] = [
  {
    pattern: /\bStyrelseledamöter\b/g,
    role: BoardRole.LEDAMOT,
    exclusion: null,
    label: 'Styrelseledamöter',
  },
  {
    pattern: /\bOrdinarie ledamöter\b/g,
    role: BoardRole.LEDAMOT,
    exclusion: null,
    label: 'Ordinarie ledamöter',
  },
  {
    pattern: /\bLedamöter\b/g,
    role: BoardRole.LEDAMOT,
    exclusion: null,
    label: 'Ledamöter',
  },
  {
    pattern: /\bStyrelsesuppleanter\b/g,
    role: BoardRole.SUPPLEANT,
    exclusion: null,
    label: 'Styrelsesuppleanter',
  },
  {
    pattern: /\bSuppleanter\b/g,
    role: BoardRole.SUPPLEANT,
    exclusion: null,
    label: 'Suppleanter',
  },
  {
    pattern: /\bValberedning(?:en)?\b/g,
    role: null,
    exclusion: 'NOMINATION_COMMITTEE',
    label: 'Valberedning',
  },
  {
    pattern: /\bRevisorssuppleant(?:er)?\b/g,
    role: null,
    exclusion: 'AUDITOR_DEPUTY',
    label: 'Revisorssuppleanter',
  },
  {
    pattern: /\bRevisorer\b/g,
    role: null,
    exclusion: 'AUDITOR',
    label: 'Revisorer',
  },
  {
    pattern: /\bRevisor\b/g,
    role: null,
    exclusion: 'AUDITOR',
    label: 'Revisor',
  },
];

const CAPITALIZED_WORD = /^[A-ZÅÄÖÉ][A-Za-zÅÄÖåäöéèáàüÜ'’-]+$/;
const LOWERCASE_WORD = /^[a-zåäöéèáà]/;
/** Kapitaliserade ord som aldrig är en del av ett personnamn i dessa listor. */
const NON_NAME_WORDS = new RegExp(
  '^(?:Sammankallande|Ordinarie|Vice|Adjungerad|Extern|Intern|Auktoriserad|Godkänd|Förtroendevald|' +
    'Ordförande|Kassör|Sekreterare|Suppleant(?:er)?|Ledamot|Ledamöter|Revisor(?:er)?|Valberedning(?:en)?|' +
    'Styrelsen?|Styrelsens|Föreningen|Föreningens|Stämman|Arvoden|Ersättning|Det|Vid|Under|Efter|Enligt|' +
    'Brf|AB|HB|KB|Org\\.nr|' +
    MANAGING_AGENT_WORDS_REGEX_SOURCE +
    ')$',
  'i',
);
const EXCLUSION_CONTEXT_WORD =
  /stämmo|mötes|protokollförare|förvalt|revisor|valberedning|firmateckn|justerare|justeringsm|kontaktperson/i;
const NAME_LIST_WINDOW_CHARS = 1800;

/**
 * BRF-114 (hardening, pilot A/B/D): ord som förekommer kapitaliserade i
 * tabellhuvuden/rubriker nära styrelseavsnittet men aldrig är personnamn.
 * Ett kandidatnamn där NÅGOT ord är ett sådant, eller där första ordet inte
 * är kapitaliserat, är inte en person - varken som styrelse eller som
 * exkluderad person.
 */
const NAME_STOPWORDS = new Set([
  'uppdrag',
  'mandat',
  'namn',
  'roll',
  'funktion',
  'befattning',
  'notering',
  'noteringar',
  'period',
  'vald',
  'avgått',
  'invald',
  'sammanträden',
  'sammanträde',
  'internrevisor',
  'revisor',
  'revisorer',
  'revisorssuppleant',
  'styrelse',
  'styrelsen',
  'styrelsens',
  'ledamot',
  'ledamöter',
  'suppleant',
  'suppleanter',
  'ordförande',
  'valberedning',
  'valberedningen',
  'firmateckning',
  'firmatecknare',
  'föreningen',
  'föreningens',
  'sida',
  'årsredovisning',
  'stämma',
  'stämman',
  'ordinarie',
  'extra',
  'och',
  'med',
  'som',
  'av',
  'hos',
  'i',
  'sammankallande',
  'ersättare',
  'kontaktperson',
  'förvaltare',
  'revisionsbyrå',
]);
const NAME_PARTICLES = new Set([
  'von',
  'af',
  'de',
  'van',
  'der',
  'la',
  'le',
  'di',
  'da',
  'del',
]);
export function isPlausiblePersonName(name: string): boolean {
  const tokens = normalizeWs(name).split(' ').filter(Boolean);
  if (tokens.length < 2) return false;
  const clean = (t: string) => t.replace(/[,.;:()]+/g, '');
  // Första ordet: kapitaliserat och inte ett rubrik-/funktionsord.
  if (
    !/^[A-ZÅÄÖÉ]/.test(tokens[0]) ||
    NAME_STOPWORDS.has(clean(tokens[0]).toLowerCase())
  )
    return false;
  // Övriga ord: kapitaliserade (eller en namnpartikel som "von"/"af") - ett
  // gement ord ("och", "hos") betyder att "namnet" är ett textfragment.
  return tokens
    .slice(1)
    .every(
      (t) => /^[A-ZÅÄÖÉ]/.test(t) || NAME_PARTICLES.has(clean(t).toLowerCase()),
    );
}

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function tokenize(text: string): string[] {
  return normalizeWs(text).split(' ').filter(Boolean);
}

/**
 * Tokenström efter en styrelserubrik: samlar namnord tills prosa börjar.
 * En kapitaliserad token som följs av ett gement ord är en meningsstart
 * ("Föreningens firma tecknas") - INTE ett namn. Parenteser bevaras som
 * anmärkning på föregående person. "och" är en separator.
 */
function collectNameTokens(text: string): {
  tokens: string[];
  notesByIndex: Map<number, string[]>;
  /** Teckenposition i `text` där det sist konsumerade ordet slutar (för evidens ur originaltexten). */
  consumedEnd: number;
} {
  const raw = [...text.matchAll(/\S+/g)].map((m) => ({
    t: m[0],
    end: (m.index ?? 0) + m[0].length,
  }));
  const tokens: string[] = [];
  const notesByIndex = new Map<number, string[]>();
  let consumedEnd = 0;
  let i = 0;
  while (i < raw.length) {
    const t = raw[i].t;
    if (t.startsWith('(')) {
      // anmärkning "(Avgått 2026)" - läs till ")"
      const parts: string[] = [];
      let j = i;
      while (j < raw.length) {
        parts.push(raw[j].t);
        if (raw[j].t.endsWith(')')) break;
        j += 1;
      }
      const note = parts.join(' ');
      const idx = tokens.length - 1;
      if (idx >= 0)
        notesByIndex.set(idx, [...(notesByIndex.get(idx) ?? []), note]);
      consumedEnd = raw[Math.min(j, raw.length - 1)].end;
      i = j + 1;
      continue;
    }
    if (t.toLowerCase() === 'och' || t === ',' || t === '&') {
      consumedEnd = raw[i].end;
      i += 1;
      continue;
    }
    const cleaned = t.replace(/[,.;:]+$/, '');
    if (!CAPITALIZED_WORD.test(cleaned) || NON_NAME_WORDS.test(cleaned)) break;
    const next = raw[i + 1]?.t;
    if (next && LOWERCASE_WORD.test(next) && next.toLowerCase() !== 'och') {
      // "Föreningens firma" - meningsstart, inte ett namn.
      break;
    }
    tokens.push(cleaned);
    consumedEnd = raw[i].end;
    i += 1;
    if (/[.;:]$/.test(t)) break; // "Bosse Sandborn." - listan slutar med meningens slut
  }
  return { tokens, notesByIndex, consumedEnd };
}

interface HeadingRun {
  spec: HeadingSpec;
  headingText: string;
  start: number;
  end: number;
  runText: string;
}

function findHeadingRuns(text: string): HeadingRun[] {
  const hits: { spec: HeadingSpec; index: number; headingText: string }[] = [];
  for (const spec of HEADINGS) {
    for (const m of text.matchAll(spec.pattern)) {
      const idx = m.index ?? 0;
      // en mer specifik rubrik som redan täcker samma position vinner
      if (
        hits.some((h) => idx >= h.index && idx < h.index + h.headingText.length)
      )
        continue;
      hits.push({ spec, index: idx, headingText: m[0] });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits.map((h, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].index : text.length;
    return {
      spec: h.spec,
      headingText: h.headingText,
      start: h.index,
      end,
      runText: text.slice(h.index + h.headingText.length, end),
    };
  });
}

/** Personnamn i en EXKLUDERAD löpsträcka (valberedning/revisorer) - informativt, aldrig styrelse. */
function namesInExcludedRun(
  runText: string,
): { name: string; evidence: string }[] {
  // Stanna vid första meningsslut - resten är typiskt ny prosa ("Arvoden ...").
  const firstSentence = runText.split(/[.;]\s/)[0].slice(0, 400);
  const words = tokenize(firstSentence).map((w) => w.replace(/[,.;:]+$/, ''));
  const isName = (w: string | undefined) =>
    !!w &&
    CAPITALIZED_WORD.test(w) &&
    !NON_NAME_WORDS.test(w) &&
    !/[A-Z]{2,}/.test(w.slice(1));
  const out: { name: string; evidence: string }[] = [];
  let i = 0;
  while (i < words.length - 1) {
    if (isName(words[i]) && isName(words[i + 1])) {
      out.push({
        name: `${words[i]} ${words[i + 1]}`,
        evidence: `${words[i]} ${words[i + 1]}`,
      });
      i += 2;
    } else {
      i += 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------
// Kontextbaserade exkluderingar (§6) - person i uttryckligen ANNAN roll
// ---------------------------------------------------------------------

const CONTEXT_EXCLUSIONS: {
  pattern: RegExp;
  reason: ExclusionReason;
  label: string;
}[] = [
  {
    pattern:
      /(?:ekonomisk\s+|teknisk\s+)?förvaltare[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/g,
    reason: 'MANAGER',
    label: 'Förvaltare',
  },
  {
    pattern:
      /(?:stämmoordförande|mötesordförande|ordförande\s+(?:vid|för)\s+stämman)[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'MEETING_CHAIR',
    label: 'Stämmoordförande',
  },
  {
    pattern:
      /([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)\s+(?:valdes\s+)?(?:till|som)\s+(?:stämmoordförande|mötesordförande|ordförande\s+(?:vid|för)\s+stämman)/gi,
    reason: 'MEETING_CHAIR',
    label: 'Stämmoordförande',
  },
  {
    pattern:
      /(?:stämmosekreterare|sekreterare\s+(?:vid|för)\s+stämman|protokollförare)[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'MEETING_SECRETARY',
    label: 'Stämmosekreterare',
  },
  {
    pattern:
      /([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)\s+(?:valdes\s+)?(?:till|som)\s+(?:stämmosekreterare|sekreterare\s+(?:vid|för)\s+stämman|protokollförare)/gi,
    reason: 'MEETING_SECRETARY',
    label: 'Stämmosekreterare',
  },
  {
    pattern:
      /revisorssuppleant[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'AUDITOR_DEPUTY',
    label: 'Revisorssuppleant',
  },
  {
    pattern:
      /(?:auktoriserad|godkänd|ordinarie|extern)?\s*revisor[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'AUDITOR',
    label: 'Revisor',
  },
  {
    pattern: /firmatecknare[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'SIGNATORY_ONLY',
    label: 'Firmatecknare',
  },
  {
    pattern:
      /([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)\s+(?:valdes\s+)?(?:till|som)\s+firmatecknare/gi,
    reason: 'SIGNATORY_ONLY',
    label: 'Firmatecknare',
  },
  {
    pattern:
      /(?:justerare|justeringsm[aä]n|protokolljusterare)[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'MEETING_ADJUSTER',
    label: 'Justerare',
  },
  {
    pattern:
      /([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)\s+(?:valdes\s+)?(?:till|som)\s+(?:justerare|justeringsm[aä]n)/gi,
    reason: 'MEETING_ADJUSTER',
    label: 'Justerare',
  },
  {
    pattern: /kontaktperson[:\s]+([A-ZÅÄÖ][a-zåäöé-]+\s+[A-ZÅÄÖ][a-zåäöé-]+)/gi,
    reason: 'CONTACT_PERSON',
    label: 'Kontaktperson',
  },
];

// ---------------------------------------------------------------------
// Huvudfunktion
// ---------------------------------------------------------------------

function bump(c: BoardObservationConfidence): BoardObservationConfidence {
  if (c === 'MEDIUM') return 'HIGH';
  if (c === 'HIGH') return 'VERY_HIGH';
  return c;
}

const SINGLE_OCCUPANCY: BoardRole[] = [
  BoardRole.ORDFORANDE,
  BoardRole.VICE_ORDFORANDE,
  BoardRole.KASSOR,
  BoardRole.SEKRETERARE,
];

export function extractBoardObservations(
  pages: { pageNumber: number; text: string }[],
): BoardObservationResult {
  const warnings: string[] = [];
  const { sections, collected } = collectAnnualReportBoardMatches(pages);
  if (sections.length === 0) {
    return {
      sections,
      pagesConsidered: [],
      candidateTextChars: 0,
      boardContext: null,
      members: [],
      excluded: [],
      warnings: ['Inget styrelseavsnitt kunde lokaliseras deterministiskt.'],
    };
  }

  const pageText = new Map(pages.map((p) => [p.pageNumber, p.text]));
  const pagesConsidered = [...new Set(sections.map((s) => s.pageNumber))].sort(
    (a, b) => a - b,
  );

  // Stämmodatum/period om dokumentet anger det ordagrant i markörens närhet.
  let boardContext: string | null = null;
  for (const s of sections) {
    const full = pageText.get(s.pageNumber) ?? '';
    const m = full.match(
      /Styrelsen har (?:efter|sedan|under)[^.:]{0,160}?(?:sammansättning|bestått av)/i,
    );
    if (m) {
      boardContext = normalizeWs(m[0]);
      break;
    }
  }

  const members: BoardObservation[] = [];
  const excluded: ExcludedPersonObservation[] = [];
  const excludedNames = new Set<string>();
  let candidateTextChars = 0;

  // 1) Den befintliga motorns fynd: revisor/valberedning -> exkluderade.
  for (const m of collected) {
    if (m.role === BoardRole.REVISOR || m.role === BoardRole.VALBEREDNING) {
      excluded.push({
        name: normalizeWs(m.name),
        reason:
          m.role === BoardRole.REVISOR ? 'AUDITOR' : 'NOMINATION_COMMITTEE',
        sourceRoleText: m.roleSourceText,
        pageNumber: m.pageNumber,
        sectionHeading: m.sectionHeading ?? '',
        evidenceText: normalizeWs(m.evidenceText),
        startDate: m.startDate,
        endDate: m.endDate,
        periodNote: m.periodNote,
      });
      excludedNames.add(normalizeWs(m.name).toLowerCase());
    }
  }

  // 2) Rubriklistor + kontext-exkluderingar per lokaliserad sektion. Fönstret
  //    är sektionens start på sidan + NAME_LIST_WINDOW_CHARS (rubriklistor
  //    sträcker sig ofta förbi den befintliga motorns 900-teckensfönster).
  const headingObservations: AnnualReportBoardMember[] = [];
  const headingNotes = new Map<string, string[]>();
  for (const section of sections) {
    const full = pageText.get(section.pageNumber) ?? '';
    const startIdx = Math.max(0, full.indexOf(section.text.slice(0, 40)) - 40);
    const window = full.slice(startIdx, startIdx + NAME_LIST_WINDOW_CHARS);
    candidateTextChars += window.length;

    for (const ex of CONTEXT_EXCLUSIONS) {
      for (const m of window.matchAll(ex.pattern)) {
        const name = normalizeWs(m[1]);
        if (NON_NAME_WORDS.test(name.split(' ')[0])) continue;
        if (!isPlausiblePersonName(name)) continue;
        excluded.push({
          name,
          reason: ex.reason,
          sourceRoleText: ex.label,
          pageNumber: section.pageNumber,
          sectionHeading: section.matchedMarker,
          evidenceText: normalizeWs(m[0]),
        });
        excludedNames.add(name.toLowerCase());
      }
    }

    // Blanka bort redan funna "Namn Roll"-evidenser så de inte räknas som bara namn.
    let listText = window;
    for (const m of collected.filter(
      (c) => c.pageNumber === section.pageNumber,
    )) {
      const idx = listText.indexOf(m.evidenceText);
      if (idx >= 0) {
        listText =
          listText.slice(0, idx) +
          ' '.repeat(m.evidenceText.length) +
          listText.slice(idx + m.evidenceText.length);
      }
    }

    for (const run of findHeadingRuns(listText)) {
      if (run.spec.exclusion) {
        const originalRun = window.slice(run.start, run.end);
        for (const p of namesInExcludedRun(run.runText)) {
          if (excludedNames.has(p.name.toLowerCase())) continue;
          if (!isPlausiblePersonName(p.name)) continue;
          // Evidens = ordagrant utdrag ur originaltexten fram till och med namnet
          // (rubriken inkluderad när den ryms), så att det alltid går att
          // återfinna i sidtexten.
          const nameIdx = originalRun.indexOf(p.name);
          const evidenceText =
            nameIdx >= 0
              ? normalizeWs(
                  originalRun.slice(
                    Math.max(0, nameIdx + p.name.length - 220),
                    nameIdx + p.name.length,
                  ),
                )
              : p.name;
          excluded.push({
            name: p.name,
            reason: run.spec.exclusion,
            sourceRoleText: run.spec.label,
            pageNumber: section.pageNumber,
            sectionHeading: run.spec.label,
            evidenceText,
          });
          excludedNames.add(p.name.toLowerCase());
        }
        continue;
      }
      const { tokens, notesByIndex, consumedEnd } = collectNameTokens(
        run.runText,
      );
      if (tokens.length === 0) continue;
      // Evidens ur ORIGINALTEXTEN (blankningen bevarar positioner): rubrik + de
      // konsumerade namnorden, exakt som de står på sidan.
      const evidence = normalizeWs(
        window.slice(
          run.start,
          run.start + run.headingText.length + consumedEnd,
        ),
      ).slice(0, 300);
      if (tokens.length % 2 !== 0) {
        // Separatorlös lista med udda antal ord - kan inte delas säkert.
        warnings.push(
          `Namnlistan under "${run.spec.label}" (sida ${section.pageNumber}) kunde inte delas säkert i personer: "${tokens.join(' ')}".`,
        );
        // Ett tabellhuvud ("Uppdrag", "Mandat") är ingen person - varna men skapa ingen rad.
        if (
          !isPlausiblePersonName(tokens.join(' ')) &&
          !(
            tokens.length === 1 &&
            /^[A-ZÅÄÖÉ]/.test(tokens[0]) &&
            !NAME_STOPWORDS.has(tokens[0].toLowerCase())
          )
        )
          continue;
        headingObservations.push({
          name: tokens.join(' '),
          role: run.spec.role!,
          roleSourceText: run.spec.label,
          pageNumber: section.pageNumber,
          evidenceText: evidence,
          matchKind: 'GROUP_CLAUSE',
          sectionHeading: run.spec.label,
          // BRF-120D: en rubriklista ("Ledamöter A, B, C") delar en rad
          // text mellan flera namn - ingen per-person-period här.
          startDate: null,
          endDate: null,
          periodNote: null,
        });
        headingNotes.set(`${tokens.join(' ').toLowerCase()}|${run.spec.role}`, [
          'REVIEW_REQUIRED: namnlista kunde inte delas säkert',
        ]);
        continue;
      }
      for (let i = 0; i < tokens.length; i += 2) {
        const name = `${tokens[i]} ${tokens[i + 1]}`;
        if (!isPlausiblePersonName(name)) continue;
        const notes = [
          ...(notesByIndex.get(i) ?? []),
          ...(notesByIndex.get(i + 1) ?? []),
        ];
        headingObservations.push({
          name,
          role: run.spec.role!,
          roleSourceText: run.spec.label,
          pageNumber: section.pageNumber,
          evidenceText: evidence,
          matchKind: 'GROUP_CLAUSE',
          sectionHeading: run.spec.label,
          startDate: null,
          endDate: null,
          periodNote: null,
        });
        if (notes.length)
          headingNotes.set(`${name.toLowerCase()}|${run.spec.role}`, notes);
      }
    }
  }

  // 3) Slå ihop: motorns styrelsefynd (ej revisor/valberedning) + rubriklistor.
  // Ett motorfynd vars EGEN mening ar en exkluderingsfras ("Stammoordforande:
  // X" -> ORDFORANDE via prefix-wildcard) ar inte en styrelseobservation alls.
  // Kontrollen gors pa MENINGEN som innehaller namnet - inte hela segmentet,
  // som kan spanna flera meningar (en legitim ledamot som senare namns som
  // revisor ska bli REVIEW_REQUIRED, inte forsvinna).
  const sentenceAround = (evidence: string, name: string): string => {
    const parts = evidence.split(/(?<=[.;])\s+/);
    return (
      parts.find((x) => x.toLowerCase().includes(name.toLowerCase())) ??
      evidence
    );
  };
  // BRF-114 (hardening, pilot A): ett motorfynd vars evidens är ett kort
  // fragment ("med X som suppleant") kan sitta i en mening som BÖRJAR med
  // en exkluderingskontext ("Revisorer har varit: ... med X som suppleant").
  // Meningen hämtas därför ur SIDTEXTEN, och texten FÖRE namnet avgör: en
  // exkluderingsfras utan något styrelseord före namnet -> exkluderad person.
  const exclusionReasonFor = (prefix: string): ExclusionReason => {
    if (/revisor/i.test(prefix))
      return /suppleant/i.test(prefix) || /som suppleant/i.test(prefix)
        ? 'AUDITOR_DEPUTY'
        : 'AUDITOR';
    if (/valberedning/i.test(prefix)) return 'NOMINATION_COMMITTEE';
    if (/förvalt/i.test(prefix)) return 'MANAGER';
    if (/firmateckn/i.test(prefix)) return 'SIGNATORY_ONLY';
    if (/justerare|justeringsm/i.test(prefix)) return 'MEETING_ADJUSTER';
    if (/kontaktperson/i.test(prefix)) return 'CONTACT_PERSON';
    if (/stämmo|mötes|protokollförare/i.test(prefix)) return 'MEETING_CHAIR';
    return 'OTHER';
  };
  const sentencePrefixOnPage = (m: AnnualReportBoardMember): string | null => {
    const full = pageText.get(m.pageNumber);
    if (!full) return null;
    const normFull = normalizeWs(full);
    const evIdx = normFull.indexOf(normalizeWs(m.evidenceText));
    if (evIdx < 0) return null;
    const nameIdx = normFull.indexOf(m.name, evIdx);
    if (nameIdx < 0) return null;
    const before = normFull.slice(0, nameIdx);
    const boundary = Math.max(
      before.lastIndexOf('. '),
      before.lastIndexOf('; '),
    );
    return before.slice(
      boundary >= 0 ? boundary + 2 : Math.max(0, before.length - 300),
    );
  };
  const engineBoard = collected.filter((m) => {
    if (m.role === BoardRole.REVISOR || m.role === BoardRole.VALBEREDNING)
      return false;
    if (!isPlausiblePersonName(m.name)) return false;
    const n = normalizeWs(m.name).toLowerCase();
    if (excludedNames.has(n)) {
      return !EXCLUSION_CONTEXT_WORD.test(
        sentenceAround(m.evidenceText, m.name),
      );
    }
    const prefix = sentencePrefixOnPage(m);
    if (
      prefix !== null &&
      EXCLUSION_CONTEXT_WORD.test(prefix) &&
      !/styrelse|ledam|sammansättning|bestått|suppleanter?:/i.test(prefix)
    ) {
      const reason = exclusionReasonFor(`${prefix} ${m.evidenceText}`);
      excluded.push({
        name: m.name,
        reason,
        sourceRoleText: m.roleSourceText,
        pageNumber: m.pageNumber,
        sectionHeading: m.sectionHeading ?? '',
        evidenceText: normalizeWs(
          `${prefix.slice(-120)}${m.evidenceText.startsWith(prefix.slice(-1)) ? '' : ' '}${m.evidenceText}`,
        ).slice(0, 300),
      });
      excludedNames.add(n);
      return false;
    }
    return true;
  });
  const all: (AnnualReportBoardMember & { fromHeading: boolean })[] = [
    ...engineBoard.map((m) => ({ ...m, fromHeading: false })),
    ...headingObservations.map((m) => ({ ...m, fromHeading: true })),
  ];

  const byKey = new Map<string, (typeof all)[number]>();
  for (const m of all) {
    const key = `${normalizeWs(m.name).toLowerCase()}|${m.role}`;
    const existing = byKey.get(key);
    // Motorns explicita fynd vinner över en rubriklista för samma namn+roll.
    if (
      !existing ||
      (existing.fromHeading && !m.fromHeading) ||
      (existing.fromHeading === m.fromHeading &&
        m.pageNumber < existing.pageNumber)
    ) {
      byKey.set(key, m);
    }
  }

  // Namn som redan har en EXPLICIT specifik roll (t.ex. Ordförande) ska inte
  // dessutom listas som generell ledamot ur rubriklistan - ordföranden ÄR
  // ledamot, men en rad per person/roll räcker och specifik roll vinner.
  const namesWithExplicitRole = new Set(
    engineBoard.map((m) => normalizeWs(m.name).toLowerCase()),
  );
  const merged = [...byKey.values()].filter(
    (m) =>
      !(
        m.fromHeading &&
        m.role === BoardRole.LEDAMOT &&
        namesWithExplicitRole.has(normalizeWs(m.name).toLowerCase())
      ),
  );

  // Konflikt: samma namn med två olika styrelseroller (utöver ledamot+specifik).
  const rolesByName = new Map<string, Set<BoardRole>>();
  for (const m of merged) {
    const n = normalizeWs(m.name).toLowerCase();
    rolesByName.set(n, new Set([...(rolesByName.get(n) ?? []), m.role]));
  }
  // Enpersonsroll som två olika personer gör anspråk på.
  const namesByRole = new Map<BoardRole, Set<string>>();
  for (const m of merged) {
    const n = normalizeWs(m.name).toLowerCase();
    namesByRole.set(m.role, new Set([...(namesByRole.get(m.role) ?? []), n]));
  }

  for (const m of merged) {
    const name = normalizeWs(m.name);
    const lower = name.toLowerCase();
    const pagesMentioningName = pages.filter((p) =>
      p.text.toLowerCase().includes(lower),
    ).length;
    const notes = headingNotes.get(`${lower}|${m.role}`) ?? [];
    const canonical =
      CANONICAL_ROLE_BY_BOARD_ROLE[m.role] ?? 'OTHER_BOARD_ROLE';
    let classification: BoardObservationClassification = 'BOARD';
    let confidence: BoardObservationConfidence;
    if (
      m.role === BoardRole.OVRIG ||
      notes.some((n) => n.startsWith('REVIEW_REQUIRED'))
    ) {
      classification = 'REVIEW_REQUIRED';
      confidence = 'LOW';
    } else if (m.fromHeading) {
      confidence = 'MEDIUM';
    } else {
      confidence = 'HIGH';
    }
    if (excludedNames.has(lower)) {
      classification = 'REVIEW_REQUIRED';
      confidence = 'LOW';
      notes.push(
        'Personen förekommer även i en exkluderad roll (revisor/valberedning/förvaltare) - kontrollera.',
      );
    }
    if (classification === 'BOARD' && pagesMentioningName >= 2)
      confidence = bump(confidence);
    // §18: "avgått under året" bevaras som separat evidens på observationen -
    // personen är fortfarande en observation ur denna årsredovisning.
    {
      const full = normalizeWs(pageText.get(m.pageNumber) ?? '');
      const at = full.indexOf(normalizeWs(m.evidenceText));
      const tail =
        at >= 0
          ? full.slice(
              at + normalizeWs(m.evidenceText).length,
              at + normalizeWs(m.evidenceText).length + 80,
            )
          : '';
      const left = tail.match(
        /^[^A-ZÅÄÖ]{0,25}?(Avg[åa]tt[^.;]{0,40}|Avgick[^.;]{0,40}|Utträtt[^.;]{0,40})/,
      );
      if (left && !notes.some((n) => /^Avg|^Utträ/.test(n)))
        notes.push(normalizeWs(left[1]));
    }
    const roles = rolesByName.get(lower) ?? new Set();
    const conflictingSelf = [...roles].filter(
      (r) =>
        r !== m.role &&
        SINGLE_OCCUPANCY.includes(r) &&
        SINGLE_OCCUPANCY.includes(m.role),
    );
    const contested =
      SINGLE_OCCUPANCY.includes(m.role) &&
      (namesByRole.get(m.role)?.size ?? 0) > 1;
    if (conflictingSelf.length > 0 || contested) {
      confidence = 'CONFLICT';
      classification = 'REVIEW_REQUIRED';
      notes.push(
        contested
          ? `Flera personer anges som ${m.roleSourceText}.`
          : 'Samma person anges med flera specifika roller.',
      );
    }
    members.push({
      name,
      role: m.role,
      canonicalRole: canonical,
      sourceRoleText: m.roleSourceText,
      pageNumber: m.pageNumber,
      sectionHeading: m.sectionHeading ?? '',
      evidenceText: normalizeWs(m.evidenceText).slice(0, 500),
      matchKind: m.fromHeading ? 'HEADING_LIST' : (m.matchKind ?? 'SEGMENT'),
      confidence,
      classification,
      notes,
      pagesMentioningName,
      startDate: m.startDate,
      endDate: m.endDate,
      periodNote: m.periodNote,
    });
  }

  // Deterministisk ordning: sida, sedan rollrang, sedan namn.
  const roleRank: Record<BoardRole, number> = {
    ORDFORANDE: 0,
    VICE_ORDFORANDE: 1,
    KASSOR: 2,
    SEKRETERARE: 3,
    LEDAMOT: 4,
    SUPPLEANT: 5,
    OVRIG: 6,
    REVISOR: 7,
    VALBEREDNING: 8,
  };
  members.sort(
    (a, b) =>
      a.pageNumber - b.pageNumber ||
      roleRank[a.role] - roleRank[b.role] ||
      a.name.localeCompare(b.name, 'sv'),
  );

  // Exkluderade: dedupe på namn (första orsaken vinner).
  const seenEx = new Set<string>();
  const excludedDeduped = excluded.filter((e) => {
    const k = e.name.toLowerCase();
    if (seenEx.has(k)) return false;
    seenEx.add(k);
    return true;
  });

  return {
    sections,
    pagesConsidered,
    candidateTextChars,
    boardContext,
    members,
    excluded: excludedDeduped,
    warnings,
  };
}

/** §12: evidensen måste ordagrant (whitespace-normaliserat) återfinnas i sidans text. */
export function verifyEvidence(
  pageText: string | undefined,
  evidenceText: string,
): boolean {
  if (!pageText) return false;
  const hay = normalizeWs(pageText).toLowerCase();
  const needle = normalizeWs(evidenceText).toLowerCase();
  return needle.length > 0 && hay.includes(needle);
}
