/**
 * BRF-131 — ren, testbar kärna (inga Prisma-/Nest-beroenden) för kontrollerad
 * omverifiering av redan VERIFIED fysiska identiteter, i syfte att fylla i
 * BRF-130s nya byggnads-/fastighetsattribut (`isMainBuilding`/
 * `constructionYear`/fastighetscentroid) på identiteter som verifierades
 * INNAN de attributen fanns.
 *
 * Separerar tre skilda begrepp (samma princip som CLAUDE.md redan kräver för
 * BRF-129s undantagsflöde, "Tre skilda beslutslager får aldrig
 * sammanblandas"):
 *   1. ELIGIBILITY (`hasMissingBrf130Attributes()`) - är denna identitet
 *      överhuvudtaget en kandidat?
 *   2. CHANGE CLASSIFICATION (`classifyReverification()`) - vad skulle en NY
 *      live-upplösning FAKTISKT ändra jämfört med den lagrade identiteten?
 *   3. SAFE PERSISTENCE POLICY (`shouldApply()`) - får just DENNA
 *      klassificering skrivas i ett skarpt körläge?
 */
import {
  PhysicalIdentity,
  PhysicalIdentityBuilding,
  PhysicalIdentityProperty,
} from '../physical-identity-types';
import { getPhysicalIdentityVerificationMode } from '../physical-identity-verification-mode';

/**
 * BRF-131 STEG 8 (pilotupptäckt) — `PhysicalIdentityService.resolve()`
 * (`this.resolver` i tjänsten) gör ALLTID en ADRESS-först live-upplösning
 * (BRF-117A/B). En identitet som ursprungligen verifierades via den ANDRA,
 * registerenhet-baserade vägen (`verifyAndPersistFromRegisterenhet()` -
 * BRF-125/127/129s fastighetsbeteckning-recovery, `addressSource ===
 * "Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)"`) har
 * INGEN garanterat upplösningsbar fysisk adress att slå upp på nytt - ett
 * adress-först-omförsök ger då korrekt, men VILSELEDANDE, `UNRESOLVED`
 * (feltolkat som IDENTITY_CONFLICT om det inte fångas separat här).
 *
 * Bekräftat empiriskt under STEG 10s pilot-dry-run (Jakten/Matrosen/Norra
 * Liden 5-23 - samtliga registerenhet-verifierade - gav alla tre `UNRESOLVED`
 * vid ett adressbaserat omförsök, trots att identiteten är helt korrekt).
 * BRF-131 stödjer DÄRFÖR ännu bara omverifiering av adress-verifierade
 * identiteter - registerenhet-verifierade hoppas över med en tydlig,
 * ärlig anledning (`SKIPPED`, aldrig `IDENTITY_CONFLICT`).
 *
 * BRF-132: den register-unit-baserade reverification-vägen som saknades här
 * finns nu (`../register-unit-reverification/`) - denna funktion delegerar
 * sedan dess till den delade, canonical `getPhysicalIdentityVerificationMode()`
 * (`../physical-identity-verification-mode.ts`) i stället för att jämföra
 * `addressSource` själv. INGEN beteendeförändring - exakt samma två kända
 * källsträngar, exakt samma UNKNOWN-fallback.
 */
export function isAddressBasedVerification(
  identity: PhysicalIdentity,
): boolean {
  return getPhysicalIdentityVerificationMode(identity) === 'ADDRESS_BASED';
}

/**
 * STEG 1 — en VERIFIED identitet är en kandidat om NÅGON fastighet saknar en
 * centroid, ELLER någon byggnad helt saknar samtliga BRF-130-attribut
 * (huvudbyggnad OCH byggår OCH centroid). Gissar aldrig: en identitet som
 * INTE är VERIFIED (CONFLICT/CANDIDATE/UNRESOLVED) är ALDRIG en kandidat,
 * oavsett vad dess (i så fall tomma) properties/buildings råkar innehålla.
 */
export function hasMissingBrf130Attributes(
  identity: PhysicalIdentity,
): boolean {
  if (identity.status !== 'VERIFIED') return false;
  const missingPropertyCentroid = identity.properties.some(
    (p) => p.centroid == null,
  );
  const missingBuildingAttributes = identity.buildings.some(
    (b) =>
      b.isMainBuilding == null &&
      b.constructionYear == null &&
      b.centroid == null,
  );
  return missingPropertyCentroid || missingBuildingAttributes;
}

