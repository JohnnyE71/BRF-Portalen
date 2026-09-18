const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

export interface ManagingAgent {
  id: string;
  name: string;
  createdAt?: string;
  brfCount?: number;
}

// BRF-021D: den delade statusmotorns steg/status - se
// backend/src/brf/brf-completeness.ts för den auktoritativa definitionen.
export type CompletenessStep = "GRUNDUPPGIFTER" | "WEBBKALLA" | "ARSREDOVISNING" | "STYRELSE" | "KONTAKT" | "TV_BREDBAND";
export type CompletenessStatus =
  | "KLAR"
  | "PAGAR"
  | "KRAVER_GRANSKNING"
  | "SAKNAS"
  | "SOKT_INGA_FYND"
  | "BLOCKERAD"
  // BRF-024F DEL 18: ENDAST för ARSREDOVISNING - se brf-completeness.ts.
  | "KLAR_AKTUELL"
  | "ENDAST_HISTORISK"
  // BRF-025C DEL 27/28: ENDAST för TV_BREDBAND - se brf-completeness.ts.
  | "GRANSKAT_EJ_VERIFIERAT";

// BRF-024F DEL 3: se backend/src/brf/annual-report-currency.ts.
export type AnnualReportCurrency = "CURRENT_PRIORITY" | "RECENT" | "HISTORICAL" | "UNKNOWN";

export interface AnnualReportCurrencySummary {
  latestKnownYear: number | null;
  currency: AnnualReportCurrency;
  hasDocumentWithUnknownYear: boolean;
}

export const ANNUAL_REPORT_CURRENCY_LABELS: Record<AnnualReportCurrency, string> = {
  CURRENT_PRIORITY: "Mest aktuell",
  RECENT: "Aktuell",
  HISTORICAL: "Historisk",
  UNKNOWN: "Okänt årtal",
};

export interface CompletenessStepStatus {
  step: CompletenessStep;
  status: CompletenessStatus;
  /** BRF-113B (datacompletion sync): källans årsredovisningsår när statusen härleds ur ett dokument. */
  year?: number;
  detail: string;
}

// BRF-022A: den "smarta" rekommendationen - se backend/src/brf/brf-recommended-action.ts.
export type BrfActionType =
  | "FIND_WEBSITE"
  | "FIND_ANNUAL_REPORT"
  | "RUN_OCR"
  | "EXTRACT_BOARD"
  | "REVIEW_BOARD"
  | "FIND_CONTACTS"
  | "REVIEW_CONTACTS"
  | "COMPLETE_BROADBAND"
  | "MANUAL_REVIEW"
  | "NONE";

/** BrfWorkItem kan aldrig ha actionType=NONE - se backend/src/work-queue/work-queue.service.ts (QueueableActionType). */
export type QueueableActionType = Exclude<BrfActionType, "NONE">;

export const BRF_ACTION_TYPE_LABELS: Record<BrfActionType, string> = {
  FIND_WEBSITE: "Leta efter webbplats",
  FIND_ANNUAL_REPORT: "Leta efter årsredovisning",
  RUN_OCR: "Kör OCR",
  EXTRACT_BOARD: "Extrahera styrelse",
  REVIEW_BOARD: "Granska styrelse",
  FIND_CONTACTS: "Leta kontaktuppgifter",
  REVIEW_CONTACTS: "Granska kontaktuppgifter",
  COMPLETE_BROADBAND: "Komplettera TV/bredband",
  MANUAL_REVIEW: "Manuell granskning",
  NONE: "Klar",
};

export const QUEUEABLE_ACTION_TYPES: QueueableActionType[] = [
  "FIND_WEBSITE",
  "FIND_ANNUAL_REPORT",
  "RUN_OCR",
  "EXTRACT_BOARD",
  "REVIEW_BOARD",
  "FIND_CONTACTS",
  "REVIEW_CONTACTS",
  "COMPLETE_BROADBAND",
  "MANUAL_REVIEW",
];

// BRF-022C DEL 12: en action-typ hör alltid till ETT steg (utom
// MANUAL_REVIEW, som förekommer på flera olika steg - se
// brf-recommended-action.ts - och därför medvetet UTELÄMNAS här; den
// faller tillbaka till BRF-detaljsidan nedan).
const ACTION_TYPE_STEP: Partial<Record<BrfActionType, CompletenessStep>> = {
  FIND_WEBSITE: "WEBBKALLA",
  FIND_ANNUAL_REPORT: "ARSREDOVISNING",
  RUN_OCR: "ARSREDOVISNING",
  EXTRACT_BOARD: "STYRELSE",
  REVIEW_BOARD: "STYRELSE",
  FIND_CONTACTS: "KONTAKT",
  REVIEW_CONTACTS: "KONTAKT",
  COMPLETE_BROADBAND: "TV_BREDBAND",
};

/**
 * BRF-022C DEL 12: Kontrollerade att `/external-sources/review`,
 * `/documents/candidates` och `/board-contacts/review` redan stöder
 * `brfId`-filtrering - länkar dit istället för att bygga ett nytt,
 * parallellt granskningsgränssnitt. `/brf/:id` (BRF-detaljsidan) är den
 * enda rimliga länken för GRUNDUPPGIFTER (Bolagsverket-jämförelsen öppnas
 * som en dialog DÄR, ingen egen sida) och för ett okänt/ospecifikt steg.
 */
export function reviewLinkForStep(brfId: string, step: CompletenessStep | null): string {
  switch (step) {
    case "WEBBKALLA":
      return `/external-sources/review?brfId=${brfId}`;
    case "ARSREDOVISNING":
      // BRF-116: årsredovisningsfynd granskas och importeras på BRF-sidan
      // (BRF-115); Dokumentfynd är kön över alla föreningar.
      return `/brf/${brfId}#sektion-arsredovisning`;
    case "STYRELSE":
      return `/board-contacts/review?brfId=${brfId}&type=BOARD_MEMBER`;
    case "KONTAKT":
      return `/board-contacts/review?brfId=${brfId}&type=BRF_CONTACT`;
    case "TV_BREDBAND":
      // BRF-025B DEL 31: samma COMPLETE_BROADBAND actionType täcker både
      // SAKNAS och KRAVER_GRANSKNING (se brf-recommended-action.ts) -
      // granskningsvyn själv (DEL 22/23) visar rätt läge utifrån BRF:ens
      // faktiska data, ingen separat länk per status behövs.
      return `/tv-broadband/review?brfId=${brfId}`;
    default:
      return `/brf/${brfId}`;
  }
}

export function reviewLinkForActionType(brfId: string, actionType: BrfActionType): string {
  return reviewLinkForStep(brfId, ACTION_TYPE_STEP[actionType] ?? null);
}

export interface RecommendedAction {
  actionType: BrfActionType;
  label: string;
  reason: string;
  sourceStep: CompletenessStep | null;
  currentStatus: CompletenessStatus | null;
  blocked: boolean;
  requiresHumanApproval: boolean;
}

export interface BrfCompleteness {
  steps: CompletenessStepStatus[];
  nextAction: { label: string; step: CompletenessStep | null };
  /** BRF-022A: den nya, semantiskt prioriterade rekommendationen - `nextAction` bevaras för bakåtkompatibilitet. */
  recommendedAction: RecommendedAction;
  completedSteps: number;
  totalSteps: number;
  /** BRF-024F DEL 16/17: "Senaste årsredovisning"-läsmodellen. */
  annualReportCurrency: AnnualReportCurrencySummary;
}

export const COMPLETENESS_STEP_LABELS: Record<CompletenessStep, string> = {
  GRUNDUPPGIFTER: "Grunduppgifter",
  WEBBKALLA: "Webbkälla",
  ARSREDOVISNING: "Årsredovisning",
  STYRELSE: "Styrelse",
  KONTAKT: "Kontakt",
  TV_BREDBAND: "TV/bredband",
};

export const COMPLETENESS_STATUS_LABELS: Record<CompletenessStatus, string> = {
  KLAR: "Klar",
  PAGAR: "Pågår",
  KRAVER_GRANSKNING: "Kräver granskning",
  SAKNAS: "Saknas",
  SOKT_INGA_FYND: "Sökt – inga fynd",
  BLOCKERAD: "Blockerad",
  KLAR_AKTUELL: "Klar (aktuell)",
  ENDAST_HISTORISK: "Endast historisk",
  GRANSKAT_EJ_VERIFIERAT: "Granskat, ej verifierat",
};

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
  /** BRF-021D: satt av /brfs och GET /brfs/:id - null endast om beräkningen av någon anledning uteblev. */
  completeness?: BrfCompleteness | null;
  /** BRF-022C DEL 10: sammanfattning av AKTIVA (PENDING/RUNNING) arbetsposter för denna BRF - null om ingen aktiv post finns. */
  workQueueStatus?: { activeCount: number; hasStale: boolean } | null;
  /** BRF-023E DEL 26/27/28: true om en FÄRSK, COMPLETED SCB-kontaktpreview har ett importerbart telefon-/e-postvärde för denna BRF. Läses ENDAST från redan persisterad data - orsakar aldrig ett SCB-anrop. */
  scbContactAvailable?: boolean;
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

// BRF-021D DEL 7: "behöver arbete"-filter - matchar backend/src/brf/dto/list-brfs.dto.ts.
export interface ListBrfsParams {
  search?: string;
  municipality?: string;
  managingAgentId?: string;
  page?: number;
  pageSize?: number;
  sortBy?: BrfSortField;
  sortOrder?: SortOrder;
  missingAnnualReport?: boolean;
  needsOcr?: boolean;
  missingBoard?: boolean;
  boardNeedsReview?: boolean;
  missingContact?: boolean;
  contactNeedsReview?: boolean;
  missingTvBroadband?: boolean;
  hasBroadband?: boolean;
  hasTv?: boolean;
  hasGroupAgreement?: boolean;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`API-anrop misslyckades (${res.status}): ${url}`);
  }
  // En del "senaste körning"-endpoints svarar 200 med en HELT TOM body
  // (Content-Length: 0) när ingen rad finns än (t.ex. `findFirst()` -> null
  // genom Nests default JSON-serialisering) - `res.json()` kastar då ett
  // SyntaxError istället för att ge `null`, vilket i sin tur (via en
  // omgivande Promise.all + catch-allt-till-tomt) tyst dolde ALL redan
  // hämtad data i samma anrop. Tom body tolkas därför uttryckligen som null.
  const text = await res.text();
  return (text.length > 0 ? JSON.parse(text) : null) as T;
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
  if (params.missingAnnualReport) qs.set("missingAnnualReport", "true");
  if (params.needsOcr) qs.set("needsOcr", "true");
  if (params.missingBoard) qs.set("missingBoard", "true");
  if (params.boardNeedsReview) qs.set("boardNeedsReview", "true");
  if (params.missingContact) qs.set("missingContact", "true");
  if (params.contactNeedsReview) qs.set("contactNeedsReview", "true");
  if (params.missingTvBroadband) qs.set("missingTvBroadband", "true");
  if (params.hasBroadband) qs.set("hasBroadband", "true");
  if (params.hasTv) qs.set("hasTv", "true");
  if (params.hasGroupAgreement) qs.set("hasGroupAgreement", "true");
  return getJson(`${API_URL}/brfs?${qs.toString()}`);
}

export function fetchBrf(id: string): Promise<BrfDetail> {
  return getJson(`${API_URL}/brfs/${id}`);
}

export function fetchBrfCompleteness(id: string): Promise<BrfCompleteness> {
  return getJson(`${API_URL}/brfs/${id}/completeness`);
}

// ---------------------------------------------------------------------------
// BRF-117A — fysisk adress (read-only upplösning, skild från postadressen)
// ---------------------------------------------------------------------------

export type PhysicalAddressStatus = "UNRESOLVED" | "CANDIDATE" | "VERIFIED" | "CONFLICT" | "NOT_APPLICABLE";
export type PhysicalAddressSource = "BRF_RECORD" | "BOLAGSVERKET" | "LANTMATERIET";
export type AddressShape = "PHYSICAL_ADDRESS" | "POSTAL_ADDRESS" | "BOX_ADDRESS" | "CARE_OF_ADDRESS" | "MANAGER_ADDRESS" | "UNKNOWN";

export interface PhysicalAddressCandidate {
  source: PhysicalAddressSource;
  sourceReference: string;
  raw: { careOf: string | null; street: string | null; postalCode: string | null; postalCity: string | null };
  shape: AddressShape;
  normalized: { streetName: string; houseNumber: string; houseNumberSuffix: string | null; postalCode: string; postalCity: string; comparisonKey: string; display: string } | null;
  eligible: boolean;
  rejectReason: string | null;
}

export interface PhysicalAddressResolution {
  brfId: string;
  status: PhysicalAddressStatus;
  resolvedAt: string;
  resolutionMethod: "VALUE_SHAPE_ONLY" | "LANTMATERIET_FRITEXT" | "NONE";
  confidence: "NONE" | "LOW" | "MEDIUM" | "HIGH";
  primary: PhysicalAddressCandidate | null;
  candidates: PhysicalAddressCandidate[];
  distinctPhysicalAddresses: string[];
  lantmateriet: { attempted: boolean; outcome: string | null; note: string | null; requests: number; matches: { objektidentitet: string; adress: string; exactHouseNumber: boolean }[] };
  buildings: { objektidentitet: string; source: "LANTMATERIET" }[];
  properties: { objektidentitet: string; beteckning: string | null; source: "LANTMATERIET" }[];
  conflicts: string[];
  notes: string[];
  applied: false;
}

export const PHYSICAL_ADDRESS_STATUS_LABELS: Record<PhysicalAddressStatus, string> = {
  UNRESOLVED: "Inte verifierad",
  CANDIDATE: "Kandidat – inte verifierad",
  VERIFIED: "Verifierad via Lantmäteriet",
  CONFLICT: "Behöver granskas",
  NOT_APPLICABLE: "Ingen adress registrerad",
};

export const PHYSICAL_ADDRESS_SOURCE_LABELS: Record<PhysicalAddressSource, string> = {
  BRF_RECORD: "BRF-posten",
  BOLAGSVERKET: "Bolagsverket",
  LANTMATERIET: "Lantmäteriet",
};

export const ADDRESS_SHAPE_LABELS: Record<AddressShape, string> = {
  PHYSICAL_ADDRESS: "gatuadress",
  POSTAL_ADDRESS: "ofullständig postadress",
  BOX_ADDRESS: "boxadress",
  CARE_OF_ADDRESS: "c/o-adress",
  MANAGER_ADDRESS: "förvaltaradress",
  UNKNOWN: "okänd form",
};

export function fetchBrfPhysicalAddress(id: string): Promise<PhysicalAddressResolution> {
  return getJson(`${API_URL}/brfs/${id}/physical-address`);
}

// ---------------------------------------------------------------------------
// BRF-117B — kanonisk fysisk identitet (adress + fastighet(er) + byggnad(er)).
// UI bygger ALDRIG direkt på råa Lantmäteriet-svar - detta är den enda form
// komponenter känner till. Se backend/src/physical-address/physical-identity-types.ts.
// ---------------------------------------------------------------------------

export type PhysicalIdentityStatus = "VERIFIED" | "CANDIDATE" | "CONFLICT" | "UNRESOLVED";

export interface WgsGeometry {
  type: "Polygon" | "MultiPolygon";
  coordinates: number[][][] | number[][][][];
}

export interface PhysicalIdentityAddress {
  street: string;
  postalCode: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  objectId: string | null;
  // BRF-120B — sant för den adress som väljs som primaryAddress (deterministisk
  // regel, se backend/src/physical-address/physical-identity-resolver.ts).
  isPrimary: boolean;
}

export interface PhysicalIdentityProperty {
  objectId: string;
  designation: string | null;
  municipality: string | null;
  geometry: WgsGeometry | null;
  // BRF-130 — beräknad centroid av `geometry`. Fallback-koordinatkälla
  // (prioritet 3, se map-view.ts) - aldrig den primära källan.
  centroid: { lat: number; lng: number } | null;
  arealSqm: number | null;
  // BRF-120B — samtliga belägenhetsadresser Lantmäteriet anger för fastigheten
  // (kan vara fler än 1, se Dalen nr 26: Växthusgatan 20 A + 20 B).
  addresses: PhysicalIdentityAddress[];
}

export interface PhysicalIdentityBuilding {
  objectId: string;
  propertyObjectId: string | null;
  centroid: { lat: number; lng: number } | null;
  geometry: WgsGeometry | null;
  // BRF-130 — Lantmäteriets EGET huvudbyggnad-fält (Byggnad Direkt v3).
  // `null` = Lantmäteriet angav inget värde ("okänt"), INTE "inte
  // huvudbyggnad". Se `selectPrimaryBuilding()` i map-view.ts.
  isMainBuilding: boolean | null;
  // Lantmäteriets nybyggnadsar (byggår), `null` om okänt.
  constructionYear: number | null;
}

export interface PhysicalIdentity {
  brfId: string;
  status: PhysicalIdentityStatus;
  // Bakåtkompatibel: den deterministiskt valda primäradressen (BRF-120B STEG 7).
  primaryAddress: PhysicalIdentityAddress | null;
  properties: PhysicalIdentityProperty[];
  buildings: PhysicalIdentityBuilding[];
  // BRF-120B — samtliga kända adresser för identitetens fastighet/fastigheter,
  // deduplicerade. Innehåller alltid primaryAddress när den finns.
  addresses: PhysicalIdentityAddress[];
  provenance: {
    addressSource: string;
    propertySource: string | null;
    buildingSource: string | null;
    resolvedAt: string;
  };
  notes: string[];
  applied: false;
}

export const PHYSICAL_IDENTITY_STATUS_LABELS: Record<PhysicalIdentityStatus, string> = {
  UNRESOLVED: "Inte verifierad",
  CANDIDATE: "Kandidat – inte verifierad",
  VERIFIED: "Verifierad via Lantmäteriet",
  CONFLICT: "Behöver granskas",
};

export function fetchBrfPhysicalIdentity(id: string): Promise<PhysicalIdentity> {
  return getJson(`${API_URL}/brfs/${id}/physical-identity`);
}

// ---------------------------------------------------------------------------
// BRF-141 - External Register Data Workspace. Ren läsvy över redan lagrad
// källdata (Bolagsverket/SCB/Lantmäteriet) - skild från BRF-Portalens
// bearbetade/canonical data. Gör ALDRIG en mutation eller ett nytt externt
// anrop - `GET /brfs/:id/register-data` läser bara redan persisterad data.
// ---------------------------------------------------------------------------

export type RegisterComparisonOutcome = "OVERENSSTAMMER" | "AVVIKER" | "EJ_JAMFORBART" | "SAKNAS";

export const REGISTER_COMPARISON_LABELS: Record<RegisterComparisonOutcome, string> = {
  OVERENSSTAMMER: "Överensstämmer",
  AVVIKER: "Avviker",
  EJ_JAMFORBART: "Ej jämförbart",
  SAKNAS: "Saknas",
};

export interface BrfRegisterDataResponse {
  canonical: {
    organisationNumber: string | null;
    name: string;
    municipality: string | null;
    correspondenceAddress: string | null;
  };
  bolagsverket: {
    status: "AVAILABLE" | "NOT_AVAILABLE";
    data: {
      organisationNumber: string;
      name: string | null;
      organisationForm: string | null;
      organisationStatus: string | null;
      correspondenceCareOf: string | null;
      correspondenceStreet: string | null;
      correspondencePostalCode: string | null;
      correspondencePostalCity: string | null;
      registeredAt: string | null;
      fetchedAt: string;
    } | null;
  };
  scb: {
    status: "MATCHED" | "NO_BRF" | "MUNICIPALITY_CONFLICT" | "DUPLICATE_ORG_NUMBER" | "NOT_AVAILABLE";
    data: {
      organisationNumber: string;
      scbName: string;
      municipalityCode: string | null;
      municipalityName: string | null;
      phoneStatus: string;
      phoneValidity: string | null;
      emailStatus: string;
      emailValidity: string | null;
      fetchedAt: string;
    } | null;
  };
  lantmateriet: {
    status: PhysicalIdentityStatus;
    verificationMode: "ADDRESS_BASED" | "REGISTER_UNIT_BASED" | "UNKNOWN";
    primaryAddress: PhysicalIdentityAddress | null;
    properties: PhysicalIdentityProperty[];
    buildings: PhysicalIdentityBuilding[];
    addresses: PhysicalIdentityAddress[];
    provenance: {
      addressSource: string;
      propertySource: string | null;
      buildingSource: string | null;
      firstVerifiedAt: string | null;
      lastVerifiedAt: string | null;
    };
  };
  comparison: {
    organisationNumber: RegisterComparisonOutcome;
    name: RegisterComparisonOutcome;
    municipality: RegisterComparisonOutcome;
    correspondenceAddress: RegisterComparisonOutcome;
  };
}

export function fetchBrfRegisterData(id: string): Promise<BrfRegisterDataResponse> {
  return getJson(`${API_URL}/brfs/${id}/register-data`);
}

export const SCB_REGISTER_STATUS_LABELS: Record<BrfRegisterDataResponse["scb"]["status"], string> = {
  MATCHED: "Matchad",
  NO_BRF: "Ingen matchning",
  MUNICIPALITY_CONFLICT: "Kommunkonflikt",
  DUPLICATE_ORG_NUMBER: "Dubblerat org.nr",
  NOT_AVAILABLE: "Ingen data",
};

// ---------------------------------------------------------------------------
// BRF-022A: Arbetskö (BrfWorkItem) - se backend/src/work-queue/. Skapar
// ALDRIG en riktig backend-operation, bara en väntande post i kön.
// ---------------------------------------------------------------------------

export type WorkItemStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type WorkItemPriority = "LOW" | "NORMAL" | "HIGH";

export const WORK_ITEM_STATUS_LABELS: Record<WorkItemStatus, string> = {
  PENDING: "Väntande",
  RUNNING: "Pågår",
  COMPLETED: "Klar",
  FAILED: "Misslyckades",
  CANCELLED: "Avbruten",
};

export const WORK_ITEM_PRIORITY_LABELS: Record<WorkItemPriority, string> = {
  LOW: "Låg",
  NORMAL: "Normal",
  HIGH: "Hög",
};

// BRF-022C DEL 16: EXAKT dessa fem kan startas från UI - måste spegla
// backend/src/work-queue/work-queue-executor.service.ts (EXECUTABLE_ACTION_TYPES) ORDAGRANT.
export const EXECUTABLE_ACTION_TYPES: QueueableActionType[] = [
  "FIND_ANNUAL_REPORT",
  "RUN_OCR",
  "EXTRACT_BOARD",
  "FIND_WEBSITE",
  "FIND_CONTACTS",
];

// BRF-022C DEL 8: dessa tre kräver ALLTID mänsklig granskning - UI ska
// erbjuda en granskningslänk, ALDRIG en "lägg i arbetskön"-knapp för dem.
export const REVIEW_ACTION_TYPES: QueueableActionType[] = [
  "REVIEW_BOARD",
  "REVIEW_CONTACTS",
  "MANUAL_REVIEW",
];

export type WorkItemResultOutcome = "SUCCESS" | "NO_LONGER_APPLICABLE";

export interface WorkItem {
  id: string;
  brfId: string;
  brf: { id: string; name: string; municipality: string | null; organisationNumber: string | null };
  actionType: QueueableActionType;
  status: WorkItemStatus;
  priority: WorkItemPriority;
  reason: string;
  isManualOverride: boolean;
  createdById: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorMessage: string | null;
  /** BRF-022A DEL 22: true om BRF:ens data ändrats så åtgärden inte längre är nödvändig - beräknad vid läsning, aldrig lagrad. Endast relevant/satt för PENDING. */
  isStale: boolean;
  /** BRF-022B DEL 5: satt när status=COMPLETED - skiljer verkligt utfört arbete från ett revaliderat "behövs inte längre". */
  resultOutcome: WorkItemResultOutcome | null;
  resultSummary: string | null;
  /** BRF-022B DEL 5/14: litet, strukturerat resultat - för RUN_OCR uppdateras `pagesProcessed`/`totalPages` löpande UNDER RUNNING (genuin progress). */
  resultData: Record<string, unknown> | null;
  /** BRF-022C DEL 6: BRF:ens FÄRSKT omberäknade rekommenderade nästa steg - endast satt för COMPLETED. Skapar ALDRIG ett nytt work item automatiskt (DEL 7) - bara en visningsuppgift. */
  nextRecommendedAction: RecommendedAction | null;
}

export interface WorkQueueListResponse {
  items: WorkItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface WorkQueueSummary {
  pending: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export interface ListWorkQueueParams {
  status?: WorkItemStatus;
  actionType?: QueueableActionType;
  priority?: WorkItemPriority;
  municipality?: string;
  brfId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export function fetchWorkQueue(params: ListWorkQueueParams = {}): Promise<WorkQueueListResponse> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.actionType) qs.set("actionType", params.actionType);
  if (params.priority) qs.set("priority", params.priority);
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.brfId) qs.set("brfId", params.brfId);
  if (params.search) qs.set("search", params.search);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  return getJsonWithApiError(`${API_URL}/work-queue?${qs.toString()}`);
}

export function fetchWorkQueueSummary(): Promise<WorkQueueSummary> {
  return getJsonWithApiError(`${API_URL}/work-queue/summary`);
}

/** DEL 19: skapar EN arbetspost - utelämnad `actionType` = lägg systemets rekommenderade åtgärd. */
export function createWorkItem(
  brfId: string,
  input: { actionType?: QueueableActionType; priority?: WorkItemPriority } = {},
): Promise<WorkItem> {
  return sendJson(`${API_URL}/work-queue`, "POST", { brfId, ...input });
}

export interface CreateWorkItemsBatchResult {
  items: WorkItem[];
  summary: {
    requested: number;
    created: number;
    skippedDuplicate: number;
    skippedNotApplicable: number;
    skippedNoActionNeeded: number;
    skippedNotFound: number;
  };
}

/** DEL 12/13/14: skapar arbetsposter för flera BRF:er - utelämnad `actionType` = varje BRF:s EGEN rekommendation. */
export function createWorkItemsBatch(
  brfIds: string[],
  input: { actionType?: QueueableActionType; priority?: WorkItemPriority } = {},
): Promise<CreateWorkItemsBatchResult> {
  return sendJson(`${API_URL}/work-queue/batch`, "POST", { brfIds, ...input });
}

export function cancelWorkItem(id: string): Promise<WorkItem> {
  return sendJson(`${API_URL}/work-queue/${id}/cancel`, "POST");
}

/** BRF-022B DEL 11: explicit, bekräftad start av EN väntande arbetspost. */
export function startWorkItem(id: string): Promise<{ queued: true; item: WorkItem }> {
  return sendJson(`${API_URL}/work-queue/${id}/start`, "POST");
}

export interface StartWorkItemsBatchResult {
  queued: number;
  rejected: { id: string; reason: string }[];
}

/** BRF-022B DEL 12: "Starta valda" - körs sekventiellt server-side (max concurrency 1). */
export function startWorkItemsBatch(ids: string[]): Promise<StartWorkItemsBatchResult> {
  return sendJson(`${API_URL}/work-queue/batch-start`, "POST", { ids });
}

/** BRF-022B DEL 17: skapar en NY post från en FAILED - historiken för den gamla posten bevaras. */
export function retryWorkItem(id: string): Promise<WorkItem> {
  return sendJson(`${API_URL}/work-queue/${id}/retry`, "POST");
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

export type DocumentType = "ANNUAL_REPORT" | "ECONOMIC_PLAN" | "BYLAWS" | "AGREEMENT" | "MANAGEMENT_REPORT" | "OTHER";
export type DocumentStatus = "UPLOADED" | "TEXT_EXTRACTED" | "OCR_REQUIRED" | "OCR_RUNNING" | "EXTRACTION_FAILED" | "INDEXED";

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  ANNUAL_REPORT: "Årsredovisning",
  ECONOMIC_PLAN: "Ekonomisk plan",
  BYLAWS: "Stadgar",
  AGREEMENT: "Avtal",
  // BRF-026A DEL 3: en förvaltningsberättelse SOM EGEN, fristående resurs.
  MANAGEMENT_REPORT: "Förvaltningsberättelse",
  OTHER: "Övrigt",
};

