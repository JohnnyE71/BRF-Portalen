import type { PrismaService } from '../prisma/prisma.service';

/**
 * BRF-113 (§25) - exakt, ägarskapsbaserad städning av `Source`-rader som ett
 * integrationstest själv gett upphov till.
 *
 * Bakgrund: `Source` har ingen BRF-FK och överlever därför cascaden när ett
 * test raderar sin fixtur-BRF. Dokumentimport, styrelseextraktion och
 * SCB-/webbcrawl-fixturer skapade Source-rader som ingen städade - BRF-112:s
 * fulla testsvit lämnade +171 sådana rader (mätt) i den delade dev-databasen.
 *
 * Denna hjälpare följer BRF-091-regeln: städa ENBART rader som bevisligen
 * tillhör testets egna BRF:er, via riktiga FK-relationer - aldrig ett
 * "ser föräldralös ut"-villkor, aldrig en tidsspärr ensam.
 *
 * Anropa `collectSourceIdsOwnedByBrfs()` INNAN fixtur-BRF:erna raderas
 * (efteråt finns inga relationer kvar att följa), och
 * `deleteSourcesByIds()` EFTER.
 */
export async function collectSourceIdsOwnedByBrfs(
  prisma: PrismaService,
  brfIds: readonly string[],
): Promise<string[]> {
  const ids = brfIds.filter(
    (x): x is string => typeof x === 'string' && x.length > 0,
  );
  if (ids.length === 0) return [];

  const [viaDocumentProvenance, viaDocumentOrigin, viaReferences] =
    await Promise.all([
      // Document.sourceId -> Source (importens proveniens)
      prisma.document.findMany({
        where: { brfId: { in: ids }, sourceId: { not: null } },
        select: { sourceId: true },
      }),
      // Source.documentId -> Document (källa "sprungen ur" ett dokument)
      prisma.source.findMany({
        where: { document: { brfId: { in: ids } } },
        select: { id: true },
      }),
      // SourceReference -> BoardMember/BrfContact/ExtractedFinding/... för BRF:en
      prisma.sourceReference.findMany({
        where: {
          OR: [
            { boardMembers: { some: { brfId: { in: ids } } } },
            { brfContacts: { some: { brfId: { in: ids } } } },
            { extractedFindings: { some: { brfId: { in: ids } } } },
            { brfFieldEvidences: { some: { brfId: { in: ids } } } },
            { bolagsverketOrganisations: { some: { brfId: { in: ids } } } },
            {
              externalSourceFindings: {
                some: { candidate: { brfId: { in: ids } } },
              },
            },
            { brfs: { some: { id: { in: ids } } } },
            { brfCandidates: { some: { linkedBrfId: { in: ids } } } },
          ],
        },
        select: { sourceId: true },
      }),
    ]);

  return [
    ...new Set(
      [
        ...viaDocumentProvenance.map((d) => d.sourceId),
        ...viaDocumentOrigin.map((s) => s.id),
        ...viaReferences.map((r) => r.sourceId),
      ].filter((x): x is string => typeof x === 'string'),
    ),
  ];
}

/**
 * Raderar exakt de angivna Source-raderna (och deras SourceReference via
 * cascade). Tom lista = ingen fråga alls. Filtrerar bort undefined/null
 * (BRF-068-regeln) så att ett enda ogiltigt element aldrig kan blockera
 * städningen av alla andra.
 */
export async function deleteSourcesByIds(
  prisma: PrismaService,
  sourceIds: readonly (string | null | undefined)[],
): Promise<number> {
  const ids = [
    ...new Set(
      sourceIds.filter(
        (x): x is string => typeof x === 'string' && x.length > 0,
      ),
    ),
  ];
  if (ids.length === 0) return 0;
  const res = await prisma.source.deleteMany({ where: { id: { in: ids } } });
  return res.count;
}
