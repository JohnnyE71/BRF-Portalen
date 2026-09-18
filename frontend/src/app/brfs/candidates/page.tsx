"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import {
  ApiError,
  BRF_CANDIDATE_STATUS_LABELS,
  BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS,
  BRF_POPULATION_SOURCE_LABELS,
  BULK_APPROVAL_BLOCK_REASON_LABELS,
  BatchApproveItemResult,
  BatchPromoteItemResult,
  Brf,
  BrfCandidate,
  BrfCandidateSortField,
  BrfCandidateStatus,
  BrfCandidateSummary,
  BrfCandidateVerificationOutcome,
  BulkEligibilitySummary,
  IDENTITY_CONFIDENCE_LABELS,
  IdentityConfidence,
  SortOrder,
  approveBrfCandidate,
  batchApproveBrfCandidates,
  batchPromoteBrfCandidates,
  fetchBrfCandidates,
  fetchBrfCandidatesSummary,
  fetchBrfs,
  fetchBulkEligibility,
  fetchScbPreviewRun,
  markBrfCandidateDuplicate,
  promoteBrfCandidate,
  rejectBrfCandidate,
  startBulkApproval,
  startScbPreview,
} from "@/lib/api";
import { IdentityConfidenceBadge } from "@/components/IdentityConfidenceBadge";
import { NameConflictBadge, VerificationOutcomeBadge } from "@/components/VerificationOutcomeBadge";
import { BulkApprovalPanel } from "@/components/BulkApprovalPanel";

const PAGE_SIZE = 25;
const STATUS_OPTIONS: BrfCandidateStatus[] = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "DUPLICATE",
  "IMPORTED",
  "IDENTITY_CONFLICT",
  "NOT_BRF",
];
const IDENTITY_OPTIONS: IdentityConfidence[] = ["VERY_HIGH", "HIGH", "MEDIUM", "LOW", "CONFLICT"];
// BRF-019G §4: verifieringsutfall som eget filter, samma ordning som
// BolagsverketCandidateVerificationService klassificerar i.
const VERIFICATION_OUTCOME_OPTIONS: BrfCandidateVerificationOutcome[] = [
  "VERIFIED_BRF",
  "NOT_BRF",
  "NOT_FOUND",
  "IDENTITY_CONFLICT",
  "LOOKUP_ERROR",
  "NOT_VERIFIABLE",
];
const BASE_PATH = "/brfs/candidates";

// BRF-019G §5: prioriteringssignal för mänsklig granskning - INGEN
// automatisk godkännande-/avvisningslogik, bara en visuell ledtråd om VAD
// som bör granskas i vilken ordning. "attention" täcker allt som antingen
// Bolagsverket inte kunde bekräfta rakt av, ELLER som har en flaggad
// namnkonflikt, ELLER som redan är en identitetskonflikt mot ett befintligt
// register. "excluded" (NOT_BRF) är inte en normal granskningskandidat.
type PriorityTier = "attention" | "normal" | "excluded";

function getPriorityTier(c: BrfCandidate): PriorityTier {
  if (c.candidateStatus === "NOT_BRF") return "excluded";
  if (
    c.candidateStatus === "IDENTITY_CONFLICT" ||
    c.nameConflict ||
    c.verificationOutcome === "NOT_VERIFIABLE" ||
    c.verificationOutcome === "NOT_FOUND" ||
    c.verificationOutcome === "LOOKUP_ERROR" ||
    c.verificationOutcome === "IDENTITY_CONFLICT"
  ) {
    return "attention";
  }
  return "normal";
}

const PRIORITY_ROW_STYLES: Record<PriorityTier, string> = {
  attention: "border-l-4 border-l-amber-500",
  excluded: "border-l-4 border-l-stone-300",
  normal: "border-l-4 border-l-transparent",
};

const STATUS_STYLES: Record<BrfCandidateStatus, string> = {
  PENDING: "bg-amber-100 text-amber-700",
  APPROVED: "bg-blue-100 text-blue-700",
  REJECTED: "bg-slate-200 text-slate-600",
  DUPLICATE: "bg-slate-200 text-slate-600",
  IMPORTED: "bg-green-100 text-green-700",
  IDENTITY_CONFLICT: "bg-red-100 text-red-700",
  // BRF-019E: en Bolagsverket-avvisad observation - bevarad men ALDRIG en
  // normal granskningskandidat, egen (neutral, ej röd) färg för att skilja
  // den från en genuin identitetskonflikt.
  NOT_BRF: "bg-stone-200 text-stone-600",
};

function StatusBadge({ status }: { status: BrfCandidateStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
      {BRF_CANDIDATE_STATUS_LABELS[status]}
    </span>
  );
}

// BRF-052 DEL 5: den AUKTORITATIVA källbeskrivningen - byggd på
// scbObservedAt/svenskBrfObservedAt (satta av upsertFromMatch, aldrig
// sample-begränsade, se schema.prisma-kommentaren på BrfCandidate). Visar
// ALDRIG SvenskBRF som enda källa om kandidaten faktiskt kommer från SCB -
// och visar uttryckligen "SCB: Ingen träff" bara när vi VET att SCB-passet
// i SAMMA kombinerade körning faktiskt kördes (discoveredInRun.source ===
// SCB_AND_SVENSKBRF) - aldrig en gissning för äldre, rena SvenskBRF-körningar
// där SCB aldrig ens försöktes.
function describeCandidateSource(candidate: BrfCandidate): { primary: string; secondary: string | null } | null {
  const { scbObservedAt, svenskBrfObservedAt, discoveredInRun } = candidate;
  if (scbObservedAt && svenskBrfObservedAt) {
    return { primary: "Primär källa: SCB", secondary: "Även hittad hos: SvenskBRF" };
  }
  if (scbObservedAt) {
    return { primary: "Källa: SCB", secondary: null };
  }
  if (svenskBrfObservedAt) {
    const scbAlsoRan = discoveredInRun?.source === "SCB_AND_SVENSKBRF";
    return {
      primary: "Källa: SvenskBRF",
      secondary: scbAlsoRan ? "SCB: Ingen träff i kommunpopulationen" : null,
    };
  }
  return null;
}

