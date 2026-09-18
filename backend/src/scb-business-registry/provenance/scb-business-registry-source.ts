import { SourceType } from '../../../generated/prisma/client';

/** Minsta Prisma-yta denna fil behöver (testbar utan en riktig databas). */
export interface ScbSourceWriter {
  source: {
    create: (args: {
      data: {
        type: SourceType;
        url: string;
        description: string;
        capturedAt: Date;
        reliability: 'HIGH' | 'MEDIUM' | 'LOW';
      };
    }) => Promise<{ id: string }>;
  };
}

export interface ScbBusinessRegistrySourceInput {
  municipalityCode: string;
  municipalityName: string | null;
  /** Den faktiskt anropade "URL:en" (SCB:s API har ingen riktig URL per anrop - pseudo-URL:en speglar ScbBusinessRegistryPopulationProvider.fetchMunicipality()s errorSamples-format). Inget certifikat/lösenord förekommer i denna sträng. */
  requestUrl: string;
  capturedAt: Date;
}

/**
 * BRF-023B DEL 9/14: en Source per SCB Företagsregister-hämtning (samma
 * modell som `createPopulationRunSource`/`createBolagsverketSource`) - men
 * använder `SourceType.EXTERNAL_API` (BRF-023A/B: SCB Företagsregister är
 * ett äkta, autentiserat API-anrop, inte en webbsida - `createPopulationRunSource`
 * hårdkodar medvetet `WEBSITE` för svenskbrf.se och ändras INTE av denna
 * sprint). Följer samma mönster som Bolagsverkets `createBolagsverketSource`
 * (samma `SourceType`, samma anledning: ett äkta API, inte en webbsida).
 */
export async function createScbBusinessRegistrySource(
  db: ScbSourceWriter,
  input: ScbBusinessRegistrySourceInput,
): Promise<{ sourceId: string }> {
  const source = await db.source.create({
    data: {
      type: SourceType.EXTERNAL_API,
      url: input.requestUrl,
      description: `SCB Företagsregister – hämtaforetag för kommun ${input.municipalityName ?? input.municipalityCode} (${input.municipalityCode}) (BRF-023B Population Discovery)`,
      capturedAt: input.capturedAt,
      reliability: 'HIGH',
    },
  });
  return { sourceId: source.id };
}
