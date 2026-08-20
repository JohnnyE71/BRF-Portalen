const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

export interface ManagingAgent {
  id: string;
  name: string;
  createdAt?: string;
  brfCount?: number;
}

export interface Brf {
  id: string;
  organisationNumber: string | null;
  name: string;
  municipality: string | null;
  county: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  apartmentCount: number | null;
  buildYear: number | null;
  renovationYear: number | null;
  buildingType: string | null;
  website: string | null;
  email: string | null;
  registeredAt: string | null;
  managingAgentId: string | null;
  managingAgent: ManagingAgent | null;
}

export interface BrfDetail extends Brf {
  agreements: unknown[];
  /** BRF-005D: senast importerade Bolagsverket-snapshot (se längre ner i filen), eller null om aldrig importerad. */
  bolagsverketOrganisation?: BolagsverketOrganisationSnapshot | null;
}

export interface BrfListResponse {
  items: Brf[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type BrfSortField =
  | "name"
  | "organisationNumber"
  | "municipality"
  | "apartmentCount"
  | "buildYear"
  | "managingAgent"
  | "website"
  | "email";

export type SortOrder = "asc" | "desc";

export interface ListBrfsParams {
  search?: string;
  municipality?: string;
  managingAgentId?: string;
  page?: number;
  pageSize?: number;
  sortBy?: BrfSortField;
  sortOrder?: SortOrder;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`API-anrop misslyckades (${res.status}): ${url}`);
  }
  return res.json() as Promise<T>;
}

export function fetchBrfs(params: ListBrfsParams): Promise<BrfListResponse> {
  const qs = new URLSearchParams();
  if (params.search) qs.set("search", params.search);
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.managingAgentId) qs.set("managingAgentId", params.managingAgentId);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  qs.set("sortBy", params.sortBy ?? "name");
  qs.set("sortOrder", params.sortOrder ?? "asc");
  return getJson(`${API_URL}/brfs?${qs.toString()}`);
}

export function fetchBrf(id: string): Promise<BrfDetail> {
  return getJson(`${API_URL}/brfs/${id}`);
}

export function fetchManagingAgents(): Promise<ManagingAgent[]> {
  return getJson(`${API_URL}/managing-agents`);
}

export function fetchMunicipalities(): Promise<string[]> {
  return getJson(`${API_URL}/brfs/municipalities`);
}

// ---------------------------------------------------------------------------
// Dokument
// ---------------------------------------------------------------------------

export type DocumentType = "ANNUAL_REPORT" | "ECONOMIC_PLAN" | "BYLAWS" | "AGREEMENT" | "OTHER";
export type DocumentStatus = "UPLOADED" | "TEXT_EXTRACTED" | "OCR_REQUIRED" | "EXTRACTION_FAILED" | "INDEXED";

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  ANNUAL_REPORT: "Årsredovisning",
  ECONOMIC_PLAN: "Ekonomisk plan",
  BYLAWS: "Stadgar",
  AGREEMENT: "Avtal",
  OTHER: "Övrigt",
};

export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  UPLOADED: "Uppladdad",
  TEXT_EXTRACTED: "Text extraherad",
  OCR_REQUIRED: "OCR krävs",
  EXTRACTION_FAILED: "Fel vid extraktion",
  INDEXED: "Indexerad",
};

export interface DocumentItem {
  id: string;
  brf: { id: string; name: string };
  documentType: DocumentType;
  title: string;
  fiscalYear: number | null;
  originalFileName: string;
  fileSizeBytes: number;
  mimeType: string;
  fileHash: string;
  pageCount: number | null;
  extractedPageCount: number;
  status: DocumentStatus;
  uploadedAt: string;
  sourceUrl: string | null;
  sourceName: string | null;
}

export interface DocumentListResponse {
  items: DocumentItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type DocumentSortField = "brf" | "documentType" | "title" | "fiscalYear" | "status" | "uploadedAt";

export interface ListDocumentsParams {
  search?: string;
  brfId?: string;
  documentType?: DocumentType;
  status?: DocumentStatus;
  fiscalYear?: number;
  page?: number;
  pageSize?: number;
  sortBy?: DocumentSortField;
  sortOrder?: SortOrder;
}

export interface SearchTextHit {
  brfId: string;
  brfName: string;
  documentId: string;
  documentTitle: string;
  documentType: DocumentType;
  fiscalYear: number | null;
  pageNumber: number;
  snippet: string;
}

export interface UploadDocumentInput {
  file: File;
  documentType: DocumentType;
  title: string;
  fiscalYear?: number;
  sourceUrl?: string;
  sourceName?: string;
}

export interface UploadDocumentResult {
  document: DocumentItem;
  duplicateAcrossOtherBrfs: { documentId: string; title: string; brfId: string; brfName: string }[];
}

export interface UpdateDocumentInput {
  documentType?: DocumentType;
  title?: string;
  fiscalYear?: number;
  sourceUrl?: string;
  sourceName?: string;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function parseErrorBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "message" in body) {
    const msg = (body as { message: unknown }).message;
    if (typeof msg === "string") return msg;
  }
  return fallback;
}

export function getDocumentFileUrl(documentId: string, page?: number): string {
  const base = `${API_URL}/documents/${documentId}/file`;
  return page ? `${base}#page=${page}` : base;
}

export function fetchDocumentsForBrf(brfId: string): Promise<DocumentItem[]> {
  return getJson(`${API_URL}/brfs/${brfId}/documents`);
}

export async function uploadDocument(brfId: string, input: UploadDocumentInput): Promise<UploadDocumentResult> {
  const formData = new FormData();
  formData.set("file", input.file);
  formData.set("documentType", input.documentType);
  formData.set("title", input.title);
  if (input.fiscalYear !== undefined) formData.set("fiscalYear", String(input.fiscalYear));
  if (input.sourceUrl) formData.set("sourceUrl", input.sourceUrl);
  if (input.sourceName) formData.set("sourceName", input.sourceName);

  const res = await fetch(`${API_URL}/brfs/${brfId}/documents`, { method: "POST", body: formData });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, `Uppladdning misslyckades (${res.status}).`));
  }
  return res.json() as Promise<UploadDocumentResult>;
}

export function fetchDocuments(params: ListDocumentsParams): Promise<DocumentListResponse> {
  const qs = new URLSearchParams();
  if (params.search) qs.set("search", params.search);
  if (params.brfId) qs.set("brfId", params.brfId);
  if (params.documentType) qs.set("documentType", params.documentType);
  if (params.status) qs.set("status", params.status);
  if (params.fiscalYear) qs.set("fiscalYear", String(params.fiscalYear));
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  qs.set("sortBy", params.sortBy ?? "uploadedAt");
  qs.set("sortOrder", params.sortOrder ?? "desc");
  return getJson(`${API_URL}/documents?${qs.toString()}`);
}

export function fetchDocument(id: string): Promise<DocumentItem> {
  return getJson(`${API_URL}/documents/${id}`);
}