export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  UPLOADED: "Uppladdad",
  TEXT_EXTRACTED: "Text extraherad",
  OCR_REQUIRED: "OCR krävs",
  OCR_RUNNING: "OCR pågår",
  EXTRACTION_FAILED: "Fel vid extraktion",
  INDEXED: "Indexerad",
};

// BRF-041A DEL 6/8: förvaltare identifierad från årsredovisningstext (se
// backendens management-company-extractor.ts). `managementType` följer
// EXAKT samma union som backendens ManagementType.
export type DocumentManagementType = "ECONOMIC" | "TECHNICAL" | "BOTH" | "UNKNOWN";

export interface DocumentManagementCompany {
  findingId: string;
  name: string;
  managementType: DocumentManagementType;
  pageNumber: number;
  excerpt: string;
  // BRF-041B DEL 17: diskret gransknings-/apply-status bredvid namnet.
  verificationStatus: AnnualReportReviewStatus;
  applied: boolean;
}

// BRF-092 DEL 2: canonical dokumentproveniens via resolveDocumentProvenance()
// (BRF-091) - se document-provenance-resolver.ts på backend. `sourceName` är
// redan ett begripligt svenskt namn (backend har redan översatt, se DEL 8) -
// aldrig ett internt enum-värde.
export type DocumentProvenanceMode = "CANONICAL" | "LEGACY_FALLBACK" | "UNKNOWN";

export interface DocumentProvenance {
  sourceType: string | null;
  sourceName: string | null;
  directDocumentUrl: string | null;
  discoveryPageUrl: string | null;
  retrievedAt: string | null;
  provenanceMode: DocumentProvenanceMode;
}

// BRF-092 DEL 4: digital/skannad-klassificering via classifyDigitalOriginal()
// (BRF-090) - se digital-original-classification.ts på backend.
export type DigitalOriginalClassification = "DIGITAL_ORIGINAL" | "SCANNED" | "MIXED" | "UNKNOWN";

// BRF-092 DEL 6: UI-labels på svenska. "Digital originalfil" (inte "Digital
// årsredovisning") - undviker att antyda att dokumentet bara råkar vara en
// PDF-fil, se sprintuppdraget DEL 6.
export const DIGITAL_ORIGINAL_CLASSIFICATION_LABELS: Record<DigitalOriginalClassification, string> = {
  DIGITAL_ORIGINAL: "Digital originalfil",
  SCANNED: "Skannad",
  MIXED: "Blandad",
  UNKNOWN: "Okänd",
};

export interface DocumentClassification {
  classification: DigitalOriginalClassification;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  reasonCodes: string[];
  pageCounts: {
    total: number;
    nativeTextLayer: number;
    ocr: number;
    manual: number;
    unknownMethod: number;
  };
}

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
  provenance: DocumentProvenance | null;
  classification: DocumentClassification | null;
  managementCompanies: DocumentManagementCompany[];
}

