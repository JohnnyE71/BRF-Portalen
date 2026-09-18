import {
  effectiveManagementFields,
  ManagingAgentFindingLike,
} from '../annual-report-extraction/apply/managing-agent-apply';
import { ManagementType } from '../annual-report-extraction/management-company-extractor';
import { VerificationStatus } from '../../generated/prisma/client';

/**
 * BRF-043 DEL 6: förvaltartäckning per kommun. Samma "ren read-model,
 * beräknas uteslutande från redan hämtade rader"-princip som
 * board-coverage.ts/document-coverage.ts - ingen ny lagring.
 *
 * KÄRNPRINCIP (DEL 6, uttryckligen): två SKILDA begrepp hålls isär genom
 * hela denna fil och FÅR ALDRIG slås ihop till en enda "har förvaltare"-
 * siffra:
 *
 * A) APPLICERAD MASTERDATA - `Brf.managingAgentId != null`. Detta är det
 *    enda "säkra" förvaltarvärdet - en människa har GODKÄNT eller
 *    KORRIGERAT ett fynd och det har uttryckligen applicerats via
 *    BRF-041B/042:s kontrollerade Extraction→Review→Apply-flöde (eller
 *    satts direkt i Excel-grundimporten). Detta är "sanningen" ett
 *    UI ska kunna visa okommenterat.
 * B) DOKUMENTFYND - en `ExtractedFinding` (findingType=
 *    MANAGEMENT_COMPANY_MENTION) existerar för BRF:en, OAVSETT
 *    granskningsstatus. Ett PENDING (UNVERIFIED) fynd är fortfarande bara
 *    ett maskinellt FÖRSLAG - "ett ogranskat fynd får aldrig presenteras
 *    som säker masterdata" (DEL 6, ordagrant). Ett REJECTED fynd räknas
 *    HELLER INTE som ett giltigt fynd här - en människa har uttryckligen
 *    bedömt att den extraherade uppgiften var FEL (t.ex. ett bolag nämnt i
 *    ett sammanhang som inte faktiskt är föreningens förvaltare, se
 *    BRF-041A:s samfällighets-testfall) - att räkna en avvisad gissning
 *    som "identifierat" vore direkt missvisande.
 *
 * En BRF kan ha (A) utan aktiva (B) (redan applicerat, inga kvarvarande
 * icke-applicerade fynd), BÅDA samtidigt (applicerat + ett ytterligare,
 * separat fynd - t.ex. en teknisk förvaltare utöver den applicerade
 * ekonomiska), eller ENDAST (B) (fynd finns, väntar på granskning/kan
 * aldrig bli apply-eligible p.g.a. TECHNICAL-typen, se BRF-041B DEL 9).
 *
 * TECHNICAL-fynd (DEL 14): räknas HÄR som ett giltigt "dokumentfynd" precis
 * som alla andra typer - typrestriktionen (endast ECONOMIC/BOTH/UNKNOWN är
 * apply-eligible, se apply/managing-agent-apply.ts) gäller ENDAST
 * apply-flödet, inte täckningsräkningen. Ett rent tekniskt fynd är
 * fortfarande verklig, värdefull information om föreningen - det ska synas
 * i "har dokumentfynd", bara aldrig kunna bli den applicerade masterdata-
 * kopplingen.
 */

export const NAMED_MANAGING_AGENTS = [
  'HSB',
  'Riksbyggen',
  'SBC',
  'Nabo',
  'Bredablick Förvaltning i Sverige AB',
] as const;

export interface ManagingAgentCoverageBrfInput {
  id: string;
  name: string;
  municipality: string | null;
  managingAgentId: string | null;
}

export interface ManagingAgentNameInput {
  id: string;
  name: string;
}

export interface ManagingAgentFindingInput extends ManagingAgentFindingLike {
  brfId: string;
}

/** En kompakt, per-BRF sammanställning av dokumentfynd - för DEL 8:s radvy, aldrig full finding-detalj. */
export interface FindingDisplaySummary {
  normalizedName: string;
  managementType: ManagementType;
  verificationStatus: VerificationStatus;
}