export async function updateDocument(id: string, dto: UpdateDocumentInput): Promise<DocumentItem> {
  const res = await fetch(`${API_URL}/documents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(dto),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Uppdatering misslyckades."));
  }
  return res.json() as Promise<DocumentItem>;
}

export async function reextractDocument(id: string): Promise<DocumentItem> {
  const res = await fetch(`${API_URL}/documents/${id}/reextract`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Omextrahering misslyckades."));
  }
  return res.json() as Promise<DocumentItem>;
}

export function searchDocumentText(q: string, limit = 25): Promise<SearchTextHit[]> {
  const qs = new URLSearchParams({ q, limit: String(limit) });
  return getJson(`${API_URL}/documents/search-text?${qs.toString()}`);
}

// ---------------------------------------------------------------------------
// Dokumentupptäckt (BRF-004)
// ---------------------------------------------------------------------------

export type DiscoveryMethod = "BRF_WEBSITE" | "HSB" | "RIKSBYGGEN" | "SEARCH" | "BOLAGSVERKET" | "SBC" | "MANUAL" | "OTHER";
export type DocumentCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "IMPORTED" | "FAILED";
export type DiscoveryRunStatus = "RUNNING" | "COMPLETED" | "FAILED";

export const DISCOVERY_METHOD_LABELS: Record<DiscoveryMethod, string> = {
  BRF_WEBSITE: "BRF:ens webbplats",
  HSB: "HSB",
  RIKSBYGGEN: "Riksbyggen",
  SEARCH: "Sökning",
  BOLAGSVERKET: "Bolagsverket",
  SBC: "SBC",
  MANUAL: "Manuell",
  OTHER: "Övrigt",
};

/**
 * BRF-020A4 DEL 6: discoveryMethod-värden vars automatiska filhämtning KAN
 * vara blockerad av källans egen robots-policy (verifierat för SBC i
 * BRF-020A3/A4 - hemma.sbc.se disallowar dokumentnedladdningssökvägen).
 * Rent informativt i UI:t - INGEN kringgång, den auktoritativa kontrollen
 * sker fortfarande i backend vid själva importförsöket.
 */
export const DISCOVERY_METHODS_WITH_POSSIBLE_ROBOTS_RESTRICTION: DiscoveryMethod[] = [
  "SBC",
];

export const DOCUMENT_CANDIDATE_STATUS_LABELS: Record<DocumentCandidateStatus, string> = {
  PENDING: "Väntar på granskning",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  IMPORTED: "Importerad",
  FAILED: "Import misslyckades",
};

export type IdentityConfidence = "VERY_HIGH" | "HIGH" | "MEDIUM" | "LOW" | "CONFLICT";

export type IdentityEvidenceType =
  | "OFFICIAL_BRF_DOMAIN"
  | "OFFICIAL_MANAGER_DOMAIN"
  | "EXACT_BRF_NAME_ON_PAGE"
  | "EXACT_BRF_NAME_IN_DOCUMENT"
  | "ORGANISATION_NUMBER_ON_PAGE"
  | "ORGANISATION_NUMBER_IN_DOCUMENT"
  | "ORGANISATION_NUMBER_CONFLICT"
  | "DOCUMENT_YEAR_MATCH"
  | "DOCUMENT_TYPE_MATCH"
  | "ADDRESS_MATCH_ON_PAGE"
  | "NAME_AND_MUNICIPALITY_MATCH_ON_PAGE";

export interface IdentityEvidenceItem {
  type: IdentityEvidenceType;
  detail: string | null;
}

export const IDENTITY_CONFIDENCE_LABELS: Record<IdentityConfidence, string> = {
  VERY_HIGH: "Mycket hög",
  HIGH: "Hög",
  MEDIUM: "Medel",
  LOW: "Låg",
  CONFLICT: "Konflikt",
};

/** Sant för konflikt/positiv respektive negativ ikon i evidenslistan i UI:t. */
export const IDENTITY_EVIDENCE_IS_WARNING: Record<IdentityEvidenceType, boolean> = {
  OFFICIAL_BRF_DOMAIN: false,
  OFFICIAL_MANAGER_DOMAIN: false,
  EXACT_BRF_NAME_ON_PAGE: false,
  EXACT_BRF_NAME_IN_DOCUMENT: false,
  ORGANISATION_NUMBER_ON_PAGE: false,
  ORGANISATION_NUMBER_IN_DOCUMENT: false,
  ORGANISATION_NUMBER_CONFLICT: true,
  DOCUMENT_YEAR_MATCH: false,
  DOCUMENT_TYPE_MATCH: false,
  ADDRESS_MATCH_ON_PAGE: false,
  NAME_AND_MUNICIPALITY_MATCH_ON_PAGE: false,
};

export function formatIdentityEvidence(item: IdentityEvidenceItem): string {
  switch (item.type) {
    case "OFFICIAL_BRF_DOMAIN":
      return "Officiell BRF-domän";
    case "OFFICIAL_MANAGER_DOMAIN":
      return "Officiell förvaltardomän";
    case "EXACT_BRF_NAME_ON_PAGE":
      return "Exakt BRF-namn på källsidan";
    case "EXACT_BRF_NAME_IN_DOCUMENT":
      return "Exakt BRF-namn i dokumentet";
    case "ORGANISATION_NUMBER_ON_PAGE":
      return "Organisationsnummer på källsidan";
    case "ORGANISATION_NUMBER_IN_DOCUMENT":
      return `Org.nr ${item.detail ?? ""} matchar i dokumentet`.trim();
    case "ORGANISATION_NUMBER_CONFLICT":
      return `Annat organisationsnummer hittades i dokumentet${item.detail ? ` (${item.detail})` : ""}`;
    case "DOCUMENT_YEAR_MATCH":
      return item.detail ? `Årtal ${item.detail} identifierat` : "Årtal identifierat";
    case "DOCUMENT_TYPE_MATCH":
      return item.detail ? `Dokumenttyp ${DOCUMENT_TYPE_LABELS[item.detail as DocumentType] ?? item.detail} matchar` : "Dokumenttyp matchar";
    case "ADDRESS_MATCH_ON_PAGE":
      return "Adress matchar på källsidan";
    case "NAME_AND_MUNICIPALITY_MATCH_ON_PAGE":
      return "BRF-namn + kommun matchar på källsidan";
    default:
      return item.type;
  }
}

export interface DocumentCandidate {
  id: string;
  brf: { id: string; name: string; municipality: string | null };
  url: string;
  sourcePageUrl: string | null;
  sourceDomain: string;
  discoveredFileName: string | null;
  suggestedDocumentType: DocumentType | null;
  suggestedFiscalYear: number | null;
  title: string | null;
  discoveredAt: string;
  discoveryMethod: DiscoveryMethod;
  status: DocumentCandidateStatus;
  relevanceScore: number | null;
  notes: string | null;
  identityConfidence: IdentityConfidence;
  pdfInspectedAt: string | null;
  evidence: IdentityEvidenceItem[];
  reviewedAt: string | null;
  reviewedById: string | null;
  importedDocumentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentCandidateListResponse {
  items: DocumentCandidate[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type DocumentCandidateSortField = "discoveredAt" | "relevanceScore" | "status" | "brf" | "identityConfidence";

export interface ListDocumentCandidatesParams {
  brfId?: string;
  status?: DocumentCandidateStatus;
  page?: number;
  pageSize?: number;
  sortBy?: DocumentCandidateSortField;
  sortOrder?: SortOrder;
}

export interface DiscoveryRun {
  id: string;
  brfId: string;
  startedAt: string;
  completedAt: string | null;
  status: DiscoveryRunStatus;
  candidatesFound: number;
  errorMessage: string | null;
}

export function fetchDocumentCandidates(params: ListDocumentCandidatesParams): Promise<DocumentCandidateListResponse> {
  const qs = new URLSearchParams();
  if (params.brfId) qs.set("brfId", params.brfId);
  if (params.status) qs.set("status", params.status);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  qs.set("sortBy", params.sortBy ?? "discoveredAt");
  qs.set("sortOrder", params.sortOrder ?? "desc");
  return getJson(`${API_URL}/document-candidates?${qs.toString()}`);
}

export function fetchDocumentCandidatesForBrf(brfId: string): Promise<DocumentCandidateListResponse> {
  return getJson(`${API_URL}/brfs/${brfId}/document-discovery/candidates`);
}

export function fetchLatestDiscoveryRun(brfId: string): Promise<DiscoveryRun | null> {
  return getJson(`${API_URL}/brfs/${brfId}/document-discovery/runs/latest`);
}

export async function triggerDiscoveryRun(brfId: string): Promise<DiscoveryRun> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/document-discovery/runs`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Sökningen misslyckades."));
  }
  return res.json() as Promise<DiscoveryRun>;
}

export async function approveDocumentCandidate(id: string): Promise<DocumentCandidate> {
  const res = await fetch(`${API_URL}/document-candidates/${id}/approve`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Godkännande/import misslyckades."));
  }
  return res.json() as Promise<DocumentCandidate>;
}

export async function rejectDocumentCandidate(id: string, reason?: string): Promise<DocumentCandidate> {
  const res = await fetch(`${API_URL}/document-candidates/${id}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Avvisning misslyckades."));
  }
  return res.json() as Promise<DocumentCandidate>;
}

// ---------------------------------------------------------------------------
// Externa källor / webbcrawl (nästa datainsamlingssprint efter Bolagsverket).
// Samma grundprincip: extern information är en kandidat/ett fynd, aldrig en
// automatisk skrivning till Brf.
// ---------------------------------------------------------------------------

export type ExternalSourceKind = "BRF_WEBSITE" | "MANAGER_PAGE" | "BROKER_SITE" | "OTHER";
export type ExternalSourceCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "CRAWLED" | "CRAWL_FAILED";

export type ExternalSourceFieldName =
  | "EMAIL"
  | "PHONE"
  | "MANAGING_AGENT"
  | "APARTMENT_COUNT"
  | "BUILD_YEAR"
  | "RENOVATION_INFO"
  | "BROADBAND_PROVIDER"
  | "BROADBAND_SPEED"
  | "TV_PROVIDER"
  | "TV_PACKAGE"
  | "BROADBAND_COST"
  | "TV_COST"
  | "PARKING"
  | "ENERGY_INFO"
  | "ANNUAL_REPORT_LINK"
  | "BYLAWS_LINK";

export const EXTERNAL_SOURCE_KIND_LABELS: Record<ExternalSourceKind, string> = {
  BRF_WEBSITE: "BRF:ens webbplats",
  MANAGER_PAGE: "Förvaltarsida",
  BROKER_SITE: "Mäklarsida",
  OTHER: "Övrigt",
};

export const EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS: Record<ExternalSourceCandidateStatus, string> = {
  PENDING: "Väntar på granskning",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  CRAWLED: "Hämtad",
  CRAWL_FAILED: "Hämtning misslyckades",
};

export const EXTERNAL_SOURCE_FIELD_NAME_LABELS: Record<ExternalSourceFieldName, string> = {
  EMAIL: "E-post",
  PHONE: "Telefon",
  MANAGING_AGENT: "Förvaltare",
  APARTMENT_COUNT: "Antal lägenheter",
  BUILD_YEAR: "Byggår",
  RENOVATION_INFO: "Renoveringsinformation",
  BROADBAND_PROVIDER: "Bredbandsleverantör",
  BROADBAND_SPEED: "Bredbandshastighet",
  TV_PROVIDER: "TV-leverantör",
  TV_PACKAGE: "TV-paket",
  BROADBAND_COST: "Bredbandskostnad",
  TV_COST: "TV-kostnad",
  PARKING: "Parkering",
  ENERGY_INFO: "Energiinformation",
  ANNUAL_REPORT_LINK: "Länk till årsredovisning",
  BYLAWS_LINK: "Länk till stadgar",
};

export interface ExternalSourceFinding {
  id: string;
  fieldName: ExternalSourceFieldName;
  rawValue: string;
  dataQuality: "VERIFIED" | "CALCULATED" | "INFERRED" | "UNKNOWN";
  verificationStatus: "UNVERIFIED" | "VERIFIED" | "REJECTED";
  createdAt: string;
  sourceUrl: string | null;
}

export interface ExternalSourceCandidate {
  id: string;
  brfId: string;
  url: string;
  domain: string;
  kind: ExternalSourceKind;
  title: string | null;
  discoveredAt: string;
  discoveryMethod: DiscoveryMethod;
  status: ExternalSourceCandidateStatus;
  identityConfidence: IdentityConfidence;
  evidence: IdentityEvidenceItem[];
  reviewedAt: string | null;
  reviewedById: string | null;
  lastCrawledAt: string | null;
  crawlError: string | null;
  createdAt: string;
  updatedAt: string;
  findings: ExternalSourceFinding[];
}

export interface ExternalSourceDiscoveryRun {
  id: string;
  brfId: string;
  startedAt: string;
  completedAt: string | null;
  status: DiscoveryRunStatus;
  candidatesFound: number;
  errorMessage: string | null;
}

export function fetchExternalSourceCandidatesForBrf(brfId: string): Promise<ExternalSourceCandidate[]> {
  return getJson(`${API_URL}/brfs/${brfId}/external-sources/candidates`);
}

export function fetchLatestExternalSourceDiscoveryRun(brfId: string): Promise<ExternalSourceDiscoveryRun | null> {
  return getJson(`${API_URL}/brfs/${brfId}/external-sources/runs/latest`);
}

export async function triggerExternalSourceDiscovery(brfId: string): Promise<ExternalSourceDiscoveryRun> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/external-sources/discover`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Sökningen misslyckades."));
  }
  return res.json() as Promise<ExternalSourceDiscoveryRun>;
}