export interface DocumentListResponse {
  items: DocumentItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type DocumentSortField = "brf" | "documentType" | "title" | "fiscalYear" | "status" | "uploadedAt";

// BRF-041A DEL 7: samma slutna allowlist som backendens MANAGING_AGENT_FILTER_VALUES.
export const MANAGING_AGENT_FILTER_OPTIONS = ["HSB", "Nabo", "Riksbyggen", "SBC", "OTHER", "UNKNOWN"] as const;
export type ManagingAgentFilterValue = (typeof MANAGING_AGENT_FILTER_OPTIONS)[number];

export interface ListDocumentsParams {
  search?: string;
  brfId?: string;
  documentType?: DocumentType;
  status?: DocumentStatus;
  fiscalYear?: number;
  managingAgent?: ManagingAgentFilterValue;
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
  if (params.managingAgent) qs.set("managingAgent", params.managingAgent);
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

// BRF-021B2: generell OCR-fallback för dokument utan maskinläsbar text
// (status OCR_REQUIRED). Startas ALDRIG automatiskt - bara via denna
// explicita åtgärd per dokument.
export interface OcrPageOutcome {
  pageNumber: number;
  textLength: number;
  confidence: number;
}

export interface OcrRunResult {
  documentId: string;
  status: DocumentStatus;
  pagesProcessed: number;
  pagesWithText: number;
  durationMs: number;
  engine: string;
  language: string;
  averageConfidence: number | null;
  pages: OcrPageOutcome[];
  warnings: string[];
  alreadyExtracted: boolean;
}

export function runDocumentOcr(documentId: string): Promise<OcrRunResult> {
  return sendJson(`${API_URL}/documents/${documentId}/ocr`, "POST");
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
  municipality?: string;
  documentType?: DocumentType;
  fiscalYear?: number;
  identityConfidence?: IdentityConfidence;
  discoveryMethod?: DiscoveryMethod;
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
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.documentType) qs.set("documentType", params.documentType);
  if (params.fiscalYear) qs.set("fiscalYear", String(params.fiscalYear));
  if (params.identityConfidence) qs.set("identityConfidence", params.identityConfidence);
  if (params.discoveryMethod) qs.set("discoveryMethod", params.discoveryMethod);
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

// BRF-024C DEL 6/8: samma sju möjliga status - se document-discovery.service.ts.
export type AnnualReportPreviewStatus =
  | "WEBSITE_MISSING"
  | "ANNUAL_REPORT_FOUND"
  | "NO_ANNUAL_REPORT_FOUND"
  | "IDENTITY_CONFLICT"
  | "BLOCKED"
  | "TECHNICAL_ERROR";

export interface AnnualReportPreviewFoundItem {
  url: string;
  suggestedFiscalYear: number | null;
  title: string | null;
  sourceDomain: string;
  discoveryMethod: DiscoveryMethod;
  identityConfidence: IdentityConfidence;
  alreadyCandidate: boolean;
  alreadyImported: boolean;
}

export interface AnnualReportPreviewResult {
  brfId: string;
  brfName: string;
  status: AnnualReportPreviewStatus;
  websiteSource: "BRF_WEBSITE_FIELD" | "APPROVED_EXTERNAL_SOURCE" | null;
  found: AnnualReportPreviewFoundItem[];
  errorMessage?: string;
}

// BRF-024C DEL 8: äkta read-only - skapar ALDRIG DocumentCandidate/DiscoveryRun.
export function previewAnnualReportDiscovery(brfIds: string[]): Promise<AnnualReportPreviewResult[]> {
  return sendJson(`${API_URL}/document-candidates/preview`, "POST", { brfIds });
}

export interface CreateDocumentCandidatesFromPreviewResult {
  brfId: string;
  created: number;
  items: Array<{ url: string; outcome: "CREATED" | "ALREADY_EXISTS" | "NOT_FOUND_IN_FRESH_DISCOVERY" }>;
}

// BRF-024C DEL 9/10: kontrollerad kandidatgenerering FRÅN ett explicit urval - skapar ENDAST DocumentCandidate, aldrig Document.
export function createDocumentCandidatesFromPreview(brfId: string, urls: string[]): Promise<CreateDocumentCandidatesFromPreviewResult> {
  return sendJson(`${API_URL}/brfs/${brfId}/document-discovery/candidates/from-preview`, "POST", { urls });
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
// BRF-053: batch-import + textutvinning för flera DocumentCandidate i EN
// körning, med jobbstatus/progress enligt BRF-052-mönstret (StepHistoryEntry
// återanvänds rakt av - se BrfPopulationDiscoveryRun ovan).
// ---------------------------------------------------------------------------

export type DocumentImportBatchStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";

export interface DocumentImportBatchCandidateResult {
  id: string;
  brfName: string;
  label: string;
  status: DocumentCandidateStatus;
  notes: string | null;
  importedDocumentId: string | null;
}

export interface DocumentImportBatchRun {
  id: string;
  status: DocumentImportBatchStatus;
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: StepHistoryEntry[];
  totalItems: number;
  processedItems: number;
  failedItems: number;
  currentItemLabel: string | null;
  startedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
  candidates: DocumentImportBatchCandidateResult[];
}

export function startDocumentImportBatch(candidateIds: string[]): Promise<{ runId: string }> {
  return sendJson(`${API_URL}/document-candidates/batch-import`, "POST", { candidateIds });
}

export function fetchDocumentImportBatchRun(id: string): Promise<DocumentImportBatchRun> {
  return getJsonWithApiError(`${API_URL}/document-candidates/batch-import/runs/${id}`);
}

export function fetchLatestDocumentImportBatchRun(): Promise<DocumentImportBatchRun | null> {
  return getJsonWithApiError(`${API_URL}/document-candidates/batch-import/runs/latest`);
}

// ---------------------------------------------------------------------------
// Externa källor / webbcrawl (nästa datainsamlingssprint efter Bolagsverket).
// Samma grundprincip: extern information är en kandidat/ett fynd, aldrig en
// automatisk skrivning till Brf.
// ---------------------------------------------------------------------------

export type ExternalSourceKind = "BRF_WEBSITE" | "MANAGER_PAGE" | "BROKER_SITE" | "OTHER";
// BRF-072A: SAME_AS_CURRENT gäller endast BRF_WEBSITE-kandidater vars URL
// redan motsvarar Brf.website - se website-review-classification.ts.
export type ExternalSourceCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "CRAWLED" | "CRAWL_FAILED" | "SAME_AS_CURRENT";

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
  SAME_AS_CURRENT: "Redan registrerad",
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
// Website review & apply (BRF-069). Återanvänder HELT ExternalSourceCandidate
// (kind=BRF_WEBSITE) - ingen parallell datamodell. Se
// backend/src/search-discovery/website-review.service.ts.
// ---------------------------------------------------------------------------

export type WebsiteCandidateRecommendation = "APPROVE" | "REVIEW" | "REJECT";

// BRF-072A DEL 2: se backend/src/search-discovery/website-review-classification.ts
// för den fullständiga, auktoritativa definitionen av varje kategori.
export type PendingClassification =
  | "REAL_REVIEW"
  | "SAME_AS_CURRENT"
  | "DIRECTORY"
  | "ALREADY_APPLIED"
  | "ALREADY_REJECTED"
  | "LEGACY_CONFLICT"
  | "INVALID_URL"
  | "OTHER";

export const PENDING_CLASSIFICATION_LABELS: Record<PendingClassification, string> = {
  REAL_REVIEW: "Väntar på granskning",
  SAME_AS_CURRENT: "Redan registrerad",
  DIRECTORY: "Katalog/aggregator",
  ALREADY_APPLIED: "Redan applicerad",
  ALREADY_REJECTED: "Avvisad",
  LEGACY_CONFLICT: "Samma URL som katalog - kräver beslut",
  INVALID_URL: "Ogiltig URL",
  OTHER: "Övrigt",
};

export interface WebsiteReviewQueueItem {
  candidateId: string;
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  municipality: string | null;
  currentWebsite: string | null;
  candidateUrl: string;
  candidateHostname: string;
  isDirectoryHost: boolean;
  identityConfidence: IdentityConfidence;
  discoveryMethod: DiscoveryMethod;
  status: ExternalSourceCandidateStatus;
  discoveredAt: string;
  appliedAt: string | null;
  recommendation: WebsiteCandidateRecommendation;
  classification: PendingClassification;
}

export interface WebsiteReviewQueueResponse {
  items: WebsiteReviewQueueItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ListWebsiteReviewQueueParams {
  status?: ExternalSourceCandidateStatus | ExternalSourceCandidateStatus[];
  /** BRF-072A DEL 16/18 (bugfix): se motsvarande fält i website-review.service.ts - används av "Väntar på granskning"-fliken istället för status. */
  pendingReviewOnly?: boolean;
  identityConfidence?: IdentityConfidence;
  municipality?: string;
  websiteState?: "NULL" | "SET";
  directoryOnly?: boolean;
  excludeDirectory?: boolean;
  discoveryMethod?: DiscoveryMethod;
  page?: number;
  pageSize?: number;
}

// BRF-072A DEL 18: räknare för de fasta filterflikarna.
export interface WebsiteReviewQueueCounts {
  pending: number;
  approvedOrApplied: number;
  rejected: number;
  directory: number;
  all: number;
}

export function fetchWebsiteReviewQueueCounts(): Promise<WebsiteReviewQueueCounts> {
  return getJsonWithApiError(`${API_URL}/website-review/queue/counts`);
}

export type WebsiteHealthStatus =
  | "LIVE"
  | "REDIRECTED"
  | "HTTP_404"
  | "HTTP_OTHER_ERROR"
  | "DNS_ERROR"
  | "TIMEOUT"
  | "ROBOTS_BLOCKED"
  | "UNKNOWN";

export interface WebsiteHealthResult {
  status: WebsiteHealthStatus;
  finalUrl: string | null;
  detail: string | null;
}

export interface WebsiteReviewDetail {
  candidateId: string;
  brf: {
    id: string;
    name: string;
    organisationNumber: string | null;
    correspondenceStreet: string | null;
    municipality: string | null;
    website: string | null;
  };
  candidate: {
    url: string;
    hostname: string;
    isDirectoryHost: boolean;
    domain: string;
    discoveryMethod: DiscoveryMethod;
    notes: string | null;
    discoveredAt: string;
    status: ExternalSourceCandidateStatus;
    appliedAt: string | null;
  };
  originalConfidence: IdentityConfidence;
  currentConfidence: IdentityConfidence | null;
  currentEvidenceTypes: string[];
  missingForApprove: string[];
  recommendation: WebsiteCandidateRecommendation;
  recommendationReason: string;
  candidateHealth: WebsiteHealthResult | null;
  currentWebsiteHealth: WebsiteHealthResult | null;
}

export interface ApplyWebsiteCandidateResult {
  outcome: "APPLIED" | "ALREADY_APPLIED";
  website: string;
}

export function fetchWebsiteReviewQueue(
  params: ListWebsiteReviewQueueParams,
): Promise<WebsiteReviewQueueResponse> {
  const qs = new URLSearchParams();
  if (params.status) {
    // BRF-072A DEL 17: en array skickas som upprepade status=-nycklar
    // (?status=APPROVED&status=SAME_AS_CURRENT) - qs/Express radar
    // automatiskt upp dem till en array på backend-sidan igen.
    for (const s of Array.isArray(params.status) ? params.status : [params.status]) {
      qs.append("status", s);
    }
  }
  if (params.pendingReviewOnly) qs.set("pendingReviewOnly", "true");
  if (params.identityConfidence) qs.set("identityConfidence", params.identityConfidence);
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.websiteState) qs.set("websiteState", params.websiteState);
  if (params.directoryOnly) qs.set("directoryOnly", "true");
  if (params.excludeDirectory) qs.set("excludeDirectory", "true");
  if (params.discoveryMethod) qs.set("discoveryMethod", params.discoveryMethod);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  return getJsonWithApiError(`${API_URL}/website-review/queue?${qs.toString()}`);
}

export function fetchWebsiteReviewDetail(candidateId: string): Promise<WebsiteReviewDetail> {
  return getJsonWithApiError(`${API_URL}/website-review/candidates/${candidateId}`);
}

export async function applyWebsiteCandidate(
  candidateId: string,
  options: { replace?: boolean } = {},
): Promise<ApplyWebsiteCandidateResult> {
  const res = await fetch(`${API_URL}/website-review/candidates/${candidateId}/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte applicera webbplatsen."));
  }
  return res.json() as Promise<ApplyWebsiteCandidateResult>;
}

// ---------------------------------------------------------------------------
// BRF-081: Promotion Review - se backend/src/brf-discovery/promotion-review.service.ts.
// Samma mönster som website-review ovan (paginerad kö + separat counts-
// endpoint + explicit åtgärdsendpoint) - `review()` skapar/länkar ALDRIG en
// Brf, se CLAUDE.md DEL 14/15.
// ---------------------------------------------------------------------------

export type PromotionPolicyResult = "AUTO_READY" | "MANUAL_REVIEW" | "BLOCKED";
export type PromotionReviewStatus = "NOT_REVIEWED" | "APPROVE_FOR_PROMOTION" | "REJECT" | "KEEP_REVIEW";
export type PromotionSource = "SCB" | "SVENSKBRF" | "SCB_AND_SVENSKBRF" | "UNKNOWN";

export interface PromotionPolicyFact {
  code: string;
  label: string;
}

export interface PromotionReviewQueueItem {
  candidateId: string;
  organisationNumber: string | null;
  name: string;
  municipality: string | null;
  address: string | null;
  legalForm: string | null;
  activityStatus: string;
  activityCheckedAt: string | null;
  geographicStatus: string;
  scbResult: string;
  scbDetail: string | null;
  source: PromotionSource;
  latestEvidenceAt: string | null;
  discoveryStatus: string;
  policyResult: PromotionPolicyResult;
  policyReasons: PromotionPolicyFact[];
  blockedReason: string | null;
  manualReviewReason: string | null;
  manualReviewTier: string | null;
  reviewDecision: PromotionReviewStatus;
  reviewedAt: string | null;
  reviewedById: string | null;
  reviewReason: string | null;
}

export interface PromotionReviewQueueResponse {
  items: PromotionReviewQueueItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PromotionReviewCounts {
  AUTO_READY: number;
  MANUAL_REVIEW: number;
  BLOCKED: number;
  total: number;
}

export interface ListPromotionReviewQueueParams {
  municipality?: string;
  policyResult?: PromotionPolicyResult;
  scbResult?: string;
  activityStatus?: string;
  source?: PromotionSource;
  reviewStatus?: PromotionReviewStatus;
  search?: string;
  page?: number;
  pageSize?: number;
}

export function fetchPromotionReviewQueue(
  params: ListPromotionReviewQueueParams,
): Promise<PromotionReviewQueueResponse> {
  const qs = new URLSearchParams();
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.policyResult) qs.set("policyResult", params.policyResult);
  if (params.scbResult) qs.set("scbResult", params.scbResult);
  if (params.activityStatus) qs.set("activityStatus", params.activityStatus);
  if (params.source) qs.set("source", params.source);
  if (params.reviewStatus) qs.set("reviewStatus", params.reviewStatus);
  if (params.search) qs.set("search", params.search);
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 25));
  return getJsonWithApiError(`${API_URL}/promotion-review/queue?${qs.toString()}`);
}

export function fetchPromotionReviewCounts(): Promise<PromotionReviewCounts> {
  return getJsonWithApiError(`${API_URL}/promotion-review/queue/counts`);
}

export function reviewPromotionCandidate(
  candidateId: string,
  decision: "APPROVE_FOR_PROMOTION" | "REJECT" | "KEEP_REVIEW",
  reason?: string,
): Promise<PromotionReviewQueueItem> {
  return sendJson(`${API_URL}/promotion-review/candidates/${candidateId}/review`, "POST", {
    decision,
    reason,
  });
}

// BRF-082: den skarpa promotion-skrivvägen - se backend/src/brf-discovery/candidate-promotion.service.ts.
// MEDVETET separat från reviewPromotionCandidate ovan (DEL 33) - "Godkänn"
// och "Promotera" är två olika handlingar i UI:t, aldrig en kombinerad knapp.
export type PromotionOutcome = "CREATED" | "ALREADY_PROMOTED" | "ALREADY_REGISTERED" | "BLOCKED";
export interface PromotionResult {
  outcome: PromotionOutcome;
  brfId: string | null;
  blockReason: string | null;
}

export function fetchPromotionPreview(candidateId: string): Promise<PromotionResult> {
  return getJsonWithApiError(`${API_URL}/promotion-review/candidates/${candidateId}/promotion-preview`);
}

export function promoteCandidate(candidateId: string): Promise<PromotionResult> {
  return sendJson(`${API_URL}/promotion-review/candidates/${candidateId}/promote`, "POST");
}

export async function rejectWebsiteCandidate(
  candidateId: string,
  reason?: string,
): Promise<void> {
  const res = await fetch(`${API_URL}/website-review/candidates/${candidateId}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Avvisning misslyckades."));
  }
}

export async function keepCurrentWebsite(candidateId: string): Promise<void> {
  const res = await fetch(`${API_URL}/website-review/candidates/${candidateId}/keep-current`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte behålla nuvarande webbplats."));
  }
}

// BRF-072A DEL 7-9/13-14: read-only preflight + explicit reconciliation för
// historiska SAME_AS_CURRENT/DIRECTORY-kandidater. Körs manuellt (admin-
// knapp), aldrig automatiskt.
export interface ReconciliationPreflightItem {
  candidateId: string;
  brfId: string;
  brfName: string;
  candidateUrl: string;
  domain: string;
  status: ExternalSourceCandidateStatus;
  discoveryMethod: DiscoveryMethod;
  identityConfidence: IdentityConfidence;
}

export interface ReconciliationPreflightReport {
  total: number;
  byStatus: Record<string, number>;
  byDiscoveryMethod: Record<string, number>;
  byConfidence: Record<string, number>;
  byDomain: Record<string, number>;
  items: ReconciliationPreflightItem[];
}

export interface ReconciliationApplyResult {
  reconciled: number;
  reconciledIds: string[];
  skipped: number;
}

export function previewSameAsCurrentReconciliation(): Promise<ReconciliationPreflightReport> {
  return getJsonWithApiError(`${API_URL}/website-review/reconciliation/same-as-current/preview`);
}

export function reconcileSameAsCurrent(): Promise<ReconciliationApplyResult> {
  return sendJson(`${API_URL}/website-review/reconciliation/same-as-current/apply`, "POST");
}

export function previewDirectoryReconciliation(): Promise<ReconciliationPreflightReport> {
  return getJsonWithApiError(`${API_URL}/website-review/reconciliation/directory/preview`);
}

export function reconcileDirectory(): Promise<ReconciliationApplyResult> {
  return sendJson(`${API_URL}/website-review/reconciliation/directory/apply`, "POST");
}

// BRF-072B DEL 8: read-only preflight + explicit reconciliation för
// manuellt verifierade OFFICIAL_HOSTED_WEBSITE-fall (t.ex. föreningsspecifika
// hsb.se-sidor) - samma mönster som ovan.
export function previewVerifiedHostedWebsiteReconciliation(): Promise<ReconciliationPreflightReport> {
  return getJsonWithApiError(`${API_URL}/website-review/reconciliation/verified-hosted/preview`);
}

export function reconcileVerifiedHostedWebsites(): Promise<ReconciliationApplyResult> {
  return sendJson(`${API_URL}/website-review/reconciliation/verified-hosted/apply`, "POST");
}

// BRF-070: fördjupad, begränsad omgranskning (max 3 sidor på samma domän)
// för EN REVIEW-kandidat i taget - read-only, ändrar aldrig Brf.website.
export interface DeepRescorePageResult {
  url: string;
  status: "OK" | "ROBOTS_BLOCKED" | "FETCH_FAILED";
  title: string | null;
  evidenceTypes: string[];
  error?: string;
}

export interface DeepRescoreResult {
  candidateUrl: string;
  hostname: string;
  isDirectoryHost: boolean;
  pagesChecked: DeepRescorePageResult[];
  aggregatedEvidenceTypes: string[];
  deepConfidence: IdentityConfidence | null;
  recommendation: WebsiteCandidateRecommendation;
  recommendationReason: string;
  requestCount: number;
  durationMs: number;
}

export interface WebsiteDeepRescoreReport {
  candidateId: string;
  brfId: string;
  brfName: string;
  candidateUrl: string;
  originalConfidence: IdentityConfidence;
  currentSinglePage: {
    confidence: IdentityConfidence | null;
    evidenceTypes: string[];
    recommendation: WebsiteCandidateRecommendation;
  };
  deepReview: DeepRescoreResult;
}

export async function deepRescoreWebsiteCandidate(candidateId: string): Promise<WebsiteDeepRescoreReport> {
  const res = await fetch(`${API_URL}/website-review/candidates/${candidateId}/deep-rescore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Fördjupad kontroll misslyckades."));
  }
  return res.json() as Promise<WebsiteDeepRescoreReport>;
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

// BRF-049 DEL 2: fyra aktualitetsnivåer - persisteras nu vid observations-
// tillfället (samma sidtext fyndet kom ifrån), se recency-signal-extractor.ts
// (backend, BRF-048) och board-apply-eligibility.ts:s RecencyLevel-kommentar.
export type RecencyLevel = "CURRENT_STRONG" | "CURRENT_PLAUSIBLE" | "UNKNOWN" | "OUTDATED";

export const RECENCY_LEVEL_LABELS: Record<RecencyLevel, string> = {
  CURRENT_STRONG: "Aktuell (innevarande år)",
  CURRENT_PLAUSIBLE: "Sannolikt aktuell (föregående år)",
  UNKNOWN: "Okänd aktualitet",
  OUTDATED: "Föråldrad",
};

// BRF-049 DEL 2/3: samma kategorier som backend/board-apply-preflight.ts -
// SAFE_NEW är den ENDA eligible-kategorin, övriga är blockeringsskäl.
export type BoardApplyCategory =
  | "SAFE_NEW"
  | "IDENTICAL"
  | "CONFLICTING_ROLE"
  | "CONFLICTING_PERSON"
  | "HISTORICAL_ONLY"
  | "INSUFFICIENT_RECENCY"
  | "INSUFFICIENT_VERIFICATION"
  | "AMBIGUOUS_CONTACT_OWNER";

export type ContactApplyCategory =
  | "SAFE_NEW"
  | "IDENTICAL"
  | "CONFLICTING_VALUE"
  | "HISTORICAL_ONLY"
  | "INSUFFICIENT_RECENCY"
  | "INSUFFICIENT_VERIFICATION";

export interface BoardApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: string | null;
  category: BoardApplyCategory;
}

export interface ContactApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: string | null;
  category: ContactApplyCategory;
}

// BRF-049 DEL 6: en kort, användarvänlig förklaring till varför "Applicera"
// är blockerad - visas i UI:t istället för den råa kategorikoden. SAFE_NEW
// ingår (oanvänd - UI:t kollar alltid `eligible` FÖRST) enbart för att
// TypeScript inte kan koppla `eligible`-booleanen till `category`-unionen
// utan en diskriminerad union - se BoardApplyState.
export const BOARD_APPLY_BLOCK_REASON_LABELS: Record<BoardApplyCategory, string> = {
  SAFE_NEW: "",
  IDENTICAL: "Redan representerad av en annan applicerad rad.",
  CONFLICTING_ROLE: "Samma person har redan en annan applicerad roll - kräver mänskligt beslut.",
  CONFLICTING_PERSON: "En annan person innehar redan denna roll - kräver mänskligt beslut.",
  HISTORICAL_ONLY: "Kommer från en årsredovisning, inte en aktuell källa.",
  INSUFFICIENT_RECENCY: "Aktualiteten kan inte verifieras.",
  INSUFFICIENT_VERIFICATION: "Måste verifieras innan den kan appliceras.",
  AMBIGUOUS_CONTACT_OWNER: "Kontaktuppgiften delas av flera olika namngivna personer.",
};

export const CONTACT_APPLY_BLOCK_REASON_LABELS: Record<ContactApplyCategory, string> = {
  SAFE_NEW: "",
  IDENTICAL: "Redan representerad av en annan applicerad rad.",
  CONFLICTING_VALUE: "En annan verifierad källa anger ett annat värde - kräver mänskligt beslut.",
  HISTORICAL_ONLY: "Kommer från en årsredovisning, inte en aktuell källa.",
  INSUFFICIENT_RECENCY: "Aktualiteten kan inte verifieras.",
  INSUFFICIENT_VERIFICATION: "Måste verifieras innan den kan appliceras.",
};

// BRF-093 DEL 6: canonical proveniens för BoardMember/BrfContact - EN
// gemensam form (se board-contact-provenance.ts på backend), samma princip
// som DocumentProvenance (BRF-092). `sourceName` är redan ett begripligt
// svenskt namn för icke-dokumentbaserade källor - null för dokumentbaserade
// fynd (UI:t komponerar "Årsredovisning ÅR" via DOCUMENT_TYPE_LABELS +
// documentFiscalYear, återanvänder BRF-092s befintliga mappning istället
// för en ny).
export type ContactProvenanceResolution = "EXACT_SOURCE" | "SOURCE_ONLY" | "UNKNOWN";

export interface ContactProvenance {
  sourceType: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  sourcePageUrl: string | null;
  documentId: string | null;
  documentType: DocumentType | null;
  documentFiscalYear: number | null;
  retrievedAt: string | null;
  verified: boolean;
  resolution: ContactProvenanceResolution;
}

// BRF-142 STEG 4/18: hur en styrelsepersons telefon/e-post faktiskt kom in
// i systemet - se schema.prisma-kommentaren på BoardMember.contactMethod.
export type ContactAcquisitionMethod = "AUTOMATIC_PUBLIC_ROLE_SOURCE" | "MANUAL_EXTERNAL_LOOKUP" | "MANUAL_ENTRY";

export const CONTACT_ACQUISITION_METHOD_LABELS: Record<ContactAcquisitionMethod, string> = {
  AUTOMATIC_PUBLIC_ROLE_SOURCE: "Automatisk offentlig BRF-källa",
  MANUAL_EXTERNAL_LOOKUP: "Manuellt tillagd (extern personsökning)",
  MANUAL_ENTRY: "Manuellt tillagd",
};

// BRF-142 STEG 10/11: sökunderlag för manuell personsökning - ENDAST en
// sökPARAMETER, aldrig en lagrad slutsats om var personen bor.
export interface PersonSearchHint {
  street: string | null;
  city: string | null;
}

export interface ManualPersonSearchLink {
  service: "HITTA" | "MRKOLL";
  label: string;
  url: string;
  isDirectSearch: boolean;
}

/**
 * BRF-142 STEG 9 — SPEGLAR backend/src/external-sources/manual-person-search-links.ts
 * exakt (samma dubbleringsmönster som redan används för SINGLE_OCCUPANCY_ROLES
 * i denna fil - frontend kan inte importera backend-kod). Ändra ALDRIG denna
 * utan att ändra backend-filen på samma sätt, och tvärtom.
 *
 * Hitta.se: stabil, live-verifierad GET-sök-URL (/sök?vad=<fritext>).
 * Mrkoll.se: sökformuläret är METHOD="POST" - ingen stabil GET-query-URL
 * finns, länken går därför ALLTID till startsidan (aldrig en gissad URL).
 */
export function buildManualPersonSearchLinks(personName: string, hint: PersonSearchHint = { street: null, city: null }): ManualPersonSearchLink[] {
  const query = [personName, hint.street, hint.city]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part && part.length > 0)
    .join(" ") || personName.trim();
  return [
    {
      service: "HITTA",
      label: "Hitta.se",
      url: `https://www.hitta.se/s%C3%B6k?vad=${encodeURIComponent(query)}`,
      isDirectSearch: true,
    },
    {
      service: "MRKOLL",
      label: "Mrkoll.se",
      url: "https://mrkoll.se/",
      isDirectSearch: false,
    },
  ];
}

export interface BoardMember {
  id: string;
  brfId: string;
  name: string;
  role: BoardRole;
  /** Originaltexten källan använde för rollen (t.ex. "Styrelseordförande"), se BRF-016 §4. */
  roleSourceText: string | null;
  email: string | null;
  phone: string | null;
  // BRF-139A: personens styrelseperiod, om källan uttryckligen angav den -
  // null betyder "inte angivet", ALDRIG en gissning.
  startDate: string | null;
  endDate: string | null;
  note: string | null;
  // BRF-142 STEG 2: stabil identitetsnyckel INOM denna BRF (normaliserat
  // namn) - grupperar samma persons rader över flera årsredovisningar/källor.
  personKey: string | null;
  // BRF-142 STEG 4/18: satt ENDAST när kontaktuppgiften har en EGEN källa
  // som skiljer sig från radens vanliga sourceReference (se ProvenanceInfo/
  // ContactMethodInfo i BoardContactCard.tsx) - null = kontakten delar
  // radens vanliga proveniens.
  contactMethod: ContactAcquisitionMethod | null;
  contactSourceLabel: string | null;
  contactSourceUrl: string | null;
  contactComment: string | null;
  contactRegisteredAt: string | null;
  contactRegisteredById: string | null;
  termYear: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  dataQuality: DataQualityLevel;
  verificationStatus: ContactRecordVerificationStatus;
  rejectionReason: string | null;
  sourceReferenceId: string;
  externalSourceCandidateId: string | null;
  documentId: string | null;
  // BRF-021B: räkenskapsåret en ÅRSREDOVISNING avser - satt ENDAST för
  // dokumentbaserade fynd (documentId != null), null för webbcrawl-/
  // manuella fynd.
  reportingYear: number | null;
  // BRF-049 DEL 2: satt vid observationstillfället för webbcrawl-fynd, null annars.
  recencyLevel: RecencyLevel | null;
  appliedAt: string | null;
  appliedById: string | null;
  reviewedAt: string | null;
  reviewedById: string | null;
  createdAt: string;
  updatedAt: string;
  /** Beräknad vid läsning (BRF-016 §13-14) - satt av listForBrf/board-contact-review, inte av enskilda CRUD-anrop. */
  hasConflict?: boolean;
  /** BRF-049 DEL 6: beräknad vid läsning av listForBrf() - styr "Applicera"-knappens synlighet. */
  applyState?: BoardApplyState;
  /** BRF-021B: sidnummer för dokumentbaserade fynd (listForBrf() include:ar detta). BRF-049: source.url för klickbar proveniens. */
  sourceReference?: { pageNumber: number | null; source?: { url: string | null } | null } | null;
  /** BRF-093: canonical proveniens, beräknad vid läsning av listForBrf() - null endast om anroparen inte bad om provenance. */
  provenance?: ContactProvenance | null;
}

// BRF-143 STEG 5: kontaktstatus för en PERSON (inte en enskild rad) -
// härledd, aldrig persisterad. Se backend/src/external-sources/board-member-person-contact.ts.
export type PersonContactStatusValue = "VERIFIED" | "UNVERIFIED" | "CONFLICT" | "NO_CONTACT";

export const PERSON_CONTACT_STATUS_LABELS: Record<PersonContactStatusValue, string> = {
  VERIFIED: "Verifierad",
  UNVERIFIED: "Ej verifierad",
  CONFLICT: "Konflikt",
  NO_CONTACT: "Saknas",
};

export type ContactValueType = "PHONE" | "EMAIL";

export interface PersonContactCandidate {
  type: ContactValueType;
  value: string;
  normalizedValue: string;
  boardMemberId: string;
  verificationStatus: ContactRecordVerificationStatus;
  method: ContactAcquisitionMethod | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
  asOf: string | null;
}

// BRF-143 STEG 2-6 — en person, grupperad över samtliga sina BoardMember-rader
// inom EN BRF (aldrig globalt, se personKey ovan). `currentBoardMemberId`
// pekar alltid på en av `boardMemberIds` - historiken raderas eller döljs
// aldrig, bara den AKTUELLA raden lyfts fram.
export interface PersonBoardView {
  personKey: string;
  name: string;
  currentBoardMemberId: string;
  currentRole: BoardRole;
  currentStartDate: string | null;
  currentEndDate: string | null;
  boardMemberIds: string[];
  phoneStatus: PersonContactStatusValue;
  emailStatus: PersonContactStatusValue;
  primaryPhone: { value: string; boardMemberId: string } | null;
  primaryEmail: { value: string; boardMemberId: string } | null;
  phoneCandidates: PersonContactCandidate[];
  emailCandidates: PersonContactCandidate[];
}

// BRF-021C DEL 2: skiljer föreningens allmänna kanal, en rollbaserad
// brevlåda och en förvaltarkontakt åt - se BrfContactCategory i schema.prisma.
export type BrfContactCategory = "BRF_GENERAL" | "BOARD_ROLE" | "MANAGING_AGENT";

export const BRF_CONTACT_CATEGORY_LABELS: Record<BrfContactCategory, string> = {
  BRF_GENERAL: "Föreningskontakt",
  BOARD_ROLE: "Rollbaserad styrelsekontakt",
  MANAGING_AGENT: "Förvaltare",
};

export type ManagingAgentContactType = "ECONOMIC" | "TECHNICAL" | "ADMINISTRATIVE" | "PROPERTY_CARETAKER" | "OTHER";

export const MANAGING_AGENT_CONTACT_TYPE_LABELS: Record<ManagingAgentContactType, string> = {
  ECONOMIC: "Ekonomisk förvaltning",
  TECHNICAL: "Teknisk förvaltning",
  ADMINISTRATIVE: "Administrativ förvaltning",
  PROPERTY_CARETAKER: "Fastighetsskötsel",
  OTHER: "Övrig förvaltning",
};

export interface BrfContact {
  id: string;
  brfId: string;
  category: BrfContactCategory;
  role: BoardRole | null;
  label: string | null;
  email: string | null;
  phone: string | null;
  contactUrl: string | null;
  managingAgentId: string | null;
  agentType: ManagingAgentContactType | null;
  contactPersonName: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  dataQuality: DataQualityLevel;
  verificationStatus: ContactRecordVerificationStatus;
  rejectionReason: string | null;
  sourceReferenceId: string;
  // BRF-023D: krävs för att UI:t ska kunna visa "Källa: SCB Företagsregister"
  // - en SCB-importerad kontakt saknar (precis som en manuellt registrerad
  // kontakt) både externalSourceCandidateId OCH documentId, så källans
  // typ/beskrivning är den enda signalen som skiljer dem åt.
  // BRF-049 DEL 6: url tillagt för klickbar proveniens.
  sourceReference: {
    source: {
      type: "DOCUMENT" | "WEBSITE" | "EMAIL" | "MANUAL_ENTRY" | "EXCEL_IMPORT" | "AI_INFERENCE" | "EXTERNAL_API" | "OTHER";
      description: string | null;
      capturedAt: string | null;
      url?: string | null;
    };
  };
  externalSourceCandidateId: string | null;
  documentId: string | null;
  // BRF-049 DEL 2: satt vid observationstillfället för webbcrawl-fynd, null annars.
  recencyLevel: RecencyLevel | null;
  appliedAt: string | null;
  appliedById: string | null;
  reviewedAt: string | null;
  reviewedById: string | null;
  createdAt: string;
  updatedAt: string;
  /** BRF-049 DEL 6: beräknad vid läsning av listForBrf() - styr "Applicera"-knappens synlighet. */
  applyState?: ContactApplyState;
  /** BRF-093: canonical proveniens, beräknad vid läsning av listForBrf() - null endast om anroparen inte bad om provenance. */
  provenance?: ContactProvenance | null;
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

export function fetchBoardContactForBrf(
  brfId: string,
): Promise<{ boardMembers: BoardMember[]; contacts: BrfContact[]; personContacts: PersonBoardView[] }> {
  return getJson(`${API_URL}/brfs/${brfId}/board-contact`);
}

export function fetchLatestBoardContactSearchRun(brfId: string): Promise<BoardContactSearchRun | null> {
  return getJson(`${API_URL}/brfs/${brfId}/board-contact/runs/latest`);
}

// BRF-021C DEL 18: read-only jämförelse mot en tidigare importerad
// årsredovisnings styrelse - se BoardContactService.compareToAnnualReport().
export type BoardContactComparisonOutcome = "SAME_PERSON_FOUND_CURRENT" | "NOT_FOUND_CURRENT" | "AMBIGUOUS";

export interface BoardContactComparisonEntry {
  historicalMemberId: string;
  name: string;
  historicalRole: BoardRole;
  outcome: BoardContactComparisonOutcome;
  currentMatches: { id: string; role: BoardRole }[];
}

export function fetchBoardContactComparison(
  brfId: string,
  reportingYear?: number,
): Promise<{ reportingYear: number | null; comparisons: BoardContactComparisonEntry[] }> {
  const qs = reportingYear ? `?reportingYear=${reportingYear}` : "";
  return getJson(`${API_URL}/brfs/${brfId}/board-contact/compare-to-annual-report${qs}`);
}

// BRF-049 DEL 7: den grövre BRF-nivå-jämförelsen (board-composition-comparison.ts,
// BRF-048 DEL 10) - "har ordföranden bytts?"/"hur stor del av styrelsen känns
// igen?", skilt från compare-to-annual-report ovan (per-person-utfall).
export type ChairOutcome = "SAME_CHAIR" | "NEW_CHAIR" | "INSUFFICIENT_DATA";
export type MemberSetOutcome = "SAME_MEMBER_SET" | "PARTIAL_OVERLAP" | "NO_OVERLAP" | "INSUFFICIENT_DATA";

export interface BoardCompositionComparison {
  chairOutcome: ChairOutcome;
  memberSetOutcome: MemberSetOutcome;
  historicalCount: number;
  currentCount: number;
  overlapCount: number;
}

export function fetchBoardCompositionComparison(
  brfId: string,
  reportingYear?: number,
): Promise<{ reportingYear: number | null; comparison: BoardCompositionComparison | null }> {
  const qs = reportingYear ? `?reportingYear=${reportingYear}` : "";
  return getJson(`${API_URL}/brfs/${brfId}/board-contact/composition-comparison${qs}`);
}

// BRF-021B: styrelseextraktion från ett REDAN importerat, textextraherat
// Document (ANNUAL_REPORT) - separat från "Sök styrelse & kontakt" ovan
// (som söker i redan verifierade EXTERNA källor, aldrig i dokument).
export interface BoardExtractionResult {
  documentId: string;
  reportingYear: number | null;
  sectionFound: boolean;
  pageNumber: number | null;
  membersFound: number;
  membersCreated: number;
  membersUpdated: number;
}

export function runBoardExtraction(documentId: string): Promise<BoardExtractionResult> {
  return sendJson(`${API_URL}/documents/${documentId}/board-extraction/run`, "POST");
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

// BRF-142 STEG 12: "Lägg till kontaktuppgift" efter en manuell extern
// personsökning - skild från updateBoardMember() ovan, sparar källa/käll-URL/
// kommentar (se AddBoardMemberManualContactDto på backend).
export async function addManualContactToBoardMember(
  id: string,
  input: { type: "PHONE" | "EMAIL"; value: string; sourceLabel?: string; sourceUrl?: string; comment?: string },
): Promise<BoardMember> {
  const res = await fetch(`${API_URL}/board-members/${id}/manual-contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte lägga till kontaktuppgift."));
  }
  return res.json() as Promise<BoardMember>;
}

// BRF-142 STEG 10/11: read-only sökunderlag för manuell personsökning.
export async function fetchBoardMemberSearchHint(brfId: string): Promise<PersonSearchHint> {
  const res = await fetch(`${API_URL}/brfs/${brfId}/board-contact/search-hint`);
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte hämta sökunderlag."));
  }
  return res.json() as Promise<PersonSearchHint>;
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

// BRF-049 DEL 3: DEN faktiska apply-skrivningen - skickar ENDAST id:t, aldrig
// namn/roll (servern omvärderar eligibiliteten själv). Transaktionell och
// idempotent på backend-sidan.
export async function applyBoardMember(
  id: string,
): Promise<{ alreadyApplied: boolean; boardMember: BoardMember }> {
  const res = await fetch(`${API_URL}/board-members/${id}/apply`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte applicera."));
  }
  return res.json() as Promise<{ alreadyApplied: boolean; boardMember: BoardMember }>;
}

export async function addBrfContact(
  brfId: string,
  input: {
    email?: string;
    phone?: string;
    contactUrl?: string;
    category?: BrfContactCategory;
    role?: BoardRole;
    label?: string;
    managingAgentId?: string;
    agentType?: ManagingAgentContactType;
    contactPersonName?: string;
  },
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

// BRF-049 DEL 4: se motsvarande kommentar på applyBoardMember.
export async function applyBrfContact(
  id: string,
): Promise<{ alreadyApplied: boolean; contact: BrfContact }> {
  const res = await fetch(`${API_URL}/brf-contacts/${id}/apply`, { method: "POST" });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte applicera."));
  }
  return res.json() as Promise<{ alreadyApplied: boolean; contact: BrfContact }>;
}

// ---------------------------------------------------------------------------
// Styrelse & kontakt - central granskningskö (BRF-016 §7-9)
// ---------------------------------------------------------------------------

export type BoardContactReviewType = "BOARD_MEMBER" | "BRF_CONTACT";

export const BOARD_CONTACT_REVIEW_TYPE_LABELS: Record<BoardContactReviewType, string> = {
  BOARD_MEMBER: "Styrelseperson",
  BRF_CONTACT: "BRF-kontakt",
};

// BRF-051 DEL 9: enhetlig "kontaktklass" - PERSON (alltid BOARD_MEMBER),
// BOARD_ROLE/BRF_GENERAL (BRF_CONTACT via reclassifyContactReach), OTHER
// (t.ex. en förvaltarkontakt - visas aldrig som en väg till styrelsen).
export type ContactReachCategory = "BOARD_ROLE" | "BRF_GENERAL" | "OTHER";

export interface BoardContactReviewItem {
  id: string;
  type: BoardContactReviewType;
  brfId: string;
  brfName: string;
  brfMunicipality: string | null;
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
  contactCategory: BrfContactCategory | null;
  label: string | null;
  documentId: string | null;
  recencyLevel: RecencyLevel | null;
  appliedAt: string | null;
  appliedById: string | null;
  sourceExcerpt: string | null;
  sourcePageTitle: string | null;
  sourceCapturedAt: string | null;
  contactReachCategory: ContactReachCategory | null;
  // BRF-051 DEL 12: samma BoardApplyState/ContactApplyState-form som
  // BoardMember/BrfContact ovan redan använder - diskriminerad via `type`.
  applyState: BoardApplyState | ContactApplyState;
}

export type ContactClassFilter = "PERSON" | "BOARD_ROLE" | "BRF_GENERAL";

export interface BoardContactReviewFilters {
  status?: ContactRecordVerificationStatus;
  type?: BoardContactReviewType;
  brfId?: string;
  role?: BoardRole;
  conflictOnly?: boolean;
  sourceDomain?: string;
  sortBy?: "lastObservedAt" | "firstObservedAt" | "brfName" | "status";
  sortOrder?: SortOrder;
  recencyLevel?: RecencyLevel[];
  includeHistorical?: boolean;
  contactClass?: ContactClassFilter;
  municipality?: string;
}

function reviewFiltersToQuery(filters: BoardContactReviewFilters): URLSearchParams {
  const qs = new URLSearchParams();
  if (filters.status) qs.set("status", filters.status);
  if (filters.type) qs.set("type", filters.type);
  if (filters.brfId) qs.set("brfId", filters.brfId);
  if (filters.role) qs.set("role", filters.role);
  if (filters.conflictOnly) qs.set("conflictOnly", "true");
  if (filters.sourceDomain) qs.set("sourceDomain", filters.sourceDomain);
  if (filters.sortBy) qs.set("sortBy", filters.sortBy);
  if (filters.sortOrder) qs.set("sortOrder", filters.sortOrder);
  if (filters.recencyLevel?.length) qs.set("recencyLevel", filters.recencyLevel.join(","));
  if (filters.includeHistorical) qs.set("includeHistorical", "true");
  if (filters.contactClass) qs.set("contactClass", filters.contactClass);
  if (filters.municipality) qs.set("municipality", filters.municipality);
  return qs;
}

export function fetchBoardContactReview(filters: BoardContactReviewFilters = {}): Promise<BoardContactReviewItem[]> {
  const query = reviewFiltersToQuery(filters).toString();
  return getJson(`${API_URL}/board-contact-review${query ? `?${query}` : ""}`);
}

// BRF-051 DEL 3: samma poster som fetchBoardContactReview, grupperade per BRF.
export interface BoardContactReviewGroup {
  brfId: string;
  brfName: string;
  brfMunicipality: string | null;
  boardMembers: BoardContactReviewItem[];
  contacts: BoardContactReviewItem[];
}

export function fetchBoardContactReviewGrouped(
  filters: BoardContactReviewFilters = {},
): Promise<BoardContactReviewGroup[]> {
  const query = reviewFiltersToQuery(filters).toString();
  return getJson(`${API_URL}/board-contact-review/grouped${query ? `?${query}` : ""}`);
}

// BRF-051 DEL 11: backend-räknade summeringssiffror - räknas ALDRIG om client-side.
export interface BoardContactReviewFunnelSection {
  current: number;
  approved: number;
  remaining: number;
  applyEligible: number;
  applied: number;
}

export interface BoardContactReviewFunnel {
  boardMembers: BoardContactReviewFunnelSection;
  contacts: BoardContactReviewFunnelSection;
}

export function fetchBoardContactReviewFunnel(
  filters: Pick<BoardContactReviewFilters, "brfId" | "municipality"> = {},
): Promise<BoardContactReviewFunnel> {
  const qs = new URLSearchParams();
  if (filters.brfId) qs.set("brfId", filters.brfId);
  if (filters.municipality) qs.set("municipality", filters.municipality);
  const query = qs.toString();
  return getJson(`${API_URL}/board-contact-review/funnel${query ? `?${query}` : ""}`);
}

// BRF-051 DEL 7: gruppåtgärd - servern kör EXAKT samma per-rad-validering
// som en enskild verify/reject (se BoardContactService.bulkSetVerificationStatus).
export interface BulkReviewActionResult {
  succeeded: number;
  failed: number;
  results: { id: string; type: BoardContactReviewType; success: boolean; error?: string }[];
}

export function bulkVerifyReviewItems(
  items: { id: string; type: BoardContactReviewType }[],
): Promise<BulkReviewActionResult> {
  return sendJson(`${API_URL}/board-contact-review/bulk-verify`, "POST", { items });
}

export function bulkRejectReviewItems(
  items: { id: string; type: BoardContactReviewType }[],
  reason?: string,
): Promise<BulkReviewActionResult> {
  return sendJson(`${API_URL}/board-contact-review/bulk-reject`, "POST", { items, reason });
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
  // BRF-021D DEL 12: intern arbetsindikator - "Datakomplettering", inte
  // "coverage" och antyder ingen officiell populations-/datatäckning.
  completeness: {
    total: number;
    missingAnnualReport: number;
    needsOcr: number;
    missingBoard: number;
    boardNeedsReview: number;
    missingContact: number;
    contactNeedsReview: number;
    missingTvBroadband: number;
  };
  recentDocuments: DashboardRecentDocument[];
  recentActivity: DashboardActivityEvent[];
  // BRF-072C: nationell SCB-population vs BRF-Portalens täckning.
  scbNational: {
    municipalitiesTotal: number;
    municipalitiesWithCount: number;
    totalScbBrf: number;
    totalPortalBrf: number;
    coveragePercent: number | null;
    municipalitiesWithBrf: number;
    municipalitiesWithoutBrf: number;
    municipalitiesAtOrAboveScb: number;
    municipalitiesBelowScb: number;
    topByScb: DashboardMunicipalityCoverageRow[];
    topByPortal: DashboardMunicipalityCoverageRow[];
  };
  documentCoverage: {
    annualReportAnyYear: number;
    annualReport2025: number;
    annualReport2024: number;
    annualReport2023: number;
    annualReport2022: number;
    atLeastOnePriorityYear: number;
    missingAllPriorityYears: number;
    priorityYears: number[];
  };
}

export interface DashboardMunicipalityCoverageRow {
  municipalityName: string;
  scbCount: number | null;
  portalCount: number;
  coveragePercent: number | null;
}

export function fetchDashboardSummary(): Promise<DashboardSummary> {
  return getJson(`${API_URL}/dashboard/summary`);
}

// BRF-UI-DASHBOARD: EN aggregerad, read-only overview för den nya
// `/dashboard`-sidan - separat från DashboardSummary ovan (Översikt-sidans
// befintliga, oförändrade endpoint). `municipalityCode` valfritt.
export type DashboardCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "DUPLICATE" | "IMPORTED" | "IDENTITY_CONFLICT" | "NOT_BRF";

export interface DashboardOverviewBrf {
  id: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  registeredAt: string | null;
  createdAt: string;
  completeness: BrfCompleteness | null;
}

export interface DashboardOverviewActivityEvent {
  type: "DOCUMENT_UPLOADED" | "CANDIDATE_REVIEWED" | "POPULATION_RUN_COMPLETED";
  timestamp: string;
  brfId: string | null;
  brfName: string;
  description: string;
  href: string;
}

export interface DashboardOverview {
  scope: { municipalityCode: string | null; municipalityName: string | null };
  kpi: {
    scbOfficialPopulation: number | null;
    registeredBrf: number;
    knownCandidates: number;
    registeredCoveragePercent: number | null;
    brfWithBoard: number;
    brfWithTvOrBroadband: number;
  };
  candidates: {
    total: number;
    byStatus: Record<DashboardCandidateStatus, number>;
  };
  /**
   * BRF-075 DEL 11-13: den kanoniska, org.nr-baserade kandidat-dedup-
   * metriken - alltid GLOBAL (aldrig kommun-skopad, ett nationellt
   * dedup-mått). Ersätter det tidigare `scbPopulation.knownCandidates`/
   * `knownCoveragePercent` (BRF-069/BRF-074) som blandade kandidater
   * direkt in i coverage-formeln - se DEL 14: kanonisk coverage är ALLTID
   * registeredBrf/officialPopulation ENDAST.
   */
  candidateMetrics: {
    totalCandidateRows: number;
    uniqueCandidates: number;
    promotedOrAlreadyRegistered: number;
    unresolvedUniqueCandidates: number;
    candidatesWithoutSafeIdentity: number;
  };
  scbPopulation: {
    status: "NO_DATA" | "COUNT_ONLY" | "ANALYZED" | "STALE" | "ERROR";
    officialPopulation: number | null;
    registeredBrf: number | null;
    /** officialPopulation - registeredBrf. KAN vara negativt (BRF-075 DEL 14) - en äkta källavvikelse, inte clampad. */
    missing: number | null;
    identityConflict: number | null;
    invalidOrgNumber: number | null;
    /** registeredBrf / officialPopulation. ALDRIG capad vid 100 - se DEL 14. */
    registeredCoveragePercent: number | null;
    fetchedAt: string | null;
  };
  /**
   * BRF-088 DEL 1/3: verifierad Bolagsverket-aktivitetsstatus - ETT HELT
   * SEPARAT begrepp från `scbPopulation` ovan (SCB-täckning). `totalRecords`
   * är alltid samma registerpopulation som `kpi.registeredBrf`.
   */
  activity: {
    totalRecords: number;
    verifiedActive: number;
    verifiedInactive: number;
    unknownActivity: number;
    verificationCoveragePercent: number | null;
  };
  coverageTrend: {
    available: boolean;
    series: { period: string; registeredBrf: number; knownTotal: number }[];
  };
  tvBroadband: {
    brfWithTv: number;
    brfWithBroadband: number;
    brfWithBoth: number;
    hasAnyData: boolean;
    topBroadbandSuppliers: { name: string; count: number }[];
  };
  annualReports: {
    total: number;
    brfWithAtLeastOne: number;
    avgAnnualReportsPerBrf: number | null;
    byStatus: Record<DocumentStatus, number>;
    // BRF-069 DEL E.
    brfWithCurrentReport: number;
    brfWithCurrentReportPercent: number | null;
    brfWithStaleReport: number;
    brfWithUnknownYearReport: number;
    currentPriorityYear: number;
    yearDistribution: Array<
      | { year: number; count: number; olderThanBuckets?: undefined }
      | { year: null; olderThanBuckets: boolean; count: number }
    >;
  };
  // BRF-069 DEL F.
  documents: {
    total: number;
    annualReportCount: number;
    otherCount: number;
    textExtracted: number;
    ocrRequired: number;
    ocrRunning: number;
    extractionFailed: number;
    indexed: number;
    candidateIdentityConfidence: Record<IdentityConfidence, number>;
    candidateConflicts: number;
  };
  // BRF-092 DEL 17/18: digital/skannad-klassificering + proveniens-
  // täckning, ENDAST för ANNUAL_REPORT-dokument (se documents.total ovan
  // för samtliga dokumenttyper).
  documentProvenance: {
    totalAnnualReports: number;
    uniqueBrfWithAnnualReport: number;
    digitalOriginal: number;
    scanned: number;
    mixed: number;
    unknownClassification: number;
    directUrlCoveragePercent: number | null;
    discoveryUrlCoveragePercent: number | null;
    canonicalSourceCoveragePercent: number | null;
    // TILLÄGG: digital andel PER EXAKT ÅRTAL (dokumenträknat) - endast år
    // med minst ett dokument ingår (aldrig ett 0-denominator-år).
    digitalByYear: Array<{
      year: number | null;
      total: number;
      digitalOriginal: number;
      scanned: number;
      mixed: number;
      unknownClassification: number;
      digitalOriginalPercent: number;
    }>;
  };
  // BRF-093 DEL 17: en billig approximation ("klickbar länk" via en enkel
  // http-prefixkontroll respektive länkat dokuments canonical sourceId) -
  // se dashboard.service.ts-kommentaren för varför detta MEDVETET är
  // smalare än UI:ts faktiska, per-rad-korrekta provenance-resolver.
  boardContactProvenance: {
    totalBoardMembers: number;
    boardMembersWithClickableSource: number;
    boardCoveragePercent: number | null;
    totalContacts: number;
    contactsWithClickableSource: number;
    contactCoveragePercent: number | null;
  };
  // BRF-069 DEL G: fynd-baserat (ExtractedFinding) - separat från det
  // äldre, strukturerade `tvBroadband` (Agreement-baserat) ovan.
  tvBroadbandFindings: {
    brfWithAnyFinding: number;
    brfWithAnyFindingPercent: number | null;
    brfWithoutFinding: number;
    findingsTotal: number;
  };
  // BRF-069 DEL H: `pendingReview`/`directoryOrRejected` är `null` i en
  // kommun-skopad vy (medvetet global, se backend-kommentaren).
  websites: {
    verified: number;
    withoutWebsite: number;
    coveragePercent: number | null;
    pendingReview: number | null;
    directoryOrRejected: number | null;
  };
  // BRF-069 DEL I.
  managingAgent: {
    brfWithManagingAgent: number;
    brfWithoutManagingAgent: number;
    top: { name: string; count: number }[];
  };
  board: {
    brfWithVerifiedBoard: number;
    brfWithoutVerifiedBoard: number;
  };
  // BRF-069 DEL J.
  pipeline: {
    latestRun: {
      id: string;
      brfId: string;
      brfName: string;
      startedAt: string;
      completedAt: string | null;
      status: string;
      candidatesFound: number;
    } | null;
    activeRuns: {
      discoveryRun: number;
      bulkDiscoveryRun: number;
      enrichmentRun: number;
      populationDiscoveryRun: number;
    };
    problems: {
      failedRuns: number;
      orphanRuns: number;
      ocrRunning: number;
      extractionFailed: number;
      documentCandidateConflicts: number;
    };
  };
  // BRF-069 DEL L: `null` i en kommun-skopad vy (medvetet global).
  municipalities: {
    total: number;
    withBrf: number;
    withoutBrf: number;
    topByPortal: { municipalityName: string; registeredBrfCount: number; officialPopulation: number | null }[];
  } | null;
  // BRF-069 DEL M.
  dataQuality: {
    missingOrgNumber: number;
    missingMunicipality: number;
    missingWebsite: number;
    missingAnnualReport: number;
    staleAnnualReport: number;
    missingTvBroadbandFinding: number;
    missingManagingAgent: number;
    documentCandidateConflicts: number;
  };
  recentBrfs: DashboardOverviewBrf[];
  featuredBrf: DashboardOverviewBrf | null;
  recentActivity: DashboardOverviewActivityEvent[];
}

export function fetchDashboardOverview(municipalityCode?: string): Promise<DashboardOverview> {
  const qs = municipalityCode ? `?municipalityCode=${encodeURIComponent(municipalityCode)}` : "";
  return getJsonWithApiError(`${API_URL}/dashboard/overview${qs}`);
}

/** BRF-088 DEL 8: en verifierat inaktiv BRF (Bolagsverket) - read-only granskningsrad. */
export interface InactiveBrf {
  id: string;
  organisationNumber: string | null;
  name: string;
  municipality: string | null;
  rawStatus: string | null;
  activityClassification: "VERIFIED_INACTIVE";
  evidenceDate: string;
  documentCount: number;
  agreementCount: number;
  boardMemberCount: number;
  contactCount: number;
}

export function fetchInactiveBrfs(): Promise<InactiveBrf[]> {
  return getJsonWithApiError(`${API_URL}/dashboard/inactive-brfs`);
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
  /** BRF-025A: tri-state (null = okänt), samma mönster som groupAgreement. */
  includedInFee: boolean | null;
  /** BRF-025A: endast meningsfulla för serviceType=BROADBAND. */
  fiberToProperty: boolean | null;
  openNetwork: boolean | null;
  networkOwnerId: string | null;
  networkOwnerName: string | null;
  communicationsOperatorId: string | null;
  communicationsOperatorName: string | null;
  notes: string | null;
  currentPrice: PriceRecordItem | null;
  /** BRF-025B DEL 27/28: senaste icke-retraherade fältevidensens källa, t.ex. "Årsredovisning 2025" - `null` = ingen evidens alls (manuellt registrerad). `documentCurrency` = samma aktualitetsklass som ARSREDOVISNING-completeness-steget (annual-report-currency.ts), `null` om källan inte är ett dokument. */
  source: {
    label: string;
    dataQuality: DataQualityLevel;
    documentFiscalYear: number | null;
    documentCurrency: AnnualReportCurrency | null;
  } | null;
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
  includedInFee?: boolean;
  fiberToProperty?: boolean;
  openNetwork?: boolean;
  networkOwnerId?: string;
  communicationsOperatorId?: string;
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
  // Se motsvarande kommentar i getJson() ovan - samma tomma-body-fall.
  const text = await res.text();
  return (text.length > 0 ? JSON.parse(text) : null) as T;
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

// BRF-023B: SCB_BUSINESS_REGISTRY tillkommer - ett HELT separat API-baserat
// (mTLS-autentiserat) register, medvetet skilt från SvenskBRF-provider och
// arkitektoniskt oberoende - se ScbPopulationDiscoveryService (backend).
export type BrfPopulationSource = "BULK_FILE" | "SVENSKBRF_DIRECTORY" | "SCB_BUSINESS_REGISTRY" | "MANUAL" | "SCB_AND_SVENSKBRF";
// BRF-019I: utökad - se scope-classification.ts (backend) för varför
// LOCALITY/UNKNOWN lades till (svenskbrf.se katalogiserar efter postort,
// inte kommun - "Mölnlycke" är en ort/tätort, inte en kommun).
export type BrfPopulationScopeType = "MUNICIPALITY" | "LOCALITY" | "UNKNOWN";
// BRF-019J DEL 3/13: CANCELLED tillkommer - ENDAST för mode=PREVIEW-jobb
// (se getPreviewRun/cancelPopulationPreviewRun nedan). Skarp discovery
// använder den aldrig.
export type BrfPopulationRunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type BrfCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "DUPLICATE" | "IMPORTED" | "IDENTITY_CONFLICT" | "NOT_BRF";
// BRF-019E: verifieringsutfall från Bolagsverket - MEDVETET skilt från
// BrfCandidateStatus/IdentityConfidence (olika begrepp, se CLAUDE.md-uppdraget §1).
export type BrfCandidateVerificationOutcome = "VERIFIED_BRF" | "NOT_BRF" | "NOT_FOUND" | "IDENTITY_CONFLICT" | "LOOKUP_ERROR" | "NOT_VERIFIABLE";

export const BRF_POPULATION_SOURCE_LABELS: Record<BrfPopulationSource, string> = {
  BULK_FILE: "Bolagsverket/SCB-bulkfil",
  SVENSKBRF_DIRECTORY: "svenskbrf.se",
  SCB_BUSINESS_REGISTRY: "SCB Företagsregister",
  MANUAL: "Manuell",
  SCB_AND_SVENSKBRF: "SCB + SvenskBRF",
};

export const BRF_POPULATION_RUN_STATUS_LABELS: Record<BrfPopulationRunStatus, string> = {
  PENDING: "Väntar",
  RUNNING: "Kör",
  COMPLETED: "Klar",
  FAILED: "Misslyckades",
  CANCELLED: "Avbruten",
};

export const BRF_CANDIDATE_STATUS_LABELS: Record<BrfCandidateStatus, string> = {
  PENDING: "Väntar på granskning",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  DUPLICATE: "Dubblett",
  // BRF-021A: sätts av promote() - kandidaten har lett till en (ny eller
  // redan befintlig) Brf, se BrfCandidateService.promote().
  IMPORTED: "BRF tillagd",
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

// BRF-019J DEL 6: samma källkvalitetsräknare som backend persisterar på
// BrfPopulationDiscoveryRun - se svenskbrf-population.provider.ts
// (PopulationFetchQuality) för hur de mäts.
export interface PopulationFetchQualityMetrics {
  catalogPagesFetched: number;
  catalogEntriesFound: number;
  detailPagesAttempted: number;
  detailPagesSucceeded: number;
  detailPagesFailed: number;
  timeouts: number;
  http404: number;
  redirectFailures: number;
  otherHttpErrors: number;
  parseErrors: number;
  duplicatesRemoved: number;
  hubLinksExcluded: number;
}

// BRF-019J DEL 2/4/5: preview är nu ett riktigt, persistent, asynkront jobb
// - samma BrfPopulationDiscoveryRun-tabell som skarp discovery (mode=PREVIEW),
// se backend/src/brf-discovery/brf-population-discovery.service.ts. Ersätter
// den tidigare helt efemära `BrfPopulationPreview` (BRF-019H/I, borttagen -
// den byggde på ett synkront svar som blockerade HTTP-anslutningen i >17 min
// för Göteborg).
export interface PreviewRunSummary {
  id: string;
  provider: BrfPopulationSource;
  scopeType: BrfPopulationScopeType;
  scopeValue: string;
  municipalityCode: string | null;
  municipalityName: string | null;
  status: BrfPopulationRunStatus;
  startedAt: string;
  completedAt: string | null;
  cancelRequestedAt: string | null;
  errorMessage: string | null;
  populationCount: number;
  existingMatchCount: number;
  newCandidateCount: number;
  conflictCount: number;
  quality: PopulationFetchQualityMetrics;
  // BRF-019J DEL 7: TEKNISK crawltäckning (detailPagesSucceeded/detailPagesAttempted)
  // - INTE BRF-populationstäckning. `null` innan några detaljsidor försökts.
  technicalCoveragePercent: number | null;
  sampleCount: number;
  sampleTruncated: boolean;
  // BRF-019I: klassificering + aktiveringsstatus - visas ALLTID, innan
  // användaren ens överväger att aktivera något.
  scope: DiscoveryScopeStatus;
}

export interface PreviewRunListResponse {
  items: PreviewRunSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// BRF-019J DEL 8/9: den persisterade, begränsade sample-listan - matchade
// NYA kandidater (upp till PREVIEW_DETAIL_LIMIT) samt felprover per
// källkvalitetskategori (upp till 10/kategori).
export interface PreviewItemsResponse {
  runId: string;
  matches: Array<{
    name: string | null;
    organisationNumber: string | null;
    sourceUrl: string | null;
    matchResult: string | null;
  }>;
  sampleCount: number;
  totalCount: number;
  sampleTruncated: boolean;
  errorSamplesByCategory: Record<string, Array<{ sourceUrl: string | null; errorMessage: string | null }>>;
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
  // BRF-052 DEL 7: minimal, additiv jobbstatusmodell - null för körningar
  // som inte rapporterar steg (allt utom den kombinerade SCB+SvenskBrf-
  // discoveryn, i alla fall när denna sprint slutfördes).
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: StepHistoryEntry[] | null;
  // BRF-057 DEL 4: item-progress för den aktuella passet (SCB- eller
  // SvenskBrf-passet) - nollställs per pass, INTE kumulativt över hela körningen.
  totalItems: number;
  processedItems: number;
  currentItemLabel: string | null;
}

// BRF-052 DEL 11: enkel steghistorik - se schema.prisma-kommentaren på
// BrfPopulationDiscoveryRun.stepHistory.
export interface StepHistoryEntry {
  step: number;
  label: string;
  detail: string | null;
  status: "DONE" | "ACTIVE";
  completedAt: string | null;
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

// BRF-024B DEL 2/3/4: en distinkt population-KÄLLA som observerat detta
// org.nr i en riktig körning - se BrfCandidateService.getSourceObservations().
export interface CandidateSourceObservation {
  source: BrfPopulationSource;
  observedAt: string;
  name: string | null;
  municipalityAtSource: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  registrationDate: string | null;
  sourceStatus: string | null;
}

// BRF-024B DEL 21/22: senaste persisterade SCB-avvikelsekontroll för
// kandidatens org.nr (BRF-023C2:s classifyPopulationDiscrepancy(),
// återanvänd oförändrad) - `null` = ingen kontroll gjord ännu.
export interface CandidateDiscrepancyInfo {
  reasonCode: string;
  reason: string;
  detail: string;
  checkedAt: string;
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
  // BRF-052 DEL 3/5: den AUKTORITATIVA multi-källe-signalen - null = inte
  // observerad av den källan. Källvisningen (DEL 5) härleder
  // "Primär källa"/"Även hittad hos" direkt ur dessa två fält.
  scbObservedAt: string | null;
  svenskBrfObservedAt: string | null;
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
  // BRF-055B DEL 7: Bolagsverkets registrerade korrespondensadress - INTE
  // nödvändigtvis föreningens fysiska fastighetsadress.
  bolagsverketStreet: string | null;
  bolagsverketPostalCode: string | null;
  bolagsverketPostalCity: string | null;
  bolagsverketCareOf: string | null;
  // BRF-056 DEL 1: mänskligt/verifierat geografiskt beslut (BRF-055B).
  geographicVerificationStatus: GeographicVerificationStatus | null;
  geographicVerifiedAt: string | null;
  geographicVerificationNote: string | null;
  nameConflict: boolean;
  verificationErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  sourceObservations: CandidateSourceObservation[];
  discrepancyCheck: CandidateDiscrepancyInfo | null;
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

// ---------------------------------------------------------------------------
// BRF-UI-DISCOVERY-SOURCE: den batchade kommun+SCB-population+portalstatus-
// read-modellen bakom kommun-dropdownen på "Leta upp & lägg till BRF:er".
// `registeredBrfCount`/`knownCandidateCount` är LIVE portalantal (INTE en
// gammal SCB-förhandsgranskningssnapshot) - se municipality-discovery-
// summary.service.ts för fyndet bakom det valet.
// ---------------------------------------------------------------------------

export interface MunicipalityDiscoverySummary {
  municipalityCode: string;
  municipalityName: string;
  countyName: string | null;
  /** `null` = ingen SCB-förhandsgranskning någonsin körts för kommunen ("antal ej hämtat"). */
  officialPopulation: number | null;
  coverageStatus: ScbCoverageStatus | null;
  registeredBrfCount: number;
  knownCandidateCount: number;
  lastCountedAt: string | null;
}

export function fetchMunicipalityDiscoverySummary(): Promise<MunicipalityDiscoverySummary[]> {
  return getJsonWithApiError(`${API_URL}/municipalities/discovery-summary`);
}

export interface MunicipalityWithDiscoverySummary {
  code: string;
  name: string;
  countyName: string | null;
  summary: MunicipalityDiscoverySummary | null;
}

/** DEL 10/11: kommunregistret (alla 290, alltid källan för NAMN/kod) sammanslaget med den batchade discovery-summaryn (kan sakna rader för ännu ej analyserade kommuner) - alfabetiskt sorterat (DEL 11: sorteringen ska INTE ändras efter BRF-antal). */
export function mergeMunicipalitiesWithDiscoverySummary(
  municipalities: OfficialMunicipality[],
  summaries: MunicipalityDiscoverySummary[],
): MunicipalityWithDiscoverySummary[] {
  const byCode = new Map(summaries.map((s) => [s.municipalityCode, s]));
  return [...municipalities]
    .sort((a, b) => a.name.localeCompare(b.name, "sv-SE"))
    .map((m) => ({
      code: m.code,
      name: m.name,
      countyName: m.countyName,
      summary: byCode.get(m.code) ?? null,
    }));
}

/**
 * UI/DATA-FIX DEL 9/10: dropdown-etiketten - "Kommunnamn — X enligt SCB · Y
 * i BRF-Portalen". Efter en global SCB-uppdatering (se
 * refreshScbCountsForAllMunicipalities) ska "SCB-data saknas" i praktiken
 * ALDRIG synas (DEL 10) - men den finns kvar som en ärlig, uttrycklig
 * avvikelsetext för det osannolika fallet att en enskild kommun genuint
 * saknar data, ALDRIG "antal ej hämtat" (som lät som ett tekniskt
 * ofärdigt tillstånd snarare än en faktisk avvikelse).
 */
export function formatMunicipalityOptionLabel(
  m: MunicipalityWithDiscoverySummary,
  compact = false,
): string {
  if (!m.summary || m.summary.officialPopulation === null) {
    return `${m.name} — SCB-data saknas`;
  }
  const scbLabel = `${m.summary.officialPopulation.toLocaleString("sv-SE")} enligt SCB`;
  if (compact) {
    return `${m.name} — ${scbLabel}`;
  }
  return `${m.name} — ${scbLabel} · ${m.summary.registeredBrfCount.toLocaleString("sv-SE")} i BRF-Portalen`;
}

export function refreshOfficialMunicipalities(): Promise<MunicipalityRefreshSummary> {
  return sendJson(`${API_URL}/municipalities/refresh`, "POST");
}

// UI/DATA-FIX DEL 7: EXPLICIT, mänskligt triggad global SCB-uppdatering -
// anropas ALDRIG automatiskt vid sidladdning. Se municipality-discovery-
// summary.service.ts för hur befintliga, färska (< 30 dagar) kommuner hoppas
// över.
export interface ScbCountRefreshStartResult {
  toProcess: number;
  alreadyFresh: number;
  started: boolean;
}

export function refreshScbCountsForAllMunicipalities(): Promise<ScbCountRefreshStartResult> {
  return sendJson(`${API_URL}/municipalities/discovery-summary/refresh-scb-counts`, "POST");
}

// BRF-019J DEL 4: svarar OMEDELBART med { id, status: "PENDING" } - crawlen
// körs i bakgrunden på backend, se fetchPopulationPreviewRun för polling.
export function startPopulationPreview(municipality: string): Promise<{ id: string; status: BrfPopulationRunStatus }> {
  return sendJson(`${API_URL}/brf-discovery/previews`, "POST", { municipality });
}

export function fetchPopulationPreviewRun(id: string): Promise<PreviewRunSummary> {
  return getJsonWithApiError(`${API_URL}/brf-discovery/previews/${id}`);
}

export function listPopulationPreviewRuns(params: { page?: number; pageSize?: number; scopeValue?: string } = {}): Promise<PreviewRunListResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 20));
  if (params.scopeValue) qs.set("scopeValue", params.scopeValue);
  return getJsonWithApiError(`${API_URL}/brf-discovery/previews?${qs.toString()}`);
}

export function fetchPopulationPreviewItems(id: string): Promise<PreviewItemsResponse> {
  return getJsonWithApiError(`${API_URL}/brf-discovery/previews/${id}/items`);
}

// BRF-019J DEL 13: kooperativ avbrytning - jobbet stannar självt vid nästa brytpunkt.
export function cancelPopulationPreviewRun(id: string): Promise<PreviewRunSummary> {
  return sendJson(`${API_URL}/brf-discovery/previews/${id}/cancel`, "POST");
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

// ---------------------------------------------------------------------------
// BRF-052: "Hitta nya BRF-kandidater" - SCB som primär populationskälla,
// SvenskBRF som kompletterande andra pass, EN körning (source=SCB_AND_SVENSKBRF
// på samma BrfPopulationDiscoveryRun-modell som ovan/scb-discovery).
// ---------------------------------------------------------------------------

export function startCombinedDiscovery(municipality: string): Promise<{ runId: string }> {
  return sendJson(`${API_URL}/scb-discovery/combined-runs`, "POST", { municipality });
}

export function fetchCombinedRun(id: string): Promise<BrfPopulationDiscoveryRun> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/combined-runs/${id}`);
}

export function listCombinedRuns(params: { page?: number; pageSize?: number; municipality?: string } = {}): Promise<BrfPopulationRunListResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 20));
  if (params.municipality) qs.set("municipality", params.municipality);
  return getJsonWithApiError(`${API_URL}/scb-discovery/combined-runs?${qs.toString()}`);
}

// ---------------------------------------------------------------------------
// BRF-023B: SCB Företagsregister Population Discovery. Eget namnrymd
// (/scb-discovery, se ScbPopulationDiscoveryController) - medvetet SKILT
// från /brf-discovery ovan (svenskbrf.se). SCB räknar FÖRST (countMunicipality)
// och hämtar sedan (om godkänt) - ingen crawl-kvalitet/paginering, en enda
// kommun-scoped API-hämtning per körning.
// ---------------------------------------------------------------------------

export interface ScbPreviewRunSummary {
  id: string;
  provider: BrfPopulationSource;
  scopeType: BrfPopulationScopeType;
  scopeValue: string;
  municipalityCode: string | null;
  municipalityName: string | null;
  status: BrfPopulationRunStatus;
  startedAt: string;
  completedAt: string | null;
  cancelRequestedAt: string | null;
  errorMessage: string | null;
  populationTotal: number;
  existingBrfCount: number;
  existingCandidateCount: number;
  newCandidatePotentialCount: number;
  identityConflictCount: number;
  invalidOrgNumberCount: number;
  technicalErrors: number;
  blockedTooLarge: boolean;
  sampleCount: number;
  sampleTruncated: boolean;
  scope: DiscoveryScopeStatus;
}

export interface ScbPreviewRunListResponse {
  items: ScbPreviewRunSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ScbPreviewItemsResponse {
  runId: string;
  matches: Array<{
    name: string | null;
    organisationNumber: string | null;
    sourceUrl: string | null;
    matchResult: string | null;
  }>;
  sampleCount: number;
  totalCount: number;
  sampleTruncated: boolean;
}

export interface ScbDiscoveryConfig {
  previewEnabled: boolean;
  productionAllowedMunicipalities: string[];
}

export function fetchScbDiscoveryConfig(): Promise<ScbDiscoveryConfig> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/config`);
}

export function startScbPreview(municipality: string): Promise<{ id: string; status: BrfPopulationRunStatus }> {
  return sendJson(`${API_URL}/scb-discovery/previews`, "POST", { municipality });
}

export function fetchScbPreviewRun(id: string): Promise<ScbPreviewRunSummary> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/previews/${id}`);
}

