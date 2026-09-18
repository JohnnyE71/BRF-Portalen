"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams, usePathname } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import {
  AgreementListItem,
  ApiError,
  BRF_ACTION_TYPE_LABELS,
  BrfDetail,
  COMPLETENESS_STATUS_LABELS,
  COMPLETENESS_STEP_LABELS,
  CompletenessStatus,
  CompletenessStep,
  DIGITAL_ORIGINAL_CLASSIFICATION_LABELS,
  DigitalOriginalClassification,
  DOCUMENT_TYPE_LABELS,
  DiscoveryRun,
  DocumentCoverageResult,
  DOCUMENT_COVERAGE_STATUS_LABELS,
  DocumentItem,
  OcrRunResult,
  PRICE_UNIT_LABELS,
  SERVICE_TYPE_LABELS,
  UploadDocumentResult,
  WorkItem,
  createWorkItem,
  fetchAgreementsForBrf,
  fetchBrf,
  fetchDocumentCandidatesForBrf,
  fetchDocumentCoverage,
  fetchDocumentsForBrf,
  fetchLatestDiscoveryRun,
  fetchWorkQueue,
  getDocumentFileUrl,
  runDocumentOcr,
  triggerDiscoveryRun,
  fetchLatestDeepCheckRunForBrf,
  listDocumentInbox,
  type BoardReviewResponse,
  type InboxListResponse,
  type LatestDeepCheckRun, fetchBrfPhysicalAddress, PhysicalAddressResolution, fetchBrfPhysicalIdentity, type PhysicalIdentity,
  type ApprovedBuildingImage, fetchApprovedBuildingImage, getBuildingImageCandidateFileUrl } from "@/lib/api";
import { DocumentStatusBadge } from "@/components/DocumentStatusBadge";
import { UploadDocumentDialog } from "@/components/UploadDocumentDialog";
import { AgreementStatusBadge } from "@/components/AgreementStatusBadge";
import { DataQualityBadge } from "@/components/DataQualityBadge";
import { CreateAgreementDialog } from "@/components/CreateAgreementDialog";
import { AddServiceDialog } from "@/components/AddServiceDialog";
import { BolagsverketComparisonDialog } from "@/components/BolagsverketComparisonDialog";
import { ExternalSourcesCard } from "@/components/ExternalSourcesCard";
import { BoardContactCard } from "@/components/BoardContactCard";
import { BrfDocumentFindingsCard } from "@/components/BrfDocumentFindingsCard";
import { DocumentBoardReviewCard } from "@/components/DocumentBoardReviewCard";
import { AnnualReportFindingsCard } from "@/components/AnnualReportFindingsCard";
import BrfAdminMaintenanceCard from "@/components/BrfAdminMaintenanceCard";
import { BrfBuildingImageCard } from "@/components/BrfBuildingImageCard";
import { BuildingImageReviewPanel } from "@/components/BuildingImageReviewPanel";
import { BrfMapCard } from "@/components/BrfMapCard";
import { PhysicalIdentityExceptionPanel } from "@/components/PhysicalIdentityExceptionPanel";
import { BrfRegisterDataPanel } from "@/components/BrfRegisterDataPanel";
import { PhysicalIdentityReviewPanel } from "@/components/PhysicalIdentityReviewPanel";
import { resolveVisualPanels } from "@/lib/visual-panels";
import { selectStreetViewAddressInput } from "@/lib/street-view-input";
import { BrfDetailTabs } from "@/components/BrfDetailTabs";
import { resolveInitialTab, type BrfDetailTabId } from "@/lib/brf-detail-tabs";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import {
  AboutCard,
  AnnualReportsSummaryCard,
  BoardSummaryCard,
  ContactSummaryCard,
  RecentActivityCard,
  deriveActivity,
} from "@/components/BrfOverviewCards";

function formatSpeed(down: number | null, up: number | null): string {
  if (down === null && up === null) return "–";
  return `${down ?? "?"}/${up ?? "?"} Mbit/s`;
}

function formatPrice(price: AgreementListItem["services"][number]["currentPrice"]): string {
  if (!price) return "–";
  return `${price.amount.toLocaleString("sv-SE")} ${PRICE_UNIT_LABELS[price.unit]}`;
}

function pickCurrentService(
  agreements: AgreementListItem[],
  type: "BROADBAND" | "TV",
): { service: AgreementListItem["services"][number]; agreementStatus: string } | null {
  const candidates = agreements.flatMap((a) =>
    a.services
      .filter((s) => s.serviceType === type)
      .map((s) => ({ service: s, agreementStatus: a.status })),
  );
  if (candidates.length === 0) return null;
  return candidates.find((c) => c.agreementStatus === "ACTIVE") ?? candidates[0];
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900">{value ?? "–"}</dd>
    </div>
  );
}


// BRF-021D DEL 8 / BRF-142: klick på ett steg i "Datakomplettering" byter
// till motsvarande BEFINTLIGA flik - dupliceras aldrig data, bara en
// tab-id-koppling (tidigare en anchor-id-koppling + scrollIntoView, se
// BrfSectionNav.tsx - ersatt av riktig fliknavigation).
const STEP_TAB_IDS: Record<CompletenessStep, BrfDetailTabId> = {
  GRUNDUPPGIFTER: "history",
  WEBBKALLA: "sources",
  ARSREDOVISNING: "documents",
  STYRELSE: "board",
  KONTAKT: "contacts",
  TV_BREDBAND: "telecom",
};

const STEP_STATUS_STYLES: Record<CompletenessStatus, string> = {
  KLAR: "bg-emerald-100 text-emerald-700",
  KLAR_AKTUELL: "bg-emerald-100 text-emerald-700",
  KRAVER_GRANSKNING: "bg-amber-100 text-amber-700",
  PAGAR: "bg-blue-100 text-blue-700",
  BLOCKERAD: "bg-red-100 text-red-700",
  SAKNAS: "bg-slate-100 text-slate-500",
  // BRF-024F DEL 18: en historisk-men-inte-aktuell årsredovisning är
  // "bättre än saknas" men fortfarande otillräcklig - egen, distinkt
  // amber-nyans (skiljs visuellt från KRAVER_GRANSKNING).
  ENDAST_HISTORISK: "bg-orange-100 text-orange-700",
  SOKT_INGA_FYND: "bg-slate-200 text-slate-600",
  // BRF-025C DEL 27/28: granskat och godkänt, men bygger på maskinellt
  // föreslagna (INFERRED) fält - "bättre än kräver granskning" men inte
  // KLAR (oberoende VERIFIED) - egen, distinkt nyans.
  GRANSKAT_EJ_VERIFIERAT: "bg-sky-100 text-sky-700",
};

