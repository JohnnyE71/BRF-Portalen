/**
 * BRF-133 — ren, testbar kärna (inga Prisma-/Nest-beroenden) för fingerprint-
 * och reviewVersion-beräkning i granskningskön för blockerade reverification-
 * fynd (STRUCTURAL_CHANGE/IDENTITY_CONFLICT från BRF-131/132).
 *
 * Samma princip som BRF-129s `computeExceptionReviewVersion()`/BRF-114s
 * `computeReviewVersion()`: en deterministisk hash över exakt det tillstånd
 * en operatör faktiskt bedömde. Ett beslut skickas ALLTID med den
 * `reviewVersion` klienten senast såg (STEG 4) - avviker den från en färskt
 * omräknad version vid beslutsögonblicket har canonical data hunnit ändras
 * sedan granskningsobjektet skapades, och skrivningen avvisas (aldrig en
 * tyst, blind apply mot en inaktuell snapshot).
 */
import { createHash } from 'crypto';
import { PhysicalIdentity } from '../physical-identity-types';
import { matchBuildingsToProperties } from '../building-property-matching';

/**
 * Fångar exakt de fält som är MENINGSFULLA för att avgöra om en identitet
 * "har ändrats" ur ett granskningsperspektiv - status, fastigheter (id/
 * beteckning/kommun/centroid/area), byggnader (id/fastighetskoppling/
 * huvudbyggnad/byggår/centroid), adresser (id/gata/postnr/ort/primär).
 * UTESLUTER medvetet: rå geometri (för voluminöst, redan uttryckt via
 * centroid för fingerprint-syfte), `notes`/`provenance.resolvedAt` (volatila
 * fält som ändras vid VARJE kontroll oavsett om något sakligt förändrats -
 * att inkludera dem skulle göra fingerprinten praktiskt taget aldrig stabil,
 * vilket skulle bryta dedupe/stale-detection helt).
 */
export function computeIdentityFingerprint(identity: PhysicalIdentity): string {
  const properties = [...identity.properties]
    .map((p) => ({
      objectId: p.objectId,
      designation: p.designation,
      municipality: p.municipality,
      centroid: p.centroid,
      arealSqm: p.arealSqm,
    }))
    .sort((a, b) => a.objectId.localeCompare(b.objectId));

  // BRF-140: `building.propertyObjectId` är RÅ DATA från Lantmäteriet (kan
  // vara en registerenhetId, en per-yta-featureid, eller något helt annat -
  // se `building-property-matching.ts`s moduldoc) - INTE nödvändigtvis samma
  // sträng som den fastighet byggnaden faktiskt hör till. En identitet LÄST
  // TILLBAKA från lagring (`toPhysicalIdentity()`) rapporterar alltid den
  // FAKTISKA, FK-baserade fastighetskopplingen (fastighetens egen `objectId`)
  // - en identitet som ALDRIG passerat persistens (t.ex. ett nyss föreslaget
  // reverification-fynd) rapporterar fortfarande den RÅA relationen. Utan
  // denna normalisering skulle två SAKLIGT identiska identiteter (samma
  // byggnad hör till samma fastighet) kunna få OLIKA fingeravtryck beroende
  // på VILKEN av de två representationerna som råkade användas - vilket
  // skulle bryta post-write-verifieringen (STEG 9) för alla Tier 2
  // (registerenhetId-baserade) multi-property-matchningar. Normaliseringen
  // är IDEMPOTENT (en redan FK-baserad identitet matchar exakt via Tier 1
  // och ändras inte) och GISSAR ALDRIG - en byggnad som förblir olöst
  // (`unresolvedBuildingIds`) behåller sitt RÅA `propertyObjectId` oförändrat.
  const matchResult = matchBuildingsToProperties(
    identity.properties.map((p) => ({
      objectId: p.objectId,
      registerenhetId: p.registerenhetId ?? null,
    })),
    identity.buildings.map((b) => ({
      objectId: b.objectId,
      propertyObjectId: b.propertyObjectId,
    })),
  );
  const canonicalPropertyIdByBuildingId = new Map<string, string>();
  for (const [propertyObjectId, assigned] of matchResult.assignments) {
    for (const b of assigned) {
      canonicalPropertyIdByBuildingId.set(b.objectId, propertyObjectId);
    }
  }

  const buildings = [...identity.buildings]
    .map((b) => ({
      objectId: b.objectId,
      propertyObjectId:
        canonicalPropertyIdByBuildingId.get(b.objectId) ?? b.propertyObjectId,
      isMainBuilding: b.isMainBuilding,
      constructionYear: b.constructionYear,
      centroid: b.centroid,
    }))
    .sort((a, b) => a.objectId.localeCompare(b.objectId));
  const addresses = [...identity.addresses]
    .map((a) => ({
      objectId: a.objectId,
      street: a.street,
      postalCode: a.postalCode,
      city: a.city,
      isPrimary: a.isPrimary,
    }))
    .sort((a, b) => (a.objectId ?? '').localeCompare(b.objectId ?? ''));

  const canonical = JSON.stringify({
    status: identity.status,
    properties,
    buildings,
    addresses,
    addressSource: identity.provenance.addressSource,
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

export interface ReviewVersionInput {
  currentFingerprint: string;
  proposedFingerprint: string;
  classification: 'STRUCTURAL_CHANGE' | 'IDENTITY_CONFLICT';
  status: string;
}

/**
 * STEG 4 — reviewVersion-token. Ändras om ANTINGEN fingerprinten ändras
 * (canonical data hunnit ändras, eller en ny körning gav ett annat förslag)
 * ELLER statusen ändras (t.ex. ett samtidigt beslut av en annan operatör
 * flyttade objektet från OPEN till APPROVED innan detta försök hann skickas).
 */
export function computeReviewVersion(input: ReviewVersionInput): string {
  return createHash('sha256')
    .update(
      [
        input.currentFingerprint,
        input.proposedFingerprint,
        input.classification,
        input.status,
      ].join('|'),
    )
    .digest('hex')
    .slice(0, 24);
}
