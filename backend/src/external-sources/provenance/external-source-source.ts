import { SourceType } from '../../../generated/prisma/client';

/**
 * Minsta Prisma-yta denna fil behöver - speglar
 * bolagsverket/provenance/bolagsverket-source.ts (samma mönster) så
 * funktionen kan testas utan en riktig databas.
 */
export interface SourceWriter {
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
  sourceReference: {
    create: (args: {
      data: { sourceId: string; excerpt: string };
    }) => Promise<{ id: string }>;
  };
}

export interface WebCrawlSourceInput {
  url: string;
  fetchedAt: Date;
  /** Kort, icke-känslig sammanfattning av vad sidan visade, t.ex. sidtitel. */
  excerpt: string;
  /**
   * BRF:ens EGEN, manuellt registrerade webbplats ges HIGH (samma
   * förtroende som BrfWebsiteProvider redan ger den för dokumentupptäckt) -
   * en mäklar-/förvaltarsida som en människa godkänt får MEDIUM, eftersom
   * den är en sekundär källa (se sprintens grundprincip: mäklardata är
   * sekundär).
   */
  reliability: 'HIGH' | 'MEDIUM';
}

/**
 * Skapar en Source (type=WEBSITE) + SourceReference som beskriver EN
 * crawl-hämtning av en godkänd extern källa - återanvänder den befintliga
 * provenance-modellen istället för ett parallellt system (samma mönster som
 * createBolagsverketSource). Skriver INGET till Brf; anropande kod kopplar
 * bara ExternalSourceFinding-rader till sourceReferenceId.
 */
export async function createWebCrawlSource(
  db: SourceWriter,
  input: WebCrawlSourceInput,
): Promise<{ sourceId: string; sourceReferenceId: string }> {
  const source = await db.source.create({
    data: {
      type: SourceType.WEBSITE,
      url: input.url,
      description: `Webbcrawl av ${input.url}`,
      capturedAt: input.fetchedAt,
      reliability: input.reliability,
    },
  });
  const sourceReference = await db.sourceReference.create({
    data: { sourceId: source.id, excerpt: input.excerpt },
  });
  return { sourceId: source.id, sourceReferenceId: sourceReference.id };
}
