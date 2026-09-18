import { luhnCheck } from '../../brf-import/parsers';

export interface ScbOrgNumberResult {
  /** Normaliserat 10-siffrigt organisationsnummer, eller `null` om inget kandidatformat validerade. */
  value: string | null;
  valid: boolean;
  /** Originalvärden, bevarade för felsökning/loggning (inga hemligheter, bara ett org.nr). */
  rawOrgNr: string | null;
  rawPeOrgNr: string | null;
}

/**
 * BRF-023B DEL 7: SCB:s "hamtaforetag" ger organisationsnummer i BÅDA
 * format samtidigt - `OrgNr` (redan 10 siffror, projektets etablerade
 * format) och `PeOrgNr` (12 siffror, med ett tvåsiffrigt sekelprefix
 * 16/19/20 - t.ex. "167164116597" → "7164116597"). `OrgNr` används i
 * första hand eftersom det redan är i rätt format; `PeOrgNr` är en
 * oberoende tvärkontroll/reserv om `OrgNr` av någon anledning saknas
 * eller inte validerar (t.ex. ett framtida SCB-svar med annan struktur).
 *
 * Verifierar EXAKT 10 siffror + Luhn (samma etablerade kontroll som
 * `brf-import/parsers.ts`, återanvänd oförändrad) - ett kandidatvärde som
 * inte klarar detta ger `valid: false`, ALDRIG ett gissat/trunkerat
 * värde. Skapar aldrig en kandidat automatiskt vid `valid: false` - se
 * `scb-business-registry-population.provider.ts`.
 */
export function normalizeScbOrgNumber(input: {
  orgNr?: string | null;
  peOrgNr?: string | null;
}): ScbOrgNumberResult {
  const rawOrgNr = input.orgNr?.trim() || null;
  const rawPeOrgNr = input.peOrgNr?.trim() || null;

  const candidates: string[] = [];
  if (rawOrgNr) {
    candidates.push(rawOrgNr.replace(/[^0-9]/g, ''));
  }
  if (rawPeOrgNr) {
    const digits = rawPeOrgNr.replace(/[^0-9]/g, '');
    // 12 siffror: två sekelprefixsiffror (16/19/20) + 10-siffrigt org.nr.
    if (digits.length === 12) {
      candidates.push(digits.slice(2));
    } else if (digits.length === 10) {
      candidates.push(digits);
    }
  }

  for (const candidate of candidates) {
    if (candidate.length === 10 && luhnCheck(candidate)) {
      return { value: candidate, valid: true, rawOrgNr, rawPeOrgNr };
    }
  }
  return { value: null, valid: false, rawOrgNr, rawPeOrgNr };
}
