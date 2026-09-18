/**
 * BRF-124 STEG 16 — ren, testbar logik för att READ-ONLY köra en lista av
 * redan extraherade fastighetsbeteckningskandidater (BRF-123) genom den nya,
 * dokumenterade `kommunnamn`+`trakt`+`block`+`enhet`-uppslagningen mot
 * Fastighetsindelning Direkt. Skriver ALDRIG till PhysicalIdentity eller
 * någon annan databastabell - se BRF-084A (ingen sidoeffekt-kod i samma fil
 * som ett `.pilot.cli.ts`-entrypoint).
 */
import {
  parsePropertyDesignation,
  ParsedPropertyDesignation,
} from '../property-designation';
import { FastighetsindelningFeatureCollection } from '../fastighetsindelning.dto';

export interface DesignationCandidate {
  brfId: string;
  /** Den redan extraherade textsträngen (BRF-123), t.ex. "fastigheten Täckdiket 3". */
  rawSnippet: string;
  /** BRF:ens egen, redan registrerade kommun - används ENDAST för att strippa ett ev. redundant kommunprefix, aldrig för att gissa. */
  knownMunicipality: string | null;
}

export type LookupFn = (
  kommunnamn: string,
  trakt: string,
  enhet: number,
  block: string | null,
) => Promise<FastighetsindelningFeatureCollection>;

export type CandidateVerdict =
  | 'INVALID_EXTRACTION'
  | 'NO_MUNICIPALITY'
  | 'EXACT_MATCH'
  | 'NO_MATCH'
  | 'AMBIGUOUS'
  | 'ERROR';

export interface CandidateResult {
  brfId: string;
  rawSnippet: string;
  parsed: ParsedPropertyDesignation | null;
  kommunnamnUsed: string | null;
  verdict: CandidateVerdict;
  objektidentitet: string | null;
  registerenhetsreferens: string | null;
  errorMessage: string | null;
}

export interface DesignationRecoveryReport {
  total: number;
  validExtractions: number;
  lookupAttempted: number;
  exactMatch: number;
  noMatch: number;
  ambiguous: number;
  error: number;
  potentialRecoveryCount: number;
  results: CandidateResult[];
}

/**
 * Kör samtliga kandidater sekventiellt (CONCURRENCY=1, som BRF-Portalens
 * övriga Lantmäteriet-körningar) med en paus mellan varje anrop för att
 * respektera Lantmäteriets rate limit (`maxRequestsPerMinute`, se
 * `lantmateriet-config.ts`). INGEN skrivning görs - `lookup` är den ENDA
 * externa effekten, och anroparen (CLI:t) binder den till den riktiga,
 * redan existerande `FastighetsindelningClient.getParcelByDesignation()`.
 */
export async function runDesignationRecoveryProbe(
  candidates: DesignationCandidate[],
  lookup: LookupFn,
  delayMs = 2200,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((r) => setTimeout(r, ms)),
): Promise<DesignationRecoveryReport> {
  const results: CandidateResult[] = [];

  for (const c of candidates) {
    const parsed = parsePropertyDesignation(c.rawSnippet, c.knownMunicipality);
    if (!parsed) {
      results.push({
        brfId: c.brfId,
        rawSnippet: c.rawSnippet,
        parsed: null,
        kommunnamnUsed: null,
        verdict: 'INVALID_EXTRACTION',
        objektidentitet: null,
        registerenhetsreferens: null,
        errorMessage: null,
      });
      continue;
    }
    if (!c.knownMunicipality) {
      results.push({
        brfId: c.brfId,
        rawSnippet: c.rawSnippet,
        parsed,
        kommunnamnUsed: null,
        verdict: 'NO_MUNICIPALITY',
        objektidentitet: null,
        registerenhetsreferens: null,
        errorMessage: null,
      });
      continue;
    }

    try {
      const fc = await lookup(
        c.knownMunicipality,
        parsed.trakt,
        parsed.enhet,
        parsed.block,
      );
      const features = fc.features ?? [];
      let verdict: CandidateVerdict;
      if (features.length === 1) verdict = 'EXACT_MATCH';
      else if (features.length > 1) verdict = 'AMBIGUOUS';
      else verdict = 'NO_MATCH';
      results.push({
        brfId: c.brfId,
        rawSnippet: c.rawSnippet,
        parsed,
        kommunnamnUsed: c.knownMunicipality.toUpperCase(),
        verdict,
        objektidentitet: features[0]?.properties?.objektidentitet ?? null,
        registerenhetsreferens:
          features[0]?.properties?.registerenhetsreferens ?? null,
        errorMessage: null,
      });
    } catch (err) {
      results.push({
        brfId: c.brfId,
        rawSnippet: c.rawSnippet,
        parsed,
        kommunnamnUsed: c.knownMunicipality.toUpperCase(),
        verdict: 'ERROR',
        objektidentitet: null,
        registerenhetsreferens: null,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
    await sleep(delayMs);
  }

  const validExtractions = results.filter((r) => r.parsed !== null).length;
  const lookupAttempted = results.filter((r) =>
    ['EXACT_MATCH', 'NO_MATCH', 'AMBIGUOUS', 'ERROR'].includes(r.verdict),
  ).length;
  const exactMatch = results.filter((r) => r.verdict === 'EXACT_MATCH').length;
  const noMatch = results.filter((r) => r.verdict === 'NO_MATCH').length;
  const ambiguous = results.filter((r) => r.verdict === 'AMBIGUOUS').length;
  const error = results.filter((r) => r.verdict === 'ERROR').length;

  return {
    total: candidates.length,
    validExtractions,
    lookupAttempted,
    exactMatch,
    noMatch,
    ambiguous,
    error,
    potentialRecoveryCount: exactMatch,
    results,
  };
}
