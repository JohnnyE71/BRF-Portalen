import { PrismaClient } from '../../generated/prisma/client';
import { normalizeMunicipalityName } from './municipality-normalize';
import { classifyScope } from './scope-classification';

/**
 * BRF-077: geografisk verifiering av `BrfCandidate` mot REDAN LAGRAD
 * Bolagsverket-adressdata (`bolagsverketPostalCity`) - INGEN ny extern
 * hämtning. Återanvänder ORDAGRANT `classifyScope()` (BRF-019I/019I2) -
 * samma "matcha ENDAST mot det officiella Municipality-registret plus EN
 * enda, källbelagd ort->kommun-relation (Mölnlycke->Härryda), ALDRIG
 * fuzzy/algoritmiskt" - princip som redan gäller för discovery-scope.
 * Bygger INGEN parallell geografisk databas (DEL 7/9/10 i sprintuppdraget).
 *
 * DEL 10: postort är INTE alltid samma sak som kommun - `classifyScope()`s
 * egen `UNKNOWN`-fallback (ingen gissning) är exakt den konservatism denna
 * sprint kräver. En postort som inte matchar Municipality-registret ELLER
 * den enda kända ort-undantaget klassas ALDRIG som verifierad, oavsett hur
 * "rätt" den ser ut.
 */

export type StoredGeographicVerificationOutcome =
  | 'VERIFIED_TARGET_MUNICIPALITY'
  | 'OTHER_MUNICIPALITY'
  | 'CONFLICT'
  | 'INSUFFICIENT_STORED_EVIDENCE';

export type InsufficientEvidenceReason =
  | 'NO_ADDRESS'
  | 'NO_MUNICIPALITY'
  | 'AMBIGUOUS_POSTAL_LOCALITY'
  | 'INCOMPLETE_OFFICIAL_DATA';

export interface StoredGeographicVerificationResult {
  outcome: StoredGeographicVerificationOutcome;
  insufficientReason?: InsufficientEvidenceReason;
  destinationMunicipalityCode?: string;
  destinationMunicipalityName?: string;
  note: string;
}

export interface StoredGeographicVerificationInput {
  /** Kandidatens REDAN LAGRADE Bolagsverket-postort (BRF-055B DEL 7). */
  bolagsverketPostalCity: string | null;
  /** Kandidatens EGEN, SvenskBRF-observerade stads-/ortuppgift - ett andra, oberoende lagrat signal för DEL 17:s konfliktkontroll. */
  city: string | null;
  targetMunicipalityCode: string | null;
  targetMunicipalityName: string | null;
}

/**
 * DEL 8: konservativ prioritetsordning - EXAKT kommunmatchning (via det
 * officiella Municipality-registret, samma källa som resten av systemet)
 * är den ENDA evidensnivå som används. Ingen fuzzy namn-matchning, ingen
 * postnummer-till-kommun-tabell (finns inte, se scope-classification.ts:s
 * egen kommentar - att bygga en ny sådan är uttryckligen utanför denna
 * sprints scope, DEL 7).
 */
export async function classifyStoredGeographicEvidence(
  prisma: PrismaClient,
  input: StoredGeographicVerificationInput,
): Promise<StoredGeographicVerificationResult> {
  if (!input.targetMunicipalityCode || !input.targetMunicipalityName) {
    return {
      outcome: 'INSUFFICIENT_STORED_EVIDENCE',
      insufficientReason: 'NO_MUNICIPALITY',
      note: 'Kandidaten saknar en känd målkommun att verifiera mot.',
    };
  }
  if (!input.bolagsverketPostalCity || !input.bolagsverketPostalCity.trim()) {
    return {
      outcome: 'INSUFFICIENT_STORED_EVIDENCE',
      insufficientReason: 'NO_ADDRESS',
      note: 'Ingen lagrad Bolagsverket-postort finns för denna kandidat.',
    };
  }

  const normalizedPostalCity = normalizeMunicipalityName(
    input.bolagsverketPostalCity,
  );
  const bolagsverketScope = await classifyScope(prisma, normalizedPostalCity);

  if (bolagsverketScope.scopeType === 'UNKNOWN') {
    return {
      outcome: 'INSUFFICIENT_STORED_EVIDENCE',
      insufficientReason: 'AMBIGUOUS_POSTAL_LOCALITY',
      note: `Postorten "${input.bolagsverketPostalCity}" matchar varken det officiella kommunregistret eller en redan källbelagd ort-undantagsrelation - kräver extern kontroll, gissas aldrig.`,
    };
  }

  // DEL 17: ett andra, OBEROENDE lagrat signal (kandidatens egen city-
  // uppgift, från SvenskBRF-observationen) kontrolleras mot Bolagsverkets
  // postort. Endast en GENUIN, båda-sidor-klassificerbar motsägelse räknas
  // som CONFLICT - om candidateCityScope själv är UNKNOWN ger det INGEN
  // konflikt (frånvaro av en klassificerbar andra signal är inte en
  // motsägelse, bara avsaknad av extra bekräftelse).
  if (input.city) {
    const normalizedCity = normalizeMunicipalityName(input.city);
    const candidateCityScope = await classifyScope(prisma, normalizedCity);
    if (
      candidateCityScope.scopeType !== 'UNKNOWN' &&
      candidateCityScope.municipalityCode !== bolagsverketScope.municipalityCode
    ) {
      return {
        outcome: 'CONFLICT',
        note: `Motstridiga lagrade signaler: kandidatens egen ort-uppgift ("${input.city}") pekar mot ${candidateCityScope.municipalityName}, men Bolagsverkets postort ("${input.bolagsverketPostalCity}") pekar mot ${bolagsverketScope.municipalityName}.`,
      };
    }
  }

  if (bolagsverketScope.municipalityCode === input.targetMunicipalityCode) {
    return {
      outcome: 'VERIFIED_TARGET_MUNICIPALITY',
      note: `Bolagsverkets postort "${input.bolagsverketPostalCity}" bekräftar målkommunen ${input.targetMunicipalityName} (redan lagrad data, ingen ny hämtning).`,
    };
  }

  return {
    outcome: 'OTHER_MUNICIPALITY',
    destinationMunicipalityCode:
      bolagsverketScope.municipalityCode ?? undefined,
    destinationMunicipalityName:
      bolagsverketScope.municipalityName ?? undefined,
    note: `Bolagsverkets postort "${input.bolagsverketPostalCity}" pekar mot ${bolagsverketScope.municipalityName}, inte målkommunen ${input.targetMunicipalityName}.`,
  };
}