export function listScbPreviewRuns(params: { page?: number; pageSize?: number; scopeValue?: string } = {}): Promise<ScbPreviewRunListResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 20));
  if (params.scopeValue) qs.set("scopeValue", params.scopeValue);
  return getJsonWithApiError(`${API_URL}/scb-discovery/previews?${qs.toString()}`);
}

export function fetchScbPreviewItems(id: string): Promise<ScbPreviewItemsResponse> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/previews/${id}/items`);
}

export function cancelScbPreviewRun(id: string): Promise<ScbPreviewRunSummary> {
  return sendJson(`${API_URL}/scb-discovery/previews/${id}/cancel`, "POST");
}

// DEL 18: "Skapa kandidater från SCB" - explicit, aldrig automatisk handling.
export function startScbDiscovery(municipality: string): Promise<{ runId: string }> {
  return sendJson(`${API_URL}/scb-discovery/runs`, "POST", { municipality });
}

export function listScbPopulationRuns(params: { page?: number; pageSize?: number; municipality?: string } = {}): Promise<BrfPopulationRunListResponse> {
  const qs = new URLSearchParams();
  qs.set("page", String(params.page ?? 1));
  qs.set("pageSize", String(params.pageSize ?? 20));
  if (params.municipality) qs.set("municipality", params.municipality);
  return getJsonWithApiError(`${API_URL}/scb-discovery/runs?${qs.toString()}`);
}

export function fetchScbPopulationRun(id: string): Promise<BrfPopulationDiscoveryRun> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/runs/${id}`);
}

// ---------------------------------------------------------------------------
// BRF-023C: SCB populationsöversikt & täckningsgrad. Rent read-only
// (observability) - ingen av dessa funktioner startar en preview/discovery/
// kandidatgenerering. SCB officiell population ≠ antal Brf med
// municipality=X - täljaren bygger alltid på organisationsnummer som
// faktiskt finns i den aktuella SCB-populationen, se backend
// (scb-coverage.service.ts).
// ---------------------------------------------------------------------------

export type ScbCoverageStatus = "COUNT_ONLY" | "ANALYZED" | "STALE" | "ERROR";

export interface ScbCoverageSummary {
  municipalityCode: string;
  municipalityName: string;
  status: ScbCoverageStatus;
  populationTotal: number;
  registeredBrfCount: number;
  candidateCount: number;
  knownTotal: number;
  missingCount: number;
  identityConflictCount: number;
  invalidOrgNumberCount: number;
  registeredCoveragePercent: number | null;
  knownCoveragePercent: number | null;
  fetchedAt: string | null;
  runId: string;
}

export type ScbCoverageRecordStatus =
  | "REGISTERED_BRF"
  | "KNOWN_CANDIDATE"
  | "MISSING"
  | "IDENTITY_CONFLICT"
  | "INVALID_ORG_NUMBER";

export interface ScbCoverageRecord {
  organisationNumber: string | null;
  officialName: string | null;
  status: ScbCoverageRecordStatus;
  brfId: string | null;
  candidateId: string | null;
  // BRF-024A DEL 8: anrikad SCB-metadata (null om körningen är från innan
  // dessa fält fanns, eller källan inte är SCB).
  address: string | null;
  postalCode: string | null;
  city: string | null;
  county: string | null;
  organisationForm: string | null;
  registrationDate: string | null;
  sourceStatus: string | null;
  municipalityAtSource: string | null;
  // BRF-024A DEL 17: satt endast för status=KNOWN_CANDIDATE - visar, ÄNDRAR
  // ALDRIG, en avvikelse mellan kandidatens egen kommun och SCB SätesKommun.
  candidateMunicipality: string | null;
  municipalityMismatch: boolean;
}

// BRF-023C2 DEL 9: strukturerad avvikelseinformation - visas som separata
// fält (Avvikelseorsak/Detalj/Källa/Kontrollerad), aldrig som en enda
// sammanslagen textrad. `reasonCode: null` = ingen kontroll gjord ännu
// ("Orsak ej fastställd").
export interface ScbCoverageDiscrepancyInfo {
  reasonCode: string | null;
  reason: string;
  detail: string | null;
  source: string | null;
  checkedAt: string | null;
}

export interface ScbCoveragePortalOnlyRecord {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  discrepancy: ScbCoverageDiscrepancyInfo;
}

export interface ScbCoverageCandidateOnlyRecord {
  candidateId: string;
  name: string;
  organisationNumber: string | null;
  discrepancy: ScbCoverageDiscrepancyInfo;
}

export interface ScbCoverageDetail extends ScbCoverageSummary {
  records: ScbCoverageRecord[];
  portalOnly: ScbCoveragePortalOnlyRecord[];
  candidateOnly: ScbCoverageCandidateOnlyRecord[];
  svenskBrfObserved: number | null;
}