function CompletenessCard({
  completeness,
  brfId,
  scbContactAvailable,
  onActiveWorkFinished,
  onNavigateToStep,
}: {
  completeness: BrfDetail["completeness"];
  brfId: string;
  scbContactAvailable?: boolean;
  onActiveWorkFinished?: () => void;
  onNavigateToStep: (step: CompletenessStep) => void;
}) {
  const [activeWorkItems, setActiveWorkItems] = useState<WorkItem[]>([]);
  const [addingToQueue, setAddingToQueue] = useState(false);
  const [queueMessage, setQueueMessage] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const runningItem = activeWorkItems.find((i) => i.status === "RUNNING") ?? null;

  useEffect(() => {
    let cancelled = false;
    const hadActiveBefore = activeWorkItems.length > 0;
    fetchWorkQueue({ brfId, pageSize: 10 })
      .then((res) => {
        if (cancelled) return;
        const active = res.items.filter((i) => i.status === "PENDING" || i.status === "RUNNING");
        setActiveWorkItems(active);
        // BRF-022B DEL 23: när ett tidigare aktivt jobb inte längre är
        // aktivt (klart/misslyckat) speglas resultatet automatiskt genom
        // att be föräldern hämta om BRF:ens completeness-data.
        if (hadActiveBefore && active.length === 0) onActiveWorkFinished?.();
      })
      .catch(() => {
        if (!cancelled) setActiveWorkItems([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brfId, refreshToken]);

  // BRF-022B DEL 13/15: pollar var 4:e sekund medan ett jobb faktiskt kör,
  // ren klient-side ticking (1s) för den räknande tiden.
  useEffect(() => {
    if (!runningItem) return;
    const poll = setInterval(() => setRefreshToken((t) => t + 1), 4000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [runningItem]);

  if (!completeness) return null;

  async function handleAddToQueue() {
    setAddingToQueue(true);
    setQueueMessage(null);
    try {
      await createWorkItem(brfId);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setQueueMessage(err instanceof ApiError ? err.message : "Kunde inte lägga till i arbetskön.");
    } finally {
      setAddingToQueue(false);
    }
  }

  const { recommendedAction } = completeness;

  return (
    <section className="flex h-full min-h-[14rem] flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="brf-completeness">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Datakomplettering</h2>
        <span className="whitespace-nowrap text-xs text-slate-400">
          {completeness.completedSteps}/{completeness.totalSteps} steg klara
        </span>
      </div>

      {runningItem && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">
          <span className="font-medium">Datakomplettering pågår</span>
          <span>· {BRF_ACTION_TYPE_LABELS[runningItem.actionType]}</span>
          {runningItem.startedAt && (
            <span className="text-blue-600">
              · Pågår {Math.max(0, Math.floor((now - new Date(runningItem.startedAt).getTime()) / 1000))} sek
            </span>
          )}
          <Link href={`/work-queue?brfId=${brfId}`} className="ml-auto text-xs font-medium hover:underline">
            Öppna arbetskö →
          </Link>
        </div>
      )}

      <ul className="flex-1 divide-y divide-slate-100">
        {completeness.steps.map((s) => (
          <li key={s.step}>
            <button
              onClick={() => onNavigateToStep(s.step)}
              title={s.detail}
              className="flex w-full items-center justify-between gap-2 py-1.5 text-left hover:bg-slate-50"
            >
              <span className="truncate text-sm text-slate-700">{COMPLETENESS_STEP_LABELS[s.step]}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STEP_STATUS_STYLES[s.status]}`}>
                {s.status === "KLAR" && s.year ? `Klar (${s.year})` : COMPLETENESS_STATUS_LABELS[s.status]}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {/* BRF-022A DEL 19: nästa rekommenderade åtgärd + arbetskö-status - ingen faktisk jobbkörning här. */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        {recommendedAction.sourceStep ? (
          <button onClick={() => onNavigateToStep(recommendedAction.sourceStep!)} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700" data-testid="brf-next-step">
            Nästa steg: {recommendedAction.label} →
          </button>
        ) : (
          <p className="text-sm font-medium text-emerald-700">Klar - samtliga steg genomförda.</p>
        )}
        {recommendedAction.actionType !== "NONE" && !recommendedAction.blocked && (
          <>
            {activeWorkItems.length > 0 ? (
              <Link href={`/work-queue?brfId=${brfId}`} className="text-xs font-medium text-slate-500 hover:underline">
                I arbetskö ({activeWorkItems.length}) →
                {/* BRF-022C DEL 10: stale-status synlig HÄR, utan att behöva besöka /work-queue. */}
                {activeWorkItems.some((i) => i.isStale) && (
                  <span className="ml-1.5 inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                    Inaktuell
                  </span>
                )}
              </Link>
            ) : (
              <button
                onClick={handleAddToQueue}
                disabled={addingToQueue}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {addingToQueue ? "Lägger till…" : "Lägg i arbetskö"}
              </button>
            )}
          </>
        )}
      </div>
      {/* BRF-023E DEL 28: lokalt känd, ej hämtad här - orsakar aldrig ett SCB-anrop vid sidladdning. */}
      {scbContactAvailable && (
        <div className="mt-3 flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">
          <span>SCB har kontaktuppgifter till föreningen (telefon/e-post) som ännu inte importerats.</span>
          <Link href="/brfs/population/contacts" className="ml-3 shrink-0 text-xs font-medium hover:underline">
            Öppna förhandsgranskning →
          </Link>
        </div>
      )}
      {queueMessage && <p className="mt-2 text-xs text-red-600">{queueMessage}</p>}
    </section>
  );
}

function DocumentCoverageWidget({ brfId }: { brfId: string }) {
  const [coverage, setCoverage] = useState<DocumentCoverageResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchDocumentCoverage(brfId)
      .then((res) => {
        if (!cancelled) setCoverage(res);
      })
      .catch(() => {
        if (!cancelled) setError("Kunde inte hämta dokumenttäckning.");
      });
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  if (error) return null;
  if (!coverage) return null;
  if (coverage.documentTypesInOrder.length === 0 || coverage.priorityYears.length === 0) return null;

  const STATUS_SYMBOL: Record<string, { symbol: string; className: string }> = {
    IMPORTED: { symbol: "✓", className: "text-emerald-700" },
    PENDING: { symbol: "●", className: "text-amber-600" },
    MISSING: { symbol: "–", className: "text-slate-300" },
  };

  return (
    <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
      <p className="text-sm font-medium text-slate-900">Dokumenttäckning</p>
      <div className="mt-2 overflow-x-auto">
        <table className="text-xs">
          <thead>
            <tr>
              <th className="pr-3 text-left font-medium text-slate-500"></th>
              {coverage.priorityYears.map((year) => (
                <th
                  key={year}
                  className={`px-2 text-center font-medium ${year === coverage.primaryYear ? "text-slate-900" : "text-slate-500"}`}
                >
                  {year}
                  {year === coverage.primaryYear && <span className="ml-0.5 text-blue-600">★</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {coverage.documentTypesInOrder.map((type) => (
              <tr key={type}>
                <td className="pr-3 text-slate-700">{DOCUMENT_TYPE_LABELS[type]}</td>
                {coverage.priorityYears.map((year) => {
                  const cell = coverage.cells.find((c) => c.documentType === type && c.fiscalYear === year);
                  const status = cell?.status ?? "MISSING";
                  const s = STATUS_SYMBOL[status];
                  return (
                    <td
                      key={year}
                      className={`px-2 text-center font-semibold ${s.className}`}
                      title={DOCUMENT_COVERAGE_STATUS_LABELS[status]}
                    >
                      {s.symbol}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {Object.entries(coverage.unknownYearPendingByType).some(([, count]) => (count ?? 0) > 0) && (
        <p className="mt-2 text-xs text-amber-700">
          Väntande kandidat(er) med okänt räkenskapsår finns för granskning.
        </p>
      )}
    </div>
  );
}

export default function BrfDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // BRF-142 STEG 10 - URL:en (query-parametern `tab`) är den enda sanningen
  // för vilken flik som är aktiv - ingen separat, kan-bli-osynkad lokal
  // state. En ogiltig/okänd `tab`-parameter faller alltid säkert tillbaka
  // till Översikt (`resolveInitialTab()`, aldrig gissad).
  const activeTab = resolveInitialTab(searchParams.get("tab"), null);
  const selectTab = useCallback(
    (tab: BrfDetailTabId) => {
      const qs = new URLSearchParams(searchParams.toString());
      qs.set("tab", tab);
      // STEG 12: push (inte replace) - varje flikbyte ska vara ett eget
      // steg i webbläsarhistoriken (bakåt/framåt ska fungera naturligt).
      router.push(`${pathname}?${qs.toString()}`, { scroll: false });
    },
    [router, pathname, searchParams],
  );
  // BRF-142 STEG 11 - bakåtkompatibilitet: en gammal `#sektion-X`-länk
  // (BRF-116B) ska fortfarande fungera. Körs EN gång vid montering, ENDAST
  // om ingen `?tab=` redan finns - `replace` (inte push) så att den initiala
  // hash->tab-konverteringen inte skapar ett eget, förvirrande historiksteg.
  useEffect(() => {
    if (searchParams.get("tab")) return;
    const hash = typeof window !== "undefined" ? window.location.hash : null;
    if (!hash) return;
    const mapped = resolveInitialTab(null, hash);
    if (mapped === "overview") return;
    const qs = new URLSearchParams(searchParams.toString());
    qs.set("tab", mapped);
    router.replace(`${pathname}?${qs.toString()}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [brf, setBrf] = useState<BrfDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [showUploadDialog, setShowUploadDialog] = useState(false);
  const [documentsRefreshToken, setDocumentsRefreshToken] = useState(0);
  // BRF-092 DEL 12: enkelt klientsidesfilter över den redan hämtade listan
  // (ingen ny API-fråga) - "ALL" visar alla, oavsett klassificering.
  const [classificationFilter, setClassificationFilter] = useState<DigitalOriginalClassification | "ALL">("ALL");

  const [latestRun, setLatestRun] = useState<DiscoveryRun | null>(null);
  const [pendingCandidateCount, setPendingCandidateCount] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [discoveryRefreshToken, setDiscoveryRefreshToken] = useState(0);

  const [agreements, setAgreements] = useState<AgreementListItem[]>([]);
  const [agreementsLoading, setAgreementsLoading] = useState(true);
  const [agreementsRefreshToken, setAgreementsRefreshToken] = useState(0);
  const [showCreateAgreementDialog, setShowCreateAgreementDialog] = useState(false);
  const [addServiceForAgreementId, setAddServiceForAgreementId] = useState<string | null>(null);

  const [showBolagsverketDialog, setShowBolagsverketDialog] = useState(false);
  const [brfRefreshToken, setBrfRefreshToken] = useState(0);
  // BRF-116F §9: sant när en Google Street View-bild faktiskt visas (styr EEA-layouten).
  const [streetViewActive, setStreetViewActive] = useState(false);
  const [visualTab, setVisualTab] = useState<"image" | "map">("image");
  const onStreetViewActiveChange = useCallback((active: boolean) => setStreetViewActive(active), []);
  const visual = resolveVisualPanels(streetViewActive, visualTab);

  const [ocrRunningId, setOcrRunningId] = useState<string | null>(null);
  const [ocrResults, setOcrResults] = useState<Record<string, OcrRunResult>>({});
  const [ocrErrors, setOcrErrors] = useState<Record<string, string>>({});

  // BRF-140: godkänd byggnadsbild (källa: importerat dokument). `null` är ett
  // giltigt normalläge (ingen godkänd bild finns än) - aldrig ett fel.
  const [approvedBuildingImage, setApprovedBuildingImage] = useState<ApprovedBuildingImage | null>(null);

  // BRF-142 STEG 7/8/9 - counts för flikarna vars underliggande data hämtas
  // INUTI respektive kort (ingen ny endpoint - korten rapporterar bara sitt
  // redan hämtade antal uppåt). `null` = ännu inte laddat (visar aldrig en
  // falsk "(0)" under laddning, STEG 15).
  const [contactsCount, setContactsCount] = useState<number | null>(null);
  const [sourcesCount, setSourcesCount] = useState<number | null>(null);
  const [physicalReviewCount, setPhysicalReviewCount] = useState<number | null>(null);
  const [physicalExceptionCount, setPhysicalExceptionCount] = useState<number | null>(null);

  // BRF-116B: data som översiktskorten delar med sektionerna - hämtas EN gång per sida.
  const [boardReview, setBoardReview] = useState<BoardReviewResponse | null>(null);
  const [inboxData, setInboxData] = useState<InboxListResponse | null>(null);
  const [inboxRefreshToken, setInboxRefreshToken] = useState(0);
  const [latestDeepCheck, setLatestDeepCheck] = useState<LatestDeepCheckRun | null>(null);
  // BRF-117A: read-only fysisk adressupplösning (undefined = hämtar, null = fel).
  const [physicalAddress, setPhysicalAddress] = useState<PhysicalAddressResolution | null | undefined>(undefined);
  // BRF-117B: kanonisk fysisk identitet (adress + fastighet(er) + byggnad(er)) för kartkortet.
  const [physicalIdentity, setPhysicalIdentity] = useState<PhysicalIdentity | null | undefined>(undefined);


  useEffect(() => {
    let cancelled = false;
    listDocumentInbox({ brfId: params.id, onlyNotImported: false, pageSize: 100 })
      .then((r) => { if (!cancelled) setInboxData(r); })
      .catch(() => { if (!cancelled) setInboxData(null); });
    return () => { cancelled = true; };
  }, [params.id, inboxRefreshToken, documentsRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    fetchBrfPhysicalAddress(params.id)
      .then((r) => { if (!cancelled) setPhysicalAddress(r); })
      .catch(() => { if (!cancelled) setPhysicalAddress(null); });
    fetchBrfPhysicalIdentity(params.id)
      .then((r) => { if (!cancelled) setPhysicalIdentity(r); })
      .catch(() => { if (!cancelled) setPhysicalIdentity(null); });
    fetchLatestDeepCheckRunForBrf(params.id)
      .then((r) => { if (!cancelled) setLatestDeepCheck(r); })
      .catch(() => { if (!cancelled) setLatestDeepCheck(null); });
    return () => { cancelled = true; };
  }, [params.id]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchBrf(params.id);
        if (!cancelled) setBrf(data);
      } catch {
        if (!cancelled) setError("Kunde inte hämta BRF:en. Den kanske inte finns, eller så svarar inte backend.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [params.id, brfRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadDocuments() {
      setDocumentsLoading(true);
      try {
        const data = await fetchDocumentsForBrf(params.id);
        if (!cancelled) setDocuments(data);
      } catch {
        if (!cancelled) setDocuments([]);
      } finally {
        if (!cancelled) setDocumentsLoading(false);
      }
    }
    loadDocuments();
    return () => {
      cancelled = true;
    };
  }, [params.id, documentsRefreshToken]);

  // BRF-140: separat, lätt hämtning - påverkar inte den redan befintliga
  // dokumentlistans laddningstillstånd. `buildingImageRefreshToken` bumpas av
  // granskningspanelen efter ett godkännande/ersättning så kortet i toppen
  // uppdateras utan en full sidladdning.
  const [buildingImageRefreshToken, setBuildingImageRefreshToken] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetchApprovedBuildingImage(params.id)
      .then(({ image }) => {
        if (!cancelled) setApprovedBuildingImage(image);
      })
      .catch(() => {
        if (!cancelled) setApprovedBuildingImage(null);
      });
    return () => {
      cancelled = true;
    };
  }, [params.id, buildingImageRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadDiscoveryState() {
      try {
        const [run, candidates] = await Promise.all([
          fetchLatestDiscoveryRun(params.id),
          fetchDocumentCandidatesForBrf(params.id),
        ]);
        if (cancelled) return;
        setLatestRun(run);
        // BRF-113B: samma urval som Dokumentfynd visar för BRF:en (årsredovisningar,
        // ej importerade/avvisade) - räknaren och listan ska aldrig divergera (BRF-072A).
        setPendingCandidateCount(
          candidates.items.filter(
            (c) => (c.status === "PENDING" || c.status === "APPROVED" || c.status === "FAILED") && c.suggestedDocumentType === "ANNUAL_REPORT",
          ).length,
        );
      } catch {
        if (!cancelled) {
          setLatestRun(null);
          setPendingCandidateCount(0);
        }
      }
    }
    loadDiscoveryState();
    return () => {
      cancelled = true;
    };
  }, [params.id, discoveryRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadAgreements() {
      setAgreementsLoading(true);
      try {
        const data = await fetchAgreementsForBrf(params.id);
        if (!cancelled) setAgreements(data);
      } catch {
        if (!cancelled) setAgreements([]);
      } finally {
        if (!cancelled) setAgreementsLoading(false);
      }
    }
    loadAgreements();
    return () => {
      cancelled = true;
    };
  }, [params.id, agreementsRefreshToken]);

  async function handleSearchDocuments() {
    setSearching(true);
    setSearchMessage(null);
    try {
      const run = await triggerDiscoveryRun(params.id);
      if (run.candidatesFound > 0) {
        setSearchMessage(`${run.candidatesFound} kandidat${run.candidatesFound === 1 ? "" : "er"} hittades.`);
      } else {
        setSearchMessage("Ingen kandidat hittades.");
      }
      setDiscoveryRefreshToken((t) => t + 1);
    } catch (err) {
      setSearchMessage(
        `Fel vid sökning: ${err instanceof ApiError ? err.message : "okänt fel, kontrollera att backend körs."}`,
      );
    } finally {
      setSearching(false);
    }
  }

  async function handleRunOcr(documentId: string) {
    setOcrRunningId(documentId);
    setOcrErrors((e) => ({ ...e, [documentId]: "" }));
    try {
      const result = await runDocumentOcr(documentId);
      setOcrResults((r) => ({ ...r, [documentId]: result }));
      setDocumentsRefreshToken((t) => t + 1);
    } catch (err) {
      setOcrErrors((e) => ({
        ...e,
        [documentId]: err instanceof ApiError ? err.message : "OCR misslyckades.",
      }));
    } finally {
      setOcrRunningId(null);
    }
  }

  function handleUploaded(result: UploadDocumentResult) {
    setShowUploadDialog(false);
    setDocumentsRefreshToken((t) => t + 1);
    if (result.duplicateAcrossOtherBrfs.length > 0) {
      const names = result.duplicateAcrossOtherBrfs.map((d) => d.brfName).join(", ");
      window.alert(`Observera: samma fil finns redan registrerad hos annan BRF: ${names}`);
    }
  }

  // BRF-092 DEL 12: klientsidesfilter över den redan hämtade listan.
  const filteredDocuments =
    classificationFilter === "ALL"
      ? documents
      : documents.filter((d) => d.classification?.classification === classificationFilter);

  // BRF-116F (beslut B/C i checkpointen): ENDAST Brf-entitetens kanoniska registrerade
  // adress (`Brf.correspondence*`) får ligga till grund för ett Street View-uppslag -
  // aldrig Bolagsverket-snapshoten eller någon annan källpost, och ingen heuristik utöver
  // värdesformsklassificeringen i street-view-modulen (box/c/o/förvaltaradress/okänd =
  // noll anrop). Att snapshoten ibland bär en gatuadress som det lokala fältet saknar
  // (t.ex. Dalen nr 26) är ett separat beslut för BRF-117A, inte något sidan får gissa.
  const streetViewAddress = brf
    ? selectStreetViewAddressInput(physicalAddress ?? null, {
        correspondenceCareOf: brf.correspondenceCareOf,
        correspondenceStreet: brf.correspondenceStreet,
        correspondencePostalCode: brf.correspondencePostalCode,
        correspondencePostalCity: brf.correspondencePostalCity,
      })
    : null;
  const registeredAddress = brf
    ? [
        brf.bolagsverketOrganisation?.correspondenceStreet ?? brf.correspondenceStreet,
        brf.bolagsverketOrganisation?.correspondencePostalCode ?? brf.correspondencePostalCode,
        brf.bolagsverketOrganisation?.correspondencePostalCity ?? brf.correspondencePostalCity,
      ]
        .filter(Boolean)
        .join(", ")
    : "";
  // BRF-140: godkänd byggnadsbild -> BrfBuildingImageCard-kontraktet. `[]` om
  // ingen finns (kortet faller då tillbaka på Street View/tomläge oförändrat).
  const buildingImages = approvedBuildingImage
    ? [
        {
          url: getBuildingImageCandidateFileUrl(approvedBuildingImage.candidateId),
          alt: `Byggnadsbild, ${approvedBuildingImage.sourceLabel}`,
          sourceLabel: approvedBuildingImage.sourceLabel,
          sourceUrl: `/documents/${approvedBuildingImage.documentId}?page=${approvedBuildingImage.pageNumber}`,
        },
      ]
    : [];
  const annualReportDocuments = documents
    .filter((d) => d.documentType === "ANNUAL_REPORT")
    .map((d) => ({ id: d.id, title: d.title, fiscalYear: d.fiscalYear }));
  const stepOf = (step: CompletenessStep) => brf?.completeness?.steps.find((s) => s.step === step);
  const activity = brf
    ? deriveActivity({ documents, boardReview, inbox: inboxData, latestDeepCheck, brfId: params.id })
    : [];
  const refreshAfterDocumentChange = () => {
    setDocumentsRefreshToken((t) => t + 1);
    setDiscoveryRefreshToken((t) => t + 1);
    setBrfRefreshToken((t) => t + 1);
    setInboxRefreshToken((t) => t + 1);
  };

  // BRF-142 STEG 7/8 - canonical counts: EXAKT samma dataset som respektive
  // flik faktiskt renderar. Dokument/Styrelse/TV & bredband härleds direkt
  // ur sidans redan hämtade state (`documents`/`boardReview`/`agreements`) -
  // Kontakt/Källor/Fysisk identitet rapporteras uppåt av respektive kort
  // (samma redan hämtade data, se `onContactCountChange` m.fl. nedan).
  // Förvaltare/Nyckeltal/Historik har ingen naturlig "N poster"-semantik och
  // visar därför aldrig en count (STEG 8).
  const documentsCount = documentsLoading ? null : documents.length;
  const boardCount = boardReview ? boardReview.applied.length : null;
  const telecomCount = agreementsLoading ? null : agreements.length;
  const physicalIdentityCount =
    physicalReviewCount === null && physicalExceptionCount === null
      ? null
      : (physicalReviewCount ?? 0) + (physicalExceptionCount ?? 0);
  const tabCounts: Partial<Record<BrfDetailTabId, number | null>> = {
    documents: documentsCount,
    board: boardCount,
    contacts: contactsCount,
    sources: sourcesCount,
    telecom: telecomCount,
    physicalIdentity: physicalIdentityCount,
  };
  // BRF-142 STEG 14 - "Fysisk identitet" var tidigare en oåtkomlig,
  // föräldralös sektion (saknades helt i BrfSectionNav/STEP_ANCHOR_IDS) vars
  // BÅDA underkort (`PhysicalIdentityReviewPanel`/`-ExceptionPanel`)
  // renderar `null` när de är tomma - som EGEN flik måste den nu alltid
  // visa NÅGOT, även ett uttryckligt tomläge.
  const physicalIdentityEmpty = physicalIdentityCount === 0;

  return (
    <div className="w-full min-w-0 px-4 py-6 sm:px-6 lg:px-8">
      <Link href="/brfs" className="mb-3 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till BRF-registret
      </Link>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {brf && (
        <>
          {/* ------------------------------------------------------------ HEADER (BRF-116B §3) */}
          <header className="mb-4 flex flex-wrap items-start justify-between gap-4" data-testid="brf-header">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{brf.name}</h1>
                {brf.bolagsverketOrganisation?.status ? (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600" title={`Inaktiv enligt Bolagsverket: ${brf.bolagsverketOrganisation.status}`}>
                    Inaktiv enligt Bolagsverket
                  </span>
                ) : brf.bolagsverketOrganisation ? (
                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">Aktiv</span>
                ) : null}
              </div>
              {brf.bolagsverketOrganisation?.name && brf.bolagsverketOrganisation.name !== brf.name && (
                <p className="mt-0.5 text-sm text-slate-500">
                  Officiellt namn: <span className="text-slate-700">{brf.bolagsverketOrganisation.name}</span>
                </p>
              )}
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-slate-600">
                <span>Org.nr {brf.organisationNumber ?? "saknas"}</span>
                {brf.municipality && <span>{brf.municipality}s kommun</span>}
                {registeredAddress && <span>{registeredAddress}</span>}
                {brf.apartmentCount !== null && <span>{brf.apartmentCount} lägenheter</span>}
                {brf.buildYear !== null && <span>Byggår {brf.buildYear}</span>}
                {brf.website && (
                  <a href={brf.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                    {brf.website.replace(/^https?:\/\//, "")}
                  </a>
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Link
                href={`/brfs/deep-check?brfId=${params.id}`}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
              >
                Kör BRF-kontroll
              </Link>
              <details className="relative">
                <summary className="cursor-pointer list-none rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50" aria-label="Fler åtgärder">
                  Mer ▾
                </summary>
                <div className="absolute right-0 z-30 mt-1 w-60 rounded-lg border border-slate-200 bg-white p-1 text-sm shadow-lg">
                  <button
                    onClick={() => setShowBolagsverketDialog(true)}
                    disabled={!brf.organisationNumber}
                    className="block w-full rounded px-3 py-1.5 text-left hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Jämför med Bolagsverket
                  </button>
                  <button onClick={() => setShowUploadDialog(true)} className="block w-full rounded px-3 py-1.5 text-left hover:bg-slate-50">
                    Lägg till dokument
                  </button>
                  <Link href={`/work-queue?brfId=${params.id}`} className="block rounded px-3 py-1.5 hover:bg-slate-50">
                    Öppna arbetskö
                  </Link>
                  <button onClick={() => selectTab("history")} className="block w-full rounded px-3 py-1.5 text-left hover:bg-slate-50">
                    Administration & historik
                  </button>
                </div>
              </details>
            </div>
          </header>

          {/* ------------------------------------------------------------ VISUELL TOPPSEKTION (§4-§7) */}
          {/* BRF-116F §9 (EEA): när Google Street View faktiskt visas får kartan inte
              stå bredvid - då blir bild och karta två flikar där bara en syns åt gången
              och kortet tar kartans plats (7/10). Med egen bild eller tomläge gäller
              den ursprungliga 40/30/30-layouten. Bildkortet ligger på samma plats i
              trädet i båda lägena så att Street View-uppslaget aldrig görs om. */}
          <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-10" data-testid="brf-top-grid" data-layout={visual.layout}>
            <div className={visual.tabsVisible ? "md:col-span-2 xl:col-span-7" : "xl:col-span-4"} data-testid="brf-visual-panel">
              <div hidden={!visual.tabsVisible} className="mb-2 flex items-center justify-between gap-2">
                <div role="tablist" aria-label="Visuell vy" className="inline-flex rounded-lg bg-slate-100 p-0.5">
                  {(
                    [
                      ["image", "Byggnadsbild"],
                      ["map", "Karta"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      id={`brf-visual-tab-${value}`}
                      aria-selected={visualTab === value}
                      aria-controls={`brf-visual-panel-${value}`}
                      onClick={() => setVisualTab(value)}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition ${visualTab === value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-400">Gatubild och karta visas var för sig.</p>
              </div>
              <div id="brf-visual-panel-image" role={visual.tabsVisible ? "tabpanel" : undefined} aria-labelledby={visual.tabsVisible ? "brf-visual-tab-image" : undefined} hidden={!visual.imageVisible} className={visual.tabsVisible ? "min-h-[20rem]" : "h-full"}>
                <BrfBuildingImageCard images={buildingImages} addressLabel={registeredAddress || null} streetViewAddress={streetViewAddress} onStreetViewActiveChange={onStreetViewActiveChange} />
              </div>
              <div id="brf-visual-panel-map" role="tabpanel" aria-labelledby="brf-visual-tab-map" hidden={!visual.mapTabVisible} className="min-h-[20rem]">
                {visual.mapTabVisible && <BrfMapCard identity={physicalIdentity} addressLabel={registeredAddress || null} />}
              </div>
            </div>
            {visual.mapColumnVisible && (
              <div className="xl:col-span-3" data-testid="brf-map-column">
                <BrfMapCard identity={physicalIdentity} addressLabel={registeredAddress || null} />
              </div>
            )}
            <div className="md:col-span-2 xl:col-span-3">
              <CompletenessCard
                completeness={brf.completeness}
                brfId={params.id}
                scbContactAvailable={brf.scbContactAvailable}
                onActiveWorkFinished={() => setBrfRefreshToken((t) => t + 1)}
                onNavigateToStep={(step) => selectTab(STEP_TAB_IDS[step])}
              />
            </div>
          </div>

          {/* ------------------------------------------------------------ FLIKNAVIGATION (BRF-142, ersätter BRF-116B:s ankarnavigation) */}
          <BrfDetailTabs activeTab={activeTab} counts={tabCounts} onSelect={selectTab} />

          <div className="mt-4 space-y-4">
            {/* ---------------------------------------------------------- ÖVERSIKT - kompakt sammanfattning, default-flik (BRF-142 STEG 5) */}
            {activeTab === "overview" && (
              <div id="brf-tabpanel-overview" role="tabpanel" aria-labelledby="brf-tab-overview" className="space-y-4">
                <div className="grid gap-4 lg:grid-cols-2">
                  <AboutCard brf={brf} physicalAddress={physicalAddress} physicalIdentity={physicalIdentity} />
                  <RecentActivityCard events={activity} brfId={params.id} />
                </div>
                <div className="grid gap-4 lg:grid-cols-3">
                  <AnnualReportsSummaryCard documents={documents} inbox={inboxData} onChanged={refreshAfterDocumentChange} />
                  <BoardSummaryCard review={boardReview} step={stepOf("STYRELSE")} />
                  <ContactSummaryCard brf={brf} step={stepOf("KONTAKT")} />
                </div>
              </div>
            )}

            {/* ---------------------------------------------------------- DOKUMENT */}
            {activeTab === "documents" && (
            <div id="brf-tabpanel-documents" role="tabpanel" aria-labelledby="brf-tab-documents">
            <CollapsibleSection
              id="sektion-arsredovisning"
              title="Dokument"
              defaultOpen
              summary={documentsLoading ? "Laddar…" : `${documents.length} dokument${(inboxData?.items.filter((t) => t.state !== "IMPORTED" && t.state !== "REJECTED").length ?? 0) > 0 ? ` · ${inboxData?.items.filter((t) => t.state !== "IMPORTED" && t.state !== "REJECTED").length} externa fynd` : ""}`}
              action={
                <button onClick={() => setShowUploadDialog(true)} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
                  Lägg till dokument
                </button>
              }
            >

              {/* BRF-024F DEL 16: portalen ska i första hand visa AKTUELLA
                  årsredovisningar (2025 → 2024 → 2023) - inte bara "finns
                  ett textextraherat dokument, oavsett ålder". */}
              {brf && <DocumentCoverageWidget brfId={brf.id} />}

              {/* BRF-115: externa dokumentfynd (mäklare m.fl.) direkt på BRF-sidan -
                  samma uppgifter/observationer och samma kandidat-låsta
                  BRF-113A-importflöde som Dokumentfynd. Efter en import hämtas
                  dokumentlistan, discovery-räknaren och Datakomplettering om. */}
              <div className="mb-4">
                <BrfDocumentFindingsCard
                  brfId={params.id}
                  data={inboxData}
                  onChanged={() => {
                    setDocumentsRefreshToken((t) => t + 1);
                    setDiscoveryRefreshToken((t) => t + 1);
                    setBrfRefreshToken((t) => t + 1);
                  }}
                />
                {/* BRF-116: automatisk dokumentsökning (tidigare ett eget kort) hör
                    hemma i Dokument - en rad, inte en sektion. */}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                <div className="text-xs text-slate-500">
                  {latestRun?.completedAt ? (
                    <span>Senast kontrollerad: {formatDate(latestRun.completedAt)}</span>
                  ) : (
                    <span>Inte kontrollerad ännu.</span>
                  )}
                  {pendingCandidateCount > 0 && (
                    <>
                      {" · "}
                      <Link href={`/documents/inbox?brfId=${params.id}`} className="font-medium text-blue-600 hover:underline">
                        {pendingCandidateCount} dokumentfynd att granska
                      </Link>
                    </>
                  )}
                </div>
                <button
                  onClick={handleSearchDocuments}
                  disabled={searching || !brf.website}
                  title={!brf.website ? "BRF:en saknar registrerad webbplats." : undefined}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {searching ? "Söker…" : "Sök dokument"}
                </button>
              </div>
              {!brf.website && (
                <p className="text-xs text-slate-400">
                  Automatisk sökning kräver att BRF:en har en registrerad webbplats.
                </p>
              )}
              {searchMessage && <p className="text-sm text-slate-700">{searchMessage}</p>}
                          </div>

              {/* BRF-092 DEL 12: enkelt klientsidesfilter, ingen ny fråga. */}
              {documents.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {(["ALL", "DIGITAL_ORIGINAL", "SCANNED", "MIXED", "UNKNOWN"] as const).map((value) => (
                    <button
                      key={value}
                      onClick={() => setClassificationFilter(value)}
                      className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                        classificationFilter === value
                          ? "bg-blue-600 text-white"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                      }`}
                    >
                      {value === "ALL" ? "Alla" : DIGITAL_ORIGINAL_CLASSIFICATION_LABELS[value]}
                    </button>
                  ))}
                </div>
              )}

              {!documentsLoading && documents.length === 0 && (
                <p className="text-sm text-slate-500">Inga dokument registrerade ännu.</p>
              )}
              {!documentsLoading && documents.length > 0 && filteredDocuments.length === 0 && (
                <p className="text-sm text-slate-500">Inga dokument matchar filtret.</p>
              )}

              {filteredDocuments.length > 0 && (
                <ul className="divide-y divide-slate-100">
                  {filteredDocuments.map((doc) => {
                    const ocrResult = ocrResults[doc.id];
                    const ocrError = ocrErrors[doc.id];
                    // BRF-021B2 DEL 14: ingen automatik - knappen är den ENDA
                    // vägen in, och visas bara när OCR faktiskt är relevant
                    // (krävs, eller ett tidigare försök misslyckades).
                    const canRunOcr = doc.status === "OCR_REQUIRED" || doc.status === "EXTRACTION_FAILED";
                    return (
                      <li key={doc.id} className="py-3">
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <Link href={`/documents/${doc.id}`} className="truncate font-medium text-slate-900 hover:text-blue-600 hover:underline">
                              {doc.title}
                            </Link>
                            <p className="mt-0.5 text-xs text-slate-500">
                              {DOCUMENT_TYPE_LABELS[doc.documentType]}
                              {" · "}
                              {doc.fiscalYear ?? "År okänt"}
                            </p>
                            {/* BRF-092 DEL 6/7/8/9/10: kompakt proveniensrad -
                                klassificering, källa (med provenanceMode som
                                tooltip, DEL 9), hämtningsdatum. */}
                            <p className="mt-0.5 text-xs text-slate-500">
                              {doc.classification && (
                                <span>{DIGITAL_ORIGINAL_CLASSIFICATION_LABELS[doc.classification.classification]}</span>
                              )}
                              {doc.provenance?.sourceName && (
                                <span title={`Proveniensläge: ${doc.provenance.provenanceMode}`}>
                                  {doc.classification ? " · " : ""}
                                  Källa: {doc.provenance.sourceName}
                                </span>
                              )}
                              {doc.provenance?.retrievedAt && (
                                <span>
                                  {" · "}
                                  Hämtad {new Date(doc.provenance.retrievedAt).toLocaleDateString("sv-SE")}
                                </span>
                              )}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-3">
                            <DocumentStatusBadge status={doc.status} />
                            {canRunOcr && (
                              <button
                                onClick={() => handleRunOcr(doc.id)}
                                disabled={ocrRunningId === doc.id}
                                className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {ocrRunningId === doc.id ? "Kör OCR…" : "Kör OCR"}
                              </button>
                            )}
                            {/* BRF-092 DEL 7/14/16: externa proveniens-länkar
                                - visas ENDAST när ett värde faktiskt finns,
                                aldrig en död knapp. Skilt från "Visa PDF"
                                (vår egen lagrade kopia, oförändrad). */}
                            {doc.provenance?.directDocumentUrl && (
                              <a
                                href={doc.provenance.directDocumentUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-sm font-medium text-blue-600 hover:underline"
                              >
                                Visa original
                              </a>
                            )}
                            {doc.provenance?.discoveryPageUrl && (
                              <a
                                href={doc.provenance.discoveryPageUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-sm font-medium text-blue-600 hover:underline"
                              >
                                Visa källsida
                              </a>
                            )}
                            <a
                              href={getDocumentFileUrl(doc.id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-sm font-medium text-blue-600 hover:underline"
                            >
                              Visa PDF
                            </a>
                          </div>
                        </div>
                        {ocrError && <p className="mt-1.5 text-xs text-red-600">{ocrError}</p>}
                        {ocrResult && (
                          <div className="mt-1.5 rounded-md bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                            {ocrResult.alreadyExtracted ? (
                              <p>Textstatus: OCR klar sedan tidigare - {ocrResult.pagesWithText} sida(or) med text.</p>
                            ) : (
                              <>
                                <p>
                                  Textstatus: {ocrResult.pagesWithText === ocrResult.pagesProcessed && ocrResult.pagesProcessed > 0
                                    ? "OCR klar"
                                    : ocrResult.pagesWithText > 0
                                      ? "OCR delvis klar"
                                      : "OCR misslyckades - ingen läsbar text"}
                                  {" "}
                                  ({ocrResult.pagesWithText}/{ocrResult.pagesProcessed} sidor)
                                </p>
                                <p className="mt-0.5 text-slate-500">
                                  OCR-motor: {ocrResult.engine} · Bearbetad: {new Date().toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}
                                  {ocrResult.averageConfidence !== null && ` · Snittkonfidens: ${ocrResult.averageConfidence.toFixed(0)}`}
                                </p>
                              </>
                            )}
                            {ocrResult.warnings.length > 0 && (
                              <ul className="mt-1 list-disc pl-4 text-amber-700">
                                {ocrResult.warnings.map((w, i) => (
                                  <li key={i}>{w}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CollapsibleSection>
            {annualReportDocuments.length > 0 && (
              <BuildingImageReviewPanel
                brfId={params.id}
                annualReportDocuments={annualReportDocuments}
                onDecision={() => setBuildingImageRefreshToken((t) => t + 1)}
              />
            )}
            </div>
            )}

            {/* ---------------------------------------------------------- STYRELSE (§11, utökad BRF-142) - aktuell styrelse/kontakt (roster) ovanför dokumentgranskningen */}
            {activeTab === "board" && (
            <div id="brf-tabpanel-board" role="tabpanel" aria-labelledby="brf-tab-board" className="space-y-6">
              <BoardContactCard
                key={`board-roster-${brfRefreshToken}`}
                brfId={params.id}
                documents={documents}
                hideContacts
              />
              <DocumentBoardReviewCard
                brfId={params.id}
                onReview={setBoardReview}
                onChanged={() => setBrfRefreshToken((t) => t + 1)}
              />
            </div>
            )}

            {/* ---------------------------------------------------------- KONTAKT (§12) */}
            {activeTab === "contacts" && (
            <div id="brf-tabpanel-contacts" role="tabpanel" aria-labelledby="brf-tab-contacts">
              <BoardContactCard key={`board-${brfRefreshToken}`} brfId={params.id} documents={documents} hideBoard onContactCountChange={setContactsCount} />
            </div>
            )}

            {/* ---------------------------------------------------------- WEBBPLATS & KÄLLOR */}
            {activeTab === "sources" && (
            <div id="brf-tabpanel-sources" role="tabpanel" aria-labelledby="brf-tab-sources">
              <ExternalSourcesCard brfId={params.id} onCandidateCountChange={setSourcesCount} />
            </div>
            )}

            {/* ---------------------------------------------------------- FÖRVALTARE (§13: tomläge = en rad) */}
            {activeTab === "manager" && (
            <div id="brf-tabpanel-manager" role="tabpanel" aria-labelledby="brf-tab-manager">
            <CollapsibleSection
              id="sektion-forvaltare"
              title="Förvaltare"
              defaultOpen
              summary={brf.managingAgent?.name ?? "Saknas · förvaltare hittas via årsredovisning eller webbplats"}
            >
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field label="Förvaltare" value={brf.managingAgent?.name} />
              </dl>
            </CollapsibleSection>
            </div>
            )}

            {/* ---------------------------------------------------------- TV & BREDBAND */}
            {activeTab === "telecom" && (
            <div id="brf-tabpanel-telecom" role="tabpanel" aria-labelledby="brf-tab-telecom">
            <CollapsibleSection
              id="sektion-tv-bredband"
              title="TV & bredband"
              defaultOpen
              summary={agreementsLoading ? "Laddar…" : agreements.length === 0 ? "Ingen verifierad information ännu" : `${agreements.length} avtal`}
              action={
                agreements.length === 0 ? (
                  <button onClick={() => setShowCreateAgreementDialog(true)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
                    Registrera uppgifter
                  </button>
                ) : undefined
              }
            >
              {agreementsLoading ? (
                <p className="text-sm text-slate-500">Laddar…</p>
              ) : agreements.length === 0 ? (
                <div>
                  <p className="text-sm text-slate-500">TV- och bredbandsuppgifter saknas.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      onClick={() => setShowCreateAgreementDialog(true)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
                    >
                      Registrera uppgifter
                    </button>
                    <button
                      disabled
                      title="SearchProvider-baserad sökning körs inte i denna sprint (BRF-025A)."
                      className="cursor-not-allowed rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-400"
                    >
                      Leta efter uppgifter (kommer snart)
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {(["BROADBAND", "TV"] as const).map((type) => {
                    const picked = pickCurrentService(agreements, type);
                    return (
                      <div key={type} className="rounded-lg border border-slate-200 p-3">
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          {SERVICE_TYPE_LABELS[type]}
                        </p>
                        {!picked ? (
                          <p className="text-sm text-slate-400">Ingen {SERVICE_TYPE_LABELS[type].toLowerCase()}stjänst registrerad.</p>
                        ) : (
                          <dl className="space-y-1.5 text-sm">
                            {picked.service.source?.documentCurrency === "HISTORICAL" && (
                              <p className="mb-1 rounded bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700">
                                Historisk uppgift
                                {picked.service.source.documentFiscalYear
                                  ? ` — årsredovisning ${picked.service.source.documentFiscalYear}`
                                  : ""}
                                , inte nödvändigtvis aktuell.
                              </p>
                            )}
                            {picked.service.source?.documentCurrency === "UNKNOWN" && (
                              <p className="mb-1 rounded bg-slate-50 px-2 py-1 text-xs font-medium text-slate-500">
                                Källdokumentets räkenskapsår är okänt — aktualitet kan inte bedömas.
                              </p>
                            )}
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Leverantör</dt>
                              <dd className="font-medium text-slate-900">{picked.service.supplierName ?? "–"}</dd>
                            </div>
                            {type === "BROADBAND" ? (
                              <div className="flex justify-between gap-2">
                                <dt className="text-slate-500">Hastighet</dt>
                                <dd className="text-slate-900">{formatSpeed(picked.service.speedDownMbps, picked.service.speedUpMbps)}</dd>
                              </div>
                            ) : (
                              <div className="flex justify-between gap-2">
                                <dt className="text-slate-500">Paket</dt>
                                <dd className="text-slate-900">{picked.service.tvPackageName ?? "–"}</dd>
                              </div>
                            )}
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Gruppavtal</dt>
                              <dd className="text-slate-900">
                                {picked.service.groupAgreement === null ? "Okänt" : picked.service.groupAgreement ? "Ja" : "Nej"}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Ingår i avgiften</dt>
                              <dd className="text-slate-900">
                                {picked.service.includedInFee === null ? "Okänt" : picked.service.includedInFee ? "Ja" : "Nej"}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Pris</dt>
                              <dd className="text-right text-slate-900">
                                {formatPrice(picked.service.currentPrice)}
                                {picked.service.currentPrice && (
                                  <DataQualityBadge quality={picked.service.currentPrice.dataQuality} />
                                )}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Avtal t.o.m.</dt>
                              <dd className="text-slate-900">{picked.service.validTo ? new Date(picked.service.validTo).toLocaleDateString("sv-SE") : "–"}</dd>
                            </div>
                            {type === "BROADBAND" && (
                              <>
                                <div className="flex justify-between gap-2">
                                  <dt className="text-slate-500">Fiber till fastigheten</dt>
                                  <dd className="text-slate-900">
                                    {picked.service.fiberToProperty === null ? "Okänt" : picked.service.fiberToProperty ? "Ja" : "Nej"}
                                  </dd>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <dt className="text-slate-500">Öppet nät</dt>
                                  <dd className="text-slate-900">
                                    {picked.service.openNetwork === null ? "Okänt" : picked.service.openNetwork ? "Ja" : "Nej"}
                                  </dd>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <dt className="text-slate-500">Nätägare</dt>
                                  <dd className="text-slate-900">{picked.service.networkOwnerName ?? "–"}</dd>
                                </div>
                                <div className="flex justify-between gap-2">
                                  <dt className="text-slate-500">Kommunikationsoperatör</dt>
                                  <dd className="text-slate-900">{picked.service.communicationsOperatorName ?? "–"}</dd>
                                </div>
                              </>
                            )}
                            <div className="flex justify-between gap-2 border-t border-slate-100 pt-1.5">
                              <dt className="text-slate-500">Källa</dt>
                              <dd className="text-right text-slate-900">
                                {picked.service.source?.label ?? "Manuellt registrerad"}
                                {picked.service.source && (
                                  <span className="ml-1 inline-block align-middle">
                                    <DataQualityBadge quality={picked.service.source.dataQuality} />
                                  </span>
                                )}
                              </dd>
                            </div>
                          </dl>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="mt-6 border-t border-slate-100 pt-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Avtal</h3>
              <div className="mb-3 flex items-center justify-between">
                <p className="text-xs text-slate-500">
                  {agreementsLoading ? "Laddar…" : `${agreements.length} avtal`}
                </p>
                <button
                  onClick={() => setShowCreateAgreementDialog(true)}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
                >
                  + Lägg till avtal
                </button>
              </div>

              {!agreementsLoading && agreements.length === 0 && (
                <p className="text-sm text-slate-500">Inga avtal registrerade ännu.</p>
              )}

              {agreements.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-medium">Leverantör</th>
                        <th className="px-3 py-2 font-medium">Tjänster</th>
                        <th className="px-3 py-2 font-medium">Start</th>
                        <th className="px-3 py-2 font-medium">Avtalslut</th>
                        <th className="px-3 py-2 font-medium">Uppsägning</th>
                        <th className="px-3 py-2 font-medium">Pris</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">Åtgärd</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {agreements.map((a) => {
                        const supplierNames = [...new Set(a.services.map((s) => s.supplierName).filter(Boolean))];
                        return (
                          <tr key={a.id} className="align-middle transition-colors hover:bg-slate-100">
                            <td className="px-3 py-2 font-medium text-slate-900">
                              {supplierNames.length > 0 ? supplierNames.join(", ") : "–"}
                            </td>
                            <td className="px-3 py-2 text-slate-600">
                              {a.services.length > 0
                                ? a.services.map((s) => SERVICE_TYPE_LABELS[s.serviceType]).join(", ")
                                : "–"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">{formatDate(a.startDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">{formatDate(a.endDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                              {a.noticePeriodMonths !== null ? `${a.noticePeriodMonths} mån` : "–"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">{formatPrice(a.currentPrice)}</td>
                            <td className="px-3 py-2">
                              <AgreementStatusBadge status={a.status} />
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-3 whitespace-nowrap">
                                <Link href={`/agreements/${a.id}`} className="text-sm font-medium text-blue-600 hover:underline">
                                  Visa
                                </Link>
                                <button
                                  onClick={() => setAddServiceForAgreementId(a.id)}
                                  className="text-sm font-medium text-blue-600 hover:underline"
                                >
                                  + Tjänst
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              </div>
            </CollapsibleSection>
            </div>
            )}

            {/* ---------------------------------------------------------- NYCKELTAL UR ÅRSREDOVISNING */}
            {activeTab === "metrics" && (
            <div id="brf-tabpanel-metrics" role="tabpanel" aria-labelledby="brf-tab-metrics">
              <AnnualReportFindingsCard brfId={params.id} />
            </div>
            )}

            {/* ---------------------------------------------------------- FYSISK IDENTITET - GRANSKNING AV UNDANTAG (BRF-129) OCH BLOCKERADE OMVERIFIERINGAR (BRF-133) */}
            {activeTab === "physicalIdentity" && (
            <div id="brf-tabpanel-physicalIdentity" role="tabpanel" aria-labelledby="brf-tab-physicalIdentity" className="space-y-4">
              {physicalIdentityEmpty && (
                <p className="text-sm text-slate-500">
                  Inga blockerade omverifieringar eller fastighetsbeteckningsundantag registrerade för denna förening.
                </p>
              )}
              <PhysicalIdentityReviewPanel brfId={params.id} onCountChange={setPhysicalReviewCount} />
              <PhysicalIdentityExceptionPanel brfId={params.id} onCountChange={setPhysicalExceptionCount} />
            </div>
            )}

            {/* ---------------------------------------------------------- REGISTERDATA (BRF-141) - read-only källvy: Bolagsverket/SCB/Lantmäteriet */}
            {activeTab === "registerData" && (
            <div id="brf-tabpanel-registerData" role="tabpanel" aria-labelledby="brf-tab-registerData">
              <BrfRegisterDataPanel brfId={params.id} />
            </div>
            )}

            {/* ---------------------------------------------------------- HISTORIK / GRUNDUPPGIFTER / ADMIN (tertiär nivå) */}
            {activeTab === "history" && (
            <div id="brf-tabpanel-history" role="tabpanel" aria-labelledby="brf-tab-history">
            <CollapsibleSection id="sektion-historik" title="Historik & registeruppgifter" defaultOpen summary="Grunduppgifter, Bolagsverket-snapshot, kontaktfält och administration">
              <div className="space-y-6">
                <div id="sektion-grunduppgifter">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Grunduppgifter — BRF-Portalen</h3>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field label="Namn" value={brf.name} />
                <Field label="Organisationsnummer" value={brf.organisationNumber} />
                <Field label="Kommun" value={brf.municipality} />
                <Field label="Län" value={brf.county} />
                <Field label="Antal lägenheter" value={brf.apartmentCount} />
                <Field label="Byggår" value={brf.buildYear} />
                <Field label="Renoveringsår" value={brf.renovationYear} />
                <Field label="Hustyp" value={brf.buildingType} />
                <Field label="Registreringsdatum" value={formatDate(brf.registeredAt)} />
              </dl>
                </div>
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Officiella uppgifter — Bolagsverket</h3>
              {brf.bolagsverketOrganisation ? (
                <>
                  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                    <Field label="Officiellt namn" value={brf.bolagsverketOrganisation.name} />
                    <Field label="Organisationsnummer" value={brf.bolagsverketOrganisation.organisationNumber} />
                    <Field label="Organisationsform" value={brf.bolagsverketOrganisation.organisationForm} />
                    <Field label="Status" value={brf.bolagsverketOrganisation.status} />
                    <Field label="c/o" value={brf.bolagsverketOrganisation.correspondenceCareOf} />
                    <Field label="Registreringsdatum" value={formatDate(brf.bolagsverketOrganisation.registeredAt)} />
                  </dl>
                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Adress</dt>
                      <dd className="mt-0.5 text-sm text-slate-900">
                        {[
                          brf.bolagsverketOrganisation.correspondenceStreet,
                          brf.bolagsverketOrganisation.correspondencePostalCode,
                          brf.bolagsverketOrganisation.correspondencePostalCity,
                        ]
                          .filter(Boolean)
                          .join(", ") || "–"}
                      </dd>
                    </div>
                    {brf.bolagsverketOrganisation.businessDescription && (
                      <details className="sm:col-span-2">
                        <summary className="cursor-pointer text-xs font-medium uppercase tracking-wide text-slate-500">Verksamhetsbeskrivning (visa)</summary>
                        <p className="mt-1 whitespace-pre-line text-sm text-slate-900">{brf.bolagsverketOrganisation.businessDescription}</p>
                      </details>
                    )}
                  </div>
                  <p className="mt-4 text-xs text-slate-400">
                    Källa: Bolagsverket · Senast hämtad: {formatDateTime(brf.bolagsverketOrganisation.fetchedAt)}
                  </p>
                </>
              ) : (
                <p className="text-sm text-slate-500">
                  Ingen Bolagsverket-data har hämtats för denna BRF ännu. Klicka på &ldquo;Jämför med Bolagsverket&rdquo; för att hämta.
                </p>
              )}
                </div>
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Registrerade kontaktfält</h3>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field
                  label="Webbplats"
                  value={
                    brf.website ? (
                      <a href={brf.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                        {brf.website}
                      </a>
                    ) : null
                  }
                />
                <Field label="E-post" value={brf.email} />
                <Field label="c/o" value={brf.correspondenceCareOf} />
              </dl>
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700">Korrespondensadress</p>
                <p className="text-sm text-amber-900">
                  {[brf.correspondenceStreet, brf.correspondencePostalCode, brf.correspondencePostalCity].filter(Boolean).join(", ") || "–"}
                </p>
                <p className="mt-1 text-xs text-amber-700">
                  Detta är föreningens korrespondensadress (ofta en förvaltares adress) — inte nödvändigtvis fastighetens geografiska adress.
                </p>
              </div>
                </div>
                <BrfAdminMaintenanceCard
                  brfId={params.id}
                  brfName={brf.name}
                  organisationNumber={brf.organisationNumber ?? null}
                  onCompleted={() => window.location.reload()}
                />
              </div>
            </CollapsibleSection>
            </div>
            )}
          </div>

          {showUploadDialog && (
            <UploadDocumentDialog brfId={params.id} onClose={() => setShowUploadDialog(false)} onUploaded={handleUploaded} />
          )}

          {showCreateAgreementDialog && (
            <CreateAgreementDialog
              brfId={params.id}
              documents={documents}
              onClose={() => setShowCreateAgreementDialog(false)}
              onCreated={(created) => {
                setShowCreateAgreementDialog(false);
                setAgreementsRefreshToken((t) => t + 1);
                setAddServiceForAgreementId(created.id);
              }}
            />
          )}

          {addServiceForAgreementId && (
            <AddServiceDialog
              agreementId={addServiceForAgreementId}
              agreementStartDate={agreements.find((a) => a.id === addServiceForAgreementId)?.startDate ?? null}
              onClose={() => setAddServiceForAgreementId(null)}
              onSaved={() => {
                setAddServiceForAgreementId(null);
                setAgreementsRefreshToken((t) => t + 1);
              }}
            />
          )}

          {showBolagsverketDialog && (
            <BolagsverketComparisonDialog
              brfId={params.id}
              onClose={() => setShowBolagsverketDialog(false)}
              onApplied={() => setBrfRefreshToken((t) => t + 1)}
            />
          )}
        </>
      )}
    </div>
  );
}
