import { Prisma } from '../../generated/prisma/client';
import { computeAgreementStatus } from './agreement-status';
import { computeDerivedPrices, DerivedPrice } from './price-calculation';

// ---------------------------------------------------------------------------
// Prisma include-former - EN plats som definierar exakt vilken nästlad data
// vi hämtar, så mapper-funktionerna nedan alltid får det de förväntar sig.
// ---------------------------------------------------------------------------

export const PRICE_RECORD_INCLUDE = {
  calculationBases: true,
} satisfies Prisma.PriceRecordInclude;

export const FIELD_EVIDENCE_INCLUDE = {
  sourceReference: { include: { source: { include: { document: true } } } },
  createdBy: true,
} satisfies Prisma.AgreementFieldEvidenceInclude;

export const SERVICE_FIELD_EVIDENCE_INCLUDE = {
  sourceReference: { include: { source: { include: { document: true } } } },
  createdBy: true,
  valueSupplier: true,
} satisfies Prisma.AgreementServiceFieldEvidenceInclude;

export const AGREEMENT_SERVICE_INCLUDE = {
  supplier: true,
  priceRecords: {
    include: PRICE_RECORD_INCLUDE,
    orderBy: { validFrom: 'desc' },
  },
} satisfies Prisma.AgreementServiceInclude;