/**
 * BRF-075 DEL 6/7: bytte namn från `ScbGlobalCoverage`/`fetchScbGlobalCoverage`
 * - "Global" fick två oberoende gånger (BRF-072C/BRF-074) läsas som
 * "Sveriges hela BRF-population enligt SCB", men detta mäter ENDAST
 * täckning bland redan fullt ANALYZED-analyserade kommuner (ett fåtal av
 * 290) - se backend ScbCoverageService.getAnalyzedCoverage() för den fulla
 * förklaringen. Den kanoniska, fullständiga nationella summan kommer i
 * stället från `DashboardSummary.scbNational`/`DashboardOverview.scbPopulation`.
 */
export interface ScbAnalyzedCoverage {
  analyzedMunicipalities: number;
  officialPopulationSum: number;
  knownTotalSum: number;
  coveragePercent: number | null;
}

export function fetchScbCoverageSummaries(): Promise<ScbCoverageSummary[]> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/coverage`);
}

export function fetchScbAnalyzedCoverage(): Promise<ScbAnalyzedCoverage> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/coverage/analyzed`);
}

/**
 * BRF-024A DEL 7-11/22: skapar `BrfCandidate` ENDAST för ett explicit urval
 * av MISSING-organisationsnummer från en tidigare COMPLETED SCB-
 * förhandsgranskning (`previewRunId` - samma id som `/scb-discovery/previews`
 * redan ger). Gör ALDRIG en ny SCB-hämtning, skapar ALDRIG en `Brf`.
 */
export function createScbCandidatesFromMissing(
  previewRunId: string,
  organisationNumbers: string[],
): Promise<{ runId: string }> {
  return sendJson(
    `${API_URL}/scb-discovery/previews/${previewRunId}/create-candidates`,
    "POST",
    { organisationNumbers },
  );
}

export interface ScbCandidateGenerationRun {
  id: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  errorMessage: string | null;
  totalSourceRecords: number;
  totalBrfRecords: number;
  newCandidates: number;
  candidatesCreated: number;
  existingCandidates: number;
  verifiedBrf: number;
  notBrf: number;
  notFound: number;
  notVerifiable: number;
  lookupErrors: number;
  nameConflicts: number;
}

export function fetchScbDiscoveryRun(
  runId: string,
): Promise<ScbCandidateGenerationRun> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/runs/${runId}`);
}

export function fetchScbCoverageDetail(municipalityCode: string): Promise<ScbCoverageDetail> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/coverage/${municipalityCode}`);
}

// BRF-023C2 DEL 8: den explicita "Kontrollera mot SCB"-handlingen - kräver
// ett aktivt klick i UI:t, görs ALDRIG automatiskt vid sidvisning.
export function checkScbDiscrepancy(
  municipalityCode: string,
  organisationNumber: string,
): Promise<ScbCoverageDiscrepancyInfo & { organisationNumber: string }> {
  return sendJson(`${API_URL}/scb-discovery/coverage/${municipalityCode}/discrepancy-check`, "POST", {
    organisationNumber,
  });
}

// BRF-023D/023E: SCB Företagsregisters Telefon/E-post - ALLTID BRF_GENERAL,
// ALDRIG styrelseperson/förvaltare (se BoardContactCard.tsx/BrfContact).
// BRF-023E DEL 6: kontaktpreviewen är nu en PERSISTENT, ASYNKRON körning
// (samma PENDING/RUNNING/COMPLETED/FAILED/CANCELLED-livscykel som SCB
// Population Discovery) - inte längre ett synkront svar.
export type ScbContactValidity = "VALID" | "INVALID" | "AMBIGUOUS";
export type ScbContactFieldStatus = "NEW" | "EXISTING" | "DIFFERENT_EXISTING_VALUE" | "EMPTY" | "INVALID";
export type ScbContactPreviewRunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface ScbContactPreviewRun {
  id: string;
  municipalityCode: string;
  municipalityName: string;
  status: ScbContactPreviewRunStatus;
  startedAt: string;
  completedAt: string | null;
  cancelRequestedAt: string | null;
  errorMessage: string | null;
  fetchedAt: string | null;
  populationTotal: number;
  processed: number;
  matchedBrfCount: number;
  noBrfCount: number;
  withPhoneCount: number;
  withEmailCount: number;
  withBothCount: number;
  withoutContactCount: number;
  newPhoneCount: number;
  newEmailCount: number;
  existingPhoneCount: number;
  existingEmailCount: number;
  differentExistingValueCount: number;
  invalidPhoneCount: number;
  ambiguousPhoneCount: number;
  invalidEmailCount: number;
  technicalErrors: number;
  /** SCB-BRF-146: antal SCB-poster vars EGEN kommunkod avvek från den efterfrågade - exkluderade från `items`. Normalt 0. */
  foreignMunicipalityCount: number;
  /** DEL 23: satt server-side (SCB_COVERAGE_STALE_THRESHOLD_MS, 30 dagar) - aldrig beräknat i frontend. */
  stale: boolean;
}

/**
 * SCB-BRF-146: exakt organisationsnummer avgör OM en Brf hittas (aldrig
 * namn) - detta uttrycker DÄRUTÖVER hur fyndet ska tolkas.
 * "MATCHED" - entydig, importerbar org.nr-match.
 * "NO_BRF" - inget organisationsnummer matchar en känd Brf.
 * "MUNICIPALITY_CONFLICT" - org.nr matchar EXAKT en Brf, men i en annan
 *   kommun än den valda - `brfId`/`brfName` visas ändå, aldrig importerbar.
 * "DUPLICATE_ORG_NUMBER" - fler än en Brf delar org.nr - `brfId` är alltid null.
 */
export type ScbContactMatchStatus = "MATCHED" | "NO_BRF" | "MUNICIPALITY_CONFLICT" | "DUPLICATE_ORG_NUMBER";

export interface ScbContactPreviewItem {
  id: string;
  runId: string;
  organisationNumber: string;
  scbName: string;
  brfId: string | null;
  brfName: string | null;
  /** Nullable endast för historiska rader äldre än SCB-BRF-146 (backfillade till MATCHED/NO_BRF). */
  matchStatus: ScbContactMatchStatus | null;
  phoneOriginal: string | null;
  phoneStatus: ScbContactFieldStatus;
  phoneValidity: ScbContactValidity | null;
  emailOriginal: string | null;
  emailStatus: ScbContactFieldStatus;
  emailValidity: "VALID" | "INVALID" | null;
  createdAt: string;
}

/** DEL 6: svarar omedelbart med run-id (PENDING) - hämtningen körs asynkront i bakgrunden. */
export function startScbContactPreview(municipalityCode: string): Promise<{ id: string; status: ScbContactPreviewRunStatus }> {
  return sendJson(`${API_URL}/scb-discovery/contact-previews`, "POST", { municipalityCode });
}

/** DEL 24: historik, ev. filtrerad per kommun. */
export function listScbContactPreviewRuns(municipalityCode?: string): Promise<ScbContactPreviewRun[]> {
  const qs = new URLSearchParams();
  if (municipalityCode) qs.set("municipalityCode", municipalityCode);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return getJsonWithApiError(`${API_URL}/scb-discovery/contact-previews${suffix}`);
}

export function fetchScbContactPreviewRun(runId: string): Promise<ScbContactPreviewRun> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/contact-previews/${runId}`);
}

/** DEL 15: filter/sök sker client-side mot denna redan hämtade lista - inget nytt SCB-anrop. */
export function fetchScbContactPreviewItems(runId: string): Promise<ScbContactPreviewItem[]> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/contact-previews/${runId}/items`);
}

/** DEL 11: kooperativ avbrytning - kräver att körningen faktiskt pågår. */
export function cancelScbContactPreview(runId: string): Promise<void> {
  return sendJson(`${API_URL}/scb-discovery/contact-previews/${runId}/cancel`, "POST");
}

export type ScbContactImportField = "PHONE" | "EMAIL";
export type ScbContactImportOutcome =
  | "CREATED"
  | "ALREADY_EXISTS"
  | "SKIPPED_INVALID"
  | "SKIPPED_NO_BRF"
  | "SKIPPED_MUNICIPALITY_CONFLICT"
  | "SKIPPED_DUPLICATE_ORG_NUMBER"
  | "SKIPPED_STALE"
  | "FAILED";

export interface ScbContactImportItemResult {
  itemId: string;
  organisationNumber: string | null;
  field: ScbContactImportField;
  outcome: ScbContactImportOutcome;
  brfId: string | null;
  value: string | null;
  message: string | null;
}

export interface ScbContactImportResult {
  items: ScbContactImportItemResult[];
  summary: Record<ScbContactImportOutcome, number>;
}

/**
 * DEL16/17/19: frontend skickar ENDAST preview-item-id + fält (aldrig ett
 * värde) - servern hämtar alltid ett FÄRSKT värde från SCB innan import
 * (samma princip som `applyBolagsverketFields`). Om körningen är STALE
 * (DEL 23) görs inget SCB-anrop alls - samtliga poster kommer tillbaka som
 * SKIPPED_STALE. Kräver ett explicit urval - ingen "importera alla"-genväg.
 */
export function importScbContactsFromRun(
  runId: string,
  items: { itemId: string; field: ScbContactImportField }[],
): Promise<ScbContactImportResult> {
  return sendJson(`${API_URL}/scb-discovery/contact-previews/${runId}/import`, "POST", { items });
}

export interface ScbContactGlobalSummary {
  analyzedMunicipalities: number;
  populationTotalSum: number;
  matchedBrfSum: number;
  noBrfSum: number;
  withPhoneSum: number;
  withEmailSum: number;
  importableContactValues: number;
  importedContactValues: number;
  pendingReviewContactValues: number;
}

/** DEL 29/30: read-only, endast lokalt persisterade mått - orsakar ALDRIG ett SCB-anrop. */
export function fetchScbContactGlobalSummary(): Promise<ScbContactGlobalSummary> {
  return getJsonWithApiError(`${API_URL}/scb-discovery/contact-previews/global`);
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

// BRF-021A: skapar (eller länkar till en redan befintlig) Brf FRÅN en
// godkänd, Bolagsverket-verifierad kandidat - SEPARAT från approveBrfCandidate
// ovan (som bara betyder "en människa bedömer detta som en legitim ny
// förening"). `promotionOutcome` skiljer på om en ny BRF skapades eller om
// kandidaten länkades till en redan befintlig med samma organisationsnummer.
export function promoteBrfCandidate(id: string): Promise<BrfCandidate & { promotionOutcome: "CREATED" | "ALREADY_EXISTS_LINKED" }> {
  return sendJson(`${API_URL}/brf-candidates/${id}/promote`, "POST");
}

// BRF-024B DEL 6/7: server-sidig omvalidering per kandidat - frontend-
// urvalet avgör ALDRIG ensamt eligibility (se BrfCandidateService.batchApprove()).
export interface BatchApproveItemResult {
  candidateId: string;
  outcome: "APPROVED" | "SKIPPED" | "FAILED";
  reason?: string;
  candidate?: BrfCandidate;
}

export function batchApproveBrfCandidates(candidateIds: string[]): Promise<BatchApproveItemResult[]> {
  return sendJson(`${API_URL}/brf-candidates/batch-approve`, "POST", { candidateIds });
}

// BRF-024B DEL 10/13: kontrollerad batch-wrapper runt den oförändrade
// promote() (BRF-021A) - varje kandidat är en separat, säker promotion.
export interface BatchPromoteItemResult {
  candidateId: string;
  outcome: "CREATED" | "ALREADY_EXISTS_LINKED" | "SKIPPED" | "FAILED";
  reason?: string;
  brfId?: string;
  candidate?: BrfCandidate & { promotionOutcome: "CREATED" | "ALREADY_EXISTS_LINKED" };
}

export function batchPromoteBrfCandidates(candidateIds: string[]): Promise<BatchPromoteItemResult[]> {
  return sendJson(`${API_URL}/brf-candidates/batch-promote`, "POST", { candidateIds });
}

// ---------------------------------------------------------------------------
// BRF-054: serverstyrd bulk-eligibility ("Markera säkra kandidater"/
// "Godkänn alla säkra i kommun") + asynkront, jobbstatusspårat
// bulk-godkännande (approve()+promote() per kandidat) enligt SAMMA
// progress-mönster som BRF-053 (DocumentImportBatchRun).
// ---------------------------------------------------------------------------

export type BulkApprovalBlockReason =
  | "NOT_PENDING"
  | "INVALID_ORGANISATION_NUMBER"
  | "NEGATIVE_BOLAGSVERKET_VERIFICATION"
  | "NOT_VERIFIED_AS_BRF"
  | "IDENTITY_CONFLICT"
  | "LOW_IDENTITY_CONFIDENCE"
  | "SVENSKBRF_ONLY_INSUFFICIENT"
  // BRF-056 DEL 3/4: mer specifika underorsaker när en riktad geografisk
  // kontroll (BRF-055B) gav ett konkret, annat utfall.
  | "SVENSKBRF_ONLY_OTHER_MUNICIPALITY"
  | "SVENSKBRF_ONLY_SOURCE_DATA_ERROR"
  | "EXISTING_BRF";

export const BULK_APPROVAL_BLOCK_REASON_LABELS: Record<BulkApprovalBlockReason, string> = {
  NOT_PENDING: "Inte längre väntande",
  INVALID_ORGANISATION_NUMBER: "Ogiltigt organisationsnummer",
  NEGATIVE_BOLAGSVERKET_VERIFICATION: "Bolagsverket: ej BRF",
  NOT_VERIFIED_AS_BRF: "Ej verifierad mot Bolagsverket",
  IDENTITY_CONFLICT: "Identitetskonflikt",
  LOW_IDENTITY_CONFIDENCE: "Låg identitetskonfidens",
  SVENSKBRF_ONLY_INSUFFICIENT: "Geografisk koppling ej verifierad",
  SVENSKBRF_ONLY_OTHER_MUNICIPALITY: "Verifierad till annan kommun",
  SVENSKBRF_ONLY_SOURCE_DATA_ERROR: "Källdatafel",
  EXISTING_BRF: "Befintlig BRF med samma org.nr",
};

export type GeographicVerificationStatus =
  | "CONFIRMED_TARGET_MUNICIPALITY"
  | "CONFIRMED_OTHER_MUNICIPALITY"
  | "INSUFFICIENT_EVIDENCE"
  | "SOURCE_DATA_ERROR";

export interface BulkEligibilitySummary {
  totalMatching: number;
  pendingCount: number;
  eligibleCount: number;
  eligibleCandidateIds: string[];
  requiresManualReviewCount: number;
  blockReasonCounts: Partial<Record<BulkApprovalBlockReason, number>>;
  // BRF-056 DEL 3/6: `svenskBrfOnly` betyder sedan BRF-056 alltid
  // "SvenskBRF-only OCH explicit geografiskt verifierad" - se
  // brf-candidate.service.ts.
  eligibleSourceBreakdown: { scbOnly: number; scbAndSvenskBrf: number; svenskBrfOnly: number };
}

export function fetchBulkEligibility(params: ListBrfCandidatesParams): Promise<BulkEligibilitySummary> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.municipality) qs.set("municipality", params.municipality);
  if (params.identityConfidence) qs.set("identityConfidence", params.identityConfidence);
  if (params.source) qs.set("source", params.source);
  if (params.verificationOutcome) qs.set("verificationOutcome", params.verificationOutcome);
  if (params.nameConflict !== undefined) qs.set("nameConflict", String(params.nameConflict));
  if (params.search) qs.set("search", params.search);
  return getJsonWithApiError(`${API_URL}/brf-candidates/bulk-eligibility?${qs.toString()}`);
}

export type BulkApprovalRunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";

export interface BulkApprovalItemOutcome {
  candidateId: string;
  label: string;
  outcome: "APPROVED" | "ALREADY_EXISTS_LINKED" | "BLOCKED" | "FAILED";
  brfId?: string;
  reason?: string;
}

export interface BulkApprovalRun {
  id: string;
  status: BulkApprovalRunStatus;
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: StepHistoryEntry[];
  totalItems: number;
  processedItems: number;
  failedItems: number;
  currentItemLabel: string | null;
  results: BulkApprovalItemOutcome[];
  startedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
}

export function startBulkApproval(candidateIds: string[]): Promise<{ runId: string }> {
  return sendJson(`${API_URL}/brf-candidates/bulk-approval`, "POST", { candidateIds });
}

export function fetchBulkApprovalRun(id: string): Promise<BulkApprovalRun> {
  return getJsonWithApiError(`${API_URL}/brf-candidates/bulk-approval/runs/${id}`);
}