// BRF-024B DEL 2: flera källor (SCB Företagsregister/SvenskBRF) kan ha
// observerat samma organisationsnummer utan att det skapar en dubblett-
// kandidat (BRF-024A:s cross-provider-dedupe) - visas som separata badges,
// aldrig sammanslagna till en enda text.
function SourceBadges({ candidate }: { candidate: BrfCandidate }) {
  const described = describeCandidateSource(candidate);
  if (described) {
    return (
      <div className="text-[11px]">
        <p className="font-medium text-slate-700">{described.primary}</p>
        {described.secondary && <p className="text-slate-500">{described.secondary}</p>}
      </div>
    );
  }
  // Fallback för kandidater från INNAN denna sprint (scbObservedAt/
  // svenskBrfObservedAt aldrig satta) - samma sample-baserade visning som
  // tidigare, aldrig borttagen.
  const sources = candidate.sourceObservations.map((o) => o.source);
  if (sources.length === 0) {
    return (
      <span className="text-slate-500">
        {candidate.discoveredInRun ? BRF_POPULATION_SOURCE_LABELS[candidate.discoveredInRun.source] : "–"}
      </span>
    );
  }
  return (
    <div className="flex flex-wrap gap-1">
      {sources.map((s) => (
        <span key={s} className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
          {BRF_POPULATION_SOURCE_LABELS[s]}
        </span>
      ))}
    </div>
  );
}