export const AGREEMENT_SERVICE_DETAIL_INCLUDE = {
  supplier: true,
  priceRecords: {
    include: PRICE_RECORD_INCLUDE,
    orderBy: { validFrom: 'desc' },
  },
  fieldEvidence: {
    include: SERVICE_FIELD_EVIDENCE_INCLUDE,
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.AgreementServiceInclude;

export const AGREEMENT_LIST_INCLUDE = {
  services: {
    include: AGREEMENT_SERVICE_INCLUDE,
    orderBy: { validFrom: 'desc' },
  },
  priceRecords: {
    include: PRICE_RECORD_INCLUDE,
    orderBy: { validFrom: 'desc' },
  },
} satisfies Prisma.AgreementInclude;

export const AGREEMENT_DETAIL_INCLUDE = {
  brf: { select: { id: true, name: true, apartmentCount: true } },
  services: {
    include: AGREEMENT_SERVICE_DETAIL_INCLUDE,
    orderBy: { validFrom: 'desc' },
  },
  priceRecords: {
    include: PRICE_RECORD_INCLUDE,
    orderBy: { validFrom: 'desc' },
  },
  fieldEvidence: {
    include: FIELD_EVIDENCE_INCLUDE,
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.AgreementInclude;

type PriceRecordWithBasis = Prisma.PriceRecordGetPayload<{
  include: typeof PRICE_RECORD_INCLUDE;
}>;
type AgreementServiceWithRelations = Prisma.AgreementServiceGetPayload<{
  include: typeof AGREEMENT_SERVICE_INCLUDE;
}>;
type AgreementServiceDetailWithRelations = Prisma.AgreementServiceGetPayload<{
  include: typeof AGREEMENT_SERVICE_DETAIL_INCLUDE;
}>;
type AgreementWithListRelations = Prisma.AgreementGetPayload<{
  include: typeof AGREEMENT_LIST_INCLUDE;
}>;
type AgreementWithDetailRelations = Prisma.AgreementGetPayload<{
  include: typeof AGREEMENT_DETAIL_INCLUDE;
}>;

/** Väljer den "aktuella" prisraden bland en append-only historik: senaste validFrom vinner. */
export function pickCurrentPriceRecord<T extends { validFrom: Date }>(
  records: T[],
): T | null {
  if (records.length === 0) return null;
  return [...records].sort(
    (a, b) => b.validFrom.getTime() - a.validFrom.getTime(),
  )[0];
}

export function toPriceRecordResponse(
  record: PriceRecordWithBasis,
  apartmentCount: number | null,
) {
  const amount = record.amount.toNumber();
  const derivedPrices: DerivedPrice[] = computeDerivedPrices(
    { amount, unit: record.unit },
    apartmentCount,
  );
  return {
    id: record.id,
    amount,
    unit: record.unit,
    dataQuality: record.dataQuality,
    vatIncluded: record.vatIncluded,
    currency: record.currency,
    validFrom: record.validFrom,
    validTo: record.validTo,
    sourceReferenceId: record.sourceReferenceId,
    createdAt: record.createdAt,
    calculationBases: record.calculationBases.map((b) => ({
      id: b.id,
      basisType: b.basisType,
      numericValue: b.numericValue.toNumber(),
      unit: b.unit,
      notes: b.notes,
    })),
    derivedPrices,
  };
}

function toFieldEvidenceResponse(
  evidence:
    | Prisma.AgreementFieldEvidenceGetPayload<{
        include: typeof FIELD_EVIDENCE_INCLUDE;
      }>
    | Prisma.AgreementServiceFieldEvidenceGetPayload<{
        include: typeof SERVICE_FIELD_EVIDENCE_INCLUDE;
      }>,
) {
  const source = evidence.sourceReference.source;
  return {
    id: evidence.id,
    fieldName: evidence.fieldName,
    dataQuality: evidence.dataQuality,
    createdAt: evidence.createdAt,
    createdByName:
      evidence.createdBy?.displayName ?? evidence.createdBy?.email ?? null,
    retractedAt: evidence.retractedAt,
    valueDate: 'valueDate' in evidence ? evidence.valueDate : undefined,
    valueInt: evidence.valueInt,
    valueBool: 'valueBool' in evidence ? evidence.valueBool : undefined,
    valueText: 'valueText' in evidence ? evidence.valueText : undefined,
    valueSupplierName:
      'valueSupplier' in evidence
        ? (evidence.valueSupplier?.name ?? null)
        : undefined,
    source: {
      type: source.type,
      description: source.description,
      url: source.url,
      capturedAt: source.capturedAt,
      documentId: source.documentId,
      documentTitle: source.document?.title ?? null,
    },
    sourceReference: {
      pageNumber: evidence.sourceReference.pageNumber,
      excerpt: evidence.sourceReference.excerpt,
    },
  };
}

export function toAgreementServiceListResponse(
  service: AgreementServiceWithRelations,
  apartmentCount: number | null,
) {
  const currentPriceRecord = pickCurrentPriceRecord(service.priceRecords);
  return {
    id: service.id,
    agreementId: service.agreementId,
    serviceType: service.serviceType,
    supplierId: service.supplierId,
    supplierName: service.supplier?.name ?? null,
    validFrom: service.validFrom,
    validTo: service.validTo,
    speedDownMbps: service.speedDownMbps,
    speedUpMbps: service.speedUpMbps,
    tvPackageName: service.tvPackageName,
    tvBoxCount: service.tvBoxCount,
    groupAgreement: service.groupAgreement,
    notes: service.notes,
    currentPrice: currentPriceRecord
      ? toPriceRecordResponse(currentPriceRecord, apartmentCount)
      : null,
  };
}

export function toAgreementServiceDetailResponse(
  service: AgreementServiceDetailWithRelations,
  apartmentCount: number | null,
) {
  return {
    ...toAgreementServiceListResponse(service, apartmentCount),
    priceHistory: service.priceRecords.map((r) =>
      toPriceRecordResponse(r, apartmentCount),
    ),
    fieldEvidence: service.fieldEvidence.map(toFieldEvidenceResponse),
  };
}

export function toAgreementListResponse(
  agreement: AgreementWithListRelations,
  apartmentCount: number | null,
) {
  const currentPriceRecord = pickCurrentPriceRecord(agreement.priceRecords);
  return {
    id: agreement.id,
    brfId: agreement.brfId,
    name: agreement.name,
    startDate: agreement.startDate,
    endDate: agreement.endDate,
    noticePeriodMonths: agreement.noticePeriodMonths,
    contractLengthMonths: agreement.contractLengthMonths,
    autoRenew: agreement.autoRenew,
    renewalPeriodMonths: agreement.renewalPeriodMonths,
    comment: agreement.comment,
    status: computeAgreementStatus({
      startDate: agreement.startDate,
      endDate: agreement.endDate,
      storedStatus: agreement.status,
    }),
    services: agreement.services.map((s) =>
      toAgreementServiceListResponse(s, apartmentCount),
    ),
    currentPrice: currentPriceRecord
      ? toPriceRecordResponse(currentPriceRecord, apartmentCount)
      : null,
    createdAt: agreement.createdAt,
    updatedAt: agreement.updatedAt,
  };
}

export function toAgreementDetailResponse(
  agreement: AgreementWithDetailRelations,
) {
  const apartmentCount = agreement.brf.apartmentCount;
  const currentPriceRecord = pickCurrentPriceRecord(agreement.priceRecords);
  return {
    id: agreement.id,
    brf: agreement.brf,
    name: agreement.name,
    startDate: agreement.startDate,
    endDate: agreement.endDate,
    noticePeriodMonths: agreement.noticePeriodMonths,
    contractLengthMonths: agreement.contractLengthMonths,
    autoRenew: agreement.autoRenew,
    renewalPeriodMonths: agreement.renewalPeriodMonths,
    comment: agreement.comment,
    status: computeAgreementStatus({
      startDate: agreement.startDate,
      endDate: agreement.endDate,
      storedStatus: agreement.status,
    }),
    services: agreement.services.map((s) =>
      toAgreementServiceDetailResponse(s, apartmentCount),
    ),
    priceHistory: agreement.priceRecords.map((r) =>
      toPriceRecordResponse(r, apartmentCount),
    ),
    currentPrice: currentPriceRecord
      ? toPriceRecordResponse(currentPriceRecord, apartmentCount)
      : null,
    fieldEvidence: agreement.fieldEvidence.map(toFieldEvidenceResponse),
    createdAt: agreement.createdAt,
    updatedAt: agreement.updatedAt,
  };
}
