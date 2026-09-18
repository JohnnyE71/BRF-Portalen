/**
 * BRF-025C DEL 2/3/4: deterministisk, regelbaserad matchning mellan ett
 * TV-/bredbandsfynd och BRF:ens redan registrerade `AgreementService`-rader.
 * INGEN AI/fuzzy-matchning (sprintuppdraget uttryckligen: "Bygg inte en
 * AI-baserad fuzzy matcher") - varje matchning kan förklaras med en enkel,
 * läsbar lista av skäl. Ren funktion, ingen databasåtkomst - se
 * tv-broadband-extraction.service.ts för den batchade hämtningen.
 *
 * DEL 4 (kritiskt): denna modul FÖRESLÅR bara - den kopplar ALDRIG något
 * automatiskt. Ett `NONE`-resultat exkluderas helt (inte en kandidat), men
 * även ett `EXACT`-resultat kräver alltid ett explicit mänskligt klick i
 * approve-steget.
 */

import { ServiceType } from '../../generated/prisma/client';
import { ProposedFields } from './tv-broadband-field-proposal';

export const MATCH_STRENGTHS = ['EXACT', 'LIKELY', 'WEAK', 'NONE'] as const;
export type MatchStrength = (typeof MATCH_STRENGTHS)[number];

export interface MatchableService {
  id: string;
  agreementId: string;
  serviceType: ServiceType;
  supplierId: string | null;
  supplierName: string | null;
  validFrom: Date;
  validTo: Date | null;
}

export interface MatchInput {
  proposedServiceType: ServiceType | undefined;
  /** Redan matchad leverantör (DEL 26 i BRF-025B: `identifiedSupplier`, exakt namn-/aliasträff) - starkare signal än den råa textkandidaten. */
  identifiedSupplierId: string | null;
  identifiedSupplierName: string | null;
  supplierNameCandidate: string | undefined;
  /** Årsredovisningens räkenskapsår (om känt) - används ENDAST för att avgöra periodöverlapp, aldrig för att gissa ett exakt datum. */
  documentFiscalYear: number | null;
}

export interface ServiceMatchCandidate {
  agreementServiceId: string;
  agreementId: string;
  serviceType: ServiceType;
  strength: MatchStrength;
  /** Läsbara, konkreta skäl - visas rakt av i granskningsvyn (DEL 3: "varje match ska kunna förklara varför den föreslogs"). */
  reasons: string[];
}

function namesMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.trim().toLocaleLowerCase('sv-SE') === b.trim().toLocaleLowerCase('sv-SE')
  );
}

/** DEL 2: räkenskapsåret tolkas som helåret [1 jan, 31 dec] - en grov men ärlig approximation, aldrig ett gissat exakt datum. */
function fiscalYearOverlapsValidity(
  fiscalYear: number,
  validFrom: Date,
  validTo: Date | null,
): boolean {
  const yearStart = new Date(Date.UTC(fiscalYear, 0, 1));
  const yearEnd = new Date(Date.UTC(fiscalYear, 11, 31, 23, 59, 59));
  if (validTo && validTo < yearStart) return false;
  if (validFrom > yearEnd) return false;
  return true;
}

/**
 * DEL 2/3: matchar EN kandidattjänst mot ett fynd. Returnerar `null` om
 * kandidaten ska UTESLUTAS helt (motstridig, känd tjänstetyp - t.ex. ett
 * rent TV-fynd föreslås aldrig mot en BROADBAND-tjänst) eller om ingen
 * signal alls träffade (styrka NONE).
 */
export function matchCandidate(
  input: MatchInput,
  service: MatchableService,
): ServiceMatchCandidate | null {
  // DEL 2: en KÄND, motstridig tjänstetyp utesluter kandidaten helt - ett
  // TV-fynd ska aldrig föreslås mot en registrerad BROADBAND-tjänst.
  if (
    input.proposedServiceType &&
    input.proposedServiceType !== service.serviceType
  ) {
    return null;
  }
  const hasServiceTypeMatch = input.proposedServiceType === service.serviceType;

  const findingSupplierName =
    input.identifiedSupplierName ?? input.supplierNameCandidate ?? null;
  const hasSupplierIdMatch =
    !!input.identifiedSupplierId &&
    input.identifiedSupplierId === service.supplierId;
  const hasSupplierNameMatch =
    !hasSupplierIdMatch &&
    namesMatch(findingSupplierName, service.supplierName);
  const hasSupplierMatch = hasSupplierIdMatch || hasSupplierNameMatch;

  const hasPeriodOverlap =
    input.documentFiscalYear !== null &&
    fiscalYearOverlapsValidity(
      input.documentFiscalYear,
      service.validFrom,
      service.validTo,
    );

  const reasons: string[] = [];
  if (hasServiceTypeMatch) {
    reasons.push(
      `Samma tjänstetyp (${service.serviceType === 'TV' ? 'TV' : 'Bredband'}).`,
    );
  }
  if (hasSupplierMatch && service.supplierName) {
    reasons.push(
      hasSupplierIdMatch
        ? `Samma leverantör (${service.supplierName}) - redan säkert identifierad.`
        : `Leverantörsnamnet i fyndet matchar tjänstens leverantör (${service.supplierName}).`,
    );
  }
  if (hasPeriodOverlap) {
    reasons.push(
      `Årsredovisningens räkenskapsår (${input.documentFiscalYear}) ligger inom tjänstens giltighetsperiod.`,
    );
  }

  if (reasons.length === 0) return null; // DEL 2: ingen signal alls -> ingen kandidat, inte NONE i listan.

  let strength: MatchStrength;
  if (hasServiceTypeMatch && hasSupplierMatch) {
    strength = 'EXACT';
  } else if (hasServiceTypeMatch && hasPeriodOverlap) {
    strength = 'LIKELY';
  } else if (hasServiceTypeMatch || hasSupplierMatch) {
    strength = 'WEAK';
  } else {
    // Endast periodöverlapp, varken tjänstetyp eller leverantör kända/matchande - för svagt för att ens visa.
    return null;
  }

  return {
    agreementServiceId: service.id,
    agreementId: service.agreementId,
    serviceType: service.serviceType,
    strength,
    reasons,
  };
}

const STRENGTH_RANK: Record<MatchStrength, number> = {
  EXACT: 3,
  LIKELY: 2,
  WEAK: 1,
  NONE: 0,
};

/** DEL 2: samtliga kandidater för ett fynd, starkaste först. */
export function findMatchCandidates(
  input: MatchInput,
  services: MatchableService[],
): ServiceMatchCandidate[] {
  return services
    .map((s) => matchCandidate(input, s))
    .filter((c): c is ServiceMatchCandidate => c !== null)
    .sort((a, b) => STRENGTH_RANK[b.strength] - STRENGTH_RANK[a.strength]);
}

export function matchInputFromProposedFields(
  proposedFields: ProposedFields,
  identifiedSupplierId: string | null,
  identifiedSupplierName: string | null,
  documentFiscalYear: number | null,
): MatchInput {
  return {
    proposedServiceType: proposedFields.serviceType,
    identifiedSupplierId,
    identifiedSupplierName,
    supplierNameCandidate: proposedFields.supplierNameCandidate,
    documentFiscalYear,
  };
}
