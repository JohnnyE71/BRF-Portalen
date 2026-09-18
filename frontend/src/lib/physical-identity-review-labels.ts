/**
 * BRF-133 — etikettkartor för granskningskön, i en EGEN fil (inte i
 * `api.ts`) av en rent teknisk anledning: `api.ts` innehåller (sedan
 * tidigare, orelaterat) en klass med TypeScript-parameteregenskaper
 * (`InboxApiError`), en syntax Node:s inbyggda `--test`-typstrippning inte
 * stödjer. Så länge testfiler bara gör `import type` från `api.ts` märks
 * detta aldrig - men ett RUNTIME-värde (som dessa etikettkartor) kräver att
 * HELA filen evalueras, vilket kraschar på den orelaterade syntaxen. Genom
 * att lägga runtime-konstanterna här (ingen parameteregenskaps-syntax) kan
 * `physical-identity-review-diff.test.ts` importera dem direkt och testa att
 * de faktiskt producerar svensk text - `api.ts` re-exporterar dem oförändrat
 * för konsumenter (`page.tsx`/`PhysicalIdentityReviewPanel.tsx`) som redan
 * importerar allt annat därifrån.
 */
export type PhysicalIdentityReviewVerificationMode = "ADDRESS_BASED" | "REGISTER_UNIT_BASED";
export type PhysicalIdentityReviewClassification = "STRUCTURAL_CHANGE" | "IDENTITY_CONFLICT";
export type PhysicalIdentityReviewStatus = "OPEN" | "APPROVED" | "REJECTED" | "STALE" | "SUPERSEDED";
export type PhysicalIdentityReviewDecisionType = "APPROVE_PROPOSED" | "KEEP_CURRENT" | "DEFER";

export const PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS: Record<PhysicalIdentityReviewVerificationMode, string> = {
  ADDRESS_BASED: "Adressbaserad",
  REGISTER_UNIT_BASED: "Registerenhetsbaserad",
};

export const PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS: Record<PhysicalIdentityReviewClassification, string> = {
  STRUCTURAL_CHANGE: "Strukturell förändring",
  IDENTITY_CONFLICT: "Identitetskonflikt",
};

export const PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS: Record<PhysicalIdentityReviewStatus, string> = {
  OPEN: "Behöver granskas",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  STALE: "Inaktuell",
  SUPERSEDED: "Ersatt av nyare fynd",
};

export const PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS: Record<PhysicalIdentityReviewDecisionType, string> = {
  APPROVE_PROPOSED: "Godkänn föreslagen identitet",
  KEEP_CURRENT: "Behåll nuvarande identitet",
  DEFER: "Avvakta",
};
