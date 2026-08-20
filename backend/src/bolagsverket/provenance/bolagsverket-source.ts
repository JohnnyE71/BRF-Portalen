import { SourceType } from '../../../generated/prisma/client';

/**
 * Minsta Prisma-yta denna fil behöver - gör funktionen testbar utan en
 * riktig databas/PrismaClient (krav #13: mockade tester).
 */
export interface SourceWriter {
  source: {
    create: (args: {
      data: {
        type: SourceType;
        url: string;
        description: string;
        capturedAt: Date;
        reliability: 'HIGH';
      };
    }) => Promise<{ id: string }>;
  };
  sourceReference: {
    create: (args: {
      data: { sourceId: string; excerpt: string };
    }) => Promise<{ id: string }>;
  };
}

export interface BolagsverketSourceInput {
  organisationNumber: string;
  /** Den fullständiga URL:en som faktiskt anropades (utan Authorization-header/token). */
  requestUrl: string;
  fetchedAt: Date;
  /** Kort, icke-känslig sammanfattning, t.ex. "Officiellt namn + registreringsdatum". */
  excerpt: string;
}

/**
 * Skapar en Source (type=EXTERNAL_API) + SourceReference som beskriver EN
 * Bolagsverket-uppslagning - återanvänder den befintliga provenance-modellen
 * (krav #9) istället för ett parallellt system. Skriver INGET till Brf-raden
 * själv; det är upp till anropande kod (en framtida sprint, efter att
 * BRF-004D-B beslutat vilka fält som får synkroniseras) att koppla en
 * SourceReference till ett faktiskt fält.
 *
 * OBS: `requestUrl` får ALDRIG innehålla en Authorization-header eller
 * token - endast den anropade URL:en (organisationsnummer i sökvägen är
 * redan icke-känslig, offentlig information).
 */
export async function createBolagsverketSource(
  db: SourceWriter,
  input: BolagsverketSourceInput,
): Promise<{ sourceId: string; sourceReferenceId: string }> {
  const source = await db.source.create({
    data: {
      type: SourceType.EXTERNAL_API,
      url: input.requestUrl,
      description: `Bolagsverket – organisationsuppgifter för ${input.organisationNumber}`,
      capturedAt: input.fetchedAt,
      reliability: 'HIGH',
    },
  });
  const sourceReference = await db.sourceReference.create({
    data: { sourceId: source.id, excerpt: input.excerpt },
  });
  return { sourceId: source.id, sourceReferenceId: sourceReference.id };
}
