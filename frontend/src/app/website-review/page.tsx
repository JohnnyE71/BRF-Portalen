"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  ApiError,
  DISCOVERY_METHOD_LABELS,
  ExternalSourceCandidateStatus,
  IDENTITY_CONFIDENCE_LABELS,
  IdentityConfidence,
  PENDING_CLASSIFICATION_LABELS,
  PendingClassification,
  ReconciliationApplyResult,
  ReconciliationPreflightReport,
  WebsiteCandidateRecommendation,
  WebsiteDeepRescoreReport,
  WebsiteHealthResult,
  WebsiteReviewDetail,
  WebsiteReviewQueueCounts,
  WebsiteReviewQueueItem,
  applyWebsiteCandidate,
  deepRescoreWebsiteCandidate,
  fetchWebsiteReviewDetail,
  fetchWebsiteReviewQueue,
  fetchWebsiteReviewQueueCounts,
  keepCurrentWebsite,
  previewDirectoryReconciliation,
  previewSameAsCurrentReconciliation,
  previewVerifiedHostedWebsiteReconciliation,
  reconcileDirectory,
  reconcileSameAsCurrent,
  reconcileVerifiedHostedWebsites,
  rejectWebsiteCandidate,
} from "@/lib/api";
import { ExternalSourceCandidateStatusBadge } from "@/components/ExternalSourceCandidateStatusBadge";
import { IdentityConfidenceBadge } from "@/components/IdentityConfidenceBadge";

const PAGE_SIZE = 25;
const IDENTITY_OPTIONS: IdentityConfidence[] = ["VERY_HIGH", "HIGH", "MEDIUM", "LOW", "CONFLICT"];

// BRF-072A DEL 17: fasta, mänskligt begripliga flikar istället för en rå
// statusdropdown - varje flik mappar till EN kombination av redan
// befintliga backend-filterparametrar (status/directoryOnly), ingen ny
// backend-filtreringsmodell krävs.
type QueueTab = "PENDING" | "APPROVED_APPLIED" | "REJECTED" | "DIRECTORY" | "ALL";

const TAB_ORDER: QueueTab[] = ["PENDING", "APPROVED_APPLIED", "REJECTED", "DIRECTORY", "ALL"];

function tabLabel(tab: QueueTab, counts: WebsiteReviewQueueCounts | null): string {
  const n = (value: number | undefined) => (value === undefined ? "…" : String(value));
  switch (tab) {
    case "PENDING":
      return `Väntar på granskning (${n(counts?.pending)})`;
    case "APPROVED_APPLIED":
      return `Godkända/applicerade (${n(counts?.approvedOrApplied)})`;
    case "REJECTED":
      return `Avvisade (${n(counts?.rejected)})`;
    case "DIRECTORY":
      return `Katalog/aggregator (${n(counts?.directory)})`;
    case "ALL":
      return `Alla (${n(counts?.all)})`;
  }
}

function tabToQueueParams(tab: QueueTab): {
  status?: ExternalSourceCandidateStatus[];
  pendingReviewOnly?: boolean;
  directoryOnly?: boolean;
} {
  switch (tab) {
    case "PENDING":
      // BRF-072A DEL 16/18 (bugfix): INTE status:["PENDING"] - se
      // pendingReviewOnly-kommentaren i lib/api.ts/website-review.service.ts.
      return { pendingReviewOnly: true };
    case "APPROVED_APPLIED":
      return { status: ["APPROVED", "SAME_AS_CURRENT"] };
    case "REJECTED":
      return { status: ["REJECTED"] };
    case "DIRECTORY":
      return { directoryOnly: true };
    case "ALL":
      return {};
  }
}

const CLASSIFICATION_BADGE_STYLES: Record<PendingClassification, string> = {
  REAL_REVIEW: "bg-amber-100 text-amber-700",
  SAME_AS_CURRENT: "bg-teal-100 text-teal-700",
  DIRECTORY: "bg-red-100 text-red-700",
  ALREADY_APPLIED: "bg-blue-100 text-blue-700",
  ALREADY_REJECTED: "bg-slate-200 text-slate-600",
  LEGACY_CONFLICT: "bg-orange-100 text-orange-800",
  INVALID_URL: "bg-slate-200 text-slate-500",
  OTHER: "bg-slate-100 text-slate-500",
};