export function fetchLatestBulkApprovalRun(): Promise<BulkApprovalRun | null> {
  return getJsonWithApiError(`${API_URL}/brf-candidates/bulk-approval/runs/latest`);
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

// ---------------------------------------------------------------------------
// SearchProvider / webb- & dokumentdiscovery (BRF-024D)
// ---------------------------------------------------------------------------

export type SearchDiscoveryBrfStatus = "PROVIDER_NOT_CONFIGURED" | "RESULTS_FOUND" | "NO_RESULTS" | "TECHNICAL_ERROR";

export interface SearchDiscoveryFoundItem {
  url: string;
  title: string | null;
  identityConfidence: IdentityConfidence;
  bestRank: number;
  foundByQueries: Array<{ query: string; rank: number }>;
  suggestedFiscalYear?: number | null;
}

export interface SearchDiscoveryPreviewResult {
  brfId: string;
  brfName: string;
  status: SearchDiscoveryBrfStatus;
  provider: string;
  queriesExecuted: string[];
  rawResultsExamined: number;
  dedupedResultsCount: number;
  potentialWebsites: SearchDiscoveryFoundItem[];
  potentialAnnualReports: SearchDiscoveryFoundItem[];
  /** BRF-024E DEL 14/15: antal träffar på kända katalog-/förvaltarsidor (allabolag.se m.fl.) - ALDRIG en webbplatskandidat. */
  directoryHits: number;
  identityConflicts: number;
  robotsBlockedCount: number;
  technicalErrors: string[];
  errorMessage?: string;
}

export interface SearchDiscoveryBudgetEstimate {
  brfCount: number;
  provider: string;
  providerConfigured: boolean;
  maxQueriesPerBrf: number;
  estimatedMaxTotalQueries: number;
  maxResultsPerQuery: number;
  maxTotalResultsPerBrf: number;
}

/** DEL 22: hämtas och visas i bekräftelsedialogen INNAN själva sökningen körs. */
export function estimateSearchDiscoveryBudget(brfIds: string[]): Promise<SearchDiscoveryBudgetEstimate> {
  return sendJson(`${API_URL}/search-discovery/budget-estimate`, "POST", { brfIds });
}

// DEL 21: äkta read-only - skapar ALDRIG ExternalSourceCandidate/DocumentCandidate, skriver ALDRIG Brf.website.
export function previewSearchDiscovery(brfIds: string[]): Promise<SearchDiscoveryPreviewResult[]> {
  return sendJson(`${API_URL}/search-discovery/preview`, "POST", { brfIds });
}

export type SearchCandidateOutcome =
  | "CREATED"
  | "ALREADY_EXISTS"
  | "NOT_FOUND_IN_FRESH_DISCOVERY"
  | "IDENTITY_CONFLICT"
  | "ROBOTS_BLOCKED"
  | "PROVIDER_NOT_CONFIGURED";

export interface SearchCandidateCreationResult {
  brfId: string;
  created: number;
  items: Array<{ url: string; outcome: SearchCandidateOutcome }>;
}

// DEL 25/26: kontrollerad kandidatgenerering FRÅN ett explicit urval - servern omvaliderar alltid live, skapar ENDAST ExternalSourceCandidate.
export function createWebsiteCandidatesFromSearchPreview(brfId: string, urls: string[]): Promise<SearchCandidateCreationResult> {
  return sendJson(`${API_URL}/brfs/${brfId}/search-discovery/candidates/websites/from-preview`, "POST", { urls });
}

// DEL 25/26: motsvarande för årsredovisningar - skapar ENDAST DocumentCandidate, aldrig Document.
export function createDocumentCandidatesFromSearchPreview(brfId: string, urls: string[]): Promise<SearchCandidateCreationResult> {
  return sendJson(`${API_URL}/brfs/${brfId}/search-discovery/candidates/annual-reports/from-preview`, "POST", { urls });
}

// ---------------------------------------------------------------------------
// SearchMethod / kostnads-/säkerhetsmodell (BRF-024E0)
// ---------------------------------------------------------------------------

export type SearchMethod = "BRAVE_API" | "GOOGLE_MANUAL" | "KNOWN_SOURCES_ONLY";

export const SEARCH_METHOD_LABELS: Record<SearchMethod, string> = {
  BRAVE_API: "Brave Search API",
  GOOGLE_MANUAL: "Google – manuell sökning",
  KNOWN_SOURCES_ONLY: "Endast kända källor",
};

export const SEARCH_METHOD_DESCRIPTIONS: Record<SearchMethod, string> = {
  BRAVE_API: "Automatisk · snabb · API-kostnad",
  GOOGLE_MANUAL: "Ingen API-kostnad · kräver manuell hantering",
  KNOWN_SOURCES_ONLY: "Ingen extern sökning",
};

export interface SearchCostEstimate {
  searchMethod: SearchMethod;
  hasApiCost: boolean;
  totalBrfCount: number;
  targetBrfCount: number;
  queriesPerBrf: number;
  maxRequests: number;
  costPer1000RequestsSek: number;
  estimatedMaxCostSek: number;
  exceedsMonthlyWarning: boolean | null;
  isLargeRun: boolean;
}

/** DEL 7/8: den obligatoriska preflight-kostnadsdialogens datakälla - targetBrfCount är den FAKTISKA målgruppen (servern räknar bort BRF:er med redan känd webbplats/godkänd kandidat). */
export function estimateSearchCost(
  brfIds: string[],
  searchMethod: SearchMethod,
  queriesPerBrf: number,
): Promise<SearchCostEstimate> {
  return sendJson(`${API_URL}/search-discovery/cost-estimate`, "POST", { brfIds, searchMethod, queriesPerBrf });
}

export interface SearchUsageAggregate {
  requestCount: number;
  successCount: number;
  failureCount: number;
  estimatedCostSek: number;
  runCount: number;
}

export interface SearchMunicipalityUsage extends SearchUsageAggregate {
  municipalityCode: string;
  municipalityName: string | null;
}

export interface SearchProviderUsageBreakdown extends SearchUsageAggregate {
  provider: string;
}

export interface SearchIntentUsageBreakdown extends SearchUsageAggregate {
  intent: string | null;
}

export interface SearchDiscoverySettings {
  provider: string;
  providerLabel: string;
  configured: boolean;
  defaultQueriesPerBrf: number;
  costPer1000RequestsSek: number;
  monthlyCostWarningSek: number;
  largeRunRequestThreshold: number;
  largeRunCostWarningSek: number;
  usage: {
    thisMonth: SearchUsageAggregate;
    lastMonth: SearchUsageAggregate;
    total: SearchUsageAggregate;
    byMunicipality: SearchMunicipalityUsage[];
    byProvider: SearchProviderUsageBreakdown[];
    byIntent: SearchIntentUsageBreakdown[];
  };
}

/** DEL 13/24: Inställningar-sidans datakälla - API-nyckeln finns ALDRIG i detta svar. */
export function fetchSearchDiscoverySettings(): Promise<SearchDiscoverySettings> {
  return getJsonWithApiError(`${API_URL}/search-discovery/settings`);
}

// ---------------------------------------------------------------------------
// BRF-026A: administrerbar dokumentdiscovery - dokumenttyper, prioriterade
// år, budget/toggles (DEL 4) + täckningsmatris (DEL 15/16/17).
// ---------------------------------------------------------------------------

export interface DocumentDiscoverySettings {
  id: string;
  annualReportEnabled: boolean;
  managementReportEnabled: boolean;
  priorityYears: number[];
  primaryYear: number;
  localCrawlEnabled: boolean;
  externalSearchEnabled: boolean;
  queriesPerBrf: number;
  earlyStopEnabled: boolean;
  allowUnknownYearToReview: boolean;
  /** BRF-026B: riktade site:hsb.se/site:riksbyggen.se-sökningar (Kompletterande källor). */
  hsbRiksbyggenEnabled: boolean;
  /** BRF-026B: riktade site:hemnet.se-sökningar (Kompletterande källor). */
  brokerSiteEnabled: boolean;
  updatedAt: string;
}

export type UpdateDocumentDiscoverySettingsInput = Omit<
  DocumentDiscoverySettings,
  "id" | "updatedAt"
>;

export function fetchDocumentDiscoverySettings(): Promise<DocumentDiscoverySettings> {
  return getJsonWithApiError(`${API_URL}/document-discovery-settings`);
}

export function updateDocumentDiscoverySettings(
  input: UpdateDocumentDiscoverySettingsInput,
): Promise<DocumentDiscoverySettings> {
  return sendJson(`${API_URL}/document-discovery-settings`, "PATCH", input);
}

export type DocumentCoverageStatus = "IMPORTED" | "PENDING" | "MISSING";

export const DOCUMENT_COVERAGE_STATUS_LABELS: Record<DocumentCoverageStatus, string> = {
  IMPORTED: "Importerad",
  PENDING: "Kandidat väntar",
  MISSING: "Saknas",
};

export interface DocumentCoverageCell {
  documentType: DocumentType;
  fiscalYear: number;
  status: DocumentCoverageStatus;
}

export interface DocumentCoverageResult {
  cells: DocumentCoverageCell[];
  unknownYearPendingByType: Partial<Record<DocumentType, number>>;
  documentTypesInOrder: DocumentType[];
  priorityYears: number[];
  primaryYear: number;
}

export function fetchDocumentCoverage(brfId: string): Promise<DocumentCoverageResult> {
  return getJsonWithApiError(`${API_URL}/document-coverage/${brfId}`);
}

// BRF-028 DEL 4/5: kommun-/översiktsnivå-täckning. En PENDING-kandidat är
// ALDRIG detsamma som täckning - se `brfWithPendingAnnualReportCandidateOnly`
// (räknar bara BRF:er UTAN ett verifierat dokument, för att aldrig dölja
// hur mycket som faktiskt återstår).
export interface MunicipalityYearCoverage {
  fiscalYear: number;
  brfWithVerifiedDocument: number;
  brfWithPendingCandidateOnly: number;
}

export interface MunicipalityCoverageSummary {
  municipality: string;
  brfTotal: number;
  brfWithVerifiedAnnualReport: number;
  brfWithPendingAnnualReportCandidateOnly: number;
  brfMissingAnnualReportEntirely: number;
  coveragePercent: number;
  byYear: MunicipalityYearCoverage[];
  brfWithVerifiedManagementReport: number;
  brfWithPendingManagementReportCandidateOnly: number;
}

export function fetchMunicipalityDocumentCoverage(): Promise<MunicipalityCoverageSummary[]> {
  return getJsonWithApiError(`${API_URL}/document-coverage/municipalities`);
}

// ---------------------------------------------------------------------------
// BRF-040A: "Datatäckning" - interaktiv drill-down ovanpå två kategorier.
// `/data-coverage/documents` DELEGERAR till exakt samma backend-tjänst som
// `fetchMunicipalityDocumentCoverage()` ovan (återanvänds, inte duplicerad -
// se DEL 12) - denna sida använder den befintliga funktionen/typen direkt
// för dokumentkategorins summering, och lägger bara till NYA
// drill-down-endpoints (som inte fanns innan denna sprint).
// ---------------------------------------------------------------------------

export type DocumentCoverageDrillDownFilter = 'all' | 'verified' | 'pendingOnly' | 'missing';

export interface BrfDocumentCoverageYearStatus {
  fiscalYear: number;
  status: 'IMPORTED' | 'PENDING' | 'MISSING';
}

export interface BrfDocumentCoverageRow {
  id: string;
  name: string;
  municipality: string | null;
  byYear: BrfDocumentCoverageYearStatus[];
}

export function fetchDocumentCoverageDrillDown(
  municipality: string,
  filter: DocumentCoverageDrillDownFilter,
): Promise<BrfDocumentCoverageRow[]> {
  const qs = new URLSearchParams({ municipality, filter });
  return getJsonWithApiError(`${API_URL}/data-coverage/documents/brfs?${qs.toString()}`);
}

export interface MunicipalityBoardCoverageSummary {
  municipality: string;
  brfTotal: number;
  brfWithBoardMember: number;
  brfWithChairperson: number;
  brfWithEmail: number;
  brfWithPhone: number;
  brfWithBothEmailAndPhone: number;
  brfMissingEmail: number;
  brfMissingPhone: number;
  brfMissingAnyContact: number;
  uniqueEmailCount: number;
  uniquePhoneCount: number;
  chairpersonWithEmail: number;
  chairpersonWithPhone: number;
  chairpersonWithBoth: number;
  chairpersonMissingContact: number;
  /** BRF-047 DEL 7-8: en AKTUELL BOARD_ROLE-kontakt (t.ex. "styrelsen@brf.se"). */
  brfWithBoardRoleContact: number;
  /** Sammansatt "kontaktväg till styrelsen": personbunden e-post/telefon ELLER BOARD_ROLE - aldrig enbart en allmän BRF_GENERAL-brevlåda. */
  brfWithAnyContactReach: number;
  brfMissingAnyContactReach: number;
}

export function fetchBoardCoverageSummaries(): Promise<MunicipalityBoardCoverageSummary[]> {
  return getJsonWithApiError(`${API_URL}/data-coverage/board`);
}

export type BoardCoverageDrillDownFilter =
  | 'all'
  | 'hasBoardMember'
  | 'missingBoardMember'
  | 'hasChairperson'
  | 'missingChairperson'
  | 'hasEmail'
  | 'missingEmail'
  | 'hasPhone'
  | 'missingPhone'
  | 'hasBothEmailAndPhone'
  | 'missingAnyContact'
  | 'chairpersonHasEmail'
  | 'chairpersonHasPhone'
  | 'chairpersonHasBoth'
  | 'chairpersonMissingContact'
  | 'hasBoardRoleContact'
  | 'hasAnyContactReach'
  | 'missingAnyContactReach';

export interface BrfBoardCoverageRow {
  id: string;
  name: string;
  municipality: string | null;
  memberCount: number;
  chairpersonName: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  hasBoardRoleContact: boolean;
  hasAnyContactReach: boolean;
}

export function fetchBoardCoverageDrillDown(
  municipality: string,
  filter: BoardCoverageDrillDownFilter,
): Promise<BrfBoardCoverageRow[]> {
  const qs = new URLSearchParams({ municipality, filter });
  return getJsonWithApiError(`${API_URL}/data-coverage/board/brfs?${qs.toString()}`);
}

// ---------------------------------------------------------------------------
// BRF-043 DEL 2/6/12: förvaltartäckning (tredje kategorin på /data-coverage)
// + den nationella KPI-summeringen. Håller ISÄR applicerad masterdata
// (Brf.managingAgentId) från dokumentfynd (MANAGEMENT_COMPANY_MENTION,
// oavsett granskningsstatus) genom hela typskiktet - ett ogranskat fynd
// presenteras aldrig som säker masterdata, se backendens
// managing-agent-coverage.ts.
// ---------------------------------------------------------------------------

export interface MunicipalityManagingAgentCoverageSummary {
  municipality: string;
  brfTotal: number;
  brfWithAppliedManagingAgent: number;
  brfWithAnyFinding: number;
  brfWithFindingNotYetApplied: number;
  brfWithNoIdentifiedManagingAgent: number;
  appliedDistribution: Record<string, number>;
  findingDistribution: Record<string, number>;
}

export function fetchManagingAgentCoverageSummaries(): Promise<MunicipalityManagingAgentCoverageSummary[]> {
  return getJsonWithApiError(`${API_URL}/data-coverage/managing-agents`);
}

export type ManagingAgentCoverageDrillDownFilter =
  | 'all'
  | 'applied'
  | 'findingNotYetApplied'
  | 'noneIdentified';

export interface ManagingAgentFindingDisplaySummary {
  normalizedName: string;
  managementType: ManagementType;
  verificationStatus: AnnualReportReviewStatus;
}

export interface BrfManagingAgentCoverageRow {
  id: string;
  name: string;
  municipality: string | null;
  appliedAgentName: string | null;
  findings: ManagingAgentFindingDisplaySummary[];
}

export function fetchManagingAgentCoverageDrillDown(
  municipality: string,
  filter: ManagingAgentCoverageDrillDownFilter,
): Promise<BrfManagingAgentCoverageRow[]> {
  const qs = new URLSearchParams({ municipality, filter });
  return getJsonWithApiError(`${API_URL}/data-coverage/managing-agents/brfs?${qs.toString()}`);
}

export interface DataCoverageSummary {
  brfTotal: number;
  documents: {
    totalAnnualReportDocuments: number;
    brfWithAnyAnnualReport: number;
    brfMissingAnnualReport: number;
  };
  board: {
    brfWithBoard: number;
    brfWithChairperson: number;
    brfWithEmail: number;
    brfWithPhone: number;
    brfWithBothEmailAndPhone: number;
    brfMissingAnyContact: number;
    uniqueEmailCount: number;
    uniquePhoneCount: number;
    /** BRF-047 DEL 7: personbunden e-post/telefon ELLER en BOARD_ROLE-kontakt - aldrig enbart en allmän BRF_GENERAL-brevlåda. */
    brfWithAnyContactReach: number;
    brfMissingAnyContactReach: number;
  };
  // BRF-044 DEL 12/13: separat fran `board` ovan - historiska fynd ur
  // årsredovisningar (annu inte granskad mot aktuell masterdata).
  annualReportBoardFindings: {
    totalFindings: number;
    brfWithBoardFindings: number;
    brfWithChairpersonFound: number;
    brfWithEmailFound: number;
    brfWithPhoneFound: number;
  };
  managingAgents: {
    brfWithAppliedManagingAgent: number;
    brfWithAnyFinding: number;
    brfWithFindingNotYetApplied: number;
    brfWithNoIdentifiedManagingAgent: number;
  };
}

export function fetchDataCoverageSummary(): Promise<DataCoverageSummary> {
  return getJsonWithApiError(`${API_URL}/data-coverage/summary`);
}

// ---------------------------------------------------------------------------
// BRF-024E1: källprioriterad SearchProvider-pipeline
// SCB -> Steg 2 (Brave, hogst 1 webbplatsquery/BRF) -> Steg 3 (lokal crawl,
// 0 Brave-anrop) -> Steg 4 (Brave, extern dokumentsokning, endast vid behov)
// ---------------------------------------------------------------------------

export type PipelineWebsiteStatus =
  | "ALREADY_KNOWN"
  | "FOUND_VIA_BRAVE"
  | "NOT_FOUND"
  | "PROVIDER_NOT_CONFIGURED"
  | "TECHNICAL_ERROR";

export type PipelineLocalReportStatus =
  | "NOT_ATTEMPTED"
  | "ALREADY_KNOWN"
  | "FOUND_LOCALLY"
  | "NOT_FOUND_LOCALLY";

export interface PipelineStageOneResult {
  brfId: string;
  brfName: string;
  websiteStatus: PipelineWebsiteStatus;
  websiteUrl: string | null;
  websiteSource: "BRF_WEBSITE_FIELD" | "EXISTING_CANDIDATE" | "BRAVE" | null;
  websiteRequestsUsed: number;
  identityConfidence: IdentityConfidence | null;
  directoryHitsIgnored: number;
  localReportStatus: PipelineLocalReportStatus;
  localReportCandidateUrls: string[];
  needsExternalDocumentSearch: boolean;
  technicalError?: string;
}

// BRF-024E2 DEL 8: "NO_VERIFIED_DOCUMENT" (bytt namn från "NOT_FOUND_EXTERNALLY") - sökt, men ingen dokumentresurs kunde VERIFIERAS.
export type PipelineExternalDocumentSearchStatus =
  | "VERIFIED_DOCUMENT_FOUND"
  | "NO_VERIFIED_DOCUMENT"
  | "PROVIDER_NOT_CONFIGURED"
  | "TECHNICAL_ERROR";

export type DocumentVerificationStatus =
  | "VERIFIED_DOCUMENT"
  | "POSSIBLE_DOCUMENT_REFERENCE"
  | "FETCH_BLOCKED"
  | "IDENTITY_CONFLICT"
  | "TECHNICAL_ERROR";

/** BRF-024E3 DEL 17: förklarbar källtypsklassificering - se annual-report-source-classification.ts (backend). */
export type AnnualReportResultExplanation =
  | "DIRECT_PDF"
  | "DOCUMENT_LANDING_PAGE"
  | "DIRECTORY_REFERENCE"
  | "PROPERTY_LISTING"
  | "COMPANY_DIRECTORY"
  | "OTHER_HTML"
  | "FETCH_BLOCKED"
  | "TECHNICAL_ERROR"
  | "IDENTITY_CONFLICT";

export interface PipelineStageFourObservation {
  url: string;
  verificationStatus: DocumentVerificationStatus;
  documentUrl: string | null;
  sourcePageUrl: string | null;
  identityConfidence: IdentityConfidence | null;
  suggestedFiscalYear: number | null;
  sourceClassification: AnnualReportResultExplanation;
  explanation: string;
}

/** BRF-026A DEL 9/10/20: resultatet för ETT enskilt sökmål (dokumenttyp+år) inom en BRF:s Steg 4-körning. */
export interface PipelineStageFourTargetResult {
  documentType: DocumentType;
  fiscalYear: number;
  queriesExecuted: string[];
  requestsUsed: number;
  earlyStopped: boolean;
  verifiedUrl: string | null;
  observations: PipelineStageFourObservation[];
}

export interface PipelineStageFourResult {
  brfId: string;
  brfName: string;
  status: PipelineExternalDocumentSearchStatus;
  /** BRF-026A DEL 9: samtliga (typ, år)-mål som var aktiva för denna BRF vid körningens start. */
  plannedTargets: Array<{ documentType: DocumentType; fiscalYear: number }>;
  /** BRF-026A DEL 20: per-mål-detaljer - queries/early-stop/observationer separat per (typ, år). */
  targets: PipelineStageFourTargetResult[];
  queriesExecuted: string[];
  requestsUsed: number;
  earlyStopped: boolean;
  candidateUrls: string[];
  possibleDocumentReferences: number;
  identityConflicts: number;
  observations: PipelineStageFourObservation[];
  technicalError?: string;
}

/** DEL 10: Steg 1/2-kostnadsgaten - targetBrfCount exkluderar BRF:er med NÅGON känd webbkälla (oavsett status). */
export function estimatePipelineWebsiteCost(brfIds: string[]): Promise<SearchCostEstimate> {
  return sendJson(`${API_URL}/search-discovery/pipeline/website-cost-estimate`, "POST", { brfIds });
}

/** Steg 2 (Brave, hogst 1 query/BRF) + Steg 3 (lokal crawl, 0 Brave-anrop) i EN körning. */
export function runPipelineWebsiteAndCrawl(brfIds: string[]): Promise<PipelineStageOneResult[]> {
  return sendJson(`${API_URL}/search-discovery/pipeline/website-and-crawl`, "POST", { brfIds });
}

/** DEL 11: Steg 4-kostnadsgaten - brfIds är REDAN den exakta listan (needsExternalDocumentSearch=true). */
export function estimatePipelineExternalDocumentCost(
  brfIds: string[],
  queriesPerBrf: number,
): Promise<SearchCostEstimate> {
  return sendJson(`${API_URL}/search-discovery/pipeline/external-document-cost-estimate`, "POST", { brfIds, queriesPerBrf });
}

/** Steg 4 (Brave, endast vid behov) - med genuin per-query early-stop. */
export function runPipelineExternalDocumentSearch(
  brfIds: string[],
  queriesPerBrf: number,
): Promise<PipelineStageFourResult[]> {
  return sendJson(`${API_URL}/search-discovery/pipeline/external-document-search`, "POST", { brfIds, queriesPerBrf });
}

// ---------------------------------------------------------------------------
// BRF-026B: "Kompletterande källor" - eget, separat budgeterat steg (HSB/
// Riksbyggen + mäklarsajter), körs efter Steg 3, oberoende av Steg 4.
// ---------------------------------------------------------------------------

export type SupplementarySourceStatus =
  | "NOT_SOUGHT"
  | "ALREADY_KNOWN"
  | "FOUND_VIA_BRAVE"
  | "NOT_FOUND"
  | "TECHNICAL_ERROR";

export const SUPPLEMENTARY_SOURCE_STATUS_LABELS: Record<SupplementarySourceStatus, string> = {
  NOT_SOUGHT: "Ej aktiverat",
  ALREADY_KNOWN: "Redan känd",
  FOUND_VIA_BRAVE: "Källa hittad",
  NOT_FOUND: "Ingen träff",
  TECHNICAL_ERROR: "Tekniskt fel",
};

export interface PipelineSupplementarySourceResult {
  brfId: string;
  brfName: string;
  managerPageStatus: SupplementarySourceStatus;
  managerPageUrl: string | null;
  managerPageRequestsUsed: number;
  brokerSiteStatus: SupplementarySourceStatus;
  brokerSiteUrl: string | null;
  brokerSiteRequestsUsed: number;
}

/** BRF-026B/026D: kostnadsgaten för Kompletterande källor - budgeten (0-5 queries/BRF, en övre kostnadstak) beror uteslutande på de administrerade togglarna. Det typiska/lyckade fallet är oftast lägre tack vare early-stop. */
export function estimatePipelineSupplementarySourceCost(brfIds: string[]): Promise<SearchCostEstimate> {
  return sendJson(`${API_URL}/search-discovery/pipeline/supplementary-source-cost-estimate`, "POST", { brfIds });
}

/** Kör Kompletterande källor (HSB/Riksbyggen + mäklarsajter) - riktade site:-sökningar, samma identitetsgate som Steg 2. */
export function runPipelineSupplementarySourceSearch(brfIds: string[]): Promise<PipelineSupplementarySourceResult[]> {
  return sendJson(`${API_URL}/search-discovery/pipeline/supplementary-source-search`, "POST", { brfIds });
}

export function refreshScbStatistics(): Promise<ScbRefreshSummary> {
  return sendJson(`${API_URL}/statistics/refresh/scb`, "POST");
}

// ---------------------------------------------------------------------------
// BRF-025B: TV/bredband-extraktion - granskningskö för ExtractedFinding.
// "TEXTFYND ≠ AVTAL" - listan visar RÅA, ogranskade textfynd, ingen post
// här är ett verifierat avtal förrän en människa uttryckligen godkänt det
// (approveTvBroadbandFinding). Se backend/src/tv-broadband-extraction/.
// ---------------------------------------------------------------------------

/** De findingType-värden extraktionspipen faktiskt kan producera som primärtyp - se tv-broadband-observation-finder.ts classifyFindingTypes(). */
export type TvBroadbandFindingType =
  | "BROADBAND_MENTION"
  | "TV_MENTION"
  | "COMBINED_TV_BROADBAND_MENTION"
  | "SPEED_MENTION"
  | "GROUP_AGREEMENT_MENTION"
  | "INCLUDED_IN_FEE_MENTION"
  | "COST_MENTION"
  | "FIBER_MENTION"
  | "NETWORK_OWNER_MENTION"
  | "COMMUNICATIONS_OPERATOR_MENTION"
  | "OPEN_NETWORK_MENTION"
  | "CONTRACT_PERIOD_MENTION"
  | "OTHER";

export const TV_BROADBAND_FINDING_TYPE_LABELS: Record<TvBroadbandFindingType, string> = {
  BROADBAND_MENTION: "Bredband",
  TV_MENTION: "TV",
  COMBINED_TV_BROADBAND_MENTION: "TV + bredband",
  SPEED_MENTION: "Hastighet",
  GROUP_AGREEMENT_MENTION: "Gruppavtal",
  INCLUDED_IN_FEE_MENTION: "Ingår i avgiften",
  COST_MENTION: "Kostnad",
  FIBER_MENTION: "Fiber",
  NETWORK_OWNER_MENTION: "Nätägare",
  COMMUNICATIONS_OPERATOR_MENTION: "Kommunikationsoperatör",
  OPEN_NETWORK_MENTION: "Öppet nät",
  CONTRACT_PERIOD_MENTION: "Avtalsperiod",
  OTHER: "Övrigt",
};

/** Speglar ProposedFields i backend/src/tv-broadband-extraction/tv-broadband-field-proposal.ts - ETT konservativt FÖRSLAG, aldrig bekräftad fakta. Frånvarande fält = okänt, ALDRIG gissat. */
export interface TvBroadbandProposedFields {
  serviceType?: "BROADBAND" | "TV";
  supplierNameCandidate?: string;
  speedDownMbps?: number;
  speedUpMbps?: number;
  groupAgreement?: boolean;
  includedInFee?: boolean;
  fiberToProperty?: boolean;
  openNetwork?: boolean;
  networkOwnerNameCandidate?: string;
  communicationsOperatorNameCandidate?: string;
  tvPackageName?: string;
  tvBoxCount?: number;
  costAmount?: number;
  costLooksLikeOperatingCostLine?: boolean;
  validFromText?: string;
  validToText?: string;
  /** Tillagt vid persistering (DEL 5/22) - samtliga observationstaggar meningen berörde, inte bara primärtypen. */
  signals?: TvBroadbandFindingType[];
  matchedKeywords?: string[];
}

export interface TvBroadbandFinding {
  id: string;
  brf: { id: string; name: string };
  findingType: TvBroadbandFindingType;
  proposedFields: TvBroadbandProposedFields;
  identifiedSupplier: { id: string; name: string } | null;
  verificationStatus: ContactRecordVerificationStatus;
  verifiedAt: string | null;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number | null;
  excerpt: string | null;
  /** BRF-024F:s delade aktualitetsklass för källdokumentet - se annual-report-currency.ts. */
  currency: AnnualReportCurrency;
  linkedAgreementService: { id: string; agreementId: string; serviceType: ServiceType } | null;
  createdAt: string;
  /** BRF-025D DEL 21: billigt sammandrag av matchningsläget mot BRF:ens befintliga tjänster - endast beräknat för UNVERIFIED fynd, annars `null`. Kopplar aldrig något automatiskt. */
  matchState: TvBroadbandMatchState | null;
  /** BRF-025D DEL 20: antal faktiskt föreslagna strukturerade fält - styr granskningsköns sortering (server-sidig). */
  structuringDegree: number;
}

export type TvBroadbandMatchState = "INGEN_TJANST" | "MOJLIG_MATCH" | "KONFLIKT" | "SAMMA_LEVERANTOR_TYP";

export const TV_BROADBAND_MATCH_STATE_LABELS: Record<TvBroadbandMatchState, string> = {
  INGEN_TJANST: "Ingen befintlig tjänst",
  MOJLIG_MATCH: "Möjlig match mot befintlig",
  KONFLIKT: "Konflikt mot befintlig",
  SAMMA_LEVERANTOR_TYP: "Samma leverantör/typ som befintlig",
};

export interface TvBroadbandFindingFilters {
  brfId?: string;
  status?: ContactRecordVerificationStatus;
  findingType?: TvBroadbandFindingType;
}

export function fetchTvBroadbandFindings(filters: TvBroadbandFindingFilters = {}): Promise<TvBroadbandFinding[]> {
  const qs = new URLSearchParams();
  if (filters.brfId) qs.set("brfId", filters.brfId);
  if (filters.status) qs.set("status", filters.status);
  if (filters.findingType) qs.set("findingType", filters.findingType);
  const query = qs.toString();
  return getJsonWithApiError(`${API_URL}/tv-broadband-findings${query ? `?${query}` : ""}`);
}

export function fetchTvBroadbandFinding(id: string): Promise<TvBroadbandFinding> {
  return getJsonWithApiError(`${API_URL}/tv-broadband-findings/${id}`);
}

export function rejectTvBroadbandFinding(id: string): Promise<TvBroadbandFinding> {
  return sendJson(`${API_URL}/tv-broadband-findings/${id}/reject`, "POST");
}

/**
 * BRF-025B DEL 25/26: `approvedFields` innehåller UTESLUTANDE de fält
 * granskaren själv uttryckligen bekräftat - aldrig hela `proposedFields`
 * rakt av. Se ApprovedFieldsDto/ApproveFindingDto i backend.
 */
export interface ApprovedTvBroadbandFieldsInput {
  serviceType?: "BROADBAND" | "TV";
  supplierName?: string;
  speedDownMbps?: number;
  speedUpMbps?: number;
  groupAgreement?: boolean;
  includedInFee?: boolean;
  fiberToProperty?: boolean;
  openNetwork?: boolean;
  networkOwnerName?: string;
  communicationsOperatorName?: string;
  tvPackageName?: string;
  tvBoxCount?: number;
  validTo?: string;
}

export interface ApproveTvBroadbandFindingInput {
  approvedFields: ApprovedTvBroadbandFieldsInput;
  agreementId?: string;
  existingAgreementServiceId?: string;
  /** Krävs ENDAST när en helt ny AgreementService skapas - gissas aldrig av systemet. */
  validFrom?: string;
  approvedPrice?: { amount: number; unit: PriceUnit };
  /** BRF-025C DEL 10/14/15: fältnycklar (samma namn som ApprovedTvBroadbandFieldsInput) granskaren explicit bekräftat ska skriva över ett avvikande befintligt värde. */
  confirmedConflictFields?: string[];
  /** BRF-025C DEL 17/18: explicit bekräftelse att skapa en NY tjänst trots en redan hittad EXACT-matchande befintlig tjänst. */
  confirmDuplicateCreate?: boolean;
}

export interface TvBroadbandApproveResult extends TvBroadbandFinding {
  /** BRF-025C DEL 9/22: vad som faktiskt hände per godkänt fält vid koppling till en befintlig tjänst - saknas (undefined) vid "skapa ny tjänst". */
  fieldOutcomes?: { field: string; status: FieldComparisonStatus; written: boolean }[];
}

export function approveTvBroadbandFinding(
  id: string,
  dto: ApproveTvBroadbandFindingInput,
): Promise<TvBroadbandApproveResult> {
  return sendJson(`${API_URL}/tv-broadband-findings/${id}/approve`, "POST", dto);
}

// ---------------------------------------------------------------------------
// BRF-036: read-only granskningsvy för strukturerade årsredovisningsfynd
// (fastighet/ekonomi/lån - PROPERTY_FACTS/KEY_METRICS/LOAN_DEBT). EGEN, liten
// controller (annual-report-findings) - INTE en utökning av
// /tv-broadband-findings, som TV/bredband-sektionen ovan fortsätter använda
// oförändrad. Se backend/src/annual-report-extraction/annual-report-findings.service.ts.
// ---------------------------------------------------------------------------

// BRF-039 DEL 3/5: granskningsstatus för ETT enskilt fynd. PENDING/APPROVED/
// REJECTED/CORRECTED är UI-termer som mappas rakt mot backendens delade
// VerificationStatus-enum (UNVERIFIED→PENDING osv, se annual-report-findings.service.ts).
export type AnnualReportReviewStatus = "UNVERIFIED" | "VERIFIED" | "REJECTED" | "CORRECTED" | "OUTDATED";

export interface AnnualReportFindingReview {
  status: AnnualReportReviewStatus;
  correctedFields: Record<string, unknown> | null;
  comment: string | null;
  reviewedAt: string | null;
}

// BRF-040 DEL 10: låter UI:t avgöra ENDAST utifrån redan beräknad
// serverdata om en "Applicera"-knapp ska visas - frontend gissar aldrig
// själv om ett fält är apply-eligible (se backendens apply-target-registry.ts).
export interface AnnualReportFindingApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: string | null;
}

export interface AnnualReportFieldObservation {
  value: unknown;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number;
  excerpt: string;
  findingId: string;
  createdAt: string;
  review: AnnualReportFindingReview;
  apply: AnnualReportFindingApplyState;
}

export interface AnnualReportFieldSummary {
  field: string;
  conflicting: boolean;
  observations: AnnualReportFieldObservation[];
  /** BRF-035 DEL 6-8: beräknade (INTE källbelagda) observationer av samma fält - visas ALLTID åtskilt, jämförs aldrig mot `observations` för konfliktflaggning. */
  derivedObservations: AnnualReportFieldObservation[];
  /** BRF-038 DEL C: en förenings 2:a, 3:e... fastighet (propertyDesignation) - flera legitima fastigheter, INTE en motstridighet. Visas ALLTID åtskilt, jämförs aldrig mot `observations` för konfliktflaggning. */
  additionalObservations: AnnualReportFieldObservation[];
}

export interface AnnualReportLoanLine {
  lender: string;
  lenderOriginal: string;
  maturityOrRateChangeDate: string;
  interestRatePercent: number;
  /** Saknas (INTE gissat) när källtexten inte otvetydigt anger beloppet för just denna rad - se loan-extractor.ts. */
  principalAmountKr?: number;
}

export interface AnnualReportLoanFindingSummary {
  findingId: string;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number;
  excerpt: string;
  createdAt: string;
  loans: AnnualReportLoanLine[];
  totalInterestBearingDebtKr?: number;
  shortTermPortionKr?: number;
  summedLoanLinesKr?: number;
  /** false = minst en lånerad saknar belopp - summan är då INTE jämförbar mot totalen och ska visas som sådan, aldrig tystas ner. */
  allLoanLinesHaveAmount: boolean;
  review: AnnualReportFindingReview;
}

// BRF-041B DEL 2/7-13: förvaltarfynd (MANAGEMENT_COMPANY_MENTION). En rad
// per (leverantör, typ) - INTE fält-grupperat som property/keyMetrics (se
// backendens kommentar i annual-report-findings.service.ts). blockReason
// speglar EXAKT den regelmotor (evaluateManagingAgentApplyState) som också
// grindar själva apply-skrivningen - vad UI:t visar och vad servern
// tillåter kan aldrig driva isär.
export type ManagingAgentApplyBlockReason =
  | "NOT_APPROVED"
  | "TYPE_NOT_RELEVANT"
  | "UNMATCHED_MANAGING_AGENT"
  | "MULTIPLE_MANAGING_AGENTS"
  | "DIFFERENT_AGENT_ALREADY_SET";

export interface ManagingAgentApplyState {
  eligible: boolean;
  applied: boolean;
  appliedAt: string | null;
  blockReason?: ManagingAgentApplyBlockReason;
  targetManagingAgentId?: string;
  targetManagingAgentName?: string;
}

export type ManagementType = "ECONOMIC" | "TECHNICAL" | "BOTH" | "UNKNOWN";

export interface AnnualReportManagementCompanyFindingSummary {
  findingId: string;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number;
  excerpt: string;
  createdAt: string;
  providerNameRaw: string;
  normalizedName: string;
  managementType: ManagementType;
  sourcePattern: string;
  identifiedManagingAgentId: string | null;
  review: AnnualReportFindingReview;
  apply: ManagingAgentApplyState;
}

export interface AnnualReportFindingsSummary {
  brfId: string;
  fiscalYear: number;
  property: AnnualReportFieldSummary[];
  keyMetrics: AnnualReportFieldSummary[];
  loanFindings: AnnualReportLoanFindingSummary[];
  managementCompanyFindings: AnnualReportManagementCompanyFindingSummary[];
}

export function fetchAnnualReportFiscalYears(brfId: string): Promise<{ fiscalYears: number[] }> {
  return getJsonWithApiError(`${API_URL}/annual-report-findings/years?brfId=${encodeURIComponent(brfId)}`);
}

