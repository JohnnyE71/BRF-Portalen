/**
 * BRF-140 STEG 7 — ren, testbar pre-write-validering för den STRIKTA
 * (transaktionella review-approve-) skrivvägen. Körs EFTER byggnad→fastighet-
 * matchningen (`matchBuildingsToProperties()`, som redan hanterar STEG 6's
 * tvetydiga-koppling-fall) men FÖRE första `create()` - dessa kontroller är
 * oberoende av matchningsresultatet, de gäller formen på FÖRSLAGET SJÄLVT.
 *
 * Avsiktligt INTE inkopplad i det TOLERANTA läget (alla befintliga anropare
 * - `verifyAndPersist()`/`verifyAndPersistFromRegisterenhet()`/
 * `applyPreResolved()`) - STEG 16 kräver att deras beteende förblir
 * OFÖRÄNDRAT. Ett förslag som redan idag passerar genom dem utan att någon
 * av dessa situationer observerats ska inte plötsligt börja blockeras där.
 */
import { PhysicalIdentity } from './physical-identity-types';

export type PreWriteValidationIssueCode =
  | 'DUPLICATE_PROPERTY_ID'
  | 'AMBIGUOUS_MAIN_BUILDING'
  | 'MISSING_PROVENANCE';

export interface PreWriteValidationIssue {
  code: PreWriteValidationIssueCode;
  message: string;
}

/**
 * (1) Dubbla canonical fastighets-id i samma förslag - `BrfProperty` har en
 *     `@@unique([physicalAddressId, lantmaterietObjectId])`-constraint, så
 *     detta SKULLE ändå stoppas av databasen (och därmed rulla tillbaka
 *     transaktionen), men som ett rått, otypat Prisma P2002-fel efter ett
 *     redan påbörjat skrivförsök - fångas hellre explicit, FÖRE någon
 *     skrivning, för en tydlig audit-diagnostik.
 * (2) Mer än en byggnad flaggad `isMainBuilding=true` för SAMMA fastighet -
 *     strukturellt tvetydigt (BRF-130s UI-regel `selectPrimaryBuilding()`
 *     kräver redan att fältet pekar ut EXAKT EN bland 2+ byggnader för att
 *     inte falla tillbaka till `null` - en skrivning som redan vid
 *     ursprunget är tvetydig ska inte tystas ner till en godtycklig "första
 *     vinner"-persistering).
 * (3) Obligatorisk proveniens - ett VERIFIED-resultat med minst en fastighet
 *     MÅSTE ange varifrån adressen kom (`provenance.addressSource`) - en
 *     saknad proveniens vore en spårbarhetslucka (CLAUDE.md §11/§13: evidens/
 *     källkopplingar ska alltid vara verifierbara).
 */
export function validatePreWrite(
  identity: PhysicalIdentity,
): PreWriteValidationIssue[] {
  const issues: PreWriteValidationIssue[] = [];

  const seenPropertyIds = new Set<string>();
  for (const p of identity.properties) {
    if (p.objectId === null) continue;
    if (seenPropertyIds.has(p.objectId)) {
      issues.push({
        code: 'DUPLICATE_PROPERTY_ID',
        message: `Fastighets-id "${p.objectId}" förekommer flera gånger i förslaget.`,
      });
    }
    seenPropertyIds.add(p.objectId);
  }

  const mainBuildingCountByProperty = new Map<string, number>();
  for (const b of identity.buildings) {
    if (!b.isMainBuilding) continue;
    const key = b.propertyObjectId ?? '(okopplad)';
    mainBuildingCountByProperty.set(
      key,
      (mainBuildingCountByProperty.get(key) ?? 0) + 1,
    );
  }
  for (const [propertyObjectId, count] of mainBuildingCountByProperty) {
    if (count > 1) {
      issues.push({
        code: 'AMBIGUOUS_MAIN_BUILDING',
        message: `Fastighet "${propertyObjectId}" har ${count} byggnader flaggade som huvudbyggnad - endast en tillåts.`,
      });
    }
  }

  if (identity.status === 'VERIFIED' && identity.properties.length > 0) {
    if (!identity.provenance.addressSource) {
      issues.push({
        code: 'MISSING_PROVENANCE',
        message:
          'Förslaget saknar addressSource (proveniens) trots status VERIFIED med minst en fastighet.',
      });
    }
  }

  return issues;
}