export type ReverificationChangeClassification =
  | 'NO_CHANGE'
  | 'ATTRIBUTE_ENRICHMENT'
  | 'STRUCTURAL_CHANGE'
  | 'IDENTITY_CONFLICT'
  | 'SOURCE_UNAVAILABLE'
  | 'ERROR';

export interface ReverificationClassificationResult {
  classification: ReverificationChangeClassification;
  reason: string;
}

function idSet(items: readonly { objectId: string }[]): Set<string> {
  return new Set(items.map((i) => i.objectId));
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function disjoint(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const x of a) if (b.has(x)) return false;
  return true;
}

function sameCoordinate(
  a: { lat: number; lng: number } | null,
  b: { lat: number; lng: number } | null,
): boolean {
  if (a == null || b == null) return a === b;
  return a.lat === b.lat && a.lng === b.lng;
}

/**
 * BRF-142 — säkerhetsregel: "Frånvaro av återupptäckt är inte negativ
 * evidens." (BRF-141 STEG 3/9, empiriskt bevisat mot 16 verkliga fall.)
 *
 * `PhysicalIdentityService.resolve()` (den ADRESSBASERADE vägen, BRF-117A/B)
 * är STRUKTURELLT aldrig authoritative för en BRF:s HELA fastighetsmängd -
 * den kan bara någonsin återupptäcka fastigheten/fastigheterna som är
 * nåbara från BRF:ens EN primäradress. En multi-property-BRF vars
 * sekundära fastigheter tillkom via den separata, additiva
 * `addPropertyFromRegisterenhet()`-vägen (BRF-127) har DÄRFÖR per
 * definition minst en fastighet som denna resolver ALDRIG kan
 * återupptäcka, oavsett om den fortfarande är en giltig, oförändrad del av
 * BRF:ens fysiska identitet. Utan denna reconciliation tolkade
 * `classifyReverification()`s exakta mängdjämförelse (`sameSet()`) en sådan
 * "ej återupptäckt" fastighet som BORTTAGEN - BRF-141 bevisade att detta
 * var den FAKTISKA förklaringen till samtliga 16 undersökta
 * `PROPERTY_REMOVED`-granskningsfall (0 var en genuin fysisk förändring).
 *
 * Appliceras ENDAST av den ADRESSBASERADE reverification-tjänsten
 * (`PhysicalIdentityReverificationService`). Den registerenhetsbaserade
 * vägen (`resolveRegisterUnitBased()`) slår ALLTID upp SAMTLIGA kända
 * registerenheter för en BRF (härlett ur `PropertyDesignationLookup`s
 * fullständiga historik) - den ÄR authoritative för sin fulla, kända mängd
 * och ska ALDRIG genomgå denna reconciliation (ingen känd `PROPERTY_REMOVED`
 * förekom någonsin i den vägen - BRF-141).
 *
 * Medvetet KONSERVATIV, ingen generell union-logik:
 *   - Reconciliation sker ENDAST när `fresh` (VERIFIED) och `old` delar
 *     MINST EN fastighets-objektidentitet (`!disjoint()`, samma villkor
 *     `classifyReverification()` redan använder för att skilja en genuin
 *     IDENTITY_CONFLICT från en STRUCTURAL_CHANGE) OCH `old` har minst en
 *     fastighet som INTE finns i `fresh`. Detta gate är medvetet identiskt
 *     med `classifyReverification()`s eget disjoint-villkor - en HELT
 *     disjunkt `fresh` (ingen delad fastighet alls, t.ex. en helt främmande
 *     träff) rör denna funktion ALDRIG, så den redan existerande, striktare
 *     IDENTITY_CONFLICT-semantiken för det fallet förblir helt oförändrad
 *     (STOP-KRITERIUM: "fixen får inte bryta IDENTITY_CONFLICT-semantik").
 *   - När villkoret är uppfyllt läggs ENDAST de fastigheter (och deras egna
 *     byggnader) som fanns i `old` men saknas i `fresh` tillbaka
 *     OFÖRÄNDRADE. En eventuell FRÄMMANDE fastighet som `fresh` DESSUTOM
 *     innehåller (utöver den delade) rörs ALDRIG - den följer med i det
 *     sammanslagna resultatet precis som `fresh` angav den, så att
 *     `classifyReverification()`s befintliga "ny fastighet tillkommer ⇒
 *     STRUCTURAL_CHANGE"-logik även fortsättningsvis fångar och granskar
 *     den (BRF-141 STEG 9: en främmande fastighet får ALDRIG tyst
 *     merge:as in som om den vore bekräftad).
 *   - Ingen authoritative väg för att bevisa en GENUIN borttagning av en
 *     additivt tillagd fastighet finns idag för DEN ADRESSBASERADE vägen -
 *     dokumenterat, medvetet inte uppfunnet i denna sprint (se CLAUDE.md
 *     `## Fysisk identitet`). Den registerenhetsbaserade vägen förblir
 *     authoritative för sin egen, fulla kända mängd och genomgår aldrig
 *     denna reconciliation - en genuin borttagen registerenhet upptäcks
 *     där precis som förut.
 */
