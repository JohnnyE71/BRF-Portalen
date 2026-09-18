"use client";

import { Fragment, useState, useEffect } from "react";
import {
  ApiError,
  PromotionPolicyResult,
  PromotionResult,
  PromotionReviewCounts,
  PromotionReviewQueueItem,
  PromotionReviewStatus,
  PromotionSource,
  fetchPromotionReviewCounts,
  fetchPromotionReviewQueue,
  promoteCandidate,
  reviewPromotionCandidate,
} from "@/lib/api";

/**
 * BRF-081 DEL 7-15: granskningskö för PROMOTION (Candidate -> Brf) - samma
 * "read-only kö + explicit åtgärdsendpoint"-mönster som /website-review
 * (lokal useState-filtrering, INGEN useSearchParams/Suspense - undviker
 * Turbopack dev-hydreringsbuggen strukturellt, se CLAUDE.md). En åtgärd här
 * skapar/länkar ALDRIG en Brf - se PromotionReviewService.review().
 */

const PAGE_SIZE = 25;

const POLICY_TABS: (PromotionPolicyResult | "ALL")[] = ["AUTO_READY", "MANUAL_REVIEW", "BLOCKED", "ALL"];

function policyTabLabel(tab: PromotionPolicyResult | "ALL", counts: PromotionReviewCounts | null): string {
  const n = (v: number | undefined) => (v === undefined ? "…" : String(v));
  switch (tab) {
    case "AUTO_READY":
      return `Redo (${n(counts?.AUTO_READY)})`;
    case "MANUAL_REVIEW":
      return `Manuell granskning (${n(counts?.MANUAL_REVIEW)})`;
    case "BLOCKED":
      return `Blockerad (${n(counts?.BLOCKED)})`;
    case "ALL":
      return `Alla (${n(counts?.total)})`;
  }
}

const POLICY_BADGE_STYLES: Record<PromotionPolicyResult, string> = {
  AUTO_READY: "bg-green-100 text-green-700",
  MANUAL_REVIEW: "bg-amber-100 text-amber-700",
  BLOCKED: "bg-red-100 text-red-700",
};
const POLICY_BADGE_LABELS: Record<PromotionPolicyResult, string> = {
  AUTO_READY: "AUTO-READY",
  MANUAL_REVIEW: "MANUELL GRANSKNING",
  BLOCKED: "BLOCKERAD",
};

function PolicyBadge({ result }: { result: PromotionPolicyResult }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${POLICY_BADGE_STYLES[result]}`}>
      {POLICY_BADGE_LABELS[result]}
    </span>
  );
}

const REVIEW_STATUS_LABELS: Record<PromotionReviewStatus, string> = {
  NOT_REVIEWED: "Ej granskad",
  APPROVE_FOR_PROMOTION: "Godkänd för promotion",
  REJECT: "Avvisad",
  KEEP_REVIEW: "Kvar i granskning",
};
const REVIEW_STATUS_STYLES: Record<PromotionReviewStatus, string> = {
  NOT_REVIEWED: "bg-slate-100 text-slate-500",
  APPROVE_FOR_PROMOTION: "bg-teal-100 text-teal-700",
  REJECT: "bg-red-100 text-red-700",
  KEEP_REVIEW: "bg-blue-100 text-blue-700",
};

function ReviewStatusBadge({ status }: { status: PromotionReviewStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${REVIEW_STATUS_STYLES[status]}`}>
      {REVIEW_STATUS_LABELS[status]}
    </span>
  );
}

/**
 * BRF-084 DEL 17/18: människoläsbara etiketter för `blockedReason` - visar
 * den DEFINITIVA orsaken tydligt (t.ex. "Verifierad som ej
 * bostadsrättsförening" istället för den råa enum-strängen "NOT_BRF").
 * Ett okänt/nytt reason-värde faller tillbaka till att visa den råa
 * strängen (aldrig tomt), se render nedan.
 */
const BLOCKED_REASON_LABELS: Record<string, string> = {
  ALREADY_REGISTERED: "Redan registrerad förening",
  INVALID_ORGNR: "Ogiltigt eller saknat organisationsnummer",
  IDENTITY_CONFLICT: "Identitetskonflikt vid Bolagsverket-uppslag",
  NOT_BRF: "Verifierad som ej bostadsrättsförening",
  BLOCKED_VERIFICATION_ERROR: "Tekniskt verifieringsfel (kan omprövas)",
  INACTIVE: "Avregistrerad hos Bolagsverket",
  WRONG_LEGAL_FORM: "Fel juridisk form",
  BLOCKED_MUNICIPALITY_MISMATCH: "Fel kommun enligt källa",
  SOURCE_CONFIRMATION_REQUIRED: "Källverifiering krävs (kan omprövas)",
  INSUFFICIENT_EVIDENCE: "Otillräcklig evidens ännu",
};

