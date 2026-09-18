/**
 * BRF-140 STEG 18 — ren, testbar READ-ONLY-klassificering av om ett OPEN
 * STRUCTURAL_CHANGE-granskningsobjekt SANNOLIKT kan godkännas via
 * `PhysicalIdentityReviewService.approve()` utan att faktiskt försöka -
 * gör INGA skrivningar och INGA externa anrop. Används av en preflight-CLI
 * (`physical-identity-review-apply-readiness.cli.ts`) för att prioritera en
 * sharp pilot (STEG 19/20) mot fall som redan verkar `SAFE_TO_APPLY`, i
 * stället för att gissa eller försöka i blindo.
 *
 * Detta är EN, förenklad, konservativ förhandsbedömning - den FAKTISKA
 * `approve()`-transaktionen är alltid den auktoritativa sanningen (samma
 * matchning/validering, men körd LIVE, inuti en riktig transaktion). Ett
 * `SAFE_TO_APPLY`-resultat är alltså en indikation, inte en garanti - ett
 * samtidigt canonical-ändring mellan preview och ett faktiskt godkännande
 * kan fortfarande ge STALE/FINGERPRINT_MISMATCH vid själva försöket.
 */
import { PhysicalIdentity } from '../physical-identity-types';
import {
  matchBuildingsToProperties,
  type PropertyMatchInput,
} from '../building-property-matching';
import { validatePreWrite } from '../physical-identity-pre-write-validation';
import { computeIdentityFingerprint } from './physical-identity-review-fingerprint';

export type ApplyReadinessClassification =
  | 'SAFE_TO_APPLY'
  | 'AMBIGUOUS_MAPPING'
  | 'STALE'
  | 'PROPERTY_COUNT_DECREASED'
  | 'OTHER_BLOCKER';

export interface ApplyReadinessResult {
  classification: ApplyReadinessClassification;
  reason: string;
}

export function classifyApplyReadiness(
  liveCurrent: PhysicalIdentity,
  item: { currentFingerprint: string; proposedSnapshot: PhysicalIdentity },
): ApplyReadinessResult {
  const liveCurrentFingerprint = computeIdentityFingerprint(liveCurrent);
  if (liveCurrentFingerprint !== item.currentFingerprint) {
    return {
      classification: 'STALE',
      reason:
        'Canonical identitet har ändrats sedan granskningsobjektet skapades - ett godkännandeförsök skulle ge 409/STALE.',
    };
  }

  const proposed = item.proposedSnapshot;

  // BRF-140 STEG 18/19 (upptäckt EMPIRISKT mot LIVE data, INNAN någon sharp
  // approve gjordes) - ett förslag som MINSKAR antalet fastigheter jämfört
  // med den lagrade, LIVE canonical identiteten är EXAKT det mönster BRF-142
  // (2026-09-14) bevisade var 16/16 falska `PROPERTY_REMOVED`-fynd: en
  // ADRESS-baserad reverification kan strukturellt bara se fastigheten nåbar
  // från BRF:ens EN primäradress, ALDRIG sekundära fastigheter tillagda via
  // den additiva `addPropertyFromRegisterenhet()`-vägen (BRF-127) - roten är
  // fixad FRAMÅT (`reconcilePartialScopePropertySet()`, ny adressbaserad
  // reverification drabbas inte), men de 16 HISTORISKA granskningsobjekten
  // (skapade FÖRE den fixen) kvarstår medvetet OPEN med sina GAMLA,
  // felaktiga `proposedSnapshot`-värden. Tekniskt sett KAN ett sådant
  // förslag vara `matchBuildingsToProperties()`-entydigt (bara en fastighet
  // kvar ⇒ Tier 3 slår in trivialt) - men det vore en KATASTROFAL
  // degradering av redan verifierad multi-property-data att godkänna det.
  // ALDRIG klassificerat som SAFE_TO_APPLY - kräver alltid en mänsklig
  // KEEP_CURRENT-bedömning (eller en ny reverification-omkörning som
  // producerar ett korrekt, icke-krympande förslag).
  if (proposed.properties.length < liveCurrent.properties.length) {
    return {
      classification: 'PROPERTY_COUNT_DECREASED',
      reason: `Förslaget har FÄRRE fastigheter (${proposed.properties.length}) än den nuvarande, lagrade identiteten (${liveCurrent.properties.length}) - se BRF-142s dokumenterade falska PROPERTY_REMOVED-mönster. Godkänns ALDRIG automatiskt/via denna preflight - kräver mänsklig bedömning.`,
    };
  }

  const propertyInputs: PropertyMatchInput[] = proposed.properties.map(
    (p) => ({
      objectId: p.objectId,
      registerenhetId: p.registerenhetId ?? null,
    }),
  );
  const matchResult = matchBuildingsToProperties(
    propertyInputs,
    proposed.buildings.map((b) => ({
      objectId: b.objectId,
      propertyObjectId: b.propertyObjectId,
    })),
  );
  if (matchResult.unresolvedBuildingIds.length > 0) {
    return {
      classification: 'AMBIGUOUS_MAPPING',
      reason: `${matchResult.unresolvedBuildingIds.length} byggnad(er) kan inte kopplas entydigt till en av de ${proposed.properties.length} fastigheterna i förslaget.`,
    };
  }

  const issues = validatePreWrite(proposed);
  if (issues.length > 0) {
    return {
      classification: 'OTHER_BLOCKER',
      reason: issues.map((i) => i.message).join('; '),
    };
  }

  return {
    classification: 'SAFE_TO_APPLY',
    reason: 'Förslaget kan tillämpas utan kända hinder (preflight).',
  };
}