export function reconcilePartialScopePropertySet(
  old: PhysicalIdentity,
  fresh: PhysicalIdentity,
): PhysicalIdentity {
  if (old.status !== 'VERIFIED' || fresh.status !== 'VERIFIED') return fresh;

  const oldPropertyIds = idSet(old.properties);
  const freshPropertyIds = idSet(fresh.properties);

  const notRediscovered = old.properties.filter(
    (p) => !freshPropertyIds.has(p.objectId),
  );
  if (notRediscovered.length === 0) return fresh;
  if (disjoint(oldPropertyIds, freshPropertyIds)) return fresh;

  const notRediscoveredIds = idSet(notRediscovered);
  const notRediscoveredBuildings = old.buildings.filter(
    (b) =>
      b.propertyObjectId != null && notRediscoveredIds.has(b.propertyObjectId),
  );

  const mergedProperties = [...fresh.properties, ...notRediscovered];
  const mergedBuildings = [...fresh.buildings, ...notRediscoveredBuildings];
  const mergedAddresses = mergedProperties.flatMap((p) => p.addresses);

  return {
    ...fresh,
    properties: mergedProperties,
    buildings: mergedBuildings,
    addresses: mergedAddresses,
    primaryAddress:
      mergedAddresses.find((a) => a.isPrimary) ?? fresh.primaryAddress,
    notes: [
      ...fresh.notes,
      `BRF-142: ${notRediscovered.length} sedan tidigare verifierad(e) fastighet(er) (${notRediscovered
        .map((p) => p.designation ?? p.objectId)
        .join(
          ', ',
        )}) återupptäcktes inte av denna adressbaserade omkontroll - behållna oförändrade (frånvaro av återupptäckt är inte negativ evidens).`,
    ],
  };
}

/**
 * STEG 3 — jämför den redan LAGRADE identiteten mot en FÄRSK live-upplösning
 * och klassificerar skillnaden. Ren funktion: tar redan färdiga
 * `PhysicalIdentity`-objekt, gör inga anrop själv.
 *
 * Regeln är AVSIKTLIGT konservativ: en REVIDERING av ett redan känt värde
 * (t.ex. ett byggår som ändras från ett tal till ett ANNAT tal) räknas ALDRIG
 * som en ofarlig "enrichment" - bara en övergång från okänt (`null`) till
 * känt räknas så. Allt annat som skiljer sig klassificeras som
 * STRUCTURAL_CHANGE eller IDENTITY_CONFLICT, aldrig auto-applicerat.
 */