// BRF-024B DEL 22: en riskflagga - visar ATT en avvikelse finns, ändrar
// ALDRIG status automatiskt. `SOURCE_DATA_CONFLICT`/faktiska avvikelser
// (allt utom "ingen kontroll gjord ännu") flaggas.
function DiscrepancyFlag({ candidate }: { candidate: BrfCandidate }) {
  if (!candidate.discrepancyCheck) return null;
  return (
    <span
      className="mt-0.5 inline-block whitespace-nowrap rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700"
      title={candidate.discrepancyCheck.detail}
    >
      ⚠ Kontrollera innan godkännande — {candidate.discrepancyCheck.reason}
    </span>
  );
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/** Inline mini-sök för att länka en kandidat som DUPLICATE mot en befintlig BRF (§34). */
function DuplicateLinker({
  onConfirm,
  onCancel,
  busy,
}: {
  onConfirm: (brfId: string) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Brf[]>([]);
  const [selected, setSelected] = useState<Brf | null>(null);

  useEffect(() => {
    const timeout = setTimeout(() => {
      if (query.trim().length < 2) {
        setResults([]);
        return;
      }
      fetchBrfs({ search: query.trim(), page: 1, pageSize: 8 })
        .then((res) => setResults(res.items))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(timeout);
  }, [query]);

  return (
    <div className="mt-1.5 w-64 rounded-lg border border-slate-300 bg-white p-2 shadow-sm">
      {!selected ? (
        <>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Sök BRF-namn…"
            className="mb-1.5 w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
            autoFocus
          />
          {results.length > 0 && (
            <ul className="mb-1.5 max-h-32 space-y-0.5 overflow-y-auto">
              {results.map((b) => (
                <li key={b.id}>
                  <button
                    onClick={() => setSelected(b)}
                    className="w-full truncate rounded px-1.5 py-1 text-left text-xs text-slate-700 hover:bg-slate-100"
                    title={b.name}
                  >
                    {b.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="mb-1.5 truncate text-xs font-medium text-slate-800" title={selected.name}>
          {selected.name}
        </p>
      )}
      <div className="flex gap-1.5">
        {selected && (
          <button
            onClick={() => onConfirm(selected.id)}
            disabled={busy}
            className="rounded-md bg-slate-700 px-2 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? "…" : "Bekräfta dubblett"}
          </button>
        )}
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Avbryt
        </button>
      </div>
    </div>
  );
}

/**
 * BRF-021A DEL 7: explicit bekräftelsedialog innan en Brf faktiskt skapas -
 * separat steg från "Godkänn" (som bara betyder att en människa bedömer
 * kandidaten som en legitim ny förening, se BrfCandidateService.approve()).
 * Visar organisationsnummer + Bolagsverkets officiella namn, inte källans
 * egen (overifierade) text.
 */
function PromoteConfirm({
  candidate,
  onConfirm,
  onCancel,
  busy,
}: {
  candidate: BrfCandidate;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const officialName = candidate.bolagsverketName ?? candidate.name;
  return (
    <div className="mt-1.5 w-64 rounded-lg border border-slate-300 bg-white p-2 shadow-sm">
      <p className="mb-1 text-xs text-slate-700">
        Lägg till <span className="font-medium">{officialName}</span> som BRF?
      </p>
      <p className="mb-1.5 text-[11px] text-slate-500">
        En ny BRF-post kommer att skapas och bli synlig under BRF:er och Översikt.
      </p>
      <p className="mb-1.5 text-[11px] text-slate-500">Organisationsnummer: {candidate.organisationNumber ?? "–"}</p>
      <div className="flex gap-1.5">
        <button
          onClick={onConfirm}
          disabled={busy}
          className="rounded-md bg-green-600 px-2 py-1 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
        >
          {busy ? "Lägger till…" : "Lägg till som BRF"}
        </button>
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Avbryt
        </button>
      </div>
    </div>
  );
}

/**
 * BRF-024B DEL 8: batch-godkännande-bekräftelse - förklarar uttryckligen
 * att detta INTE skapar en BRF och att promotion är ett separat steg
 * (DEL 5/9: ingen inferens, ingen automatisk kedja).
 */
function BatchApproveConfirm({
  count,
  onConfirm,
  onCancel,
  busy,
}: {
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  return (
    <div className="mt-2 w-full max-w-md rounded-lg border border-blue-300 bg-blue-50 p-3">
      <p className="text-sm font-medium text-blue-900">
        Du är på väg att godkänna {count} BRF-kandidat{count === 1 ? "" : "er"}.
      </p>
      <ul className="mt-1.5 list-disc pl-4 text-xs text-blue-800">
        <li>Endast kandidater som fortfarande väntar på granskning (PENDING) godkänns — övriga hoppas över.</li>
        <li>Detta skapar ännu ingen BRF.</li>
        <li>Att lägga till som BRF är ett separat steg efter godkännande.</li>
      </ul>
      <div className="mt-2 flex gap-2">
        <button
          onClick={onConfirm}
          disabled={busy}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "Godkänner…" : `Ja, godkänn ${count} kandidat${count === 1 ? "" : "er"}`}
        </button>
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Avbryt
        </button>
      </div>
    </div>
  );
}

/** BRF-024B DEL 11: promotion-bekräftelse - samma princip som PromoteConfirm ovan, fast för ett urval. */
function BatchPromoteConfirm({
  count,
  onConfirm,
  onCancel,
  busy,
}: {
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  return (
    <div className="mt-2 w-full max-w-md rounded-lg border border-green-300 bg-green-50 p-3">
      <p className="text-sm font-medium text-green-900">
        Du är på väg att lägga till {count} godkänd{count === 1 ? "" : "a"} kandidat{count === 1 ? "" : "er"} som BRF{count === 1 ? "" : "er"}.
      </p>
      <ul className="mt-1.5 list-disc pl-4 text-xs text-green-800">
        <li>BRF-rader kommer att skapas/länkas.</li>
        <li>Organisationsnummer används som primär identitetsnyckel — en befintlig BRF med samma org.nr dupliceras inte.</li>
        <li>Åtgärden påverkar portalens registrerade täckningsgrad.</li>
      </ul>
      <div className="mt-2 flex gap-2">
        <button
          onClick={onConfirm}
          disabled={busy}
          className="rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
        >
          {busy ? "Lägger till…" : `Ja, lägg till ${count} som BRF`}
        </button>
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Avbryt
        </button>
      </div>
    </div>
  );
}

function BatchApproveResultsPanel({ results, onDismiss }: { results: BatchApproveItemResult[]; onDismiss: () => void }) {
  const approved = results.filter((r) => r.outcome === "APPROVED").length;
  const skipped = results.filter((r) => r.outcome === "SKIPPED").length;
  const failed = results.filter((r) => r.outcome === "FAILED").length;
  return (
    <div className="mb-4 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-800">
          Batch-godkännande: {approved} godkända, {skipped} hoppade över, {failed} fel.
        </p>
        <button onClick={onDismiss} className="text-xs text-slate-500 hover:underline">
          Stäng
        </button>
      </div>
      <ul className="mt-2 space-y-1 text-xs">
        {results.map((r) => (
          <li key={r.candidateId} className={r.outcome === "APPROVED" ? "text-green-700" : r.outcome === "SKIPPED" ? "text-slate-500" : "text-red-600"}>
            {r.outcome} — {r.candidate?.name ?? r.candidateId} {r.reason ? `(${r.reason})` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

function BatchPromoteResultsPanel({ results, onDismiss }: { results: BatchPromoteItemResult[]; onDismiss: () => void }) {
  const created = results.filter((r) => r.outcome === "CREATED").length;
  const alreadyLinked = results.filter((r) => r.outcome === "ALREADY_EXISTS_LINKED").length;
  const skipped = results.filter((r) => r.outcome === "SKIPPED").length;
  const failed = results.filter((r) => r.outcome === "FAILED").length;
  return (
    <div className="mb-4 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-800">
          {created} nya BRF skapade, {alreadyLinked} redan existerande länkade, {skipped} hoppades över, {failed} fel.
        </p>
        <button onClick={onDismiss} className="text-xs text-slate-500 hover:underline">
          Stäng
        </button>
      </div>
      <ul className="mt-2 space-y-1 text-xs">
        {results.map((r) => (
          <li
            key={r.candidateId}
            className={
              r.outcome === "CREATED" || r.outcome === "ALREADY_EXISTS_LINKED"
                ? "text-green-700"
                : r.outcome === "SKIPPED"
                  ? "text-slate-500"
                  : "text-red-600"
            }
          >
            {r.outcome} — {r.candidate?.name ?? r.candidateId} {r.reason ? `(${r.reason})` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * BRF-054 DEL 4: förhandsgranskning innan bulk-godkännande - visar exakt
 * vad som skulle hända (källfördelning/manuell granskning kvar) INNAN
 * något skrivs. Skiljs medvetet från BatchApproveConfirm ovan - detta
 * gäller ENDAST det serverberäknade "säkra"-urvalet (aldrig kandidater en
 * människa själv lagt till manuellt).
 */
function BulkApprovalConfirm({
  eligibility,
  municipality,
  onConfirm,
  onCancel,
  busy,
}: {
  eligibility: BulkEligibilitySummary;
  municipality?: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const count = eligibility.eligibleCandidateIds.length;
  return (
    <div className="mt-2 w-full max-w-lg rounded-lg border border-blue-300 bg-blue-50 p-3">
      <p className="text-sm font-medium text-blue-900">
        Bulk-godkännande{municipality ? ` — ${municipality}` : ""}
      </p>
      <p className="mt-1 text-sm text-blue-900">
        {count} kandidat{count === 1 ? "" : "er"} kommer att godkännas och läggas till som BRF.
      </p>
      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-blue-800">
        <p>SCB: {eligibility.eligibleSourceBreakdown.scbOnly}</p>
        <p>SCB + SvenskBRF: {eligibility.eligibleSourceBreakdown.scbAndSvenskBrf}</p>
        <p>SvenskBRF + verifierad geografi: {eligibility.eligibleSourceBreakdown.svenskBrfOnly}</p>
        <p>Verifierad BRF: {count}</p>
        <p>Identitetskonflikter: 0</p>
      </div>
      {eligibility.eligibleSourceBreakdown.svenskBrfOnly > 0 && (
        <p className="mt-2 rounded border border-blue-200 bg-blue-100 px-2 py-1 text-xs text-blue-900">
          <span className="font-medium">Geografiskt verifierad:</span>{" "}
          {eligibility.eligibleSourceBreakdown.svenskBrfOnly} kandidat
          {eligibility.eligibleSourceBreakdown.svenskBrfOnly === 1 ? "" : "er"} saknar en
          SCB-observation men har en explicit, kontrollerad geografisk koppling till{" "}
          {municipality ?? "vald kommun"} — Bolagsverkets registrerade adress bekräftar kommunen
          (se BRF-055B/BRF-056), ingen gissning från postnummer eller SvenskBRF:s katalogkommun.
        </p>
      )}
      {eligibility.requiresManualReviewCount > 0 && (
        <p className="mt-2 text-xs text-amber-800">
          {eligibility.requiresManualReviewCount} annan kandidat{eligibility.requiresManualReviewCount === 1 ? "" : "a"} i det aktuella urvalet kräver fortsatt manuell granskning och påverkas inte av denna åtgärd.
        </p>
      )}
      <div className="mt-2 flex gap-2">
        <button
          onClick={onConfirm}
          disabled={busy || count === 0}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "Startar…" : `Godkänn ${count} BRF`}
        </button>
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Avbryt
        </button>
      </div>
    </div>
  );
}

export default function BrfCandidatesReviewPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <BrfCandidatesReviewInner />
    </Suspense>
  );
}

function BrfCandidatesReviewInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const status = (searchParams.get("status") as BrfCandidateStatus | null) ?? undefined;
  const municipality = searchParams.get("municipality") ?? undefined;
  const identity = (searchParams.get("identity") as IdentityConfidence | null) ?? undefined;
  const verificationOutcome =
    (searchParams.get("verificationOutcome") as BrfCandidateVerificationOutcome | null) ?? undefined;
  const nameConflictParam = searchParams.get("nameConflict");
  const nameConflict = nameConflictParam === "true" ? true : nameConflictParam === "false" ? false : undefined;
  const searchParam = searchParams.get("search") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const sortBy = (searchParams.get("sortBy") as BrfCandidateSortField | null) ?? undefined;
  const sortOrder = (searchParams.get("sortOrder") as SortOrder | null) ?? "desc";

  const [summary, setSummary] = useState<BrfCandidateSummary | null>(null);
  const [items, setItems] = useState<BrfCandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  // BRF-024B DEL 6: batch-urval - ALDRIG förvalt (tomt Set som startvärde).
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchApproveConfirming, setBatchApproveConfirming] = useState(false);
  const [batchApproving, setBatchApproving] = useState(false);
  const [batchApproveResults, setBatchApproveResults] = useState<BatchApproveItemResult[] | null>(null);
  const [batchPromoteConfirming, setBatchPromoteConfirming] = useState(false);
  const [batchPromoting, setBatchPromoting] = useState(false);
  const [batchPromoteResults, setBatchPromoteResults] = useState<BatchPromoteItemResult[] | null>(null);
  // BRF-024B DEL 15/17/18: read-only täckningsrefresh efter en lyckad
  // batch-promotion - körs i bakgrunden, misslyckas ALDRIG synligt som ett
  // promotion-fel (promotionen är redan klar när detta körs).
  const [coverageRefreshStatus, setCoverageRefreshStatus] = useState<string | null>(null);

  // BRF-054: "Markera säkra kandidater" / "Godkänn alla säkra" - HELT
  // separat state/urval från den befintliga manuella batch-UI:n ovan
  // (selectedIds), för att aldrig blanda ihop det 50-kandidat-tak-begränsade
  // synkrona flödet med det serverberäknade, asynkrona bulk-säkra-flödet.
  const [bulkEligibility, setBulkEligibility] = useState<BulkEligibilitySummary | null>(null);
  const [bulkEligibilityLoading, setBulkEligibilityLoading] = useState(false);
  const [bulkApprovalConfirming, setBulkApprovalConfirming] = useState(false);
  const [bulkApprovalStarting, setBulkApprovalStarting] = useState(false);
  const [bulkApprovalError, setBulkApprovalError] = useState<string | null>(null);
  const [bulkRunRefreshSignal, setBulkRunRefreshSignal] = useState(0);

  const [searchInput, setSearchInput] = useState(searchParam);

  useEffect(() => {
    const timeout = setTimeout(() => {
      if (searchInput !== searchParam) {
        const params = new URLSearchParams(searchParams.toString());
        if (searchInput) params.set("search", searchInput);
        else params.delete("search");
        params.delete("page");
        router.replace(`${BASE_PATH}?${params.toString()}`);
      }
    }, 300);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const setParam = useCallback(
    (key: string, value: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value) params.set(key, value);
      else params.delete(key);
      params.delete("page");
      router.push(`${BASE_PATH}?${params.toString()}`);
    },
    [router, searchParams],
  );

  function setPage(p: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (p > 1) params.set("page", String(p));
    else params.delete("page");
    router.push(`${BASE_PATH}?${params.toString()}`);
  }

  function handleSort(field: BrfCandidateSortField) {
    const params = new URLSearchParams(searchParams.toString());
    if (sortBy === field) {
      params.set("sortOrder", sortOrder === "asc" ? "desc" : "asc");
    } else {
      params.set("sortBy", field);
      params.set("sortOrder", field === "discoveredAt" ? "desc" : "asc");
    }
    params.delete("page");
    router.push(`${BASE_PATH}?${params.toString()}`);
  }

  useEffect(() => {
    let cancelled = false;
    fetchBrfCandidatesSummary()
      .then((s) => {
        if (!cancelled) setSummary(s);
      })
      .catch(() => {
        if (!cancelled) setSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchBrfCandidates({
          status,
          municipality,
          identityConfidence: identity,
          verificationOutcome,
          nameConflict,
          search: searchParam || undefined,
          page,
          pageSize: PAGE_SIZE,
          sortBy,
          sortOrder,
        });
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta BRF-kandidater.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [
    status,
    municipality,
    identity,
    verificationOutcome,
    nameConflict,
    searchParam,
    page,
    sortBy,
    sortOrder,
    refreshToken,
  ]);

  async function handleApprove(candidate: BrfCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await approveBrfCandidate(candidate.id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Godkännande misslyckades." });
    } finally {
      setBusyId(null);
    }
  }

  function startReject(id: string) {
    setRejectingId(id);
    setRejectReason("");
    setRowError(null);
  }

  async function confirmReject(candidate: BrfCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await rejectBrfCandidate(candidate.id, rejectReason.trim() || undefined);
      setRejectingId(null);
      setRejectReason("");
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Avvisning misslyckades." });
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDuplicate(candidate: BrfCandidate, linkedBrfId: string) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await markBrfCandidateDuplicate(candidate.id, linkedBrfId);
      setDuplicatingId(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Kunde inte markera dubblett." });
    } finally {
      setBusyId(null);
    }
  }

  async function confirmPromote(candidate: BrfCandidate) {
    setBusyId(candidate.id);
    setRowError(null);
    try {
      await promoteBrfCandidate(candidate.id);
      setPromotingId(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setRowError({ id: candidate.id, message: err instanceof ApiError ? err.message : "Kunde inte lägga till som BRF." });
    } finally {
      setBusyId(null);
    }
  }

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setBatchApproveConfirming(false);
    setBatchPromoteConfirming(false);
  }

  // BRF-024B DEL 7: server-sidig omvalidering per kandidat (se
  // BrfCandidateService.batchApprove()) - denna funktion litar aldrig på
  // att urvalet faktiskt är godkännbart, den bara SKICKAR urvalet.
  async function handleBatchApprove() {
    if (selectedIds.size === 0) return;
    setBatchApproving(true);
    try {
      const results = await batchApproveBrfCandidates([...selectedIds]);
      setBatchApproveResults(results);
      setBatchApproveConfirming(false);
      setSelectedIds(new Set());
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Batch-godkännandet misslyckades.");
    } finally {
      setBatchApproving(false);
    }
  }

  // BRF-024B DEL 10/17/18: batch-promotion via den kontrollerade wrappern,
  // sedan (DEL 17) en automatisk, read-only täckningsrefresh per berörd
  // kommun - en misslyckad refresh rullar ALDRIG tillbaka eller döljer att
  // promotionen lyckades (DEL 18).
  async function handleBatchPromote() {
    if (selectedIds.size === 0) return;
    setBatchPromoting(true);
    try {
      const candidateById = new Map(items.map((c) => [c.id, c]));
      const results = await batchPromoteBrfCandidates([...selectedIds]);
      setBatchPromoteResults(results);
      setBatchPromoteConfirming(false);
      setSelectedIds(new Set());
      setRefreshToken((t) => t + 1);

      const affectedMunicipalities = new Set<string>();
      for (const r of results) {
        if (r.outcome !== "CREATED" && r.outcome !== "ALREADY_EXISTS_LINKED") continue;
        const municipality = candidateById.get(r.candidateId)?.municipality;
        if (municipality) affectedMunicipalities.add(municipality);
      }
      if (affectedMunicipalities.size > 0) {
        void refreshCoverageForMunicipalities([...affectedMunicipalities]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Batch-promotionen misslyckades.");
    } finally {
      setBatchPromoting(false);
    }
  }

  async function refreshCoverageForMunicipalities(municipalities: string[]) {
    setCoverageRefreshStatus(`Uppdaterar täckningsgrad för ${municipalities.join(", ")}…`);
    try {
      for (const municipality of municipalities) {
        const { id } = await startScbPreview(municipality);
        let run = await fetchScbPreviewRun(id);
        const deadline = Date.now() + 30000;
        while (run.status === "PENDING" || run.status === "RUNNING") {
          if (Date.now() > deadline) break;
          await new Promise((resolve) => setTimeout(resolve, 400));
          run = await fetchScbPreviewRun(id);
        }
      }
      setCoverageRefreshStatus(`Täckningsgrad uppdaterad för ${municipalities.join(", ")}.`);
    } catch {
      // DEL 18: en misslyckad refresh rör ALDRIG promotionens utfall -
      // visa bara en mjuk notis, aldrig ett fel som ser ut som ett
      // promotion-fel.
      setCoverageRefreshStatus(
        `BRF:erna lades till, men täckningsgraden kunde inte uppdateras automatiskt för ${municipalities.join(", ")}.`,
      );
    }
  }

  // BRF-054 DEL 3: beräknar eligibility över HELA det aktuella filtrerade
  // urvalet (samma filter som listan visar just nu) - markerar ALDRIG
  // förvalt, öppnar bara förhandsgranskningen. "Godkänn alla säkra i
  // kommun" återanvänder EXAKT samma funktion (kommunfiltret är redan en
  // del av `status`/`municipality` osv ovan när det är aktivt).
  async function handleMarkSafe() {
    setBulkEligibilityLoading(true);
    setBulkApprovalError(null);
    try {
      const result = await fetchBulkEligibility({
        status,
        municipality,
        identityConfidence: identity,
        verificationOutcome,
        nameConflict,
        search: searchParam || undefined,
      });
      setBulkEligibility(result);
    } catch (err) {
      setBulkApprovalError(err instanceof ApiError ? err.message : "Kunde inte beräkna säkra kandidater.");
    } finally {
      setBulkEligibilityLoading(false);
    }
  }

  // BRF-054 DEL 5/7: skickar ENDAST kandidat-ID:n - backend omvaliderar
  // varje kandidat på nytt direkt före dess faktiska godkännande/promotion
  // (se BrfCandidateService.startBulkApproval()). Frontend-eligibiliteten
  // ovan är bara en förhandsvisning.
  async function handleStartBulkApproval() {
    if (!bulkEligibility || bulkEligibility.eligibleCandidateIds.length === 0) return;
    setBulkApprovalStarting(true);
    setBulkApprovalError(null);
    try {
      await startBulkApproval(bulkEligibility.eligibleCandidateIds);
      setBulkApprovalConfirming(false);
      setBulkEligibility(null);
      setBulkRunRefreshSignal((t) => t + 1);
    } catch (err) {
      setBulkApprovalError(err instanceof ApiError ? err.message : "Bulk-godkännandet kunde inte startas.");
    } finally {
      setBulkApprovalStarting(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">BRF-kandidater — Granskning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Potentiellt nya bostadsrättsföreningar från Population Discovery. Godkännande bekräftar bara att en
          kandidat är en legitim ny förening — det skapar ALDRIG en BRF automatiskt i registret.
        </p>
        <Link href="/brfs/discovery" className="mt-2 inline-block text-xs font-medium text-blue-600 hover:underline">
          → Leta upp & lägg till BRF:er
        </Link>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STATUS_OPTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setParam("status", status === s ? null : s)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              status === s ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {BRF_CANDIDATE_STATUS_LABELS[s]} ({summary?.byStatus[s] ?? "…"})
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          value={municipality ?? ""}
          onChange={(e) => setParam("municipality", e.target.value || null)}
          placeholder="Kommun…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
        <select
          value={identity ?? ""}
          onChange={(e) => setParam("identity", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla identitetsnivåer</option>
          {IDENTITY_OPTIONS.map((i) => (
            <option key={i} value={i}>
              {IDENTITY_CONFIDENCE_LABELS[i]}
            </option>
          ))}
        </select>
        {/* BRF-019G §4: verifieringsutfall och namnkonflikt är EGNA filter,
            kombinerbara fritt med status/kommun/identitet ovan. */}
        <select
          value={verificationOutcome ?? ""}
          onChange={(e) => setParam("verificationOutcome", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla verifieringsutfall</option>
          {VERIFICATION_OUTCOME_OPTIONS.map((v) => (
            <option key={v} value={v}>
              {BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS[v]}
            </option>
          ))}
        </select>
        <select
          value={nameConflictParam ?? ""}
          onChange={(e) => setParam("nameConflict", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Namnkonflikt: alla</option>
          <option value="true">Endast namnkonflikt</option>
          <option value="false">Utan namnkonflikt</option>
        </select>
        <input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Sök namn eller org.nr…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>

      <BulkApprovalPanel refreshSignal={bulkRunRefreshSignal} onCompleted={() => setRefreshToken((t) => t + 1)} />

      {/* BRF-054 DEL 3/12: "Markera säkra kandidater" - serverberäknat,
          över HELA det aktuella filtrerade urvalet. När en kommun är vald
          fungerar samma knapp som "Godkänn alla säkra i kommun" (DEL 12) -
          ingen parallell logik behövs, urvalet ÄR redan kommunscopat. */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          onClick={handleMarkSafe}
          disabled={bulkEligibilityLoading}
          className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50"
        >
          {bulkEligibilityLoading
            ? "Beräknar…"
            : municipality
              ? `Godkänn alla säkra i ${municipality}`
              : "Markera säkra kandidater"}
        </button>
        <p className="text-xs text-slate-500">Endast kandidater som klarar samtliga serverkontroller kan bulk-godkännas.</p>
      </div>

      {bulkApprovalError && <p className="mb-3 text-sm text-red-600">{bulkApprovalError}</p>}

      {bulkEligibility && !bulkApprovalConfirming && (
        <div className="mb-4 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-slate-700">
              <strong>{bulkEligibility.eligibleCount}</strong> av {bulkEligibility.pendingCount} väntande kandidater kan bulk-godkännas
              {bulkEligibility.requiresManualReviewCount > 0 && ` (${bulkEligibility.requiresManualReviewCount} kräver manuell granskning)`}.
            </p>
            <div className="flex gap-2">
              {bulkEligibility.eligibleCount > 0 && (
                <button
                  onClick={() => setBulkApprovalConfirming(true)}
                  className="rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                >
                  Godkänn {bulkEligibility.eligibleCount} säkra
                </button>
              )}
              <button onClick={() => setBulkEligibility(null)} className="text-xs text-slate-500 hover:underline">
                Avmarkera
              </button>
            </div>
          </div>
          {Object.keys(bulkEligibility.blockReasonCounts).length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
              {(Object.entries(bulkEligibility.blockReasonCounts) as [keyof typeof bulkEligibility.blockReasonCounts, number][]).map(
                ([reason, n]) => (
                  <li key={reason}>
                    {BULK_APPROVAL_BLOCK_REASON_LABELS[reason]}: {n}
                  </li>
                ),
              )}
            </ul>
          )}
        </div>
      )}

      {bulkEligibility && bulkApprovalConfirming && (
        <BulkApprovalConfirm
          eligibility={bulkEligibility}
          municipality={municipality}
          onConfirm={handleStartBulkApproval}
          onCancel={() => setBulkApprovalConfirming(false)}
          busy={bulkApprovalStarting}
        />
      )}

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      {/* BRF-024B DEL 6/8/11: batch-åtgärdsrad - syns ENDAST vid ett
          aktivt urval (aldrig förvalt), tvåstegsbekräftelse för både
          godkännande och promotion. */}
      {selectedIds.size > 0 && (
        <div className="mb-4 rounded-lg border border-slate-300 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-slate-700">
              {selectedIds.size} kandidat{selectedIds.size === 1 ? "" : "er"} markerade
            </p>
            <button
              onClick={() => {
                setBatchApproveConfirming(true);
                setBatchPromoteConfirming(false);
              }}
              className="rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              Godkänn valda
            </button>
            <button
              onClick={() => {
                setBatchPromoteConfirming(true);
                setBatchApproveConfirming(false);
              }}
              className="rounded-md bg-green-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-green-700"
            >
              Lägg till valda som BRF
            </button>
            <button onClick={() => setSelectedIds(new Set())} className="text-xs text-slate-500 hover:underline">
              Rensa urval
            </button>
          </div>
          {batchApproveConfirming && (
            <BatchApproveConfirm
              count={selectedIds.size}
              busy={batchApproving}
              onConfirm={handleBatchApprove}
              onCancel={() => setBatchApproveConfirming(false)}
            />
          )}
          {batchPromoteConfirming && (
            <BatchPromoteConfirm
              count={selectedIds.size}
              busy={batchPromoting}
              onConfirm={handleBatchPromote}
              onCancel={() => setBatchPromoteConfirming(false)}
            />
          )}
        </div>
      )}

      {batchApproveResults && (
        <BatchApproveResultsPanel results={batchApproveResults} onDismiss={() => setBatchApproveResults(null)} />
      )}
      {batchPromoteResults && (
        <BatchPromoteResultsPanel results={batchPromoteResults} onDismiss={() => setBatchPromoteResults(null)} />
      )}
      {coverageRefreshStatus && (
        <p className="mb-4 text-xs text-slate-500">
          {coverageRefreshStatus}{" "}
          <button onClick={() => setCoverageRefreshStatus(null)} className="text-slate-400 hover:underline">
            Dölj
          </button>
        </p>
      )}

      {/* BUGGRÄTTNING (2026-08-24): tabellen använde table-layout:auto UTAN
          explicita kolumnbredder, samtidigt som BRF-namn/Adress hade
          `truncate` (=white-space:nowrap) med bara en ad hoc `max-w-[...]`
          på respektive `<td>`. I auto-layout är max-width på en enskild
          cell INTE en pålitlig hård gräns för kolumnbredden - kolumnerna
          kunde därför kollapsa/tränga ihop sig så att text från BRF/
          Org.nr/Kommun visuellt flöt samman. Fix: `table-fixed` +
          `<colgroup>` med explicita, procentuella kolumnbredder (roten till
          problemet) + kontrollerad radbrytning (break-words/whitespace-
          normal) istället för truncate på BRF-namn och adress. */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1100px] table-fixed text-left text-sm">
          <colgroup>
            <col className="w-[3%]" />
            <col className="w-[16%]" />
            <col className="w-[9%]" />
            <col className="w-[8%]" />
            <col className="w-[14%]" />
            <col className="w-[9%]" />
            <col className="w-[9%]" />
            <col className="w-[10%]" />
            <col className="w-[10%]" />
            <col className="w-[12%]" />
          </colgroup>
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Välj</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("name")}>
                BRF
              </th>
              <th className="px-3 py-2 font-medium">Org.nr</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("municipality")}>
                Kommun
              </th>
              <th className="px-3 py-2 font-medium">Adress</th>
              <th className="px-3 py-2 font-medium">Källa</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("identityConfidence")}>
                Identitet
              </th>
              <th className="px-3 py-2 font-medium">Verifiering</th>
              <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => handleSort("candidateStatus")}>
                Status
              </th>
              <th className="px-3 py-2 font-medium">Åtgärd</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!loading && !error && items.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-8 text-center text-sm text-slate-500">
                  Inga BRF-kandidater matchade filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((c) => {
                const isPreviewing = previewId === c.id;
                const priority = getPriorityTier(c);
                return (
                  <Fragment key={c.id}>
                    <tr
                      className={`align-middle transition-colors hover:bg-slate-100 ${PRIORITY_ROW_STYLES[priority]}`}
                      title={
                        priority === "attention"
                          ? "Kräver extra uppmärksamhet vid granskning"
                          : priority === "excluded"
                            ? "Ej en normal granskningskandidat (avvisad av Bolagsverket)"
                            : undefined
                      }
                    >
                      <td className="px-3 py-2 align-middle">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(c.id)}
                          onChange={() => toggleSelected(c.id)}
                          className="h-4 w-4 rounded border-slate-300"
                          aria-label={`Markera ${c.name}`}
                        />
                      </td>
                      <td className="min-w-0 px-3 py-2 align-top">
                        <button
                          onClick={() => setPreviewId((prev) => (prev === c.id ? null : c.id))}
                          className="block w-full min-w-0 text-left leading-tight font-medium break-words whitespace-normal text-blue-700 hover:underline"
                        >
                          {c.name}
                        </button>
                        <DiscrepancyFlag candidate={c} />
                      </td>
                      <td className="min-w-0 px-3 py-2 align-top whitespace-nowrap text-slate-700">
                        {c.organisationNumber ?? "–"}
                      </td>
                      <td className="min-w-0 px-3 py-2 align-top break-words whitespace-normal text-slate-700">
                        {c.municipality ?? "–"}
                      </td>
                      <td className="min-w-0 px-3 py-2 align-top leading-tight break-words whitespace-normal text-slate-600">
                        {[c.address, c.postalCode, c.city].filter(Boolean).join(", ") || "–"}
                      </td>
                      <td className="px-3 py-2 align-middle text-slate-600">
                        <SourceBadges candidate={c} />
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <IdentityConfidenceBadge confidence={c.identityConfidence} />
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <div className="flex flex-wrap items-center gap-1">
                          <VerificationOutcomeBadge outcome={c.verificationOutcome} />
                          {c.nameConflict && <NameConflictBadge />}
                        </div>
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <StatusBadge status={c.candidateStatus} />
                        {/* BRF-021A DEL 10: gör arbetsflödet Upptäckt → Bolagsverket
                            verifierad → Godkänd → BRF tillagd tydligt även för en
                            godkänd kandidat som ännu inte lagts till som BRF. */}
                        {c.candidateStatus === "APPROVED" && !c.linkedBrfId && (
                          <p className="mt-0.5 text-[11px] text-slate-500">väntar på att läggas till</p>
                        )}
                        {c.candidateStatus === "REJECTED" && c.rejectionReason && (
                          <p className="mt-0.5 max-w-[140px] truncate text-[11px] text-red-500" title={c.rejectionReason}>
                            {c.rejectionReason}
                          </p>
                        )}
                        {c.linkedBrf && (
                          <Link href={`/brf/${c.linkedBrf.id}`} className="mt-0.5 block truncate text-[11px] text-blue-600 hover:underline">
                            {c.candidateStatus === "IMPORTED" ? "Visa BRF →" : `→ ${c.linkedBrf.name}`}
                          </Link>
                        )}
                      </td>
                      <td className="px-3 py-2 align-top">
                        {c.candidateStatus === "PENDING" && rejectingId !== c.id && duplicatingId !== c.id && (
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              onClick={() => handleApprove(c)}
                              disabled={busyId === c.id}
                              className="rounded-md bg-green-600 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-white hover:bg-green-700 disabled:opacity-50"
                            >
                              {busyId === c.id ? "…" : "Godkänn"}
                            </button>
                            <button
                              onClick={() => startReject(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Avvisa
                            </button>
                            <button
                              onClick={() => setDuplicatingId(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Dubblett
                            </button>
                          </div>
                        )}
                        {c.candidateStatus === "IDENTITY_CONFLICT" && rejectingId !== c.id && duplicatingId !== c.id && (
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              onClick={() => startReject(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Avvisa
                            </button>
                            <button
                              onClick={() => setDuplicatingId(c.id)}
                              disabled={busyId === c.id}
                              className="rounded-md border border-slate-300 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Dubblett
                            </button>
                          </div>
                        )}
                        {/* BRF-021A DEL 7/8: den explicita "Lägg till som BRF"-åtgärden
                            visas ENDAST för godkända, Bolagsverket-verifierade kandidater
                            som ännu inte länkats till en Brf - promote() är den enda kod
                            som får skapa/länka en Brf från en kandidat. */}
                        {c.candidateStatus === "APPROVED" && !c.linkedBrfId && promotingId !== c.id && (
                          <div className="flex flex-wrap items-center gap-1">
                            {c.verificationOutcome === "VERIFIED_BRF" ? (
                              <button
                                onClick={() => setPromotingId(c.id)}
                                disabled={busyId === c.id}
                                className="rounded-md bg-green-600 px-1.5 py-1 text-xs font-medium leading-none whitespace-nowrap text-white hover:bg-green-700 disabled:opacity-50"
                              >
                                Lägg till som BRF
                              </button>
                            ) : (
                              <span className="text-xs text-slate-500">Väntar på Bolagsverket-verifiering</span>
                            )}
                          </div>
                        )}
                        {promotingId === c.id && (
                          <PromoteConfirm
                            candidate={c}
                            busy={busyId === c.id}
                            onCancel={() => setPromotingId(null)}
                            onConfirm={() => confirmPromote(c)}
                          />
                        )}
                        {rejectingId === c.id && (
                          <div className="flex w-52 flex-col gap-1.5">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Anledning (valfritt)"
                              className="rounded-lg border border-slate-300 px-2 py-1 text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <div className="flex gap-2">
                              <button
                                onClick={() => confirmReject(c)}
                                disabled={busyId === c.id}
                                className="rounded-lg bg-slate-700 px-2 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                              >
                                {busyId === c.id ? "Avvisar…" : "Bekräfta"}
                              </button>
                              <button
                                onClick={() => setRejectingId(null)}
                                disabled={busyId === c.id}
                                className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Avbryt
                              </button>
                            </div>
                          </div>
                        )}
                        {duplicatingId === c.id && (
                          <DuplicateLinker
                            busy={busyId === c.id}
                            onCancel={() => setDuplicatingId(null)}
                            onConfirm={(brfId) => confirmDuplicate(c, brfId)}
                          />
                        )}
                        {rowError?.id === c.id && <p className="mt-1 w-52 text-xs text-red-600">{rowError.message}</p>}
                      </td>
                    </tr>
                    {isPreviewing && (
                      <tr className="bg-slate-50">
                        <td colSpan={10} className="px-4 py-4">
                          <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
                            <div>
                              {/* BRF-024B DEL 3: SCB-identitetsfält separat namngivna när SCB
                                  faktiskt är en av källorna - blandas ALDRIG ihop med
                                  Bolagsverkets verifierade namn i sektionen till höger. */}
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">
                                {c.sourceObservations.some((o) => o.source === "SCB_BUSINESS_REGISTRY")
                                  ? "SCB-identitet (källans observation)"
                                  : "BRF (källans observation)"}
                              </p>
                              <p className="text-slate-800">{c.name}</p>
                              <p className="text-slate-500">{c.organisationNumber ?? "Org.nr saknas"}</p>
                              <p className="text-slate-500">{c.organisationForm ?? "–"}</p>
                            </div>
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Plats (enligt källan)</p>
                              <p className="text-slate-700">Säteskommun: {c.municipality ?? "–"}</p>
                              <p className="text-slate-500">{[c.address, c.postalCode, c.city].filter(Boolean).join(", ") || "–"}</p>
                              <p className="text-slate-500">Registrerad: {formatDate(c.registrationDate)}</p>
                              <p className="text-slate-500">Källstatus: {c.sourceStatus ?? "–"}</p>
                            </div>
                            {/* BRF-019G §3: dedikerad Bolagsverket-sektion, separat från källans
                                egen observation ovan - Bolagsverket anger ingen kommun/adress för
                                organisationen (se organisation-mapper.ts), så INGEN postadress
                                visas eller kan av misstag tolkas som BRF:ens geografiska adress
                                här. §2: källans namn ställs uttryckligen mot Bolagsverkets namn
                                när nameConflict är satt. */}
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Bolagsverket-verifiering</p>
                              {!c.verificationOutcome && <p className="text-slate-400">Ingen verifiering gjord ännu.</p>}
                              {c.verificationOutcome && (
                                <>
                                  <p className="text-slate-700">
                                    <VerificationOutcomeBadge outcome={c.verificationOutcome} />
                                  </p>
                                  <p className="mt-1 text-slate-500">Organisationsnummer: {c.organisationNumber ?? "–"}</p>
                                  {c.bolagsverketName && <p className="text-slate-500">Officiellt namn: {c.bolagsverketName}</p>}
                                  {c.bolagsverketOrganisationForm && (
                                    <p className="text-slate-500">Organisationsform: {c.bolagsverketOrganisationForm}</p>
                                  )}
                                  <p className="text-slate-500">Verifieringstidpunkt: {formatDateTime(c.verifiedAt)}</p>
                                  <p className="text-slate-500">Källa: Bolagsverket</p>
                                  {c.verificationErrorMessage && (
                                    <p className="mt-1 text-orange-600">Fel: {c.verificationErrorMessage}</p>
                                  )}
                                  {c.nameConflict && (
                                    <div className="mt-1.5 rounded-md border border-red-200 bg-red-50 p-1.5">
                                      <p className="font-medium text-red-700">⚠ Namnkonflikt — kräver manuell granskning</p>
                                      <p className="mt-0.5 text-slate-600">Källans namn: {c.name}</p>
                                      <p className="text-slate-600">Bolagsverkets namn: {c.bolagsverketName ?? "–"}</p>
                                    </div>
                                  )}
                                  <p className="mt-1 text-[11px] text-slate-400">
                                    Bolagsverket anger ingen postadress/kommun för organisationen i denna vy — platsuppgifterna ovan kommer uteslutande från källan.
                                  </p>
                                </>
                              )}
                            </div>
                            <div>
                              <p className="mb-1 font-semibold text-slate-500 uppercase tracking-wide">Evidens</p>
                              {c.evidence.length === 0 && <p className="text-slate-400">Ingen evidens.</p>}
                              <ul className="space-y-0.5">
                                {c.evidence.map((ev, i) => (
                                  <li key={`${ev.type}-${i}`} className="text-slate-600">
                                    ✓ {ev.detail ?? ev.type}
                                  </li>
                                ))}
                              </ul>
                              <p className="mt-2 mb-1 font-semibold text-slate-500 uppercase tracking-wide">Upptäckt</p>
                              <p className="text-slate-500">Först sett: {formatDateTime(c.discoveredAt)}</p>
                              <p className="text-slate-500">Senast sett: {formatDateTime(c.lastObservedAt)}</p>
                              {c.discoveredInRun && (
                                <p className="text-slate-500">
                                  Discovery-källa: {BRF_POPULATION_SOURCE_LABELS[c.discoveredInRun.source]} · {c.discoveredInRun.scopeValue}
                                </p>
                              )}
                              {describeCandidateSource(c) && (
                                <div className="mt-1">
                                  <p className="font-medium text-slate-700">{describeCandidateSource(c)!.primary}</p>
                                  {describeCandidateSource(c)!.secondary && (
                                    <p className="text-slate-500">{describeCandidateSource(c)!.secondary}</p>
                                  )}
                                </div>
                              )}
                              {c.reviewedAt && <p className="text-slate-500">Granskad: {formatDateTime(c.reviewedAt)}</p>}
                            </div>
                          </div>

                          {/* BRF-024B DEL 2/4: om SAMMA org.nr observerats från flera
                              källor visas BÅDA - aldrig sammanslagna till en text. */}
                          {c.sourceObservations.length > 1 && (
                            <div className="mt-3 rounded-md border border-slate-200 bg-white p-2">
                              <p className="mb-1 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                                Observerad från flera källor
                              </p>
                              <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                                {c.sourceObservations.map((o) => (
                                  <div key={o.source}>
                                    <p className="font-medium text-slate-700">{BRF_POPULATION_SOURCE_LABELS[o.source]}</p>
                                    <p className="text-slate-600">{o.name ?? "–"}</p>
                                    <p className="text-slate-500">
                                      {[o.address, o.postalCode, o.city].filter(Boolean).join(", ") || "–"}
                                    </p>
                                    {o.municipalityAtSource && <p className="text-slate-500">Säteskommun: {o.municipalityAtSource}</p>}
                                    <p className="text-slate-400">Observerad: {formatDateTime(o.observedAt)}</p>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* BRF-024B DEL 21: beslutsstöd, ALDRIG en automatisk avvisning. */}
                          {c.discrepancyCheck && (
                            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs">
                              <p className="mb-1 font-semibold text-amber-800 uppercase tracking-wide">SCB-avvikelse</p>
                              <p className="text-amber-900">Avvikelseorsak: {c.discrepancyCheck.reason}</p>
                              <p className="text-amber-800">Detalj: {c.discrepancyCheck.detail}</p>
                              <p className="text-amber-700">Källa: SCB Företagsregister</p>
                              <p className="text-amber-700">Kontrollerad: {formatDateTime(c.discrepancyCheck.checkedAt)}</p>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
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
