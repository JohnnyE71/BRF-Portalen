import {
  BrfPopulationScopeType,
  PrismaClient,
} from '../../generated/prisma/client';

/**
 * BRF-019I DEL 1/3/4: svenskbrf.se katalogiserar genomgående efter POSTORT,
 * ALDRIG efter kommun - live-verifierat (inte antaget) genom att läsa
 * sidans egen `<title>`/meta-beskrivning för Partille, Mölndal, Mölnlycke
 * OCH Göteborg: samtliga fyra säger uttryckligen "bostadsrättsföreningar i
 * postort <X>". Partille/Mölndal råkar bara ha ett postort-namn identiskt
 * med sitt kommunnamn, vilket är varför förväxlingen aldrig upptäckts förut
 * (se DOKUMENTATION.md, BRF-019I, för fullständiga fynd).
 *
 * Denna fil klassificerar ENDAST vad ett sökområde (`scopeValue`) FAKTISKT
 * ÄR geografiskt (kommun/ort/okänt) - helt separat från providerns egen
 * postort-organisering ovan. Klassificeringen görs ALDRIG algoritmiskt/
 * fuzzy (t.ex. "-lycke"-suffix => ort) - bara mot verifierade källor.
 * Allt annat blir ärligt UNKNOWN ("Kommun ej fastställd" i UI) hellre än
 * en gissning.
 *
 * BRF-019I2 DEL 3/5: kommundelen slår nu mot det officiella
 * `Municipality`-registret (SCB:s kodlistor, se municipality-registry.
 * service.ts) istället för en hårdkodad lista - INGEN kommun är längre
 * hårdkodad i produktionskoden. Den enda kvarvarande, manuellt kuraterade
 * datan är den lilla ort->kommunNAMN-relationen nedan (som i sin tur
 * slår upp kommunens kod i SAMMA officiella register, inte heller den
 * hårdkodad).
 */
export interface ScopeClassification {
  scopeType: BrfPopulationScopeType;
  municipalityCode: string | null;
  municipalityName: string | null;
}

// BRF-019I2 DEL 8: ingen fullständig kommun->postort-databas byggd (ingen
// redan tillgänglig officiell källa hittades för den relationen i denna
// sprint, se slutrapporten) - bara denna ENDA, källbelagda relation
// (Härryda kommuns egen webbplats + SCB:s kommunkodlista, se
// DOKUMENTATION.md BRF-019I). Pekar på ett kommunNAMN, inte en kod - koden
// slås alltid upp live i registret så den aldrig kan bli inaktuell.
const KNOWN_LOCALITY_MUNICIPALITY_NAME: Record<string, string> = {
  Mölnlycke: 'Härryda',
};

/**
 * `normalizedScopeValue` MÅSTE redan vara normaliserad
 * (se normalizeMunicipalityName, BRF-019H) - denna funktion gissar aldrig
 * på råtext med avvikande casing/mellanslag.
 */
export async function classifyScope(
  prisma: PrismaClient,
  normalizedScopeValue: string,
): Promise<ScopeClassification> {
  const directMatch = await prisma.municipality.findUnique({
    where: { normalizedName: normalizedScopeValue },
  });
  if (directMatch && directMatch.active) {
    return {
      scopeType: BrfPopulationScopeType.MUNICIPALITY,
      municipalityCode: directMatch.code,
      municipalityName: directMatch.name,
    };
  }

  const localityMunicipalityName =
    KNOWN_LOCALITY_MUNICIPALITY_NAME[normalizedScopeValue];
  if (localityMunicipalityName) {
    const municipality = await prisma.municipality.findUnique({
      where: { normalizedName: localityMunicipalityName },
    });
    if (municipality && municipality.active) {
      return {
        scopeType: BrfPopulationScopeType.LOCALITY,
        municipalityCode: municipality.code,
        municipalityName: municipality.name,
      };
    }
  }

  return {
    scopeType: BrfPopulationScopeType.UNKNOWN,
    municipalityCode: null,
    municipalityName: null,
  };
}