export function classifyReverification(
  old: PhysicalIdentity,
  fresh: PhysicalIdentity | null,
  checkError: string | null,
): ReverificationClassificationResult {
  if (checkError) {
    return { classification: 'ERROR', reason: checkError };
  }
  if (!fresh) {
    return {
      classification: 'SOURCE_UNAVAILABLE',
      reason:
        'Live-upplösningen gav inget resultat (Lantmäteriet-kedjan är sannolikt inte aktiverad/tillgänglig).',
    };
  }
  if (fresh.status === 'CONFLICT') {
    return {
      classification: 'IDENTITY_CONFLICT',
      reason:
        'En ny live-upplösning gav CONFLICT - kräver mänsklig granskning, aldrig auto-applicerat.',
    };
  }
  if (fresh.status !== 'VERIFIED') {
    return {
      classification: 'IDENTITY_CONFLICT',
      reason: `En ny live-upplösning gav ${fresh.status} i stället för VERIFIED - det centrala degraderingsskyddet skulle blockera en skrivning här under alla omständigheter.`,
    };
  }

  const oldPropertyIds = idSet(old.properties);
  const newPropertyIds = idSet(fresh.properties);
  const oldBuildingIds = idSet(old.buildings);
  const newBuildingIds = idSet(fresh.buildings);

  if (oldPropertyIds.size > 0 && disjoint(oldPropertyIds, newPropertyIds)) {
    return {
      classification: 'IDENTITY_CONFLICT',
      reason:
        'De nya fastigheterna delar ingen enda objektidentitet med den tidigare verifierade identiteten - fysisk adress motsäger tidigare verifierad identitet.',
    };
  }
  if (
    !sameSet(oldPropertyIds, newPropertyIds) ||
    !sameSet(oldBuildingIds, newBuildingIds)
  ) {
    return {
      classification: 'STRUCTURAL_CHANGE',
      reason:
        'Uppsättningen fastigheter och/eller byggnader har ändrats (tillkommit/försvunnit) - kräver granskning innan skrivning.',
    };
  }

  let hasEnrichment = false;
  let revisionReason: string | null = null;

  const oldBuildingsById = new Map<string, PhysicalIdentityBuilding>(
    old.buildings.map((b) => [b.objectId, b]),
  );
  for (const nb of fresh.buildings) {
    const ob = oldBuildingsById.get(nb.objectId);
    if (!ob) continue;
    if (ob.isMainBuilding == null && nb.isMainBuilding != null)
      hasEnrichment = true;
    else if (
      ob.isMainBuilding != null &&
      nb.isMainBuilding != null &&
      ob.isMainBuilding !== nb.isMainBuilding
    ) {
      revisionReason = `Byggnad ${nb.objectId}s huvudbyggnad-fält har ändrats från ett känt värde till ett annat.`;
    }
    if (ob.constructionYear == null && nb.constructionYear != null)
      hasEnrichment = true;
    else if (
      ob.constructionYear != null &&
      nb.constructionYear != null &&
      ob.constructionYear !== nb.constructionYear
    ) {
      revisionReason = `Byggnad ${nb.objectId}s byggår har ändrats från ett känt värde till ett annat.`;
    }
    if (!sameCoordinate(ob.centroid, nb.centroid)) {
      if (ob.centroid == null) hasEnrichment = true;
      else revisionReason = `Byggnad ${nb.objectId}s centroid har ändrats.`;
    }
  }

  const oldPropertiesById = new Map<string, PhysicalIdentityProperty>(
    old.properties.map((p) => [p.objectId, p]),
  );
  for (const np of fresh.properties) {
    const op = oldPropertiesById.get(np.objectId);
    if (!op) continue;
    if (!sameCoordinate(op.centroid, np.centroid)) {
      if (op.centroid == null) hasEnrichment = true;
      else revisionReason = `Fastighet ${np.objectId}s centroid har ändrats.`;
    }
  }

  if (revisionReason) {
    return { classification: 'STRUCTURAL_CHANGE', reason: revisionReason };
  }
  if (hasEnrichment) {
    return {
      classification: 'ATTRIBUTE_ENRICHMENT',
      reason:
        'Ett eller flera BRF-130-attribut (huvudbyggnad/byggår/centroid) saknades tidigare och är nu kända - ingen tidigare känd uppgift ändras.',
    };
  }
  return {
    classification: 'NO_CHANGE',
    reason: 'Ingen skillnad mot den redan lagrade identiteten.',
  };
}

/**
 * STEG 4 — den enda platsen som avgör om en klassificering FÅR skrivas i ett
 * skarpt körläge. `NO_CHANGE` skrivs medvetet INTE (undviker onödig
 * canonical rewrite, sprintuppdragets egen instruktion) - `applied` blir då
 * alltid `false` även i skarpt läge.
 */
export function shouldApply(
  classification: ReverificationChangeClassification,
): boolean {
  return classification === 'ATTRIBUTE_ENRICHMENT';
}