export async function addExternalSourceCandidate(
  brfId: string,
  input: { url: string; kind: ExternalSourceKind; title?: string },
): Promise<ExternalSourceCandidate> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/external-sources/candidates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte lägga till källan."));
  }
  return res.json() as Promise<ExternalSourceCandidate>;
}

export function fetchExternalSourceCandidate(id: string): Promise<ExternalSourceCandidate> {
  return getJsonWithApiError(`${API_URL}/external-source-candidates/${id}`);
}

export async function approveExternalSourceCandidate(id: string): Promise<ExternalSourceCandidate> {
  const res = await fetch(`${API_URL}/external-source-candidates/${id}/approve`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Godkännande/hämtning misslyckades."));
  }
  return res.json() as Promise<ExternalSourceCandidate>;
}

export async function rejectExternalSourceCandidate(id: string, reason?: string): Promise<ExternalSourceCandidate> {
  const res = await fetch(`${API_URL}/external-source-candidates/${id}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Avvisning misslyckades."));
  }
  return res.json() as Promise<ExternalSourceCandidate>;
}

export async function recrawlExternalSourceCandidate(id: string): Promise<ExternalSourceCandidate> {
  const res = await fetch(`${API_URL}/external-source-candidates/${id}/recrawl`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Ny hämtning misslyckades."));
  }
  return res.json() as Promise<ExternalSourceCandidate>;
}

// ---------------------------------------------------------------------------
// Extern källgranskning - central, sidoöverskridande kö (BRF-018).
// Godkänn/avvisa återanvänder approveExternalSourceCandidate/
// rejectExternalSourceCandidate ovan oförändrade - denna sektion är enbart
// läsande (lista + sammanfattning).
// ---------------------------------------------------------------------------

export interface ExternalSourceCandidateGlobal {
  id: string;
  brf: { id: string; name: string; organisationNumber: string | null; municipality: string | null };
  url: string;
  domain: string;
  kind: ExternalSourceKind;
  title: string | null;
  discoveredAt: string;
  discoveryMethod: DiscoveryMethod;
  status: ExternalSourceCandidateStatus;
  identityConfidence: IdentityConfidence;
  evidence: IdentityEvidenceItem[];
  reviewedAt: string | null;
  reviewedById: string | null;
  lastCrawledAt: string | null;
  crawlError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalSourceCandidateListResponse {
  items: ExternalSourceCandidateGlobal[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type ExternalSourceCandidateSortField = "discoveredAt" | "brf" | "domain" | "identityConfidence" | "status";

export interface ListExternalSourceCandidatesParams {
  status?: ExternalSourceCandidateStatus;
  identityConfidence?: IdentityConfidence;
  discoveryMethod?: DiscoveryMethod;
  domain?: string;
  brfId?: string;
  brfSearch?: string;
  page?: number;
  pageSize?: number;
  /** Om utelämnad används backendens förvalda ordning (väntande först, äldst upptäckt först). */
  sortBy?: ExternalSourceCandidateSortField;
  sortOrder?: SortOrder;
}

export interface ExternalSourceCandidatesSummary {
  total: number;
  byStatus: Record<ExternalSourceCandidateStatus, number>;
  domains: string[];
  discoveryMethods: DiscoveryMethod[];
}

export function fetchExternalSourceCandidatesGlobal(
  params: ListExternalSourceCandidatesParams,
): Promise<ExternalSourceCandidateListResponse> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.identityConfidence) qs.set("identityConfidence", params.identityConfidence);
  if (params.discoveryMethod) qs.set("discoveryMethod", params.discoveryMethod);
  if (params.domain) qs.set("domain", params.domain);
  if (params.brfId) qs.set("brfId", params.brfId);
  if (params.brfSearch) qs.set("brfSearch", params.brfSearch);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  if (params.sortBy) qs.set("sortBy", params.sortBy);
  qs.set("sortOrder", params.sortOrder ?? "asc");
  return getJsonWithApiError(`${API_URL}/external-sources/candidates?${qs.toString()}`);
}

export function fetchExternalSourceCandidatesSummary(): Promise<ExternalSourceCandidatesSummary> {
  return getJsonWithApiError(`${API_URL}/external-sources/candidates/summary`);
}

// ---------------------------------------------------------------------------
// Styrelse & kontakt (BRF-015 DEL C). "Sök styrelse & kontakt" är SKILT från
// "Sök efter nya källor" - denna funktionen söker bara djupare i redan
// verifierade externa källor.
// ---------------------------------------------------------------------------

export type BoardRole =
  | "ORDFORANDE"
  | "VICE_ORDFORANDE"
  | "KASSOR"
  | "SEKRETERARE"
  | "LEDAMOT"
  | "SUPPLEANT"
  | "REVISOR"
  | "VALBEREDNING"
  | "OVRIG";

export const BOARD_ROLE_LABELS: Record<BoardRole, string> = {
  ORDFORANDE: "Ordförande",
  VICE_ORDFORANDE: "Vice ordförande",
  KASSOR: "Kassör",
  SEKRETERARE: "Sekreterare",
  LEDAMOT: "Ledamot",
  SUPPLEANT: "Suppleant",
  REVISOR: "Revisor",
  VALBEREDNING: "Valberedning",
  OVRIG: "Övrig",
};

export const BOARD_ROLE_OPTIONS: BoardRole[] = [
  "ORDFORANDE",
  "VICE_ORDFORANDE",
  "KASSOR",
  "SEKRETERARE",
  "LEDAMOT",
  "SUPPLEANT",
  "REVISOR",
  "VALBEREDNING",
  "OVRIG",
];

export type ContactRecordVerificationStatus = "UNVERIFIED" | "VERIFIED" | "REJECTED" | "OUTDATED";

export const CONTACT_RECORD_STATUS_LABELS: Record<ContactRecordVerificationStatus, string> = {
  UNVERIFIED: "Ej granskad",
  VERIFIED: "Verifierad",
  REJECTED: "Avvisad",
  OUTDATED: "Inaktuell",
};

export interface BoardMember {
  id: string;
  brfId: string;
  name: string;
  role: BoardRole;
  /** Originaltexten källan använde för rollen (t.ex. "Styrelseordförande"), se BRF-016 §4. */
  roleSourceText: string | null;
  email: string | null;
  phone: string | null;
  termYear: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  dataQuality: DataQualityLevel;
  verificationStatus: ContactRecordVerificationStatus;
  rejectionReason: string | null;
  sourceReferenceId: string;
  externalSourceCandidateId: string | null;
  documentId: string | null;
  reviewedAt: string | null;
  reviewedById: string | null;
  createdAt: string;
  updatedAt: string;
  /** Beräknad vid läsning (BRF-016 §13-14) - satt av listForBrf/board-contact-review, inte av enskilda CRUD-anrop. */
  hasConflict?: boolean;
}

export interface BrfContact {
  id: string;
  brfId: string;
  email: string | null;
  phone: string | null;
  contactUrl: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  dataQuality: DataQualityLevel;
  verificationStatus: ContactRecordVerificationStatus;
  rejectionReason: string | null;
  sourceReferenceId: string;
  externalSourceCandidateId: string | null;
  documentId: string | null;
  reviewedAt: string | null;
  reviewedById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BoardContactSearchRun {
  id: string;
  brfId: string;
  startedAt: string;
  completedAt: string | null;
  status: DiscoveryRunStatus;
  boardMembersFound: number;
  contactsFound: number;
  errorMessage: string | null;
}

export function fetchBoardContactForBrf(brfId: string): Promise<{ boardMembers: BoardMember[]; contacts: BrfContact[] }> {
  return getJson(`${API_URL}/brfs/${brfId}/board-contact`);
}

export function fetchLatestBoardContactSearchRun(brfId: string): Promise<BoardContactSearchRun | null> {
  return getJson(`${API_URL}/brfs/${brfId}/board-contact/runs/latest`);
}

export async function triggerBoardContactSearch(brfId: string): Promise<BoardContactSearchRun> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/board-contact/search`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Sökningen misslyckades."));
  }
  return res.json() as Promise<BoardContactSearchRun>;
}

export async function addBoardMember(
  brfId: string,
  input: { name: string; role: BoardRole; email?: string; phone?: string; termYear?: string },
): Promise<BoardMember> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/board-contact/board-members`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte lägga till styrelseperson."));
  }
  return res.json() as Promise<BoardMember>;
}

export async function updateBoardMember(
  id: string,
  input: Partial<{ name: string; role: BoardRole; email: string | null; phone: string | null; termYear: string | null }>,
): Promise<BoardMember> {
  const res = await fetch(`${API_URL}/board-members/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte uppdatera styrelseperson."));
  }
  return res.json() as Promise<BoardMember>;
}