function ClassificationBadge({ classification }: { classification: PendingClassification }) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${CLASSIFICATION_BADGE_STYLES[classification]}`}
    >
      {classification === "DIRECTORY" && "⚠ "}
      {classification === "LEGACY_CONFLICT" && "⚠ "}
      {PENDING_CLASSIFICATION_LABELS[classification]}
    </span>
  );
}

const RECOMMENDATION_LABELS: Record<WebsiteCandidateRecommendation, string> = {
  APPROVE: "Godkänn",
  REVIEW: "Granska",
  REJECT: "Avvisa",
};
const RECOMMENDATION_STYLES: Record<WebsiteCandidateRecommendation, string> = {
  APPROVE: "bg-green-100 text-green-700",
  REVIEW: "bg-amber-100 text-amber-700",
  REJECT: "bg-red-100 text-red-700",
};

function RecommendationBadge({ recommendation }: { recommendation: WebsiteCandidateRecommendation }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${RECOMMENDATION_STYLES[recommendation]}`}>
      {RECOMMENDATION_LABELS[recommendation]}
    </span>
  );
}

const HEALTH_LABELS: Record<string, string> = {
  LIVE: "Aktiv",
  REDIRECTED: "Omdirigerad",
  HTTP_404: "404 – hittas inte",
  HTTP_OTHER_ERROR: "HTTP-fel",
  DNS_ERROR: "DNS-fel",
  TIMEOUT: "Tidsgräns överskriden",
  ROBOTS_BLOCKED: "Blockerad av robots.txt",
  UNKNOWN: "Okänt",
};

function HealthBadge({ health }: { health: WebsiteHealthResult | null }) {
  if (!health) return <span className="text-xs text-slate-400">Ej kontrollerad</span>;
  const isBad = health.status !== "LIVE" && health.status !== "REDIRECTED";
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${isBad ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>
      {HEALTH_LABELS[health.status] ?? health.status}
    </span>
  );
}