export interface BrfManagingAgentFacts {
  brfId: string;
  appliedAgentName: string | null;
  hasApplied: boolean;
  /** Icke-REJECTED fynd, oavsett status - se filkommentaren ovan. */
  findings: FindingDisplaySummary[];
  hasFinding: boolean;
}

function hasRealFinding(f: ManagingAgentFindingInput): boolean {
  return f.verificationStatus !== VerificationStatus.REJECTED;
}

function bucketAgentName(name: string): string {
  return (NAMED_MANAGING_AGENTS as readonly string[]).includes(name)
    ? name
    : 'Övriga';
}

/** En rad per BRF, oavsett antal fynd. */
export function computeBrfManagingAgentFacts(
  brfs: ManagingAgentCoverageBrfInput[],
  agents: ManagingAgentNameInput[],
  findings: ManagingAgentFindingInput[],
): Map<string, BrfManagingAgentFacts> {
  const agentNameById = new Map(agents.map((a) => [a.id, a.name]));

  const findingsByBrf = new Map<string, ManagingAgentFindingInput[]>();
  for (const f of findings) {
    if (!hasRealFinding(f)) continue;
    const list = findingsByBrf.get(f.brfId) ?? [];
    list.push(f);
    findingsByBrf.set(f.brfId, list);
  }

  const result = new Map<string, BrfManagingAgentFacts>();
  for (const brf of brfs) {
    const brfFindings = findingsByBrf.get(brf.id) ?? [];
    const findingSummaries: FindingDisplaySummary[] = [];
    const seenKeys = new Set<string>();
    for (const f of brfFindings) {
      const effective = effectiveManagementFields(f);
      if (!effective) continue;
      const key = `${effective.normalizedName}::${effective.managementType}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      findingSummaries.push({
        normalizedName: effective.normalizedName,
        managementType: effective.managementType,
        verificationStatus: f.verificationStatus,
      });
    }

    result.set(brf.id, {
      brfId: brf.id,
      appliedAgentName: brf.managingAgentId
        ? (agentNameById.get(brf.managingAgentId) ?? null)
        : null,
      hasApplied: brf.managingAgentId !== null,
      findings: findingSummaries,
      hasFinding: findingSummaries.length > 0,
    });
  }
  return result;
}

export interface MunicipalityManagingAgentCoverageSummary {
  municipality: string;
  brfTotal: number;
  brfWithAppliedManagingAgent: number;
  brfWithAnyFinding: number;
  /** DEL 2: "fynd men ännu ej applicerad" - EXKLUSIVT (räknas aldrig i brfWithAppliedManagingAgent). */
  brfWithFindingNotYetApplied: number;
  /** Varken applicerad eller något (icke-avvisat) fynd. */
  brfWithNoIdentifiedManagingAgent: number;
  /** DEL 6: fördelning av de APPLICERADE kopplingarna (den säkra masterdatan) per kanoniskt namn - "Övriga" för alla andra `ManagingAgent`-rader. */
  appliedDistribution: Record<string, number>;
  /** DEL 6: fördelning av DISTINKTA BRF:er som har minst ett fynd på respektive namn (en BRF med två fynd på samma namn räknas en gång för det namnet) - separat från appliedDistribution, aldrig ihopblandad. */
  findingDistribution: Record<string, number>;
}

export function computeMunicipalityManagingAgentCoverageSummaries(input: {
  brfs: ManagingAgentCoverageBrfInput[];
  agents: ManagingAgentNameInput[];
  findings: ManagingAgentFindingInput[];
}): MunicipalityManagingAgentCoverageSummary[] {
  const facts = computeBrfManagingAgentFacts(
    input.brfs,
    input.agents,
    input.findings,
  );

  const brfIdsByMunicipality = new Map<string, Set<string>>();
  for (const brf of input.brfs) {
    const municipality = brf.municipality ?? 'Okänd kommun';
    if (!brfIdsByMunicipality.has(municipality)) {
      brfIdsByMunicipality.set(municipality, new Set());
    }
    brfIdsByMunicipality.get(municipality)!.add(brf.id);
  }

  const municipalities = [...brfIdsByMunicipality.keys()].sort((a, b) =>
    a.localeCompare(b, 'sv'),
  );

  return municipalities.map((municipality) => {
    const brfIds = brfIdsByMunicipality.get(municipality)!;
    const brfTotal = brfIds.size;

    let brfWithApplied = 0;
    let brfWithAnyFinding = 0;
    let brfWithFindingNotYetApplied = 0;
    let brfWithNothing = 0;
    const appliedDistribution: Record<string, number> = {};
    const findingDistribution: Record<string, number> = {};

    for (const brfId of brfIds) {
      const f = facts.get(brfId);
      if (!f) continue;
      if (f.hasApplied) {
        brfWithApplied++;
        const bucket = bucketAgentName(f.appliedAgentName ?? 'Övriga');
        appliedDistribution[bucket] = (appliedDistribution[bucket] ?? 0) + 1;
      }
      if (f.hasFinding) {
        brfWithAnyFinding++;
        if (!f.hasApplied) brfWithFindingNotYetApplied++;
        const distinctNames = new Set(f.findings.map((x) => x.normalizedName));
        for (const name of distinctNames) {
          const bucket = bucketAgentName(name);
          findingDistribution[bucket] = (findingDistribution[bucket] ?? 0) + 1;
        }
      }
      if (!f.hasApplied && !f.hasFinding) brfWithNothing++;
    }

    return {
      municipality,
      brfTotal,
      brfWithAppliedManagingAgent: brfWithApplied,
      brfWithAnyFinding,
      brfWithFindingNotYetApplied,
      brfWithNoIdentifiedManagingAgent: brfWithNothing,
      appliedDistribution,
      findingDistribution,
    };
  });
}

export type ManagingAgentDrillDownFilter =
  'all' | 'applied' | 'findingNotYetApplied' | 'noneIdentified';

export const MANAGING_AGENT_DRILL_DOWN_FILTERS: ManagingAgentDrillDownFilter[] =
  ['all', 'applied', 'findingNotYetApplied', 'noneIdentified'];

function matchesManagingAgentFilter(
  f: BrfManagingAgentFacts,
  filter: ManagingAgentDrillDownFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'applied':
      return f.hasApplied;
    case 'findingNotYetApplied':
      return f.hasFinding && !f.hasApplied;
    case 'noneIdentified':
      return !f.hasFinding && !f.hasApplied;
  }
}

export interface BrfManagingAgentCoverageRow {
  id: string;
  name: string;
  municipality: string | null;
  appliedAgentName: string | null;
  findings: FindingDisplaySummary[];
}

export interface DrillDownBrfInput {
  id: string;
  name: string;
  municipality: string | null;
}

/**
 * DEL 7/12: drill-down - EXAKT de BRF:er (inom EN kommun) som matchar
 * angivet filter. Samma "ren funktion, samma indata som summary"-princip
 * som board-coverage.ts/document-coverage.ts.
 */
export function computeBrfManagingAgentCoverageRows(input: {
  brfs: (DrillDownBrfInput & { managingAgentId: string | null })[];
  agents: ManagingAgentNameInput[];
  findings: ManagingAgentFindingInput[];
  filter: ManagingAgentDrillDownFilter;
}): BrfManagingAgentCoverageRow[] {
  const facts = computeBrfManagingAgentFacts(
    input.brfs,
    input.agents,
    input.findings,
  );

  const rows: BrfManagingAgentCoverageRow[] = [];
  for (const brf of input.brfs) {
    const f = facts.get(brf.id);
    if (!f || !matchesManagingAgentFilter(f, input.filter)) continue;
    rows.push({
      id: brf.id,
      name: brf.name,
      municipality: brf.municipality,
      appliedAgentName: f.appliedAgentName,
      findings: f.findings,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}