async function setBoardMemberStatus(
  id: string,
  action: "verify" | "reject" | "outdated",
  reason?: string,
): Promise<BoardMember> {
  const res = await fetch(`${API_URL}/board-members/${id}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte uppdatera status."));
  }
  return res.json() as Promise<BoardMember>;
}

export const verifyBoardMember = (id: string) => setBoardMemberStatus(id, "verify");
export const rejectBoardMember = (id: string, reason?: string) => setBoardMemberStatus(id, "reject", reason);
export const markBoardMemberOutdated = (id: string) => setBoardMemberStatus(id, "outdated");

export async function addBrfContact(
  brfId: string,
  input: { email?: string; phone?: string; contactUrl?: string },
): Promise<BrfContact> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/board-contact/contacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte lägga till kontaktuppgift."));
  }
  return res.json() as Promise<BrfContact>;
}

export async function updateBrfContact(
  id: string,
  input: Partial<{ email: string | null; phone: string | null; contactUrl: string | null }>,
): Promise<BrfContact> {
  const res = await fetch(`${API_URL}/brf-contacts/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte uppdatera kontaktuppgift."));
  }
  return res.json() as Promise<BrfContact>;
}

async function setContactStatus(
  id: string,
  action: "verify" | "reject" | "outdated",
  reason?: string,
): Promise<BrfContact> {
  const res = await fetch(`${API_URL}/brf-contacts/${id}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte uppdatera status."));
  }
  return res.json() as Promise<BrfContact>;
}

export const verifyBrfContact = (id: string) => setContactStatus(id, "verify");
export const rejectBrfContact = (id: string, reason?: string) => setContactStatus(id, "reject", reason);
export const markBrfContactOutdated = (id: string) => setContactStatus(id, "outdated");

// ---------------------------------------------------------------------------
// Styrelse & kontakt - central granskningskö (BRF-016 §7-9)
// ---------------------------------------------------------------------------

export type BoardContactReviewType = "BOARD_MEMBER" | "BRF_CONTACT";

export const BOARD_CONTACT_REVIEW_TYPE_LABELS: Record<BoardContactReviewType, string> = {
  BOARD_MEMBER: "Styrelseperson",
  BRF_CONTACT: "BRF-kontakt",
};

export interface BoardContactReviewItem {
  id: string;
  type: BoardContactReviewType;
  brfId: string;
  brfName: string;
  name: string | null;
  role: BoardRole | null;
  roleSourceText: string | null;
  email: string | null;
  phone: string | null;
  contactUrl: string | null;
  termYear: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  dataQuality: DataQualityLevel;
  verificationStatus: ContactRecordVerificationStatus;
  rejectionReason: string | null;
  sourceUrl: string | null;
  sourceDomain: string | null;
  isManual: boolean;
  hasConflict: boolean;
  reviewedAt: string | null;
}

export interface BoardContactReviewFilters {
  status?: ContactRecordVerificationStatus;
  type?: BoardContactReviewType;
  brfId?: string;
  role?: BoardRole;
  conflictOnly?: boolean;
  sourceDomain?: string;
  sortBy?: "lastObservedAt" | "firstObservedAt" | "brfName" | "status";
  sortOrder?: SortOrder;
}

export function fetchBoardContactReview(filters: BoardContactReviewFilters = {}): Promise<BoardContactReviewItem[]> {
  const qs = new URLSearchParams();
  if (filters.status) qs.set("status", filters.status);
  if (filters.type) qs.set("type", filters.type);
  if (filters.brfId) qs.set("brfId", filters.brfId);
  if (filters.role) qs.set("role", filters.role);
  if (filters.conflictOnly) qs.set("conflictOnly", "true");
  if (filters.sourceDomain) qs.set("sourceDomain", filters.sourceDomain);
  if (filters.sortBy) qs.set("sortBy", filters.sortBy);
  if (filters.sortOrder) qs.set("sortOrder", filters.sortOrder);
  const query = qs.toString();
  return getJson(`${API_URL}/board-contact-review${query ? `?${query}` : ""}`);
}

// ---------------------------------------------------------------------------
// Dashboard (BRF-005)
// ---------------------------------------------------------------------------

export interface MunicipalityCount {
  municipality: string | null;
  count: number;
}

export interface DashboardLatestRun {
  id: string;
  brfId: string;
  brfName: string;
  startedAt: string;
  completedAt: string | null;
  status: DiscoveryRunStatus;
  candidatesFound: number;
}

export type DashboardActivityType =
  | "DOCUMENT_UPLOADED"
  | "CANDIDATE_DISCOVERED"
  | "CANDIDATE_APPROVED"
  | "CANDIDATE_REJECTED"
  | "CANDIDATE_IMPORTED"
  | "DISCOVERY_RUN_COMPLETED"
  | "DISCOVERY_RUN_FAILED";

export interface DashboardActivityEvent {
  type: DashboardActivityType;
  timestamp: string;
  brfId: string;
  brfName: string;
  description: string;
  href: string;
}

export interface DashboardRecentDocument {
  id: string;
  brfId: string;
  brfName: string;
  documentType: DocumentType;
  fiscalYear: number | null;
  status: DocumentStatus;
  uploadedAt: string;
}

export type DataQualityLevel = "VERIFIED" | "CALCULATED" | "INFERRED" | "UNKNOWN";
export type DataQualityCounts = Record<DataQualityLevel, number> & { total: number };

export interface DashboardSummary {
  brf: {
    total: number;
    byMunicipality: MunicipalityCount[];
  };
  contact: {
    total: number;
    withWebsite: number;
    withEmail: number;
    withManagingAgent: number;
  };
  documents: {
    total: number;
    brfWithAtLeastOneDocument: number;
    byStatus: Record<DocumentStatus, number>;
    importedViaDiscovery: number;
    annualReports: {
      total: number;
      brfWithAtLeastOne: number;
      brfWithCurrentOrPriorYear: number;
      currentYear: number;
    };
  };
  discovery: {
    totalCandidates: number;
    byStatus: Record<DocumentCandidateStatus, number>;
    brfChecked: number;
    brfNeverChecked: number;
    runs: { completed: number; failed: number; running: number };
    latestRun: DashboardLatestRun | null;
  };
  bulkDiscovery: {
    latestRun: {
      id: string;
      type: "DOCUMENTS" | "EXTERNAL_SOURCES" | "BOTH";
      status: "PENDING" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED" | "CANCELLED";
      startedAt: string;
      completedAt: string | null;
      totalCount: number;
      completedCount: number;
      failedCount: number;
      skippedCount: number;
    } | null;
  };
  tvBroadband: {
    brfWithTv: number;
    brfWithBroadband: number;
    brfWithBoth: number;
    brfWithVerifiedPrice: number;
    brfWithIdentifiedSupplier: number;
    brfWithKnownContractEnd: number;
  };
  contractsExpiring: {
    within3Months: number;
    within6Months: number;
    within12Months: number;
    within24Months: number;
  };
  dataQuality: DataQualityCounts;
  coverage: {
    total: number;
    website: number;
    email: number;
    managingAgent: number;
    atLeastOneDocument: number;
    atLeastOneAnnualReport: number;
    tvData: number;
    broadbandData: number;
    priceData: number;
    contractEnd: number;
  };
  managingAgents: {
    total: number;
    top: { id: string; name: string; count: number }[];
    other: number;
    unidentified: number;
  };
  needsReview: {
    pendingCandidates: number;
    ocrRequired: number;
    extractionFailed: number;
    identityConflicts: number;
    boardContactPending: number;
    boardContactConflicts: number;
    externalSourceCandidatesPending: number;
  };
  boardContact: {
    brfWithVerifiedBoard: number;
    brfWithVerifiedContactEmail: number;
  };
  recentDocuments: DashboardRecentDocument[];
  recentActivity: DashboardActivityEvent[];
}

export function fetchDashboardSummary(): Promise<DashboardSummary> {
  return getJson(`${API_URL}/dashboard/summary`);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// Avtal / TV & bredband (BRF-006)
// ---------------------------------------------------------------------------

async function sendJson<T>(url: string, method: "POST" | "PATCH", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const errBody = await parseErrorBody(res);
    throw new ApiError(res.status, errBody, extractErrorMessage(errBody, `Anrop misslyckades (${res.status}).`));
  }
  return res.json() as Promise<T>;
}

export type ServiceType = "BROADBAND" | "TV" | "TELEPHONY" | "OTHER";
export type AgreementStatus = "ACTIVE" | "EXPIRED" | "TERMINATED" | "UPCOMING" | "UNKNOWN";
export type PriceUnit = "PER_APARTMENT_MONTH" | "TOTAL_MONTH" | "TOTAL_YEAR";

export const SERVICE_TYPE_LABELS: Record<ServiceType, string> = {
  BROADBAND: "Bredband",
  TV: "TV",
  TELEPHONY: "Telefoni",
  OTHER: "Övrigt",
};

export const AGREEMENT_STATUS_LABELS: Record<AgreementStatus, string> = {
  ACTIVE: "Aktivt",
  EXPIRED: "Utgånget",
  TERMINATED: "Avslutat",
  UPCOMING: "Kommande",
  UNKNOWN: "Okänt",
};

export const PRICE_UNIT_LABELS: Record<PriceUnit, string> = {
  PER_APARTMENT_MONTH: "kr/lgh/mån",
  TOTAL_MONTH: "kr/mån totalt",
  TOTAL_YEAR: "kr/år totalt",
};

export const DATA_QUALITY_LABELS: Record<DataQualityLevel, string> = {
  VERIFIED: "Verifierad",
  CALCULATED: "Beräknad",
  INFERRED: "Härledd",
  UNKNOWN: "Okänd",
};

export interface DerivedPrice {
  unit: PriceUnit;
  dataQuality: "CALCULATED";
  amount: number;
  basis: { sourceAmount: number; sourceUnit: PriceUnit; apartmentCount: number | null };
}

export interface PriceCalculationBasisItem {
  id: string;
  basisType: string;
  numericValue: number;
  unit: string | null;
  notes: string | null;
}

export interface PriceRecordItem {
  id: string;
  amount: number;
  unit: PriceUnit;
  dataQuality: DataQualityLevel;
  vatIncluded: boolean | null;
  currency: string;
  validFrom: string;
  validTo: string | null;
  sourceReferenceId: string | null;
  createdAt: string;
  calculationBases: PriceCalculationBasisItem[];
  derivedPrices: DerivedPrice[];
}

export interface FieldEvidenceItem {
  id: string;
  fieldName: string;
  dataQuality: DataQualityLevel;
  createdAt: string;
  createdByName: string | null;
  retractedAt: string | null;
  valueDate?: string | null;
  valueInt?: number | null;
  valueBool?: boolean | null;
  valueText?: string | null;
  valueSupplierName?: string | null;
  source: {
    type: string;
    description: string | null;
    url: string | null;
    capturedAt: string | null;
    documentId: string | null;
    documentTitle: string | null;
  };
  sourceReference: { pageNumber: number | null; excerpt: string | null };
}

export interface AgreementServiceItem {
  id: string;
  agreementId: string;
  serviceType: ServiceType;
  supplierId: string | null;
  supplierName: string | null;
  validFrom: string;
  validTo: string | null;
  speedDownMbps: number | null;
  speedUpMbps: number | null;
  tvPackageName: string | null;
  tvBoxCount: number | null;
  groupAgreement: boolean | null;
  notes: string | null;
  currentPrice: PriceRecordItem | null;
}

export interface AgreementServiceDetail extends AgreementServiceItem {
  priceHistory: PriceRecordItem[];
  fieldEvidence: FieldEvidenceItem[];
}

export interface AgreementListItem {
  id: string;
  brfId: string;
  name: string | null;
  startDate: string | null;
  endDate: string | null;
  noticePeriodMonths: number | null;
  contractLengthMonths: number | null;
  autoRenew: boolean | null;
  renewalPeriodMonths: number | null;
  comment: string | null;
  status: AgreementStatus;
  services: AgreementServiceItem[];
  currentPrice: PriceRecordItem | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgreementDetail {
  id: string;
  brf: { id: string; name: string; apartmentCount: number | null };
  name: string | null;
  startDate: string | null;
  endDate: string | null;
  noticePeriodMonths: number | null;
  contractLengthMonths: number | null;
  autoRenew: boolean | null;
  renewalPeriodMonths: number | null;
  comment: string | null;
  status: AgreementStatus;
  services: AgreementServiceDetail[];
  priceHistory: PriceRecordItem[];
  currentPrice: PriceRecordItem | null;
  fieldEvidence: FieldEvidenceItem[];
  createdAt: string;
  updatedAt: string;
}

export interface Supplier {
  id: string;
  name: string;
}

export interface SourceInput {
  documentId?: string;
  pageNumber?: number;
  excerpt?: string;
  dataQuality?: DataQualityLevel;
}

export interface CreateAgreementInput {
  name?: string;
  startDate?: string;
  endDate?: string;
  noticePeriodMonths?: number;
  contractLengthMonths?: number;
  autoRenew?: boolean;
  renewalPeriodMonths?: number;
  comment?: string;
  source?: SourceInput;
}

export interface CreatePriceRecordInput {
  amount: number;
  unit: PriceUnit;
  dataQuality: DataQualityLevel;
  vatIncluded?: boolean;
  currency?: string;
  validFrom?: string;
  validTo?: string;
  source?: SourceInput;
}

export interface CreateAgreementServiceInput {
  serviceType: ServiceType;
  supplierId?: string;
  validFrom?: string;
  validTo?: string;
  speedDownMbps?: number;
  speedUpMbps?: number;
  tvPackageName?: string;
  tvBoxCount?: number;
  groupAgreement?: boolean;
  notes?: string;
  source?: SourceInput;
  price?: CreatePriceRecordInput;
}

export type UpdateAgreementServiceInput = Omit<CreateAgreementServiceInput, "price">;

export function fetchAgreementsForBrf(brfId: string): Promise<AgreementListItem[]> {
  return getJson(`${API_URL}/brfs/${brfId}/agreements`);
}

export function fetchAgreement(id: string): Promise<AgreementDetail> {
  return getJson(`${API_URL}/agreements/${id}`);
}

export function createAgreement(brfId: string, dto: CreateAgreementInput): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/brfs/${brfId}/agreements`, "POST", dto);
}