export default function WebsiteReviewPage() {
  const [tab, setTab] = useState<QueueTab>("PENDING");
  const [identityConfidence, setIdentityConfidence] = useState<IdentityConfidence | "">("");
  const [municipality, setMunicipality] = useState("");
  const [websiteState, setWebsiteState] = useState<"" | "NULL" | "SET">("");
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<WebsiteReviewQueueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  // BRF-072A DEL 18: räknare för flikarna - hämtas separat (en egen, billig
  // batchad fråga) så de alltid speglar HELA populationen, inte bara sidan
  // som råkar visas just nu.
  const [counts, setCounts] = useState<WebsiteReviewQueueCounts | null>(null);

  // BRF-072A DEL 7-9/13-14: read-only preflight + explicit reconciliation -
  // en liten, hopfällbar adminpanel, ingen automatisk körning.
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [sameAsCurrentPreflight, setSameAsCurrentPreflight] = useState<ReconciliationPreflightReport | null>(null);
  const [directoryPreflight, setDirectoryPreflight] = useState<ReconciliationPreflightReport | null>(null);
  // BRF-072B DEL 8: manuellt verifierade OFFICIAL_HOSTED_WEBSITE-fall (t.ex. föreningsspecifika hsb.se-sidor).
  const [verifiedHostedPreflight, setVerifiedHostedPreflight] = useState<ReconciliationPreflightReport | null>(null);
  const [reconciliationLoading, setReconciliationLoading] = useState(false);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);
  const [reconciliationResult, setReconciliationResult] = useState<{ kind: string; result: ReconciliationApplyResult } | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WebsiteReviewDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  // BRF-070 DEL 11: fördjupad kontroll - endast begärd explicit per kandidat,
  // aldrig automatisk.
  const [deepRescoreLoading, setDeepRescoreLoading] = useState(false);
  const [deepRescoreError, setDeepRescoreError] = useState<string | null>(null);
  const [deepRescoreReport, setDeepRescoreReport] = useState<WebsiteDeepRescoreReport | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const tabParams = tabToQueueParams(tab);
        const res = await fetchWebsiteReviewQueue({
          ...tabParams,
          identityConfidence: identityConfidence || undefined,
          municipality: municipality || undefined,
          websiteState: websiteState || undefined,
          page,
          pageSize: PAGE_SIZE,
        });
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta granskningskön.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [tab, identityConfidence, municipality, websiteState, page, refreshToken]);

  // BRF-072A DEL 18: räknarna laddas separat och oberoende av den aktiva
  // fliken/sidan - alla fem siffror ska alltid vara aktuella samtidigt.
  useEffect(() => {
    let cancelled = false;
    async function loadCounts() {
      try {
        const c = await fetchWebsiteReviewQueueCounts();
        if (!cancelled) setCounts(c);
      } catch {
        // en misslyckad räknarhämtning ska aldrig krascha sidan - flikarna visar bara "…" istället.
      }
    }
    void loadCounts();
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  const refresh = useCallback(() => setRefreshToken((t) => t + 1), []);

  function handleTabChange(next: QueueTab) {
    setTab(next);
    setPage(1);
  }

  async function loadReconciliationPreflights() {
    setReconciliationLoading(true);
    setReconciliationError(null);
    setReconciliationResult(null);
    try {
      const [sameAsCurrent, directory, verifiedHosted] = await Promise.all([
        previewSameAsCurrentReconciliation(),
        previewDirectoryReconciliation(),
        previewVerifiedHostedWebsiteReconciliation(),
      ]);
      setSameAsCurrentPreflight(sameAsCurrent);
      setDirectoryPreflight(directory);
      setVerifiedHostedPreflight(verifiedHosted);
    } catch (err) {
      setReconciliationError(err instanceof ApiError ? err.message : "Kunde inte hämta reconciliation-underlag.");
    } finally {
      setReconciliationLoading(false);
    }
  }

  async function handleReconcileSameAsCurrent() {
    setReconciliationLoading(true);
    setReconciliationError(null);
    try {
      const result = await reconcileSameAsCurrent();
      setReconciliationResult({ kind: "SAME_AS_CURRENT", result });
      setSameAsCurrentPreflight(null);
      refresh();
    } catch (err) {
      setReconciliationError(err instanceof ApiError ? err.message : "Reconciliation misslyckades.");
    } finally {
      setReconciliationLoading(false);
    }
  }

  async function handleReconcileDirectory() {
    setReconciliationLoading(true);
    setReconciliationError(null);
    try {
      const result = await reconcileDirectory();
      setReconciliationResult({ kind: "DIRECTORY", result });
      setDirectoryPreflight(null);
      refresh();
    } catch (err) {
      setReconciliationError(err instanceof ApiError ? err.message : "Reconciliation misslyckades.");
    } finally {
      setReconciliationLoading(false);
    }
  }

  async function handleReconcileVerifiedHosted() {
    setReconciliationLoading(true);
    setReconciliationError(null);
    try {
      const result = await reconcileVerifiedHostedWebsites();
      setReconciliationResult({ kind: "VERIFIED_HOSTED", result });
      setVerifiedHostedPreflight(null);
      refresh();
    } catch (err) {
      setReconciliationError(err instanceof ApiError ? err.message : "Reconciliation misslyckades.");
    } finally {
      setReconciliationLoading(false);
    }
  }

  function resetFiltersPage() {
    setPage(1);
  }

  async function openDetail(candidateId: string) {
    if (expandedId === candidateId) {
      setExpandedId(null);
      setDetail(null);
      return;
    }
    setExpandedId(candidateId);
    setDetail(null);
    setDetailError(null);
    setActionError(null);
    setConfirmingReplace(false);
    setRejecting(false);
    setDeepRescoreReport(null);
    setDeepRescoreError(null);
    setDetailLoading(true);
    try {
      const d = await fetchWebsiteReviewDetail(candidateId);
      setDetail(d);
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : "Kunde inte hämta detaljer.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleApply(candidateId: string, replace: boolean) {
    setActionBusy(true);
    setActionError(null);
    try {
      await applyWebsiteCandidate(candidateId, { replace });
      setExpandedId(null);
      setDetail(null);
      refresh();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Apply misslyckades.");
    } finally {
      setActionBusy(false);
      setConfirmingReplace(false);
    }
  }

  async function handleReject(candidateId: string) {
    setActionBusy(true);
    setActionError(null);
    try {
      await rejectWebsiteCandidate(candidateId, rejectReason || undefined);
      setExpandedId(null);
      setDetail(null);
      setRejectReason("");
      refresh();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Avvisning misslyckades.");
    } finally {
      setActionBusy(false);
      setRejecting(false);
    }
  }

  async function handleKeepCurrent(candidateId: string) {
    setActionBusy(true);
    setActionError(null);
    try {
      await keepCurrentWebsite(candidateId);
      setExpandedId(null);
      setDetail(null);
      refresh();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Kunde inte behålla nuvarande webbplats.");
    } finally {
      setActionBusy(false);
    }
  }

  async function handleDeepRescore(candidateId: string) {
    setDeepRescoreLoading(true);
    setDeepRescoreError(null);
    try {
      const report = await deepRescoreWebsiteCandidate(candidateId);
      setDeepRescoreReport(report);
    } catch (err) {
      setDeepRescoreError(err instanceof ApiError ? err.message : "Fördjupad kontroll misslyckades.");
    } finally {
      setDeepRescoreLoading(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="text-xl font-semibold text-slate-900">Webbplatsgranskning</h1>
      <p className="mt-1 text-sm text-slate-500">
        Granska föreslagna officiella webbplatser innan de appliceras som en förenings <code>Brf.website</code>. Kataloger/mäklarsajter kan aldrig appliceras.
      </p>

      {/* BRF-072A DEL 17/18: fasta flikar med räknare - ersätter den tidigare
          råa statusdropdownen. "Väntar på granskning" visar efter reconciliation
          ENDAST riktiga reviewärenden (+ eventuella LEGACY_CONFLICT-fall). */}
      <div className="mt-4 flex flex-wrap gap-2">
        {TAB_ORDER.map((t) => (
          <button
            key={t}
            onClick={() => handleTabChange(t)}
            className={`rounded-full border px-3 py-1.5 text-sm font-medium ${
              tab === t
                ? "border-blue-500 bg-blue-50 text-blue-700"
                : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {tabLabel(t, counts)}
          </button>
        ))}
      </div>

      {/* BRF-072A DEL 7-9/13-14: hopfällbar adminpanel - read-only preflight
          FÖRST, en separat, explicit apply-knapp. Rör aldrig Brf.website. */}
      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 text-sm">
        <button
          onClick={() => {
            const opening = !reconciliationOpen;
            setReconciliationOpen(opening);
            if (opening && !sameAsCurrentPreflight && !directoryPreflight) {
              void loadReconciliationPreflights();
            }
          }}
          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-600"
        >
          <span>Underhåll: reconciliation av historiska SAME_AS_CURRENT/katalog-kandidater</span>
          <span>{reconciliationOpen ? "▲" : "▼"}</span>
        </button>
        {reconciliationOpen && (
          <div className="border-t border-slate-200 px-3 py-3">
            {reconciliationLoading && <p className="text-xs text-slate-500">Laddar…</p>}
            {reconciliationError && <p className="text-xs text-red-700">{reconciliationError}</p>}
            {reconciliationResult && (
              <p className="mb-2 rounded-md bg-green-50 px-2 py-1 text-xs text-green-800">
                {reconciliationResult.kind === "SAME_AS_CURRENT"
                  ? "Redan registrerad-reconciliation"
                  : reconciliationResult.kind === "DIRECTORY"
                    ? "Katalog-reconciliation"
                    : "Verifierad HSB-sida-reconciliation"}
                : {reconciliationResult.result.reconciled} rader uppdaterade, {reconciliationResult.result.skipped} hoppade över (redan ändrade av annan process).
              </p>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">SAME_AS_CURRENT (kandidatens URL = Brf.website)</span>
                  <button
                    disabled={reconciliationLoading || !sameAsCurrentPreflight || sameAsCurrentPreflight.total === 0}
                    onClick={handleReconcileSameAsCurrent}
                    className="rounded-lg bg-teal-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Reconcilera {sameAsCurrentPreflight ? `(${sameAsCurrentPreflight.total})` : ""}
                  </button>
                </div>
                {sameAsCurrentPreflight && (
                  <ul className="mt-1 max-h-32 overflow-y-auto text-xs text-slate-500">
                    {sameAsCurrentPreflight.items.length === 0 && <li>Inga kandidater att reconcilera.</li>}
                    {sameAsCurrentPreflight.items.map((i) => (
                      <li key={i.candidateId}>
                        {i.brfName} — {i.candidateUrl}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">DIRECTORY (känd katalog/aggregator)</span>
                  <button
                    disabled={reconciliationLoading || !directoryPreflight || directoryPreflight.total === 0}
                    onClick={handleReconcileDirectory}
                    className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Avvisa {directoryPreflight ? `(${directoryPreflight.total})` : ""}
                  </button>
                </div>
                {directoryPreflight && (
                  <ul className="mt-1 max-h-32 overflow-y-auto text-xs text-slate-500">
                    {directoryPreflight.items.length === 0 && <li>Inga kandidater att avvisa.</li>}
                    {directoryPreflight.items.map((i) => (
                      <li key={i.candidateId}>
                        {i.brfName} — {i.domain}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">OFFICIAL_HOSTED (verifierad HSB-sida, BRF-072B)</span>
                  <button
                    disabled={reconciliationLoading || !verifiedHostedPreflight || verifiedHostedPreflight.total === 0}
                    onClick={handleReconcileVerifiedHosted}
                    className="rounded-lg bg-teal-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Reconcilera {verifiedHostedPreflight ? `(${verifiedHostedPreflight.total})` : ""}
                  </button>
                </div>
                {verifiedHostedPreflight && (
                  <ul className="mt-1 max-h-32 overflow-y-auto text-xs text-slate-500">
                    {verifiedHostedPreflight.items.length === 0 && <li>Inga kandidater att reconcilera.</li>}
                    {verifiedHostedPreflight.items.map((i) => (
                      <li key={i.candidateId}>
                        {i.brfName} — {i.candidateUrl}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Confidence</span>
          <select
            value={identityConfidence}
            onChange={(e) => {
              setIdentityConfidence(e.target.value as IdentityConfidence | "");
              resetFiltersPage();
            }}
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          >
            <option value="">Alla</option>
            {IDENTITY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {IDENTITY_CONFIDENCE_LABELS[c]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Kommun</span>
          <input
            value={municipality}
            onChange={(e) => {
              setMunicipality(e.target.value);
              resetFiltersPage();
            }}
            placeholder="t.ex. Göteborg"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Nuvarande webbplats</span>
          <select
            value={websiteState}
            onChange={(e) => {
              setWebsiteState(e.target.value as "" | "NULL" | "SET");
              resetFiltersPage();
            }}
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          >
            <option value="">Alla</option>
            <option value="NULL">Saknas</option>
            <option value="SET">Redan satt</option>
          </select>
        </label>

      </div>

      {error && <div className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">BRF</th>
              <th className="px-3 py-2 font-medium">Kommun</th>
              <th className="px-3 py-2 font-medium">Nuvarande</th>
              <th className="px-3 py-2 font-medium">Föreslagen</th>
              <th className="px-3 py-2 font-medium">Confidence</th>
              <th className="px-3 py-2 font-medium">Källa</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Rekommendation</th>
              <th className="px-3 py-2 font-medium"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <Fragment key={item.candidateId}>
                <tr className="hover:bg-slate-50">
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-800">{item.brfName}</div>
                    <div className="text-xs text-slate-400">{item.organisationNumber ?? "–"}</div>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{item.municipality ?? "–"}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {item.currentWebsite ? (
                      <a href={item.currentWebsite} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                        {new URL(item.currentWebsite).hostname}
                      </a>
                    ) : (
                      <span className="text-slate-400">Saknas</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <a href={item.candidateUrl} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                      {item.candidateHostname}
                    </a>
                  </td>
                  <td className="px-3 py-2">
                    <IdentityConfidenceBadge confidence={item.identityConfidence} />
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{DISCOVERY_METHOD_LABELS[item.discoveryMethod] ?? item.discoveryMethod}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-col items-start gap-1">
                      <ExternalSourceCandidateStatusBadge status={item.status} />
                      <ClassificationBadge classification={item.classification} />
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <RecommendationBadge recommendation={item.recommendation} />
                  </td>
                  <td className="px-3 py-2">
                    <button
                      onClick={() => openDetail(item.candidateId)}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50"
                    >
                      {expandedId === item.candidateId ? "Stäng" : "Granska"}
                    </button>
                  </td>
                </tr>
                {expandedId === item.candidateId && (
                  <tr>
                    <td colSpan={9} className="bg-slate-50 px-4 py-4">
                      {detailLoading && <div className="text-sm text-slate-500">Kör en riktig omvärdering och hälsokontroll…</div>}
                      {detailError && <div className="text-sm text-red-700">{detailError}</div>}
                      {detail && detail.candidateId === item.candidateId && (
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                          <div>
                            <div className="text-xs font-semibold uppercase text-slate-400">Förening</div>
                            <div className="mt-1 text-sm">{detail.brf.name}</div>
                            <div className="text-xs text-slate-500">{detail.brf.organisationNumber ?? "org.nr okänt"}</div>
                            <div className="text-xs text-slate-500">{detail.brf.correspondenceStreet ?? ""}</div>
                            <div className="text-xs text-slate-500">{detail.brf.municipality ?? ""}</div>
                          </div>
                          <div>
                            <div className="text-xs font-semibold uppercase text-slate-400">Kandidat</div>
                            <div className="mt-1 text-sm">
                              <a href={detail.candidate.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                                {detail.candidate.url}
                              </a>
                            </div>
                            <div className="text-xs text-slate-500">Källa: {DISCOVERY_METHOD_LABELS[detail.candidate.discoveryMethod] ?? detail.candidate.discoveryMethod}</div>
                            <div className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                              Kandidatens hälsa: <HealthBadge health={detail.candidateHealth} />
                            </div>
                            {detail.candidate.notes && <div className="mt-1 text-xs text-slate-400">{detail.candidate.notes}</div>}
                          </div>
                          <div>
                            <div className="text-xs font-semibold uppercase text-slate-400">Identitetsbevis</div>
                            <div className="mt-1 flex items-center gap-2 text-xs">
                              Ursprunglig: <IdentityConfidenceBadge confidence={detail.originalConfidence} />
                            </div>
                            {detail.currentConfidence && (
                              <div className="mt-1 flex items-center gap-2 text-xs">
                                Aktuell (nyss omvärderad): <IdentityConfidenceBadge confidence={detail.currentConfidence} />
                              </div>
                            )}
                            {detail.currentEvidenceTypes.length > 0 && (
                              <ul className="mt-1 list-inside list-disc text-xs text-slate-500">
                                {detail.currentEvidenceTypes.map((t) => (
                                  <li key={t}>{t}</li>
                                ))}
                              </ul>
                            )}
                            {detail.missingForApprove.length > 0 && (
                              <div className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
                                <div className="font-medium">Saknas för godkännande:</div>
                                <ul className="mt-0.5 list-inside list-disc">
                                  {detail.missingForApprove.map((m) => (
                                    <li key={m}>{m}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>

                          <div className="md:col-span-3 border-t border-slate-200 pt-3">
                            <div className="flex items-center gap-2 text-sm">
                              <span className="font-medium">Rekommendation:</span>
                              <RecommendationBadge recommendation={detail.recommendation} />
                              <span className="text-xs text-slate-500">{detail.recommendationReason}</span>
                            </div>

                            {detail.brf.website && detail.brf.website !== detail.candidate.url && (
                              <div className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
                                <div>
                                  <strong>Nuvarande:</strong> {detail.brf.website} <HealthBadge health={detail.currentWebsiteHealth} />
                                </div>
                                <div>
                                  <strong>Kandidat:</strong> {detail.candidate.url}
                                </div>
                                <div className="mt-1">En redan satt webbplats ersätts ALDRIG tyst - välj explicit nedan.</div>
                              </div>
                            )}

                            {actionError && <div className="mt-2 text-sm text-red-700">{actionError}</div>}

                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              {detail.candidate.isDirectoryHost ? (
                                <span className="text-xs text-red-600">Katalog-/aggregatordomän - kan aldrig appliceras.</span>
                              ) : detail.brf.website && detail.brf.website !== detail.candidate.url ? (
                                confirmingReplace ? (
                                  <>
                                    <span className="text-xs text-slate-600">Ersätt nuvarande webbplats?</span>
                                    <button
                                      disabled={actionBusy}
                                      onClick={() => handleApply(detail.candidateId, true)}
                                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                                    >
                                      Bekräfta Replace
                                    </button>
                                    <button
                                      onClick={() => setConfirmingReplace(false)}
                                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                                    >
                                      Avbryt
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    disabled={actionBusy}
                                    onClick={() => setConfirmingReplace(true)}
                                    className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                                  >
                                    Replace…
                                  </button>
                                )
                              ) : (
                                <button
                                  disabled={actionBusy}
                                  onClick={() => handleApply(detail.candidateId, false)}
                                  className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
                                >
                                  Godkänn
                                </button>
                              )}

                              {detail.brf.website && (
                                <button
                                  disabled={actionBusy}
                                  onClick={() => handleKeepCurrent(detail.candidateId)}
                                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs hover:bg-slate-50 disabled:opacity-50"
                                >
                                  Behåll nuvarande
                                </button>
                              )}

                              {rejecting ? (
                                <>
                                  <input
                                    value={rejectReason}
                                    onChange={(e) => setRejectReason(e.target.value)}
                                    placeholder="Anledning (valfritt)"
                                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                                  />
                                  <button
                                    disabled={actionBusy}
                                    onClick={() => handleReject(detail.candidateId)}
                                    className="rounded-lg bg-slate-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                                  >
                                    Bekräfta avvisning
                                  </button>
                                </>
                              ) : (
                                <button
                                  disabled={actionBusy}
                                  onClick={() => setRejecting(true)}
                                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs hover:bg-slate-50 disabled:opacity-50"
                                >
                                  Avvisa
                                </button>
                              )}
                            </div>

                            {detail.recommendation === "REVIEW" && !detail.candidate.isDirectoryHost && (
                              <div className="mt-4 border-t border-slate-200 pt-3">
                                <button
                                  disabled={deepRescoreLoading}
                                  onClick={() => handleDeepRescore(detail.candidateId)}
                                  className="rounded-lg border border-blue-400 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                                >
                                  {deepRescoreLoading ? "Kontrollerar upp till 3 sidor…" : "Fördjupad kontroll"}
                                </button>
                                {deepRescoreError && <div className="mt-2 text-xs text-red-700">{deepRescoreError}</div>}
                                {deepRescoreReport && deepRescoreReport.candidateId === detail.candidateId && (
                                  <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs">
                                    <div className="flex flex-wrap items-center gap-3">
                                      <span>ORIGINAL: <IdentityConfidenceBadge confidence={deepRescoreReport.originalConfidence} /></span>
                                      <span>
                                        CURRENT (1 sida):{" "}
                                        {deepRescoreReport.currentSinglePage.confidence ? (
                                          <IdentityConfidenceBadge confidence={deepRescoreReport.currentSinglePage.confidence} />
                                        ) : (
                                          "–"
                                        )}
                                      </span>
                                      <span>
                                        DEEP REVIEW (max 3 sidor):{" "}
                                        {deepRescoreReport.deepReview.deepConfidence ? (
                                          <IdentityConfidenceBadge confidence={deepRescoreReport.deepReview.deepConfidence} />
                                        ) : (
                                          "–"
                                        )}
                                      </span>
                                      <RecommendationBadge recommendation={deepRescoreReport.deepReview.recommendation} />
                                    </div>
                                    <div className="mt-1 text-slate-500">{deepRescoreReport.deepReview.recommendationReason}</div>
                                    <div className="mt-2">
                                      <div className="font-medium text-slate-600">
                                        {deepRescoreReport.deepReview.pagesChecked.length} sida(or) kontrollerade:
                                      </div>
                                      <ul className="mt-1 space-y-1">
                                        {deepRescoreReport.deepReview.pagesChecked.map((p) => (
                                          <li key={p.url}>
                                            <a href={p.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                                              {p.url}
                                            </a>{" "}
                                            — {p.status}
                                            {p.evidenceTypes.length > 0 && ` (${p.evidenceTypes.join(", ")})`}
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                    <div className="mt-1 text-slate-400">
                                      {deepRescoreReport.deepReview.requestCount} nätverksanrop, {deepRescoreReport.deepReview.durationMs} ms.
                                      Ingen apply/reject/Brf.website-ändring görs av detta.
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-3 text-xs text-slate-500">{loading ? "Laddar…" : `${total} kandidater totalt`}</div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
          <button
            onClick={() => setPage(Math.max(1, page - 1))}
            disabled={page <= 1}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Föregående
          </button>
          <span>
            Sida {page} av {totalPages}
          </span>
          <button
            onClick={() => setPage(Math.min(totalPages, page + 1))}
            disabled={page >= totalPages}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Nästa
          </button>
        </div>
      )}
    </div>
  );
}