const SCB_RESULT_OPTIONS = [
  "SCB_INCLUDED_TARGET_MUNICIPALITY",
  "SCB_OTHER_MUNICIPALITY",
  "SCB_STATUS_POPULATION_EXCLUDED",
  "SCB_OTHER_FILTER_EXCLUDED",
  "SCB_NOT_PRESENT",
  "SCB_UNKNOWN",
  "SCB_NOT_YET_CHECKED",
];
const ACTIVITY_STATUS_OPTIONS = ["ACTIVE", "INACTIVE", "UNCERTAIN", "FETCH_ERROR", "IDENTITY_CONFLICT", "NOT_YET_CHECKED"];
const SOURCE_OPTIONS: PromotionSource[] = ["SCB", "SVENSKBRF", "SCB_AND_SVENSKBRF", "UNKNOWN"];

export default function PromotionReviewPage() {
  const [tab, setTab] = useState<PromotionPolicyResult | "ALL">("MANUAL_REVIEW");
  const [municipality, setMunicipality] = useState("");
  const [scbResult, setScbResult] = useState("");
  const [activityStatus, setActivityStatus] = useState("");
  const [source, setSource] = useState<PromotionSource | "">("");
  const [reviewStatus, setReviewStatus] = useState<PromotionReviewStatus | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<PromotionReviewQueueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<PromotionReviewCounts | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reviewReason, setReviewReason] = useState("");

  // BRF-082 DEL 33/34: promotion är en HELT SEPARAT handling från
  // godkännande - egen busy/error-state, kräver en explicit
  // bekräftelsedialog som visar namn/org.nr/kommun/review-beslut/policy/
  // SCB-status innan den faktiska skrivningen sker.
  const [promoteConfirmingId, setPromoteConfirmingId] = useState<string | null>(null);
  const [promoteBusy, setPromoteBusy] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [promoteResult, setPromoteResult] = useState<PromotionResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchPromotionReviewQueue({
          policyResult: tab === "ALL" ? undefined : tab,
          municipality: municipality || undefined,
          scbResult: scbResult || undefined,
          activityStatus: activityStatus || undefined,
          source: source || undefined,
          reviewStatus: reviewStatus || undefined,
          search: search || undefined,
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
  }, [tab, municipality, scbResult, activityStatus, source, reviewStatus, search, page, refreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadCounts() {
      try {
        const c = await fetchPromotionReviewCounts();
        if (!cancelled) setCounts(c);
      } catch {
        // en misslyckad räknarhämtning ska aldrig krascha sidan.
      }
    }
    void loadCounts();
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  function resetPage() {
    setPage(1);
  }

  function handleTabChange(next: PromotionPolicyResult | "ALL") {
    setTab(next);
    resetPage();
  }

  function toggleExpand(candidateId: string) {
    if (expandedId === candidateId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(candidateId);
    setActionError(null);
    setReviewReason("");
    setPromoteConfirmingId(null);
    setPromoteError(null);
    setPromoteResult(null);
  }

  async function handleReview(candidateId: string, decision: "APPROVE_FOR_PROMOTION" | "REJECT" | "KEEP_REVIEW") {
    setActionBusy(true);
    setActionError(null);
    try {
      await reviewPromotionCandidate(candidateId, decision, reviewReason || undefined);
      setExpandedId(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Granskningsbeslutet kunde inte sparas.");
    } finally {
      setActionBusy(false);
    }
  }

  function openPromoteConfirm(candidateId: string) {
    setPromoteConfirmingId(candidateId);
    setPromoteError(null);
    setPromoteResult(null);
  }

  async function handleConfirmPromote(candidateId: string) {
    setPromoteBusy(true);
    setPromoteError(null);
    try {
      const result = await promoteCandidate(candidateId);
      setPromoteResult(result);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setPromoteError(err instanceof ApiError ? err.message : "Promotion misslyckades.");
    } finally {
      setPromoteBusy(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="text-xl font-semibold text-slate-900">Promotion-granskning</h1>
      <p className="mt-1 text-sm text-slate-500">
        Vilka kandidater kan bli en riktig BRF-registrering? Ett godkännande här skapar ALDRIG en registrering direkt - det är
        endast ett granskningsbeslut som sparas för en framtida, separat promotion-åtgärd.
      </p>
      <div className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
        SCB:s referenspopulation använder egna statuskriterier (Företagsstatus/Registreringsstatus hos Skatteverket). En
        legitim BRF kan därför finnas registrerad hos Bolagsverket men ligga utanför SCB:s referenspopulation - SCB är{" "}
        <strong>inte</strong> fel, och Bolagsverket är <strong>inte</strong> fel. Se BRF-080/BRF-081.
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {POLICY_TABS.map((t) => (
          <button
            key={t}
            onClick={() => handleTabChange(t)}
            className={`rounded-full border px-3 py-1.5 text-sm font-medium ${
              tab === t ? "border-blue-500 bg-blue-50 text-blue-700" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {policyTabLabel(t, counts)}
          </button>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Kommun</span>
          <input
            value={municipality}
            onChange={(e) => {
              setMunicipality(e.target.value);
              resetPage();
            }}
            placeholder="t.ex. Göteborg"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">SCB-resultat</span>
          <select
            value={scbResult}
            onChange={(e) => {
              setScbResult(e.target.value);
              resetPage();
            }}
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          >
            <option value="">Alla</option>
            {SCB_RESULT_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Aktivitetsstatus</span>
          <select
            value={activityStatus}
            onChange={(e) => {
              setActivityStatus(e.target.value);
              resetPage();
            }}
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          >
            <option value="">Alla</option>
            {ACTIVITY_STATUS_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Källa</span>
          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value as PromotionSource | "");
              resetPage();
            }}
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          >
            <option value="">Alla</option>
            {SOURCE_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Granskningsstatus</span>
          <select
            value={reviewStatus}
            onChange={(e) => {
              setReviewStatus(e.target.value as PromotionReviewStatus | "");
              resetPage();
            }}
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          >
            <option value="">Alla</option>
            {(Object.keys(REVIEW_STATUS_LABELS) as PromotionReviewStatus[]).map((v) => (
              <option key={v} value={v}>
                {REVIEW_STATUS_LABELS[v]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Sök (namn/org.nr)</span>
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              resetPage();
            }}
            placeholder="Sök…"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
          />
        </label>
      </div>

      {error && <div className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[1000px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Namn</th>
              <th className="px-3 py-2 font-medium">Kommun</th>
              <th className="px-3 py-2 font-medium">Bolagsverket</th>
              <th className="px-3 py-2 font-medium">SCB</th>
              <th className="px-3 py-2 font-medium">Källa</th>
              <th className="px-3 py-2 font-medium">Policy</th>
              <th className="px-3 py-2 font-medium">Granskning</th>
              <th className="px-3 py-2 font-medium"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <Fragment key={item.candidateId}>
                <tr className="hover:bg-slate-50">
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-800">{item.name}</div>
                    <div className="text-xs text-slate-400">{item.organisationNumber ?? "–"}</div>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{item.municipality ?? "–"}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{item.activityStatus}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{item.scbResult}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{item.source}</td>
                  <td className="px-3 py-2">
                    <PolicyBadge result={item.policyResult} />
                  </td>
                  <td className="px-3 py-2">
                    <ReviewStatusBadge status={item.reviewDecision} />
                  </td>
                  <td className="px-3 py-2">
                    <button
                      onClick={() => toggleExpand(item.candidateId)}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50"
                    >
                      {expandedId === item.candidateId ? "Stäng" : "Granska"}
                    </button>
                  </td>
                </tr>
                {expandedId === item.candidateId && (
                  <tr>
                    <td colSpan={8} className="bg-slate-50 px-4 py-4">
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <div>
                          <div className="text-xs font-semibold uppercase text-slate-400">Varför denna klassificering?</div>
                          <ul className="mt-1 list-inside list-disc text-xs text-slate-600">
                            {item.policyReasons.map((fact) => (
                              <li key={fact.code}>{fact.label}</li>
                            ))}
                          </ul>
                          {item.blockedReason && (
                            <div className="mt-2 rounded-lg bg-red-50 px-2 py-1.5 text-xs text-red-800">
                              Blockerad:{" "}
                              <strong>
                                {BLOCKED_REASON_LABELS[item.blockedReason] ?? item.blockedReason}
                              </strong>
                            </div>
                          )}
                          {item.manualReviewReason && (
                            <div className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
                              Manuell granskning: <strong>{item.manualReviewReason}</strong> (tier: {item.manualReviewTier})
                            </div>
                          )}
                          {item.scbDetail && <div className="mt-2 text-xs text-slate-500">SCB-detalj: {item.scbDetail}</div>}
                          <div className="mt-2 text-xs text-slate-400">
                            Senaste evidens: {item.latestEvidenceAt ? new Date(item.latestEvidenceAt).toLocaleString("sv-SE") : "okänt"}
                          </div>
                          <div className="mt-1 text-xs text-slate-400">
                            Discovery-status (skild från promotion-granskning): {item.discoveryStatus}
                          </div>
                        </div>

                        <div>
                          <div className="text-xs font-semibold uppercase text-slate-400">Granskningsbeslut</div>
                          {item.reviewDecision !== "NOT_REVIEWED" && (
                            <div className="mt-1 text-xs text-slate-500">
                              Senast: <ReviewStatusBadge status={item.reviewDecision} /> {item.reviewedAt ? new Date(item.reviewedAt).toLocaleString("sv-SE") : ""}
                              {item.reviewReason && <div className="mt-1">Motivering: {item.reviewReason}</div>}
                            </div>
                          )}
                          <textarea
                            value={reviewReason}
                            onChange={(e) => setReviewReason(e.target.value)}
                            placeholder="Valfri motivering…"
                            className="mt-2 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                            rows={2}
                          />
                          {actionError && <div className="mt-1 text-xs text-red-700">{actionError}</div>}
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button
                              disabled={actionBusy}
                              onClick={() => handleReview(item.candidateId, "APPROVE_FOR_PROMOTION")}
                              className="rounded-lg bg-teal-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Godkänn för promotion
                            </button>
                            <button
                              disabled={actionBusy}
                              onClick={() => handleReview(item.candidateId, "REJECT")}
                              className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Avvisa
                            </button>
                            <button
                              disabled={actionBusy}
                              onClick={() => handleReview(item.candidateId, "KEEP_REVIEW")}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Behåll i granskning
                            </button>
                          </div>
                          <div className="mt-2 text-[11px] text-slate-400">
                            Ett godkännande skapar ALDRIG en Brf-registrering direkt - det är endast ett granskningsbeslut.
                          </div>

                          {/* BRF-082 DEL 33/34: promotion är en HELT SEPARAT
                              handling, ENDAST tillgänglig efter ett explicit
                              APPROVE_FOR_PROMOTION - aldrig en kombinerad
                              "Approve & Promote"-knapp. */}
                          {item.reviewDecision === "APPROVE_FOR_PROMOTION" && (
                            <div className="mt-3 rounded-lg border border-teal-300 bg-teal-50 p-3">
                              {promoteConfirmingId !== item.candidateId ? (
                                <button
                                  onClick={() => openPromoteConfirm(item.candidateId)}
                                  className="rounded-lg bg-teal-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-900"
                                >
                                  Promotera → skapa Brf
                                </button>
                              ) : (
                                <div>
                                  <div className="text-xs font-semibold text-teal-900">
                                    Bekräfta - detta skapar en FAKTISK, ny BRF-registrering:
                                  </div>
                                  <ul className="mt-1 text-xs text-teal-900">
                                    <li>Namn: {item.name}</li>
                                    <li>Org.nr: {item.organisationNumber}</li>
                                    <li>Kommun: {item.municipality}</li>
                                    <li>Granskningsbeslut: {item.reviewDecision}</li>
                                    <li>Policy: {item.policyResult}</li>
                                    <li>SCB-status: {item.scbResult}</li>
                                  </ul>
                                  {promoteError && <div className="mt-1 text-xs text-red-700">{promoteError}</div>}
                                  {promoteResult && (
                                    <div className="mt-1 text-xs font-medium text-teal-900">
                                      Resultat: {promoteResult.outcome}
                                      {promoteResult.brfId && ` (Brf-id: ${promoteResult.brfId})`}
                                    </div>
                                  )}
                                  {!promoteResult && (
                                    <div className="mt-2 flex gap-2">
                                      <button
                                        disabled={promoteBusy}
                                        onClick={() => handleConfirmPromote(item.candidateId)}
                                        className="rounded-lg bg-teal-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-40"
                                      >
                                        {promoteBusy ? "Promoterar…" : "Ja, skapa Brf"}
                                      </button>
                                      <button
                                        disabled={promoteBusy}
                                        onClick={() => setPromoteConfirmingId(null)}
                                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                      >
                                        Avbryt
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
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
