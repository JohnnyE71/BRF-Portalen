import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { PopulationRecordInput } from '../providers/population-provider.interface';

export interface ExistingBrfLookup {
  id: string;
  name: string;
  municipality: string | null;
}

export type MatchResult =
  | { kind: 'EXACT_MATCH'; brf: ExistingBrfLookup }
  | { kind: 'NEW' }
  | { kind: 'IDENTITY_CONFLICT'; brf: ExistingBrfLookup; reason: string };

function normalizeMunicipality(value: string | null): string | null {
  if (!value) return null;
  return value.trim().toLowerCase();
}

/**
 * BRF-019B DEL E: ren funktion, ingen databasåtkomst. Organisationsnummer är
 * PRIMÄR och exakt join-key (§12) - `existingByOrgNumber` måste redan vara
 * normaliserad (10 siffror, se normalizeOrgNumberDigits) av anroparen.
 * Namn/adress/kommun används ALDRIG för att avgöra EXACT_MATCH/NEW - bara
 * för att upptäcka en misstänkt avvikelse (IDENTITY_CONFLICT) när org.nr
 * REDAN matchar exakt (§16-17). Fuzzy matchning skapar eller importerar
 * ALDRIG något här - den här funktionen skapar inte ens en BrfCandidate,
 * den bara klassificerar (anroparen, BrfCandidateService, beslutar vad som
 * händer med resultatet).
 */
export function matchAgainstExistingBrf(
  record: PopulationRecordInput,
  existingByOrgNumber: ReadonlyMap<string, ExistingBrfLookup>,
  scopeMunicipality: string,
): MatchResult {
  if (!record.organisationNumber) {
    return { kind: 'NEW' };
  }
  const normalized = normalizeOrgNumberDigits(record.organisationNumber);
  if (normalized.length !== 10) {
    return { kind: 'NEW' };
  }
  const existing = existingByOrgNumber.get(normalized);
  if (!existing) {
    return { kind: 'NEW' };
  }

  // Org.nr matchar exakt - kontrollera om källans kommun-scope (den kommun
  // vi FAKTISKT sökte inom) avviker från BEFINTLIG kommun för samma
  // organisationsnummer. En sådan avvikelse kan inte förklaras av normal
  // variation (samma förening kan inte ligga i två kommuner) och är därför
  // en genuin identitetsavvikelse värd mänsklig granskning - inte en
  // gissning som tyst skulle skriva över befintlig data.
  const existingMunicipality = normalizeMunicipality(existing.municipality);
  const scope = normalizeMunicipality(scopeMunicipality);
  if (existingMunicipality && scope && existingMunicipality !== scope) {
    return {
      kind: 'IDENTITY_CONFLICT',
      brf: existing,
      reason: `Organisationsnummer ${normalized} finns redan registrerat på "${existing.municipality}", men källan hittade det inom scope "${scopeMunicipality}".`,
    };
  }

  return { kind: 'EXACT_MATCH', brf: existing };
}