export function updateAgreement(id: string, dto: CreateAgreementInput): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/agreements/${id}`, "PATCH", dto);
}

export function terminateAgreement(id: string, comment?: string): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/agreements/${id}/terminate`, "POST", { comment });
}

export function createAgreementService(
  agreementId: string,
  dto: CreateAgreementServiceInput,
): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/agreements/${agreementId}/services`, "POST", dto);
}

export function updateAgreementService(
  serviceId: string,
  dto: UpdateAgreementServiceInput,
): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/agreement-services/${serviceId}`, "PATCH", dto);
}

export function addPriceToAgreement(agreementId: string, dto: CreatePriceRecordInput): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/agreements/${agreementId}/prices`, "POST", dto);
}

export function addPriceToService(serviceId: string, dto: CreatePriceRecordInput): Promise<AgreementDetail> {
  return sendJson(`${API_URL}/agreement-services/${serviceId}/prices`, "POST", dto);
}

export function fetchSuppliers(search?: string): Promise<Supplier[]> {
  const qs = search ? `?search=${encodeURIComponent(search)}` : "";
  return getJson(`${API_URL}/suppliers${qs}`);
}

export function createSupplier(name: string): Promise<Supplier> {
  return sendJson(`${API_URL}/suppliers`, "POST", { name });
}

// ---------------------------------------------------------------------------
// Bolagsverket - GRUNDPRINCIP (BRF-005C): BRF-Portalen skiljer på sin egen
// lokala/master-data (Brf) och Bolagsverkets externa myndighetsdata (den
// senast importerade BolagsverketOrganisation-snapshoten). INGEN automatisk
// synk mellan dem - "compare" jämför bara två datakällor sida vid sida, och
// gör INGET nätverksanrop (läser bara den lagrade snapshoten). Endast ett
// uttryckligt "Uppdatera från Bolagsverket" hämtar en ny snapshot.
// Säkerhetsprincip vid apply: frontend skickar ENDAST fältnamn, ALDRIG
// värden - backend läser värdet självständigt (från den lagrade snapshoten).
// ---------------------------------------------------------------------------

/**
 * BRF-005D: Bolagsverkets senast IMPORTERADE snapshot för en BRF - de
 * "Officiella uppgifter"-fälten på BRF-sidan. Helt separat från Brf; ingen
 * automatisk synk skriver hit eller därifrån.
 */
export interface BolagsverketOrganisationSnapshot {
  organisationNumber: string;
  name: string | null;
  organisationForm: string | null;
  status: string | null;
  businessDescription: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  registeredAt: string | null;
  fetchedAt: string;
}

export type ComparisonStatus = "SAME" | "LOCAL_ONLY" | "REMOTE_ONLY" | "DIFFERENT" | "BOTH_EMPTY";

export interface FieldComparison {
  field: string;
  localValue: string | null;
  remoteValue: string | null;
  status: ComparisonStatus;
}

/**
 * BRF-005E: en REN, härledd förklaring till VARFÖR adressen skiljer sig -
 * ett rent UX-lager, påverkar aldrig SAME/DIFFERENT-status. `null` betyder
 * att inget adressfält skiljer sig.
 */
export type AddressDifferenceExplanation =
  | "LIKELY_MANAGER_ADDRESS"
  | "SAME_STREET_DIFFERENT_NUMBER"
  | "SAME_ADDRESS_DIFFERENT_SUFFIX"
  | "DIFFERENT_POSTAL_ADDRESS"
  | "OTHER_ADDRESS_DIFFERENCE";

export const ADDRESS_DIFFERENCE_EXPLANATION_LABELS: Record<AddressDifferenceExplanation, string> = {
  LIKELY_MANAGER_ADDRESS: "Förvaltaradress",
  SAME_STREET_DIFFERENT_NUMBER: "Annat husnummer",
  SAME_ADDRESS_DIFFERENT_SUFFIX: "Annat suffix",
  DIFFERENT_POSTAL_ADDRESS: "Annan ort",
  OTHER_ADDRESS_DIFFERENCE: "Annan adress",
};

export const ADDRESS_DIFFERENCE_EXPLANATION_DESCRIPTIONS: Record<AddressDifferenceExplanation, string> = {
  LIKELY_MANAGER_ADDRESS:
    "Troligen gemensam korrespondensadress via förvaltare. Samma adress används av flera föreningar.",
  SAME_STREET_DIFFERENT_NUMBER: "Samma gata men annat husnummer.",
  SAME_ADDRESS_DIFFERENT_SUFFIX: "Samma gata och nummer men annat bokstavssuffix.",
  DIFFERENT_POSTAL_ADDRESS: "Adresserna avser olika orter eller postnummerområden.",
  OTHER_ADDRESS_DIFFERENCE: "Adresserna skiljer sig åt - orsaken är inte säkerställd.",
};

export interface BrfComparisonResult {
  brfId: string;
  brfName: string;
  localOrganisationNumber: string | null;
  queriedOrganisationNumber: string;
  identityConflict: boolean;
  fields: FieldComparison[];
  /** ISO-tidsstämpel för senast kända Bolagsverket-kontroll, eller null om ingen kontroll skett än. */
  lastCheckedAt?: string | null;
  /** ISO-tidsstämpel för senaste faktiska fältuppdatering via apply, eller null. */
  lastAppliedAt?: string | null;
  /** ISO-tidsstämpel för senaste gången Bolagsverket-snapshoten hämtades, eller null om BRF:en aldrig importerats. Om null är `fields` alltid tom. */
  remoteFetchedAt?: string | null;
  /** BRF-005E: härledd förklaring till adressavvikelsen, eller null om ingen adressskillnad finns. */
  addressDifferenceExplanation?: AddressDifferenceExplanation | null;
}

export interface AppliedFieldResult {
  field: string;
  previousValue: string | null;
  newValue: string;
}

export interface ApplyBolagsverketResult {
  brfId: string;
  appliedFields: AppliedFieldResult[];
  skippedFields: string[];
}

export const COMPARISON_FIELD_LABELS: Record<string, string> = {
  name: "Namn",
  municipality: "Kommun",
  correspondenceCareOf: "c/o",
  correspondenceStreet: "Adress",
  correspondencePostalCode: "Postnummer",
  correspondencePostalCity: "Postort",
  registeredAt: "Registreringsdatum",
  organisationForm: "Organisationsform",
  status: "Status",
  businessDescription: "Verksamhetsbeskrivning",
};

/**
 * Neutrala etiketter (BRF-005C, krav #9): en jämförelse mellan två
 * datakällor, inte ett fel-tillstånd. "DIFFERENT" betyder bara att
 * BRF-Portalen och Bolagsverket har olika uppgifter just nu - inte att den
 * lokala uppgiften är felaktig.
 */
export const COMPARISON_STATUS_LABELS: Record<ComparisonStatus, string> = {
  SAME: "Lika",
  DIFFERENT: "Skiljer sig åt",
  LOCAL_ONLY: "Endast i BRF-Portalen",
  REMOTE_ONLY: "Endast hos Bolagsverket",
  BOTH_EMPTY: "Tomt på båda håll",
};

async function getJsonWithApiError<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, `Anrop misslyckades (${res.status}).`));
  }
  return res.json() as Promise<T>;
}

/** READ-ONLY och gör INGET nätverksanrop - jämför bara mot den redan lagrade Bolagsverket-snapshoten. */
export function fetchBolagsverketComparison(brfId: string): Promise<BrfComparisonResult> {
  return getJsonWithApiError(`${API_URL}/brfs/${brfId}/bolagsverket/compare`);
}

/** Det enda stället en NY hämtning från Bolagsverket triggas - hämtar en färsk snapshot och returnerar den uppdaterade jämförelsen. */
export function refreshBolagsverketComparison(brfId: string): Promise<BrfComparisonResult> {
  return sendJson(`${API_URL}/brfs/${brfId}/bolagsverket/refresh`, "POST");
}

/** `fields`: endast fältnamn (t.ex. "correspondenceStreet") - aldrig värden. Backend läser värdet självständigt från den lagrade Bolagsverket-snapshoten. */
export function applyBolagsverketFields(brfId: string, fields: string[]): Promise<ApplyBolagsverketResult> {
  return sendJson(`${API_URL}/brfs/${brfId}/bolagsverket/apply`, "POST", { fields });
}

// ---------------------------------------------------------------------------
// Bolagsverket - masskontroll av hela registret (READ-ONLY vad gäller BRF-data,
// se backend/src/bolagsverket/bulk-check/). Ingen apply sker härifrån.
// ---------------------------------------------------------------------------

export type BolagsverketBulkCheckStatus = "RUNNING" | "COMPLETED" | "FAILED";

export interface BolagsverketBulkCheckRun {
  id: string;
  startedAt: string;
  completedAt: string | null;
  status: BolagsverketBulkCheckStatus;
  totalCount: number;
  checkedCount: number;
  noDifferencesCount: number;
  remoteOnlyOnlyCount: number;
  hasDifferentCount: number;
  identityConflictCount: number;
  checkErrorCount: number;
  errorMessage: string | null;
}

/**
 * BRF-005B: fältnivåmedvetna BRF-utfall. NO_DIFFERENCES täcker även BRF:er
 * med enbart LOCAL_ONLY-fält (kräver ingen åtgärd - inget lokalt värde
 * skrivs över). REMOTE_ONLY_ONLY kan kompletteras UTAN att skriva över
 * något befintligt lokalt värde - skiljs medvetet från HAS_DIFFERENT.
 */
export type BolagsverketCheckOutcome =
  | "NO_DIFFERENCES"
  | "REMOTE_ONLY_ONLY"
  | "HAS_DIFFERENT"
  | "IDENTITY_CONFLICT"
  | "CHECK_ERROR";

export const BOLAGSVERKET_CHECK_OUTCOME_LABELS: Record<BolagsverketCheckOutcome, string> = {
  NO_DIFFERENCES: "Inga avvikelser",
  REMOTE_ONLY_ONLY: "Kan kompletteras",
  HAS_DIFFERENT: "Har värden som skiljer sig",
  IDENTITY_CONFLICT: "Identitetskonflikt",
  CHECK_ERROR: "Kunde inte kontrolleras",
};

export interface BrfCheckStatusItem {
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  outcome: BolagsverketCheckOutcome | null;
  sameCount: number;
  differentCount: number;
  remoteOnlyCount: number;
  localOnlyCount: number;
  bothEmptyCount: number;
  /** = differentCount + remoteOnlyCount - total antal relevanta avvikelser. */
  differingFieldCount: number;
  /** BRF-005D: fältspecifik klassificering - se backend check/derive-check-outcome.ts. */
  nameDifferent: boolean;
  careOfDifferent: boolean;
  addressDifferentCount: number;
  /** BRF-005E: härledd förklaring till adressavvikelsen, eller null om addressDifferentCount===0. */
  addressDifferenceExplanation: AddressDifferenceExplanation | null;
  identityConflict: boolean;
  lastAttemptedAt: string | null;
  lastSucceededAt: string | null;
  errorMessage: string | null;
  /** Identitetskonflikt, kontrollfel eller adressavvikelse - namn-/c-o-skillnader räknas INTE hit (BRF-005D). */
  needsReview: boolean;
}

export function triggerBolagsverketBulkCheck(): Promise<BolagsverketBulkCheckRun> {
  return sendJson(`${API_URL}/bolagsverket/bulk-check`, "POST");
}

export function fetchLatestBolagsverketBulkCheckRun(): Promise<BolagsverketBulkCheckRun | null> {
  return getJsonWithApiError(`${API_URL}/bolagsverket/bulk-check/latest`);
}

export function fetchBolagsverketCheckStatus(): Promise<BrfCheckStatusItem[]> {
  return getJsonWithApiError(`${API_URL}/bolagsverket/check-status`);
}

export function fetchBolagsverketReviewQueue(): Promise<BrfCheckStatusItem[]> {
  return getJsonWithApiError(`${API_URL}/bolagsverket/review-queue`);
}

// ---------------------------------------------------------------------------
// Bolagsverket - massimport av registret (BRF-005C, se backend/src/bolagsverket/
// bulk-import/). HÄMTAR OCH UPSERTAR ENDAST BolagsverketOrganisation-snapshots
// - rör aldrig Brf-fält. Helt separat åtgärd från "Kontrollera alla mot
// Bolagsverket" (bulk-check), som numera bara läser redan importerade
// snapshots utan nätverksanrop.
// ---------------------------------------------------------------------------

export type BolagsverketBulkImportStatus = "RUNNING" | "COMPLETED" | "FAILED";

export interface BolagsverketBulkImportRun {
  id: string;
  startedAt: string;
  completedAt: string | null;
  status: BolagsverketBulkImportStatus;
  totalCount: number;
  checkedCount: number;
  importedCount: number;
  failedCount: number;
  errorMessage: string | null;
}

export function triggerBolagsverketBulkImport(): Promise<BolagsverketBulkImportRun> {
  return sendJson(`${API_URL}/bolagsverket/bulk-import`, "POST");
}

export function fetchLatestBolagsverketBulkImportRun(): Promise<BolagsverketBulkImportRun | null> {
  return getJsonWithApiError(`${API_URL}/bolagsverket/bulk-import/latest`);
}

// ---------------------------------------------------------------------------
// Bolagsverket - konsoliderad statussammanfattning för dashboardpanelen
// (BRF-005D, krav #7). Slår ihop import- och kontrollstatus i EN vy.
// ---------------------------------------------------------------------------

export interface BolagsverketStatusSummary {
  snapshotCount: number;
  brfWithOrgNumberCount: number;
  lastFullImportAt: string | null;
  identityConflictCount: number;
  checkErrorCount: number;
  addressDiscrepancyCount: number;
  staleSnapshotCount: number;
  staleThresholdDays: number;
}

export function fetchBolagsverketStatus(): Promise<BolagsverketStatusSummary> {
  return getJsonWithApiError(`${API_URL}/bolagsverket/status`);
}

// ---------------------------------------------------------------------------
// Massdiscovery (BRF-017) - orkestrerar den REDAN BEFINTLIGA Document
// Discovery/External Source Discovery/styrelse-kontakt-sökningen över många
// BRF:er. Se backend/src/bulk-discovery/.
// ---------------------------------------------------------------------------

export type BulkDiscoveryType = "DOCUMENTS" | "EXTERNAL_SOURCES" | "BOTH";
export type BulkDiscoverySelectionMode = "ALL" | "SELECTED" | "NEVER_RUN" | "OLDER_THAN_DAYS";
export type BulkDiscoveryRunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED" | "CANCELLED";
export type BulkDiscoveryItemStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "SKIPPED";

export const BULK_DISCOVERY_TYPE_LABELS: Record<BulkDiscoveryType, string> = {
  DOCUMENTS: "Dokument",
  EXTERNAL_SOURCES: "Externa källor (+ styrelse/kontakt)",
  BOTH: "Båda",
};

export const BULK_DISCOVERY_SELECTION_LABELS: Record<BulkDiscoverySelectionMode, string> = {
  ALL: "Alla BRF:er",
  SELECTED: "Valda BRF:er",
  NEVER_RUN: "Ej tidigare kontrollerade",
  OLDER_THAN_DAYS: "Äldre än X dagar",
};

export const BULK_DISCOVERY_RUN_STATUS_LABELS: Record<BulkDiscoveryRunStatus, string> = {
  PENDING: "Väntar",
  RUNNING: "Pågår",
  COMPLETED: "Klar",
  PARTIAL: "Delvis klar",
  FAILED: "Misslyckad",
  CANCELLED: "Avbruten",
};

export const BULK_DISCOVERY_ITEM_STATUS_LABELS: Record<BulkDiscoveryItemStatus, string> = {
  PENDING: "Väntar",
  RUNNING: "Pågår",
  COMPLETED: "Klar",
  FAILED: "Misslyckad",
  SKIPPED: "Hoppades över",
};

export interface BulkDiscoveryPreview {
  type: BulkDiscoveryType;
  selectionMode: BulkDiscoverySelectionMode;
  totalSelected: number;
  withWebsite: number;
  withoutWebsite: number;
  neverRunDocuments: number | null;
  neverRunExternalSources: number | null;
}

export interface BulkDiscoveryRun {
  id: string;
  type: BulkDiscoveryType;
  selectionMode: BulkDiscoverySelectionMode;
  olderThanDays: number | null;
  status: BulkDiscoveryRunStatus;
  startedAt: string;
  completedAt: string | null;
  concurrency: number;
  totalCount: number;
  pendingCount: number;
  completedCount: number;
  failedCount: number;
  skippedCount: number;
  documentCandidatesFound: number;
  externalSourceCandidatesFound: number;
  boardContactFindingsFound: number;
  cancelRequestedAt: string | null;
  errorMessage: string | null;
}

export interface BulkDiscoveryRunItem {
  id: string;
  runId: string;
  brfId: string;
  brf: { id: string; name: string };
  status: BulkDiscoveryItemStatus;
  startedAt: string | null;
  completedAt: string | null;
  documentCandidatesFound: number;
  externalSourceCandidatesFound: number;
  boardContactFindingsFound: number;
  errorReason: string | null;
}

export interface BulkDiscoveryRunDetail extends BulkDiscoveryRun {
  items: BulkDiscoveryRunItem[];
}

export interface BulkDiscoveryRunListResponse {
  items: BulkDiscoveryRun[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface BulkDiscoverySelectionParams {
  type: BulkDiscoveryType;
  selectionMode: BulkDiscoverySelectionMode;
  brfIds?: string[];
  olderThanDays?: number;
}

export interface StartBulkDiscoveryParams extends BulkDiscoverySelectionParams {
  concurrency?: number;
}

export function previewBulkDiscovery(params: BulkDiscoverySelectionParams): Promise<BulkDiscoveryPreview> {
  return sendJson(`${API_URL}/discovery/bulk/preview`, "POST", params);
}

export function startBulkDiscovery(params: StartBulkDiscoveryParams): Promise<BulkDiscoveryRun> {
  return sendJson(`${API_URL}/discovery/bulk`, "POST", params);
}

export function listBulkDiscoveryRuns(params: { page?: number; pageSize?: number } = {}): Promise<BulkDiscoveryRunListResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 20));
  return getJsonWithApiError(`${API_URL}/discovery/bulk?${qs.toString()}`);
}

export function fetchBulkDiscoveryRun(id: string): Promise<BulkDiscoveryRunDetail> {
  return getJsonWithApiError(`${API_URL}/discovery/bulk/${id}`);
}

export function resumeBulkDiscoveryRun(id: string): Promise<BulkDiscoveryRun> {
  return sendJson(`${API_URL}/discovery/bulk/${id}/resume`, "POST");
}

export function cancelBulkDiscoveryRun(id: string): Promise<BulkDiscoveryRun> {
  return sendJson(`${API_URL}/discovery/bulk/${id}/cancel`, "POST");
}

// ---------------------------------------------------------------------------
// BRF-019B: Population Discovery + BrfCandidate. Löser ett ANNAT problem än
// Massdiscovery ovan (som crawlar REDAN KÄNDA BRF:er) - denna hittar HELT
// NYA/okända BRF:er inom ett geografiskt scope. Godkännande skapar ALDRIG
// en Brf - se BrfCandidateStatus/§31 i sprintuppdraget.
// ---------------------------------------------------------------------------

export type BrfPopulationSource = "BULK_FILE" | "SVENSKBRF_DIRECTORY" | "MANUAL";
// BRF-019I: utökad - se scope-classification.ts (backend) för varför
// LOCALITY/UNKNOWN lades till (svenskbrf.se katalogiserar efter postort,
// inte kommun - "Mölnlycke" är en ort/tätort, inte en kommun).
export type BrfPopulationScopeType = "MUNICIPALITY" | "LOCALITY" | "UNKNOWN";
export type BrfPopulationRunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
export type BrfCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "DUPLICATE" | "IMPORTED" | "IDENTITY_CONFLICT" | "NOT_BRF";
// BRF-019E: verifieringsutfall från Bolagsverket - MEDVETET skilt från
// BrfCandidateStatus/IdentityConfidence (olika begrepp, se CLAUDE.md-uppdraget §1).
export type BrfCandidateVerificationOutcome = "VERIFIED_BRF" | "NOT_BRF" | "NOT_FOUND" | "IDENTITY_CONFLICT" | "LOOKUP_ERROR" | "NOT_VERIFIABLE";

export const BRF_POPULATION_SOURCE_LABELS: Record<BrfPopulationSource, string> = {
  BULK_FILE: "Bolagsverket/SCB-bulkfil",
  SVENSKBRF_DIRECTORY: "svenskbrf.se",
  MANUAL: "Manuell",
};

export const BRF_POPULATION_RUN_STATUS_LABELS: Record<BrfPopulationRunStatus, string> = {
  PENDING: "Väntar",
  RUNNING: "Kör",
  COMPLETED: "Klar",
  FAILED: "Misslyckades",
};

export const BRF_CANDIDATE_STATUS_LABELS: Record<BrfCandidateStatus, string> = {
  PENDING: "Väntar på granskning",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  DUPLICATE: "Dubblett",
  IMPORTED: "Importerad",
  IDENTITY_CONFLICT: "Identitetskonflikt",
  NOT_BRF: "Ej bostadsrättsförening (Bolagsverket)",
};

export const BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS: Record<BrfCandidateVerificationOutcome, string> = {
  VERIFIED_BRF: "Verifierad BRF",
  NOT_BRF: "Ej BRF",
  NOT_FOUND: "Ej hittad",
  IDENTITY_CONFLICT: "Identitetskonflikt",
  LOOKUP_ERROR: "Verifieringsfel",
  NOT_VERIFIABLE: "Kan inte verifieras",
};

export interface PopulationPreviewCandidate {
  name: string;
  organisationNumber: string | null;
  source: BrfPopulationSource;
  matchResult: "NEW" | "EXACT_MATCH" | "IDENTITY_CONFLICT";
}

// BRF-019I DEL 3/4: status för ett sökområde - klassificering + om skarp
// discovery är aktiverad. `authorizationId` är null om området aldrig
// aktiverats (ingen rad finns ännu).
export interface DiscoveryScopeStatus {
  provider: BrfPopulationSource;
  scopeValue: string;
  scopeType: BrfPopulationScopeType;
  municipalityCode: string | null;
  municipalityName: string | null;
  productionEnabled: boolean;
  authorizationId: string | null;
}

// BRF-019I DEL 5: den persistenta authorization-raden (admin-listvy).
export interface DiscoveryScopeAuthorization {
  id: string;
  provider: BrfPopulationSource;
  scopeValue: string;
  normalizedScopeValue: string;
  scopeType: BrfPopulationScopeType;
  municipalityCode: string | null;
  municipalityName: string | null;
  productionEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BrfPopulationPreview {
  municipality: string;
  // BRF-019I: klassificering + aktiveringsstatus - visas ALLTID, innan
  // användaren ens överväger att aktivera något.
  scope: DiscoveryScopeStatus;
  populationCount: number;
  brfRecordCount: number;
  existingMatchCount: number;
  newCandidateCount: number;
  conflictCount: number;
  // BRF-019H DEL 4: read-only detaljlista, kapad server-side - se newCandidateCount för fullständigt antal.
  newCandidates: PopulationPreviewCandidate[];
  newCandidatesTruncated: boolean;
}

// BRF-019H DEL 13/BRF-019I DEL 16: backend är alltid source of truth för
// produktionsspärren - frontend hårdkodar ALDRIG denna lista själv. Läses
// nu från den persistenta DiscoveryScopeAuthorization-modellen.
export interface BrfDiscoveryConfig {
  previewEnabled: true;
  productionAllowedMunicipalities: string[];
}

export interface BrfPopulationDiscoveryRun {
  id: string;
  source: BrfPopulationSource;
  scopeType: BrfPopulationScopeType;
  scopeValue: string;
  status: BrfPopulationRunStatus;
  startedAt: string;
  completedAt: string | null;
  totalSourceRecords: number;
  totalBrfRecords: number;
  exactMatches: number;
  newCandidates: number;
  conflicts: number;
  errors: number;
  // BRF-019E: live-progress för Bolagsverket-verifieringssteget.
  verificationPending: number;
  verifiedBrf: number;
  notBrf: number;
  notFound: number;
  notVerifiable: number;
  lookupErrors: number;
  nameConflicts: number;
  candidatesCreated: number;
  errorMessage: string | null;
}

export interface BrfPopulationRunListResponse {
  items: BrfPopulationDiscoveryRun[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface BrfCandidateEvidenceItem {
  type: string;
  detail: string | null;
}

export interface BrfCandidate {
  id: string;
  organisationNumber: string | null;
  name: string;
  organisationForm: string | null;
  municipality: string | null;
  municipalityCode: string | null;
  county: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  registrationDate: string | null;
  sourceStatus: string | null;
  identityConfidence: IdentityConfidence;
  candidateStatus: BrfCandidateStatus;
  discoveredAt: string;
  lastObservedAt: string;
  discoveredInRun: { id: string; source: BrfPopulationSource; scopeType: BrfPopulationScopeType; scopeValue: string } | null;
  evidence: BrfCandidateEvidenceItem[];
  reviewedAt: string | null;
  reviewedById: string | null;
  rejectionReason: string | null;
  linkedBrfId: string | null;
  linkedBrf: { id: string; name: string; organisationNumber: string | null } | null;
  // BRF-019E: verifieringsutfall - MEDVETET separat från identityConfidence ovan.
  verificationOutcome: BrfCandidateVerificationOutcome | null;
  verifiedAt: string | null;
  bolagsverketName: string | null;
  bolagsverketOrganisationForm: string | null;
  bolagsverketOrganisationFormKod: string | null;
  bolagsverketRawOrganisationNumber: string | null;
  nameConflict: boolean;
  verificationErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BrfCandidateListResponse {
  items: BrfCandidate[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface BrfCandidateSummary {
  total: number;
  byStatus: Record<BrfCandidateStatus, number>;
}

export type BrfCandidateSortField = "discoveredAt" | "name" | "municipality" | "identityConfidence" | "candidateStatus";

export interface ListBrfCandidatesParams {
  status?: BrfCandidateStatus;
  municipality?: string;
  identityConfidence?: IdentityConfidence;
  source?: BrfPopulationSource;
  // BRF-019G §4: egna filter, medvetet skilda från status/identityConfidence.
  verificationOutcome?: BrfCandidateVerificationOutcome;
  nameConflict?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
  sortBy?: BrfCandidateSortField;
  sortOrder?: SortOrder;
}

export function fetchBrfDiscoveryConfig(): Promise<BrfDiscoveryConfig> {
  return getJsonWithApiError(`${API_URL}/brf-discovery/config`);
}

// BRF-019I DEL 16: liten admin-yta - ersätter den hårdkodade allowlistan.
export function fetchDiscoveryScopeAuthorizations(): Promise<DiscoveryScopeAuthorization[]> {
  return getJsonWithApiError(`${API_URL}/brf-discovery/authorizations`);
}

export function activateDiscoveryScope(provider: BrfPopulationSource, scopeValue: string): Promise<DiscoveryScopeAuthorization> {
  return sendJson(`${API_URL}/brf-discovery/authorizations`, "POST", { provider, scopeValue });
}

export function setDiscoveryScopeAuthorization(id: string, productionEnabled: boolean): Promise<DiscoveryScopeAuthorization> {
  return sendJson(`${API_URL}/brf-discovery/authorizations/${id}`, "PATCH", { productionEnabled });
}

// BRF-019I2: det officiella svenska kommunregistret (SCB) - 290 kommuner,
// fristående från discovery/statistics, återanvändbart av flera framtida
// sidor (se DOKUMENTATION.md). MEDVETET annat namn än den befintliga
// `fetchMunicipalities()` ovan (`GET /brfs/municipalities`, en enkel
// stränglista över kommuner som REDAN förekommer i Brf-tabellen) - de är
// olika begrepp: detta är SCB:s fullständiga, officiella register.
export interface OfficialMunicipality {
  id: string;
  code: string;
  name: string;
  normalizedName: string;
  countyCode: string | null;
  countyName: string | null;
  active: boolean;
  source: string;
  fetchedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface MunicipalityRefreshSummary {
  source: string;
  totalFromSource: number;
  inserted: number;
  updated: number;
  unchanged: number;
  deactivated: number;
  refreshedAt: string;
}

export function fetchOfficialMunicipalities(): Promise<OfficialMunicipality[]> {
  return getJsonWithApiError(`${API_URL}/municipalities`);
}

export function refreshOfficialMunicipalities(): Promise<MunicipalityRefreshSummary> {
  return sendJson(`${API_URL}/municipalities/refresh`, "POST");
}

export function previewBrfPopulationDiscovery(municipality: string): Promise<BrfPopulationPreview> {
  return sendJson(`${API_URL}/brf-discovery/preview`, "POST", { municipality });
}

export function startBrfPopulationDiscovery(municipality: string): Promise<{ runId: string }> {
  return sendJson(`${API_URL}/brf-discovery/runs`, "POST", { municipality });
}

export function listBrfPopulationRuns(params: { page?: number; pageSize?: number; municipality?: string } = {}): Promise<BrfPopulationRunListResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 20));
  if (params.municipality) qs.set("municipality", params.municipality);
  return getJsonWithApiError(`${API_URL}/brf-discovery/runs?${qs.toString()}`);
}

export function fetchBrfPopulationRun(id: string): Promise<BrfPopulationDiscoveryRun> {
  return getJsonWithApiError(`${API_URL}/brf-discovery/runs/${id}`);
}

export function fetchBrfCandidates(params: ListBrfCandidatesParams): Promise<BrfCandidateListResponse> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.identityConfidence) qs.set("identityConfidence", params.identityConfidence);
  if (params.source) qs.set("source", params.source);
  if (params.verificationOutcome) qs.set("verificationOutcome", params.verificationOutcome);
  if (params.nameConflict !== undefined) qs.set("nameConflict", String(params.nameConflict));
  if (params.search) qs.set("search", params.search);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  if (params.sortBy) qs.set("sortBy", params.sortBy);
  if (params.sortOrder) qs.set("sortOrder", params.sortOrder);
  return getJsonWithApiError(`${API_URL}/brf-candidates?${qs.toString()}`);
}

export function fetchBrfCandidatesSummary(): Promise<BrfCandidateSummary> {
  return getJsonWithApiError(`${API_URL}/brf-candidates/summary`);
}

export function fetchBrfCandidate(id: string): Promise<BrfCandidate> {
  return getJsonWithApiError(`${API_URL}/brf-candidates/${id}`);
}

export function approveBrfCandidate(id: string): Promise<BrfCandidate> {
  return sendJson(`${API_URL}/brf-candidates/${id}/approve`, "POST");
}

export function rejectBrfCandidate(id: string, reason?: string): Promise<BrfCandidate> {
  return sendJson(`${API_URL}/brf-candidates/${id}/reject`, "POST", { reason });
}

export function markBrfCandidateDuplicate(id: string, linkedBrfId: string): Promise<BrfCandidate> {
  return sendJson(`${API_URL}/brf-candidates/${id}/duplicate`, "POST", { linkedBrfId });
}

// ---------------------------------------------------------------------------
// Statistik (BRF-020C) - officiell SCB-statistik (server-side snapshots) +
// BRF-Portalens egna siffror. INGEN officiell coverage-% - ingen verifierad
// officiell BRF-population finns ännu (BRF-020B2: ACCESS_REQUIRED).
// ---------------------------------------------------------------------------

export type OfficialStatisticMetric =
  | "POPULATION"
  | "DWELLINGS_TOTAL"
  | "DWELLINGS_TENURE_BRF"
  | "DWELLINGS_BY_BUILDING_PERIOD";

export interface StatisticsMunicipality {
  code: string;
  name: string;
}

export interface OfficialMetricPoint {
  metric: OfficialStatisticMetric;
  value: number;
  unit: string;
  period: string;
  breakdown: string;
  source: string;
  sourceTable: string;
  sourceUpdatedAt: string | null;
  fetchedAt: string;
}

export interface DerivedMetricPoint {
  isDerived: true;
  definition: string;
  value: number;
  unit: "andel";
  period: string;
  numerator: OfficialMetricPoint;
  denominator: OfficialMetricPoint;
}

export interface MunicipalityPortalBlock {
  brfCount: number;
  candidateCount: number;
  candidatesByStatus: Record<string, number>;
  verifiedBrfCandidateCount: number;
  notBrfCandidateCount: number;
  identityConflictCandidateCount: number;
  documentCount: number;
  documentCandidateCount: number;
  asOf: string;
}

export interface MunicipalityStatistics {
  code: string;
  name: string;
  scb: {
    population: OfficialMetricPoint | null;
    dwellingsTotal: OfficialMetricPoint | null;
    dwellingsTenureBrf: OfficialMetricPoint | null;
    tenureBrfShare: DerivedMetricPoint | null;
  };
  portal: MunicipalityPortalBlock;
}

export interface StatisticsOverview {
  municipalities: StatisticsMunicipality[];
  scb: {
    hasData: boolean;
    lastFetchedAt: string | null;
    lastSourceUpdatedAt: string | null;
  };
}

export interface TimeSeriesPoint {
  period: string;
  breakdown: string;
  value: number;
}

export interface TimeSeriesResult {
  metric: OfficialStatisticMetric;
  geographyCode: string;
  geographyName: string;
  unit: string | null;
  source: string;
  sourceTable: string | null;
  fetchedAt: string | null;
  sourceUpdatedAt: string | null;
  points: TimeSeriesPoint[];
}

export interface ScbRefreshSummary {
  source: "SCB";
  municipalities: number;
  metrics: Array<{ metric: OfficialStatisticMetric; tableId: string; dataPoints: number; error?: string }>;
  inserted: number;
  updated: number;
  unchanged: number;
  latestPeriod: string | null;
  refreshedAt: string;
}

export function fetchStatisticsOverview(): Promise<StatisticsOverview> {
  return getJsonWithApiError(`${API_URL}/statistics/overview`);
}

export function fetchAllMunicipalitiesStatistics(): Promise<MunicipalityStatistics[]> {
  return getJsonWithApiError(`${API_URL}/statistics/municipalities`);
}

export function fetchMunicipalityStatistics(code: string): Promise<MunicipalityStatistics> {
  return getJsonWithApiError(`${API_URL}/statistics/municipalities/${code}`);
}

export function fetchStatisticsTimeSeries(
  metric: OfficialStatisticMetric,
  geographyCode: string,
): Promise<TimeSeriesResult> {
  return getJsonWithApiError(
    `${API_URL}/statistics/timeseries?metric=${encodeURIComponent(metric)}&geographyCode=${encodeURIComponent(geographyCode)}`,
  );
}

export function refreshScbStatistics(): Promise<ScbRefreshSummary> {
  return sendJson(`${API_URL}/statistics/refresh/scb`, "POST");
}
