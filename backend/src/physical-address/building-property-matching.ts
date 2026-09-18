/**
 * BRF-140 STEG 5/6 — deterministisk, ALDRIG gissande koppling mellan en
 * `PhysicalIdentity`s byggnader och dess fastigheter.
 *
 * Bakgrund (BRF-139s fynd, se docs/ARCHITECTURE.md `## BRF-139`): Byggnad
 * Direkt taggar en byggnad med REGISTERENHETENS objektidentitet
 * (`propertyObjectId`), medan en fastighets EGNA `objectId` normalt kommer
 * från Fastighetsindelnings egen per-yta-feature - två olika identifierare
 * som INTE kan antas vara lika. Den tidigare koden i
 * `physical-identity-persistence.service.ts` hade bara två nivåer (exakt
 * `objectId`-match, annars "exakt en fastighet ⇒ allt dit") - för en BRF med
 * 2+ fastigheter UTAN en exakt `objectId`-träff (den dokumenterade NORMEN,
 * inte undantaget - se BRF-139) matchades INGEN byggnad, och samtliga
 * byggnader tappades TYST vid skrivningen.
 *
 * Prioritetsordning (STEG 6), aldrig fuzzy, aldrig positionell:
 *
 *   1. Exakt `objectId`-träff (byggnadens `propertyObjectId` === fastighetens `objectId`).
 *   2. `registerenhetId`-träff: byggnadens `propertyObjectId` matchar EXAKT
 *      EN fastighets `registerenhetId` (en redan verifierad, stabil
 *      Lantmäteriet-identifierare som redan finns i resolver-kedjan, se
 *      `lantmateriet-property-lookup.ts`s `resolveChainCore()` - INGEN ny,
 *      påhittad nyckel).
 *   3. Konservativ fallback: exakt EN fastighet totalt i förslaget ⇒ ALLA
 *      återstående byggnader hör dit (entydigheten är bevisad av att det
 *      bara finns en möjlig destination).
 *
 * Funktionen returnerar ALLTID en fullständig tilldelningskarta (varje
 * fastighet får minst en tom lista) PLUS en lista över de byggnader som
 * INTE kunde kopplas entydigt efter samtliga tre nivåer - den GISSAR ALDRIG
 * för dessa. Det är ANROPARENS ansvar att avgöra om `unresolvedBuildingIds`
 * är acceptabelt (den äldre, toleranta skrivvägen noterar och fortsätter)
 * eller ska stoppa hela skrivningen (BRF-140s nya strikta review-approve-väg,
 * se `PhysicalIdentityMappingConflictError`) - denna modul tar aldrig själv
 * ställning till det.
 */

export interface BuildingMatchInput {
  objectId: string;
  propertyObjectId: string | null;
}

export interface PropertyMatchInput {
  objectId: string;
  /** BRF-140: Lantmäteriets registerenhets-ID, om känt vid upplösningstillfället - se moduldoc. */
  registerenhetId?: string | null;
}

export interface BuildingMatchResult {
  /** propertyObjectId → dess entydigt tilldelade byggnader (kan vara en tom lista). */
  assignments: ReadonlyMap<string, BuildingMatchInput[]>;
  /** Byggnader som INTE kunde kopplas entydigt till någon fastighet efter samtliga tre nivåer - aldrig gissade. */
  unresolvedBuildingIds: readonly string[];
}

export function matchBuildingsToProperties(
  properties: readonly PropertyMatchInput[],
  buildings: readonly BuildingMatchInput[],
): BuildingMatchResult {
  const assignments = new Map<string, BuildingMatchInput[]>();
  for (const p of properties) assignments.set(p.objectId, []);

  const unmatchedAfterExact: BuildingMatchInput[] = [];
  for (const b of buildings) {
    const exact = properties.find((p) => p.objectId === b.propertyObjectId);
    if (exact) {
      assignments.get(exact.objectId)!.push(b);
    } else {
      unmatchedAfterExact.push(b);
    }
  }

  if (unmatchedAfterExact.length === 0) {
    return { assignments, unresolvedBuildingIds: [] };
  }

  // Tier 3 (konservativ fallback): exakt en fastighet totalt - entydigheten
  // är bevisad, ingen gissning. Prövas FÖRE registerenhetId-nivån eftersom
  // den redan är den starkare, längre etablerade regeln (BRF-117D DEL 5) och
  // aldrig kan ge ett SÄMRE resultat än registerenhetId-matchning skulle.
  if (properties.length === 1) {
    assignments.get(properties[0].objectId)!.push(...unmatchedAfterExact);
    return { assignments, unresolvedBuildingIds: [] };
  }

  // Tier 2: registerenhetId - endast om EXAKT EN fastighet i HELA förslaget
  // bär den registerenhetId byggnaden pekar på. Delar två eller fler
  // fastigheter samma registerenhet (flera Fastighetsindelning-ytor för en
  // och samma registerenhet - ett genuint dataglapp, se moduldoc) kan denna
  // byggnad INTE kopplas entydigt.
  const stillUnmatched: BuildingMatchInput[] = [];
  for (const b of unmatchedAfterExact) {
    if (b.propertyObjectId === null) {
      stillUnmatched.push(b);
      continue;
    }
    const candidates = properties.filter(
      (p) => p.registerenhetId != null && p.registerenhetId === b.propertyObjectId,
    );
    if (candidates.length === 1) {
      assignments.get(candidates[0].objectId)!.push(b);
    } else {
      stillUnmatched.push(b);
    }
  }

  return {
    assignments,
    unresolvedBuildingIds: stillUnmatched.map((b) => b.objectId),
  };
}