export function fetchAnnualReportFindingsSummary(
  brfId: string,
  fiscalYear: number,
): Promise<AnnualReportFindingsSummary> {
  const qs = new URLSearchParams({ brfId, fiscalYear: String(fiscalYear) });
  return getJsonWithApiError(`${API_URL}/annual-report-findings/summary?${qs.toString()}`);
}

// BRF-039 DEL 11: godkänn/avvisa/korrigera ETT enskilt strukturerat fynd.
// Skriver ALDRIG till Brf/Supplier/Agreement/PriceRecord (se DEL 10) - detta
// är granskning, inte auto-apply mot masterdata.
export interface ReviewAnnualReportFindingInput {
  action: "approve" | "reject" | "correct";
  correctedFields?: Record<string, unknown>;
  comment?: string;
}

export function reviewAnnualReportFinding(
  findingId: string,
  dto: ReviewAnnualReportFindingInput,
): Promise<AnnualReportFindingReview> {
  return sendJson(`${API_URL}/annual-report-findings/${findingId}/review`, "PATCH", dto);
}

// BRF-040: Extraction → Review → Apply. Frontend skickar ENDAST fältnamnet
// - ALDRIG ett värde (backend läser och validerar allt självständigt:
// status/target-eligibility/konflikt/precedence). `confirmOverwrite` finns
// för fullständighet (testad i backend) men erbjuds medvetet INTE via
// någon knapp i denna sprint (DEL 10).
export interface ApplyAnnualReportFindingInput {
  field: string;
  confirmOverwrite?: boolean;
}

export interface ApplyAnnualReportFindingResult {
  status: "APPLIED" | "ALREADY_APPLIED";
  findingId: string;
  targetField: string;
  targetModel: string;
  previousValue: string | null;
  newValue: string;
  appliedAt: string;
}

export function applyAnnualReportFinding(
  findingId: string,
  dto: ApplyAnnualReportFindingInput,
): Promise<ApplyAnnualReportFindingResult> {
  return sendJson(`${API_URL}/annual-report-findings/${findingId}/apply`, "POST", dto);
}

// ---------------------------------------------------------------------------
// BRF-025C: matchning mot befintlig tjänst & fält-för-fält-jämförelse.
// Read-only - föreslår ENDAST, kopplar aldrig något automatiskt (DEL 4).
// ---------------------------------------------------------------------------

export type MatchStrength = "EXACT" | "LIKELY" | "WEAK" | "NONE";

export const MATCH_STRENGTH_LABELS: Record<MatchStrength, string> = {
  EXACT: "Exakt matchning",
  LIKELY: "Trolig matchning",
  WEAK: "Svag matchning",
  NONE: "Ingen matchning",
};

export interface ServiceMatchCandidate {
  agreementServiceId: string;
  agreementId: string;
  serviceType: ServiceType;
  strength: MatchStrength;
  reasons: string[];
}

export function fetchTvBroadbandMatchCandidates(findingId: string): Promise<ServiceMatchCandidate[]> {
  return getJsonWithApiError(`${API_URL}/tv-broadband-findings/${findingId}/match-candidates`);
}

export type FieldComparisonStatus = "NYTT_FALT" | "SAMMA_VARDE" | "KONFLIKT" | "SVAGARE_EVIDENS" | "STARKARE_NYARE_EVIDENS";

export const FIELD_COMPARISON_STATUS_LABELS: Record<FieldComparisonStatus, string> = {
  NYTT_FALT: "Nytt fält",
  SAMMA_VARDE: "Samma värde",
  KONFLIKT: "Konflikt",
  SVAGARE_EVIDENS: "Svagare evidens än befintligt",
  STARKARE_NYARE_EVIDENS: "Nyare uppgift, ej verifierad",
};

export interface FieldComparisonRow {
  field: string;
  label: string;
  existingValue: string | number | boolean | null;
  existingDataQuality: DataQualityLevel | null;
  proposedValue: string | number | boolean;
  status: FieldComparisonStatus;
  requiresConfirmation: boolean;
}

export function fetchTvBroadbandFieldComparison(
  findingId: string,
  agreementServiceId: string,
): Promise<FieldComparisonRow[]> {
  return getJsonWithApiError(
    `${API_URL}/tv-broadband-findings/${findingId}/compare/${agreementServiceId}`,
  );
}

// ---------------------------------------------------------------------------
// BRF-059: Enrichment Job Engine - asynkron, progress-spårad körning av
// enrichment-kedjan (webbplats/dokument/text/fynd/förvaltare) över flera
// BRF:er samtidigt. Samma StepHistoryEntry/progress-mönster som
// DocumentImportBatchRun ovan (BRF-053).
// ---------------------------------------------------------------------------

export type BrfEnrichmentRunStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface EnrichmentStepHistoryEntry {
  step: string;
  totalItems: number;
  successCount: number;
  failedCount: number;
  skippedCount: number;
  // BRF-060 DEL 5: endast satt för de externa (Brave) discovery-stegen -
  // se search-execution-cache.service.ts.
  requestsExecuted?: number;
  requestsReused?: number;
}

export interface BrfEnrichmentRun {
  id: string;
  status: BrfEnrichmentRunStatus;
  brfIds: string[];
  selectionLabel: string | null;
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: EnrichmentStepHistoryEntry[] | null;
  totalItems: number;
  processedItems: number;
  successCount: number;
  failedCount: number;
  skippedCount: number;
  currentItemLabel: string | null;
  estimatedCostSek: number | null;
  actualCostSek: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  cancelRequestedAt: string | null;
  errorMessage: string | null;
}

export interface EnrichmentPreflightResult {
  brfCount: number;
  alreadyHasAnnualReport: number;
  needsWebsiteDiscovery: number;
  needsExternalDocumentSearch: number;
  websiteQueriesEstimate: number;
  externalDocumentQueriesEstimate: number;
  estimatedMaxCostSek: number;
}

export function previewEnrichmentRun(
  brfIds: string[],
): Promise<EnrichmentPreflightResult> {
  return sendJson(`${API_URL}/enrichment-runs/preflight`, "POST", { brfIds });
}

export function startEnrichmentRun(
  brfIds: string[],
  selectionLabel?: string,
): Promise<BrfEnrichmentRun> {
  return sendJson(`${API_URL}/enrichment-runs`, "POST", {
    brfIds,
    selectionLabel,
  });
}

export function fetchEnrichmentRun(id: string): Promise<BrfEnrichmentRun> {
  return getJsonWithApiError(`${API_URL}/enrichment-runs/${id}`);
}

export function cancelEnrichmentRun(id: string): Promise<BrfEnrichmentRun> {
  return sendJson(`${API_URL}/enrichment-runs/${id}/cancel`, "POST");
}

// --- BRF-104: Single-BRF Reset (administrativ återställning) --------------
// Backend: backend/src/admin/brf-reset/. Preview är strikt read-only;
// den skarpa operationen kräver att backend själv verifierar
// bekräftelsetexten mot föreningens faktiska organisationsnummer.

export type BrfResetMode = "RESET_DATA" | "DELETE_BRF";

export type BrfResetOutcome =
  | "COMPLETED"
  | "NOT_FOUND"
  | "CONFIRMATION_MISMATCH"
  | "RESET_BLOCKED_ACTIVE_PROCESS"
  | "OWNERSHIP_UNRESOLVED";

export interface BrfResetModelCount {
  model: string;
  table: string;
  ownership: string;
  count: number;
}

export interface BrfResetFieldPolicy {
  field: string;
  classification: string;
  resetToNull: boolean;
  writtenBy: string;
  recoverable: boolean;
  rationale: string;
}

export interface BrfResetPhysicalFile {
  documentId: string;
  storagePath: string;
  withinBrfScope: boolean;
}

export interface BrfResetProtectedRow {
  model: string;
  table: string;
  ownership: string;
  reason: string;
  linkedRowCount: number | null;
}

export interface BrfResetBlocker {
  code: string;
  message: string;
}

export interface BrfResetPlan {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  mode: BrfResetMode;
  modelCounts: BrfResetModelCount[];
  totalAffectedRows: number;
  exclusiveSourceReferenceIds: string[];
  exclusiveSourceIds: string[];
  protectedSourceReferenceCount: number;
  fieldsReset: BrfResetFieldPolicy[];
  fieldsRetained: BrfResetFieldPolicy[];
  physicalFiles: BrfResetPhysicalFile[];
  protectedRows: BrfResetProtectedRow[];
  blockers: BrfResetBlocker[];
  warnings: BrfResetBlocker[];
  activeProcesses: BrfResetBlocker[];
}

export interface BrfResetResult {
  outcome: BrfResetOutcome;
  brfId: string;
  organisationNumber: string | null;
  mode: BrfResetMode;
  deletedCounts: Record<string, number>;
  totalDeletedRows: number;
  fieldsReset: string[];
  physicalFilesDeleted: number;
  physicalFilesSkipped: number;
  durationMs: number;
  message: string | null;
}

/** READ-ONLY. Gör inga skrivningar och inga externa anrop. */
export async function fetchBrfResetPreview(brfId: string, mode: BrfResetMode): Promise<BrfResetPlan> {
  const res = await fetch(`${API_URL}/admin/brfs/${brfId}/reset-preview?mode=${mode}`);
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Kunde inte hämta förhandsgranskningen."));
  }
  return res.json() as Promise<BrfResetPlan>;
}

/** Skarp operation. Bekräftelsetexten verifieras alltid av backend. */
export async function executeBrfReset(
  brfId: string,
  mode: BrfResetMode,
  confirmation: string,
): Promise<BrfResetResult> {
  const res = await fetch(`${API_URL}/admin/brfs/${brfId}/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, confirmation }),
  });
  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ApiError(res.status, body, extractErrorMessage(body, "Åtgärden misslyckades."));
  }
  return res.json() as Promise<BrfResetResult>;
}

// ---------------------------------------------------------------------------
// BRF-113 - Dokumentinkorgen (Dokumentfynd)
// ---------------------------------------------------------------------------

export type InboxTaskState =
  | "PENDING_REVIEW"
  | "VERIFIED_REFERENCE"
  | "FETCH_BLOCKED"
  | "NEEDS_MANUAL_UPLOAD"
  | "READY_TO_IMPORT"
  | "IMPORTED"
  | "ALREADY_EXISTS"
  | "LINK_UNAVAILABLE"
  | "CONFLICT"
  | "REJECTED";

export type DocumentSourceKind =
  | "WEBSITE"
  | "MANAGER_HOSTED"
  | "BROKER"
  | "SVENSKBRF"
  | "SEARCH"
  | "MANUAL"
  | "OTHER";

export type DocumentFetchStatus =
  | "UNKNOWN"
  | "ALLOWED"
  | "BLOCKED_BY_ROBOTS"
  | "LINK_UNAVAILABLE"
  | "FETCH_FAILED";

export type DocumentCandidateReviewOutcome =
  | "WRONG_DOCUMENT"
  | "WRONG_BRF"
  | "WRONG_YEAR"
  | "CONFLICT"
  | "LINK_UNAVAILABLE"
  | "ALREADY_EXISTS"
  | "OTHER";

export const INBOX_STATE_LABELS: Record<InboxTaskState, string> = {
  PENDING_REVIEW: "Väntar granskning",
  VERIFIED_REFERENCE: "Verifierad referens",
  FETCH_BLOCKED: "Kan inte hämtas automatiskt",
  NEEDS_MANUAL_UPLOAD: "Kräver manuell uppladdning",
  READY_TO_IMPORT: "Redo att importera",
  IMPORTED: "Importerad",
  ALREADY_EXISTS: "Finns redan",
  LINK_UNAVAILABLE: "Länk borta",
  CONFLICT: "Konflikt",
  REJECTED: "Avvisad",
};

export const SOURCE_KIND_LABELS: Record<DocumentSourceKind, string> = {
  WEBSITE: "Webbplats",
  MANAGER_HOSTED: "Förvaltarhostad",
  BROKER: "Mäklare",
  SVENSKBRF: "SvenskBRF",
  SEARCH: "Sökträff",
  MANUAL: "Manuell",
  OTHER: "Övrigt",
};

export const FETCH_STATUS_LABELS: Record<DocumentFetchStatus, string> = {
  UNKNOWN: "Ej kontrollerad",
  ALLOWED: "Hämtning tillåten",
  BLOCKED_BY_ROBOTS: "Kan inte hämtas automatiskt (robots.txt)",
  LINK_UNAVAILABLE: "Länk borta",
  FETCH_FAILED: "Hämtning misslyckades",
};

export const REVIEW_OUTCOME_LABELS: Record<DocumentCandidateReviewOutcome, string> = {
  WRONG_DOCUMENT: "Fel dokument",
  WRONG_BRF: "Fel förening",
  WRONG_YEAR: "Fel räkenskapsår",
  CONFLICT: "Motstridig identitet",
  LINK_UNAVAILABLE: "Länken fungerar inte längre",
  ALREADY_EXISTS: "Finns redan",
  OTHER: "Annat",
};

export interface InboxObservation {
  candidateId: string;
  url: string;
  browsableUrl: string | null;
  sourcePageUrl: string | null;
  browsableSourcePageUrl: string | null;
  sourceDomain: string;
  discoveryMethod: string;
  sourceKind: DocumentSourceKind;
  provider: string | null;
  providerLabel: string | null;
  title: string | null;
  suggestedFiscalYear: number | null;
  fiscalYearBasis: string | null;
  identityConfidence: IdentityConfidence;
  fetchStatus: DocumentFetchStatus;
  fetchStatusCheckedAt: string | null;
  /** BRF-113A §9: servern får hämta referensen (persisterad ALLOWED + http/https). */
  serverFetchAllowed: boolean;
  status: DocumentCandidateStatus;
  reviewOutcome: DocumentCandidateReviewOutcome | null;
  reviewNote: string | null;
  firstSeenAt: string;
  lastSeenAt: string | null;
  importedDocumentId: string | null;
  pdfInspectedAt: string | null;
}

export interface InboxTask {
  taskKey: string;
  brf: { id: string; name: string; organisationNumber: string | null; municipality: string | null };
  documentType: DocumentType | null;
  fiscalYear: number | null;
  isActiveYear: boolean;
  state: InboxTaskState;
  existingDocumentId: string | null;
  sourceKinds: DocumentSourceKind[];
  providers: string[];
  observationCount: number;
  observations: InboxObservation[];
  primaryCandidateId: string;
  firstSeenAt: string;
  lastSeenAt: string | null;
}

export interface InboxListResponse {
  items: InboxTask[];
  total: number;
  page: number;
  pageSize: number;
  activeYears: number[];
  currentReportYear: number;
  facets: {
    states: Record<string, number>;
    sourceKinds: Record<string, number>;
    providers: Record<string, number>;
    years: Record<string, number>;
  };
}

export interface InboxListParams {
  page?: number;
  pageSize?: number;
  brfId?: string;
  /** Deep-link: visar uppgiften som innehåller kandidaten, även om den är importerad. */
  candidateId?: string;
  fiscalYear?: number;
  municipality?: string;
  sourceKind?: DocumentSourceKind;
  provider?: string;
  state?: InboxTaskState;
  onlyNotImported?: boolean;
  onlyFetchBlocked?: boolean;
  search?: string;
}

export async function listDocumentInbox(params: InboxListParams = {}): Promise<InboxListResponse> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    qs.set(k, String(v));
  }
  return getJson(`${API_URL}/document-inbox?${qs.toString()}`);
}

export type InboxPreviewStatus = "READY" | "WARNING" | "CONFLICT" | "BLOCKED";
export type InboxPreviewBlockCode =
  | "UNREADABLE_PDF"
  | "WRONG_BRF"
  | "UNVERIFIED_IDENTITY"
  | "WRONG_DOCUMENT_TYPE"
  | "UNCONFIRMED_DOCUMENT_TYPE"
  | "WRONG_FISCAL_YEAR"
  | "UNKNOWN_FISCAL_YEAR"
  | "TOO_OLD"
  | "ALREADY_EXISTS"
  | "FETCH_NOT_ALLOWED"
  | "ROBOTS_DISALLOWED"
  | "FETCH_FAILED"
  | "INVALID_FILE";

export interface InboxUploadPreview {
  /** Persistent auditrad (DocumentImportAttempt) - korrelations-id. */
  attemptId: string;
  previewId: string | null;
  verdict: "READY" | "BLOCKED";
  status: InboxPreviewStatus;
  blockCode: InboxPreviewBlockCode | null;
  blockers: string[];
  warnings: string[];
  inputMode: "MANUAL_UPLOAD" | "SERVER_FETCH";
  brf: { id: string; name: string; organisationNumber: string | null };
  candidateId: string;
  context: {
    sourceKind: DocumentSourceKind;
    provider: string | null;
    providerLabel: string | null;
    discoveryMethod: string;
    sourcePageUrl: string | null;
    documentUrl: string;
    title: string | null;
    fetchStatus: DocumentFetchStatus;
  };
  expected: { documentType: DocumentType | null; fiscalYear: number | null; organisationNumber: string | null };
  detected: {
    organisationNumber: string | null;
    conflictingOrganisationNumbers: string[];
    brfMatch: boolean;
    documentType: DocumentType | null;
    fiscalYear: number | null;
    fiscalYearVia: "PERIOD" | "HEADING" | "EXPECTED_FALLBACK" | null;
    identityConfidence: IdentityConfidence;
    evidence: { type: string; detail?: string | null }[];
    hasExtractableText: boolean;
    pageCount: number;
  };
  verdicts: {
    identity: string;
    year: "MATCH" | "MISMATCH" | "EXPECTED_FALLBACK" | "UNKNOWN" | "DETECTED";
    documentType: "CONFIRMED" | "WRONG_TYPE" | "UNCONFIRMED";
  };
  file: { originalFileName: string; fileSizeBytes: number; fileHash: string };
  duplicate: { sameBrf: { documentId: string } | null; otherBrfs: { documentId: string; brfName: string }[] };
  existingDocumentForYear: { documentId: string } | null;
  willImportAs: { documentType: DocumentType; fiscalYear: number } | null;
  sourceKind: DocumentSourceKind;
  provider: string | null;
  fileHash: string;
  fileSizeBytes: number;
  expiresAt: string | null;
}

export interface InboxImportAttempt {
  id: string;
  candidateId: string;
  inputMode: "MANUAL_UPLOAD" | "SERVER_FETCH";
  status: "STARTED" | "READY" | "BLOCKED" | "CONFLICT" | "ERROR" | "EXPIRED" | "CANCELLED" | "COMMITTED" | "ALREADY_EXISTS";
  startedAt: string;
  completedAt: string | null;
  originalFileName: string | null;
  fileSizeBytes: number | null;
  identifiedFiscalYear: number | null;
  identifiedOrganisationNumber: string | null;
  blockCode: string | null;
  blockers: string[];
  warnings: string[];
  commitResult: string | null;
  documentId: string | null;
  errorMessage: string | null;
}

/** Fel från inkorgens endpoints bär en maskinläsbar kod (t.ex. PREVIEW_EXPIRED). */
export class InboxApiError extends Error {
  constructor(
    message: string,
    public readonly code: string | null,
    public readonly httpStatus: number,
    public readonly attemptId: string | null = null,
  ) {
    super(message);
  }
}

async function inboxRequest<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await parseErrorBody(res)) as { message?: string | string[]; code?: string; attemptId?: string } | null;
    const msg = Array.isArray(body?.message) ? body?.message.join(", ") : body?.message;
    throw new InboxApiError(msg ?? `Anropet misslyckades (${res.status}).`, body?.code ?? null, res.status, body?.attemptId ?? null);
  }
  return res.json();
}

/** Steg 2 (manuell): lokal PDF -> server-side verifiering. Skapar ALDRIG ett Document. */
export async function previewInboxUpload(candidateId: string, file: File): Promise<InboxUploadPreview> {
  const form = new FormData();
  form.append("file", file);
  return inboxRequest(`${API_URL}/document-inbox/${candidateId}/preview`, { method: "POST", body: form });
}

/**
 * Steg 2 (ALLOWED): servern hämtar EXAKT kandidatens redan lagrade URL -
 * ingen URL skickas härifrån. Samma verifiering och preview som en manuell fil.
 */
export async function fetchInboxPreview(candidateId: string): Promise<InboxUploadPreview> {
  return inboxRequest(`${API_URL}/document-inbox/${candidateId}/fetch-preview`, { method: "POST" });
}

/** Steg 3: explicit godkännande med serverns preview-id. */
export async function commitInboxImport(
  candidateId: string,
  previewId: string,
): Promise<{ documentId: string; candidateId: string; fiscalYear: number; alreadyExisted: boolean; attemptId: string }> {
  return inboxRequest(`${API_URL}/document-inbox/${candidateId}/commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ previewId }),
  });
}

/** Avbryt: bufferten släpps, audit CANCELLED, kandidaten rörs inte. */
export async function cancelInboxPreview(
  candidateId: string,
  ref: { previewId?: string | null; attemptId?: string | null },
): Promise<InboxImportAttempt> {
  return inboxRequest(`${API_URL}/document-inbox/${candidateId}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ previewId: ref.previewId ?? undefined, attemptId: ref.attemptId ?? undefined }),
  });
}

export async function listInboxAttempts(candidateId: string): Promise<InboxImportAttempt[]> {
  return getJson(`${API_URL}/document-inbox/${candidateId}/attempts`);
}

/** BRF-113B §13: PDF-bytes ur den giltiga previewen (server-hämtad fil) - för visuell kontroll före commit. */
export function inboxPreviewFileUrl(candidateId: string, previewId: string): string {
  return `${API_URL}/document-inbox/${candidateId}/preview/${encodeURIComponent(previewId)}/file`;
}

/** BRF-113B §15: robots-only-kontroll (ett anrop, aldrig PDF:en). Uppdaterar kandidatens fetchStatus. */
export async function checkInboxFetchStatus(
  candidateId: string,
): Promise<{ candidateId: string; fetchStatus: DocumentFetchStatus; serverFetchAllowed: boolean; checkedAt: string }> {
  return inboxRequest(`${API_URL}/document-inbox/${candidateId}/check-fetch-status`, { method: "POST" });
}

export async function rejectInboxCandidate(
  candidateId: string,
  outcome: DocumentCandidateReviewOutcome,
  note?: string,
): Promise<unknown> {
  return sendJson(`${API_URL}/document-inbox/${candidateId}/reject`, "POST", { outcome, note });
}

// ---------------------------------------------------------------------------
// BRF-114 - styrelseobservationer från årsredovisning + granskning/apply
// ---------------------------------------------------------------------------

export type BoardObservationConfidence = "VERY_HIGH" | "HIGH" | "MEDIUM" | "LOW" | "CONFLICT";
export type BoardChangeStatus = "NEW_PERSON" | "SAME_PERSON_SAME_ROLE" | "SAME_PERSON_CHANGED_ROLE" | "ROLE_CONFLICT" | "NAME_CONFLICT" | "PENDING";
export type BoardReviewState = "NO_DOCUMENT" | "NEEDS_TEXT_EXTRACTION" | "OCR_REQUIRED" | "NEEDS_EXTRACTION" | "PENDING_REVIEW" | "APPLIED" | "CONFLICT";

export const BOARD_CHANGE_LABELS: Record<BoardChangeStatus | "NO_LONGER_OBSERVED", string> = {
  NEW_PERSON: "NY",
  SAME_PERSON_SAME_ROLE: "OFÖRÄNDRAD",
  SAME_PERSON_CHANGED_ROLE: "ROLL ÄNDRAD",
  ROLE_CONFLICT: "KONFLIKT",
  NAME_CONFLICT: "KONFLIKT",
  NO_LONGER_OBSERVED: "EJ OBSERVERAD I NYARE RAPPORT",
  PENDING: "–",
};

export const EXCLUSION_REASON_LABELS: Record<string, string> = {
  AUDITOR: "Revisor",
  AUDITOR_DEPUTY: "Revisorssuppleant",
  NOMINATION_COMMITTEE: "Valberedning",
  MANAGER: "Förvaltare",
  MEETING_CHAIR: "Stämmoordförande",
  MEETING_SECRETARY: "Stämmosekreterare",
  SIGNATORY_ONLY: "Firmatecknare",
  OTHER: "Annan roll",
};

export interface BoardObservationRow {
  findingId: string;
  name: string;
  role: BoardRole;
  canonicalRole: string;
  sourceRoleText: string;
  pageNumber: number;
  sectionHeading: string;
  evidenceText: string;
  matchKind: string;
  confidence: BoardObservationConfidence;
  classification: "BOARD" | "REVIEW_REQUIRED";
  notes: string[];
  verificationStatus: ContactRecordVerificationStatus;
  correctedFields: { role?: BoardRole; approvedName?: string; startDate?: string | null; endDate?: string | null; note?: string | null } | null;
  comparison: { status: BoardChangeStatus; matchedExistingId: string | null; matchedExistingRole: BoardRole | null; detail: string | null };
  appliedBoardMemberId: string | null;
  /** BRF-139A - dokumentets uttryckliga styrelseperiod/notering (BRF-120D). `null` = inte angivet i källan, ALDRIG en gissning. */
  startDate: string | null;
  endDate: string | null;
  periodNote: string | null;
}

export interface BoardReviewResponse {
  brfId: string;
  policy: { primaryYear: number; fallbackYear: number; activeYears: number[] };
  state: BoardReviewState;
  selection: {
    state: string;
    selectedYear: number | null;
    isFallback: boolean;
    considered: { id: string; fiscalYear: number | null; reason: string }[];
    conflictingDocumentIds: string[];
    historicalOnlyDocumentIds: string[];
  };
  document: { id: string; title: string; fiscalYear: number | null; status: DocumentStatus; pageCount: number | null; originalFileName: string; fileHash: string } | null;
  /** BRF-114 (hardening) §12: granskningsversion som apply måste skicka tillbaka. */
  reviewVersion: string | null;
  extractorVersion: string;
  /** §18: jämförelse mot föregående års godkända dokumentstyrelse. */
  previousYear: {
    documentId: string;
    fiscalYear: number | null;
    rows: { name: string; role: BoardRole; status: BoardChangeStatus | "NO_LONGER_OBSERVED"; detail: string | null }[];
    summary: { newPersons: number; unchanged: number; changedRole: number; noLongerObserved: number };
  } | null;
  boardContext: string | null;
  observations: BoardObservationRow[];
  excluded: { findingId: string; name: string; reason: string; sourceRoleText: string; pageNumber: number; sectionHeading: string; evidenceText: string }[];
  noLongerObserved: { existingId: string; name: string; role: BoardRole; source: "CURRENT" | "DOCUMENT" }[];
  summary: { total: number; board: number; reviewRequired: number; newPersons: number; unchanged: number; changedRole: number; conflicts: number; noLongerObserved: number };
  applied: { boardMemberId: string; name: string; role: BoardRole; roleSourceText: string | null; appliedAt: string | null; pageNumber: number | null; evidenceText: string | null; startDate: string | null; endDate: string | null; note: string | null }[];
  appliedAt: string | null;
  historicalDocuments: { id: string; fiscalYear: number | null; observationCount: number }[];
  isPolicySelected?: boolean;
}

export interface BoardObservationRunResult {
  documentId: string;
  fiscalYear: number | null;
  textAvailable: boolean;
  pageCount: number;
  textCharacters: number;
  sectionsFound: number;
  pagesConsidered: number[];
  sectionHeadings: string[];
  candidateTextChars: number;
  boardContext: string | null;
  membersFound: number;
  excludedFound: number;
  findingsCreated: number;
  findingsSkippedDuplicate: number;
  evidenceRejected: number;
  aiCalls: number;
  externalCalls: number;
  durationMs: number;
  warnings: string[];
}

export async function fetchBoardReviewForBrf(brfId: string): Promise<BoardReviewResponse> {
  return getJson(`${API_URL}/brfs/${brfId}/board-review`);
}

export async function fetchBoardReviewForDocument(documentId: string): Promise<BoardReviewResponse> {
  return getJson(`${API_URL}/documents/${documentId}/board-observations`);
}

/** Extraktion -> observationer (ExtractedFinding). Skriver ALDRIG BoardMember. */
export async function runBoardObservationExtraction(documentId: string): Promise<BoardObservationRunResult> {
  return sendJson(`${API_URL}/documents/${documentId}/board-observations/run`, "POST", {});
}

/** Explicit, server-låst godkännande. Servern accepterar bara det policyvalda dokumentet och dess observationer. */
export async function applyBoardReview(
  brfId: string,
  input: { documentId: string; reviewVersion: string; findingIds: string[]; overrides?: { findingId: string; role?: BoardRole; approvedName?: string; startDate?: string | null; endDate?: string | null; note?: string | null }[]; comment?: string },
): Promise<{ status: "APPLIED" | "ALREADY_APPLIED" | "UNCHANGED"; documentId: string; fiscalYear: number | null; created: number; updated: number; unchanged: number; boardMemberIds: string[] }> {
  return sendJson(`${API_URL}/brfs/${brfId}/board-review/apply`, "POST", input);
}

// ---------------------------------------------------------------------------
// BRF-140 - Building Image Discovery. Bildkandidater extraherade ur redan
// importerade dokument landar som kandidater - aldrig canonical direkt (§18).
// Källa/prioritet: godkänd källbild > Google Street View > tomläge.
// ---------------------------------------------------------------------------

export type BuildingImageClassification = "LIKELY_BUILDING" | "POSSIBLE_BUILDING" | "NOT_BUILDING" | "UNUSABLE" | "UNKNOWN";
export type BuildingImageCandidateStatus = "PENDING" | "APPROVED" | "REJECTED" | "DEFERRED" | "REPLACED";

export const BUILDING_IMAGE_CLASSIFICATION_LABELS: Record<BuildingImageClassification, string> = {
  LIKELY_BUILDING: "Trolig byggnadsbild",
  POSSIBLE_BUILDING: "Möjligt foto",
  NOT_BUILDING: "Inte en byggnad",
  UNUSABLE: "Oanvändbar",
  UNKNOWN: "Okänd",
};

export const BUILDING_IMAGE_STATUS_LABELS: Record<BuildingImageCandidateStatus, string> = {
  PENDING: "Väntar på granskning",
  APPROVED: "Godkänd",
  REJECTED: "Avvisad",
  DEFERRED: "Uppskjuten",
  REPLACED: "Ersatt",
};

export interface BuildingImageCandidate {
  id: string;
  brfId: string;
  documentId: string;
  pageNumber: number;
  imageHash: string;
  storagePath: string;
  width: number;
  height: number;
  classification: BuildingImageClassification;
  reasonCodes: string[];
  status: BuildingImageCandidateStatus;
  sourceReferenceId: string | null;
  reviewedAt: string | null;
  reviewedById: string | null;
  reviewNote: string | null;
  replacedAt: string | null;
  createdAt: string;
  document?: { title: string; fiscalYear: number | null };
}

export interface BuildingImageDiscoveryResult {
  documentId: string;
  brfId: string;
  pageCount: number;
  imagesDiscovered: number;
  imagesSkippedDuplicate: number;
  imagesUnusable: number;
  candidatesCreated: number;
  classificationCounts: Record<string, number>;
  durationMs: number;
  warnings: string[];
}

export interface BuildingImageReviewQueue {
  approved: BuildingImageCandidate | null;
  pending: BuildingImageCandidate[];
  deferred: BuildingImageCandidate[];
  decided: BuildingImageCandidate[];
  all: BuildingImageCandidate[];
}

export interface ApprovedBuildingImage {
  candidateId: string;
  documentId: string;
  pageNumber: number;
  width: number;
  height: number;
  fiscalYear: number | null;
  sourceLabel: string;
}

/** Binär PNG - används direkt som `<img src>`, hämtas aldrig via JS/fetch. */
export function getBuildingImageCandidateFileUrl(candidateId: string): string {
  return `${API_URL}/building-image-candidates/${candidateId}/file`;
}

/** Extraktion -> kandidater (BuildingImageCandidate). Skriver ALDRIG en canonical bild. */
export async function runBuildingImageDiscovery(documentId: string): Promise<BuildingImageDiscoveryResult> {
  return sendJson(`${API_URL}/documents/${documentId}/building-image-candidates/run`, "POST", {});
}

export async function fetchBuildingImageCandidatesForDocument(documentId: string): Promise<BuildingImageCandidate[]> {
  return getJson(`${API_URL}/documents/${documentId}/building-image-candidates`);
}

export async function fetchBuildingImageReviewQueue(brfId: string): Promise<BuildingImageReviewQueue> {
  return getJson(`${API_URL}/brfs/${brfId}/building-image-review`);
}

/** `image: null` är ett giltigt normalläge (ingen godkänd bild finns), aldrig ett fel. */
export async function fetchApprovedBuildingImage(brfId: string): Promise<{ image: ApprovedBuildingImage | null }> {
  return getJson(`${API_URL}/brfs/${brfId}/building-image`);
}

/**
 * Kastar `ApiError` med `err.body = { code: "ALREADY_APPROVED", existingCandidateId }`
 * om en annan kandidat redan är godkänd och `replaceExisting` inte skickas.
 */
export async function approveBuildingImageCandidate(
  candidateId: string,
  input: { replaceExisting?: boolean; reviewNote?: string } = {},
): Promise<BuildingImageCandidate> {
  return sendJson(`${API_URL}/building-image-candidates/${candidateId}/approve`, "POST", input);
}

export async function rejectBuildingImageCandidate(candidateId: string, input: { reviewNote?: string } = {}): Promise<BuildingImageCandidate> {
  return sendJson(`${API_URL}/building-image-candidates/${candidateId}/reject`, "POST", input);
}

export async function deferBuildingImageCandidate(candidateId: string, input: { reviewNote?: string } = {}): Promise<BuildingImageCandidate> {
  return sendJson(`${API_URL}/building-image-candidates/${candidateId}/defer`, "POST", input);
}

/** BRF-116B: senaste avslutade BRF-kontroll för en förening (för "Senaste aktivitet"). */
export interface LatestDeepCheckRun {
  id: string;
  status: string;
  completedAt: string | null;
  summary: Record<string, unknown> | null;
}
export async function fetchLatestDeepCheckRunForBrf(brfId: string): Promise<LatestDeepCheckRun | null> {
  const res = await fetch(`${API_URL}/deep-check/brfs/${brfId}/latest`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Kunde inte hämta senaste BRF-kontroll (${res.status})`);
  const text = await res.text();
  if (!text) return null;
  return JSON.parse(text) as LatestDeepCheckRun | null;
}

