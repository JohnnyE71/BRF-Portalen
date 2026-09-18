/**
 * BRF-140 STEG 8/10/11 — typade fel som låter en transaktionell apply-
 * sekvens (`PhysicalIdentityReviewService.approve()`) skilja MELLAN olika
 * rollback-orsaker EFTER att transaktionen redan rullats tillbaka, utan att
 * behöva parsa felmeddelande-strängar. Kastas INIFRÅN en Prisma-transaktions
 * callback (se `PhysicalIdentityPersistenceService.applyPreResolvedInTransaction()`)
 * - Prisma rullar tillbaka HELA transaktionen när callbacken kastar, oavsett feltyp.
 */
import type { PreWriteValidationIssue } from './physical-identity-pre-write-validation';

/**
 * Ett förslags byggnader kunde inte kopplas ENTYDIGT till en fastighet
 * (`matchBuildingsToProperties()` gav `AMBIGUOUS`). Kastas ENDAST i strikt
 * läge (den nya transaktionella review-approve-vägen) - de äldre,
 * automatiska skrivvägarna (BRF-131/132s vanliga `verifyAndPersist()`)
 * behåller sitt existerande, toleranta beteende (notera och fortsätt) för
 * att inte regressa redan säkra ATTRIBUTE_ENRICHMENT-flöden (STEG 16).
 */
export class PhysicalIdentityMappingConflictError extends Error {
  readonly code = 'MAPPING_CONFLICT' as const;
  constructor(
    readonly unresolvedBuildingIds: readonly string[],
    message: string,
  ) {
    super(message);
    this.name = 'PhysicalIdentityMappingConflictError';
  }
}

/**
 * Det persisterade (men, tack vare STEG 8/9, ROLLBACKADE) resultatets
 * fingeravtryck matchade inte det föreslagna. Skiljs från ett generellt
 * `APPLY_FAILED` för tydligare audit-diagnostik (STEG 11).
 */
export class PhysicalIdentityFingerprintMismatchError extends Error {
  readonly code = 'FINGERPRINT_MISMATCH' as const;
  constructor(
    readonly expectedFingerprint: string,
    readonly actualFingerprint: string,
  ) {
    super(
      `Det tillämpade resultatets fingeravtryck (${actualFingerprint}) matchade inte det föreslagna (${expectedFingerprint}).`,
    );
    this.name = 'PhysicalIdentityFingerprintMismatchError';
  }
}

/**
 * BRF-140 STEG 7 — förslaget självt (oberoende av byggnadsmatchningen) är
 * strukturellt ogiltigt (se `physical-identity-pre-write-validation.ts` för
 * de tre kontrollerna). Kastas ENDAST i strikt läge, FÖRE första `create()`.
 */
export class PhysicalIdentityPreWriteValidationError extends Error {
  readonly code = 'PRE_WRITE_VALIDATION_FAILED' as const;
  constructor(readonly issues: readonly PreWriteValidationIssue[]) {
    super(
      `Pre-write-validering misslyckades: ${issues.map((i) => i.message).join('; ')}`,
    );
    this.name = 'PhysicalIdentityPreWriteValidationError';
  }
}
