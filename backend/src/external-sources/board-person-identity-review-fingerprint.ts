import { createHash } from 'crypto';

/**
 * BRF-145 (Board Person Identity Review) STEG 5/9 — ren, testbar
 * fingerprint-/reviewVersion-beräkning. Ingen Prisma-/Nest-beroende, samma
 * princip som address-source-conflict-fingerprint.ts/physical-identity-
 * review-fingerprint.ts (BRF-133/145-mönstret): en deterministisk hash över
 * EXAKT det underlag en granskare faktiskt bedömde.
 */

/** Fruset per-rad-underlag - både för visning (STEG 6) och fingerprinting. */
export interface BoardPersonIdentityEvidenceRow {
  boardMemberId: string;
  name: string;
  role: string;
  roleSourceText: string | null;
  reportingYear: number | null;
  termYear: string | null;
  startDate: string | null;
  endDate: string | null;
  note: string | null;
  verificationStatus: string;
  personKey: string | null;
  phone: string | null;
  email: string | null;
  documentId: string | null;
  documentType: string | null;
  documentFiscalYear: number | null;
  documentFileName: string | null;
  sourceReferenceId: string | null;
  sourceReferencePage: number | null;
  sourceReferenceExcerpt: string | null;
  sourceType: string | null;
}

/**
 * Sorterar deterministiskt på boardMemberId (STEG 5: "Sortera deterministiskt
 * före hash/fingerprint") och hashar EXAKT de meningsfulla fälten - inkluderar
 * ALLA STEG 15-relevanta signaler (personKey, roll, år, kontakt) så att en
 * förändring av NÅGOT av dem (nytt BoardMember tillkommit, personKey satt av
 * en annan process, en rad korrigerad) deterministiskt ändrar fingerprinten.
 */
export function computeBoardPersonIdentityFingerprint(
  rows: readonly BoardPersonIdentityEvidenceRow[],
): string {
  const canonical = [...rows]
    .sort((a, b) => a.boardMemberId.localeCompare(b.boardMemberId))
    .map((r) => ({
      id: r.boardMemberId,
      name: r.name,
      role: r.role,
      roleSourceText: r.roleSourceText,
      reportingYear: r.reportingYear,
      termYear: r.termYear,
      startDate: r.startDate,
      endDate: r.endDate,
      note: r.note,
      verificationStatus: r.verificationStatus,
      personKey: r.personKey,
      phone: r.phone,
      email: r.email,
      documentId: r.documentId,
      documentType: r.documentType,
      documentFiscalYear: r.documentFiscalYear,
      documentFileName: r.documentFileName,
      sourceReferenceId: r.sourceReferenceId,
      sourceReferencePage: r.sourceReferencePage,
      sourceReferenceExcerpt: r.sourceReferenceExcerpt,
      sourceType: r.sourceType,
    }));
  return createHash('sha256')
    .update(JSON.stringify(canonical))
    .digest('hex')
    .slice(0, 32);
}

export interface ReviewVersionInput {
  fingerprint: string;
  status: string;
}

/** Samma tvålagersprincip som BRF-114/129/133/145: ändras om fingerprint ELLER status ändras. */
export function computeBoardPersonIdentityReviewVersion(
  input: ReviewVersionInput,
): string {
  return createHash('sha256')
    .update([input.fingerprint, input.status].join('|'))
    .digest('hex')
    .slice(0, 24);
}