// ---------------------------------------------------------------------------
// BRF-129: Physical Identity Exception Review - granskningsflöde för
// fastighetsidentitetsundantag (AMBIGUOUS/NO_MATCH/CONFLICT/m.fl.) som den
// automatiska pipeline-kedjan inte kunde avgöra säkert. READ-only tills
// `submitPhysicalIdentityExceptionDecision()` uttryckligen anropas - se
// backend/src/physical-address/physical-identity-exception/.
// ---------------------------------------------------------------------------
export type PhysicalIdentityExceptionOutcome =
  | "AMBIGUOUS" | "NO_MATCH" | "CONFLICT" | "MUNICIPALITY_MISMATCH" | "PARSE_FAILED" | "SOURCE_INVALID" | "ERROR";
export type PhysicalIdentityExceptionReason =
  | "TYPO_VARIANT" | "OCR_VARIANT" | "MUNICIPALITY_MISMATCH" | "MULTIPLE_LANTMATERIET_MATCHES"
  | "NO_LANTMATERIET_MATCH" | "ALREADY_VERIFIED_VARIANT" | "SOURCE_CONFLICT" | "PROPERTY_COLLISION"
  | "INSUFFICIENT_EVIDENCE" | "OTHER";
export type PhysicalIdentityExceptionDecisionType =
  | "APPROVE_EXACT_MATCH" | "MARK_CANONICAL_EQUIVALENT" | "KEEP_UNRESOLVED" | "REJECT_FINDING" | "MARK_CONFLICT";
export type PhysicalIdentityFindingClassification =
  | "CANONICAL_EQUIVALENT" | "SOURCE_VARIANT" | "UNRESOLVED_REAL_PROPERTY" | "REJECTED_AS_FALSE_DESIGNATION";

export const PHYSICAL_IDENTITY_EXCEPTION_REASON_LABELS: Record<PhysicalIdentityExceptionReason, string> = {
  TYPO_VARIANT: "Trolig stavningsvariant",
  OCR_VARIANT: "Trolig OCR-variant",
  MUNICIPALITY_MISMATCH: "Kommun stämmer inte",
  MULTIPLE_LANTMATERIET_MATCHES: "Flera Lantmäteriet-träffar",
  NO_LANTMATERIET_MATCH: "Ingen Lantmäteriet-träff",
  ALREADY_VERIFIED_VARIANT: "Variant av redan verifierad fastighet",
  SOURCE_CONFLICT: "Källkonflikt",
  PROPERTY_COLLISION: "Fastigheten tillhör redan en annan förening",
  INSUFFICIENT_EVIDENCE: "Otillräcklig evidens",
  OTHER: "Övrigt",
};

export const PHYSICAL_IDENTITY_EXCEPTION_DECISION_LABELS: Record<PhysicalIdentityExceptionDecisionType, string> = {
  APPROVE_EXACT_MATCH: "Godkänn exakt träff",
  MARK_CANONICAL_EQUIVALENT: "Markera som samma fastighet",
  KEEP_UNRESOLVED: "Behåll olöst",
  REJECT_FINDING: "Avvisa fyndet",
  MARK_CONFLICT: "Markera som konflikt",
};

export interface PhysicalIdentityExceptionListItem {
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  municipality: string | null;
  normalizedDesignation: string;
  outcome: PhysicalIdentityExceptionOutcome;
  suggestedReason: PhysicalIdentityExceptionReason;
  lookupId: string;
  lookedUpAt: string;
  currentPhysicalIdentityStatus: string;
  latestDecision: PhysicalIdentityExceptionDecisionType | null;
  latestClassification: PhysicalIdentityFindingClassification | null;
  isOpen: boolean;
}

export interface PhysicalIdentityExceptionLookupHistoryEntry {
  id: string;
  rawDesignation: string;
  outcome: PhysicalIdentityExceptionOutcome;
  reason: string | null;
  trakt: string | null;
  block: string | null;
  enhet: number | null;
  lantmaterietObjectId: string | null;
  registerenhetsreferens: string | null;
  method: string;
  lookedUpAt: string;
  sourceEvidenceText: string;
  sourceDocumentId: string | null;
}

export interface PhysicalIdentityExceptionReviewHistoryEntry {
  id: string;
  decision: PhysicalIdentityExceptionDecisionType;
  reason: PhysicalIdentityExceptionReason;
  classification: PhysicalIdentityFindingClassification | null;
  canonicalDesignation: string | null;
  decisionNote: string;
  decidedAt: string;
  decidedById: string | null;
}

export interface PhysicalIdentityExceptionDetail extends PhysicalIdentityExceptionListItem {
  lookupHistory: PhysicalIdentityExceptionLookupHistoryEntry[];
  reviewHistory: PhysicalIdentityExceptionReviewHistoryEntry[];
  otherKnownDesignationsForBrf: string[];
  currentPhysicalIdentity: { status: string; properties: { objectId: string; designation: string | null }[] };
  reviewVersion: string;
}

export function fetchPhysicalIdentityExceptions(): Promise<PhysicalIdentityExceptionListItem[]> {
  return getJsonWithApiError(`${API_URL}/physical-identity-exceptions`);
}

export function fetchPhysicalIdentityExceptionsForBrf(brfId: string): Promise<PhysicalIdentityExceptionListItem[]> {
  return fetchPhysicalIdentityExceptions().then((items) => items.filter((i) => i.brfId === brfId));
}

export function fetchPhysicalIdentityExceptionDetail(
  brfId: string,
  normalizedDesignation: string,
): Promise<PhysicalIdentityExceptionDetail> {
  return getJsonWithApiError(
    `${API_URL}/physical-identity-exceptions/${brfId}/${encodeURIComponent(normalizedDesignation)}`,
  );
}

export interface SubmitPhysicalIdentityExceptionDecisionInput {
  reviewVersion: string;
  decision: PhysicalIdentityExceptionDecisionType;
  reason: PhysicalIdentityExceptionReason;
  decisionNote: string;
  resolvedRegisterenhetsreferens?: string;
  canonicalDesignation?: string;
  decidedById?: string;
}

export interface SubmitPhysicalIdentityExceptionDecisionResult {
  reviewId: string;
  decision: PhysicalIdentityExceptionDecisionType;
  populated: boolean;
  physicalIdentityStatus: string;
}

/** Kastar ApiError med `body.code === "PHYSICAL_IDENTITY_EXCEPTION_REVIEW_STALE"` vid inaktuell reviewVersion (409). */
export function submitPhysicalIdentityExceptionDecision(
  brfId: string,
  normalizedDesignation: string,
  input: SubmitPhysicalIdentityExceptionDecisionInput,
): Promise<SubmitPhysicalIdentityExceptionDecisionResult> {
  return sendJson(
    `${API_URL}/physical-identity-exceptions/${brfId}/${encodeURIComponent(normalizedDesignation)}/decision`,
    "POST",
    input,
  );
}

// ---------------------------------------------------------------------------
// BRF-133 — granskningskö för blockerade reverification-fynd (STRUCTURAL_CHANGE/
// IDENTITY_CONFLICT från BRF-131/132) - se backend/src/physical-address/physical-identity-review/.
// Skild från BRF-129s fastighetsbeteckning-undantag ovan (annan datamodell:
// aktuell/föreslagen fullständig fysisk identitet, inte en lookup-rad).
// ---------------------------------------------------------------------------

// Typer/etikettkartor lever i en egen fil (`physical-identity-review-labels.ts`)
// av en teknisk anledning - se den filens moduldoc (kort: `api.ts` innehåller
// orelaterad TS-syntax `node --test` inte kan typstrippa, vilket skulle
// hindra testfiler från att importera dessa runtime-konstanter). Importeras
// OCH re-exporteras här oförändrat - importen behövs för att typerna ska
// kunna användas nedan i denna fil, re-exporten så befintliga konsumenter
// (`@/lib/api`) inte behöver ändras.
import {
  PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS,
  PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS,
  PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS,
  PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS,
  type PhysicalIdentityReviewVerificationMode,
  type PhysicalIdentityReviewClassification,
  type PhysicalIdentityReviewStatus,
  type PhysicalIdentityReviewDecisionType,
} from "./physical-identity-review-labels";
export {
  PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS,
  PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS,
  PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS,
  PHYSICAL_IDENTITY_REVIEW_DECISION_LABELS,
};
export type {
  PhysicalIdentityReviewVerificationMode,
  PhysicalIdentityReviewClassification,
  PhysicalIdentityReviewStatus,
  PhysicalIdentityReviewDecisionType,
};

// Återanvänder de REDAN befintliga `PhysicalIdentity`/`PhysicalIdentityProperty`/
// `PhysicalIdentityBuilding`/`PhysicalIdentityAddress`-typerna (ovan, definierade
// för kartkortet/`map-view.ts`) i stället för en parallell DTO - exakt samma
// form som backend `physical-identity-types.ts` producerar, ingen duplicering.

export interface PhysicalIdentityReviewListItem {
  id: string;
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  municipality: string | null;
  verificationMode: PhysicalIdentityReviewVerificationMode;
  classification: PhysicalIdentityReviewClassification;
  status: PhysicalIdentityReviewStatus;
  reason: string;
  sourceRunLabel: string | null;
  reviewVersion: string;
  decision: PhysicalIdentityReviewDecisionType | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalIdentityReviewAuditEventDto {
  id: string;
  decision: PhysicalIdentityReviewDecisionType;
  applyResult: string;
  note: string | null;
  createdAt: string;
}

export interface PhysicalIdentityReviewDetail extends PhysicalIdentityReviewListItem {
  currentSnapshot: PhysicalIdentity;
  proposedSnapshot: PhysicalIdentity;
  deferNotes: string[];
  auditEvents: PhysicalIdentityReviewAuditEventDto[];
}

export interface PhysicalIdentityReviewListResult {
  items: PhysicalIdentityReviewListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface FetchPhysicalIdentityReviewsFilter {
  status?: PhysicalIdentityReviewStatus;
  classification?: PhysicalIdentityReviewClassification;
  verificationMode?: PhysicalIdentityReviewVerificationMode;
  brfId?: string;
  municipality?: string;
  page?: number;
  pageSize?: number;
}

export function fetchPhysicalIdentityReviews(
  filter: FetchPhysicalIdentityReviewsFilter = {},
): Promise<PhysicalIdentityReviewListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return getJsonWithApiError(`${API_URL}/physical-identity-reviews${qs ? `?${qs}` : ""}`);
}

export function fetchPhysicalIdentityReviewsForBrf(brfId: string): Promise<PhysicalIdentityReviewListItem[]> {
  return getJsonWithApiError(`${API_URL}/physical-identity-reviews/brf/${brfId}`);
}

export function fetchPhysicalIdentityReviewDetail(id: string): Promise<PhysicalIdentityReviewDetail> {
  return getJsonWithApiError(`${API_URL}/physical-identity-reviews/${id}`);
}

export interface SubmitPhysicalIdentityReviewDecisionInput {
  reviewVersion: string;
  decisionNote: string;
}

export function approvePhysicalIdentityReview(
  id: string,
  input: SubmitPhysicalIdentityReviewDecisionInput,
): Promise<PhysicalIdentityReviewDetail> {
  return sendJson(`${API_URL}/physical-identity-reviews/${id}/approve`, "POST", input);
}

export function rejectPhysicalIdentityReview(
  id: string,
  input: SubmitPhysicalIdentityReviewDecisionInput,
): Promise<PhysicalIdentityReviewDetail> {
  return sendJson(`${API_URL}/physical-identity-reviews/${id}/reject`, "POST", input);
}

export function deferPhysicalIdentityReview(
  id: string,
  input: SubmitPhysicalIdentityReviewDecisionInput,
): Promise<PhysicalIdentityReviewDetail> {
  return sendJson(`${API_URL}/physical-identity-reviews/${id}/defer`, "POST", input);
}

// ---------------------------------------------------------------------------
// BRF-145 — adresskällkonflikt-granskningskö (BRF-post vs Bolagsverket-adress
// för BRF utan fysisk identitet alls). Samma mönster som ovan.
// ---------------------------------------------------------------------------

export type AddressSourceConflictStatus = "OPEN" | "RESOLVED" | "STALE" | "SUPERSEDED";
export type AddressSourceConflictDecisionType =
  | "USE_BRF_SOURCE_ADDRESS"
  | "USE_BOLAGSVERKET_ADDRESS"
  | "KEEP_UNRESOLVED";

export const ADDRESS_SOURCE_CONFLICT_STATUS_LABELS: Record<AddressSourceConflictStatus, string> = {
  OPEN: "Väntar på beslut",
  RESOLVED: "Beslutad",
  STALE: "Inaktuell (källdata ändrad)",
  SUPERSEDED: "Ersatt av ny konflikt",
};

export const ADDRESS_SOURCE_CONFLICT_DECISION_LABELS: Record<AddressSourceConflictDecisionType, string> = {
  USE_BRF_SOURCE_ADDRESS: "Använd BRF-postens adress",
  USE_BOLAGSVERKET_ADDRESS: "Använd Bolagsverkets adress",
  KEEP_UNRESOLVED: "Behåll olöst",
};

export interface AdministrativeAddressDto {
  careOf: string | null;
  street: string | null;
  postalCode: string | null;
  postalCity: string | null;
}

export interface AddressSourceConflictReviewListItem {
  id: string;
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  municipality: string | null;
  status: AddressSourceConflictStatus;
  conflictReason: string;
  reviewVersion: string;
  decision: AddressSourceConflictDecisionType | null;
  decisionNote: string | null;
  decidedAt: string | null;
  brfSourceAddress: AdministrativeAddressDto;
  brfSourceShape: string;
  bolagsverketSourceAddress: AdministrativeAddressDto;
  bolagsverketSourceShape: string;
  createdAt: string;
  updatedAt: string;
}

export interface AddressSourceConflictReviewListResult {
  items: AddressSourceConflictReviewListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export function fetchAddressSourceConflictReviews(
  filter: { status?: AddressSourceConflictStatus; municipality?: string; page?: number; pageSize?: number } = {},
): Promise<AddressSourceConflictReviewListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return getJsonWithApiError(`${API_URL}/address-source-conflict-reviews${qs ? `?${qs}` : ""}`);
}

export interface SubmitAddressSourceConflictDecisionInput {
  reviewVersion: string;
  decisionNote: string;
}

export function useBrfSourceAddressForConflict(
  id: string,
  input: SubmitAddressSourceConflictDecisionInput,
): Promise<AddressSourceConflictReviewListItem> {
  return sendJson(`${API_URL}/address-source-conflict-reviews/${id}/use-brf-source-address`, "POST", input);
}

export function useBolagsverketSourceAddressForConflict(
  id: string,
  input: SubmitAddressSourceConflictDecisionInput,
): Promise<AddressSourceConflictReviewListItem> {
  return sendJson(`${API_URL}/address-source-conflict-reviews/${id}/use-bolagsverket-source-address`, "POST", input);
}

export function keepUnresolvedForConflict(
  id: string,
  input: SubmitAddressSourceConflictDecisionInput,
): Promise<AddressSourceConflictReviewListItem> {
  return sendJson(`${API_URL}/address-source-conflict-reviews/${id}/keep-unresolved`, "POST", input);
}

// ---------------------------------------------------------------------------
// BRF-145 (Board Person Identity Review & Safe Resolution) — granskningskö
// för BRF-144:s REVIEW_REQUIRED-grupper (BoardMember-identiteter en
// automatisk personKey-bakåtfyllning inte vågade lösa). Namnkollision med
// den TIDIGARE, orelaterade BRF-145 (Address Source Conflict Review) ovan -
// se CLAUDE.md/memory "Sprint-ID-kollisioner".
// ---------------------------------------------------------------------------

export type BoardPersonIdentityReviewStatus =
  | "OPEN"
  | "PENDING_APPLY"
  | "RESOLVED"
  | "STALE"
  | "SUPERSEDED";

export type BoardPersonIdentityReviewDecisionType =
  | "SAME_PERSON"
  | "DIFFERENT_PERSONS"
  | "KEEP_SEPARATE_UNRESOLVED"
  | "REJECT_REVIEW";

export type BoardPersonIdentityRoleConflictCategory =
  | "COMPATIBLE_ROLE_COMBINATION"
  | "POSSIBLE_DUPLICATE_EXTRACTION"
  | "TRUE_ROLE_CONFLICT"
  | "INSUFFICIENT_EVIDENCE";

export const BOARD_PERSON_IDENTITY_REVIEW_STATUS_LABELS: Record<BoardPersonIdentityReviewStatus, string> = {
  OPEN: "Väntar på beslut",
  PENDING_APPLY: "Beslutad - väntar på applicering",
  RESOLVED: "Löst",
  STALE: "Inaktuell (underlaget har ändrats)",
  SUPERSEDED: "Ersatt av en nyare granskning",
};

export const BOARD_PERSON_IDENTITY_REVIEW_DECISION_LABELS: Record<BoardPersonIdentityReviewDecisionType, string> = {
  SAME_PERSON: "Samma person",
  DIFFERENT_PERSONS: "Olika personer",
  KEEP_SEPARATE_UNRESOLVED: "Kan inte avgöras",
  REJECT_REVIEW: "Förslaget är felaktigt",
};

export const BOARD_PERSON_IDENTITY_ROLE_CONFLICT_CATEGORY_LABELS: Record<BoardPersonIdentityRoleConflictCategory, string> = {
  COMPATIBLE_ROLE_COMBINATION: "Vanlig rollkombination",
  POSSIBLE_DUPLICATE_EXTRACTION: "Sannolik dokumentdublett",
  TRUE_ROLE_CONFLICT: "Genuin rollkonflikt",
  INSUFFICIENT_EVIDENCE: "Otillräckligt underlag",
};

export interface BoardPersonIdentityEvidenceRow {
  boardMemberId: string;
  name: string;
  role: BoardRole;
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

export interface BoardPersonIdentityReviewListItem {
  id: string;
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  candidatePersonKey: string;
  boardMemberIds: string[];
  blockers: string[];
  roleConflictCategory: BoardPersonIdentityRoleConflictCategory;
  reason: string;
  status: BoardPersonIdentityReviewStatus;
  reviewVersion: string;
  decision: BoardPersonIdentityReviewDecisionType | null;
  decisionNote: string | null;
  decidedAt: string | null;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BoardPersonIdentityReviewAuditEventDto {
  id: string;
  decision: BoardPersonIdentityReviewDecisionType | null;
  outcome: string;
  note: string | null;
  createdAt: string;
}

export interface BoardPersonIdentityReviewDetail extends BoardPersonIdentityReviewListItem {
  evidenceSnapshot: BoardPersonIdentityEvidenceRow[];
  auditEvents: BoardPersonIdentityReviewAuditEventDto[];
}

export interface BoardPersonIdentityReviewListResult {
  items: BoardPersonIdentityReviewListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export function fetchBoardPersonIdentityReviews(
  filter: { status?: BoardPersonIdentityReviewStatus; brfId?: string; page?: number; pageSize?: number } = {},
): Promise<BoardPersonIdentityReviewListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return getJsonWithApiError(`${API_URL}/board-person-identity-reviews${qs ? `?${qs}` : ""}`);
}

export function fetchBoardPersonIdentityReviewsForBrf(brfId: string): Promise<BoardPersonIdentityReviewListItem[]> {
  return getJsonWithApiError(`${API_URL}/board-person-identity-reviews/brf/${brfId}`);
}

export function fetchBoardPersonIdentityReviewDetail(id: string): Promise<BoardPersonIdentityReviewDetail> {
  return getJsonWithApiError(`${API_URL}/board-person-identity-reviews/${id}`);
}

export interface SubmitBoardPersonIdentityDecisionInput {
  reviewVersion: string;
  decisionNote: string;
}

export function decideSamePersonForBoardIdentity(
  id: string,
  input: SubmitBoardPersonIdentityDecisionInput,
): Promise<BoardPersonIdentityReviewDetail> {
  return sendJson(`${API_URL}/board-person-identity-reviews/${id}/same-person`, "POST", input);
}

export function decideDifferentPersonsForBoardIdentity(
  id: string,
  input: SubmitBoardPersonIdentityDecisionInput,
): Promise<BoardPersonIdentityReviewDetail> {
  return sendJson(`${API_URL}/board-person-identity-reviews/${id}/different-persons`, "POST", input);
}

export function decideKeepSeparateUnresolvedForBoardIdentity(
  id: string,
  input: SubmitBoardPersonIdentityDecisionInput,
): Promise<BoardPersonIdentityReviewDetail> {
  return sendJson(`${API_URL}/board-person-identity-reviews/${id}/keep-separate-unresolved`, "POST", input);
}

export function decideRejectReviewForBoardIdentity(
  id: string,
  input: SubmitBoardPersonIdentityDecisionInput,
): Promise<BoardPersonIdentityReviewDetail> {
  return sendJson(`${API_URL}/board-person-identity-reviews/${id}/reject-review`, "POST", input);
}

export interface ApplyBoardPersonIdentityInput {
  reviewVersion: string;
  note?: string;
}

export function applyBoardPersonIdentityDecision(
  id: string,
  input: ApplyBoardPersonIdentityInput,
): Promise<BoardPersonIdentityReviewDetail> {
  return sendJson(`${API_URL}/board-person-identity-reviews/${id}/apply`, "POST", input);
}
