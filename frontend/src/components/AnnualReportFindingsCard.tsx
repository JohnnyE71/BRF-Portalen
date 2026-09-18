"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AnnualReportFieldObservation,
  AnnualReportFieldSummary,
  AnnualReportFindingReview,
  AnnualReportFindingsSummary,
  AnnualReportLoanFindingSummary,
  AnnualReportManagementCompanyFindingSummary,
  AnnualReportReviewStatus,
  ApiError,
  ManagementType,
  ManagingAgentApplyBlockReason,
  ManagingAgentApplyState,
  TV_BROADBAND_FINDING_TYPE_LABELS,
  TvBroadbandFinding,
  applyAnnualReportFinding,
  fetchAnnualReportFindingsSummary,
  fetchAnnualReportFiscalYears,
  fetchTvBroadbandFindings,
  reviewAnnualReportFinding,
} from "@/lib/api";

/**
 * BRF-036 DEL 5-13 + BRF-039 DEL 5-9: granskningsvy för strukturerad
 * årsredovisningsdata (fastighet/ekonomi/lån) + TV/bredband-textfynd för
 * samma räkenskapsår. BRF-039 lade till godkänn/avvisa/korrigera PER
 * enskilt fynd (diskreta ✓/✕/✎-kontroller, ingen tung adminformulär-vy) och
 * ett enkelt klientfilter (Alla/Ogranskade/Godkända/Korrigerade/Avvisade).
 * Skriver ALDRIG till Brf/Supplier/Agreement/PriceRecord - se
 * annual-report-findings.service.ts DEL 10: detta är granskning, inte
 * auto-apply mot masterdata. Varje observation (även vid en motstridighet,
 * eller en förenings 2:a/3:e fastighet) granskas OBEROENDE av de andra -
 * systemet väljer ALDRIG automatiskt en "vinnare".
 */

const PROPERTY_FIELD_LABELS: Record<string, string> = {
  propertyDesignation: "Fastighetsbeteckning",
  apartmentCountResidential: "Antal bostadsrätter",
  apartmentCountRental: "Antal hyresrätter",
  apartmentCountTotal: "Antal lägenheter (totalt, ej differentierat)",
  premisesCount: "Antal lokaler",
  residentialAreaSqm: "Bostadsarea",
  commercialAreaSqm: "Lokalarea",
  totalAreaSqm: "Total area",
};

const KEY_METRICS_FIELD_LABELS: Record<string, string> = {
  annualFeePerSqm: "Årsavgift per kvm",
  debtPerSqm: "Skuldsättning per kvm",
  savingsPerSqm: "Sparande per kvm",
  resultAfterFinancialItemsKr: "Resultat efter finansiella poster",
  soliditetPercent: "Soliditet",
};

type FieldUnit = "text" | "count" | "sqm" | "krPerSqm" | "kr" | "percent";

const PROPERTY_FIELD_UNITS: Record<string, FieldUnit> = {
  propertyDesignation: "text",
  apartmentCountResidential: "count",
  apartmentCountRental: "count",
  apartmentCountTotal: "count",
  premisesCount: "count",
  residentialAreaSqm: "sqm",
  commercialAreaSqm: "sqm",
  totalAreaSqm: "sqm",
};

const KEY_METRICS_FIELD_UNITS: Record<string, FieldUnit> = {
  annualFeePerSqm: "krPerSqm",
  debtPerSqm: "krPerSqm",
  savingsPerSqm: "krPerSqm",
  resultAfterFinancialItemsKr: "kr",
  soliditetPercent: "percent",
};

// BRF-039 DEL 3/6: PENDING/APPROVED/REJECTED/CORRECTED är uppdragets EGNA
// granskningstermer, mappade rakt mot backendens VerificationStatus.
const STATUS_LABELS: Record<AnnualReportReviewStatus, string> = {
  UNVERIFIED: "Ogranskat",
  VERIFIED: "Godkänt",
  REJECTED: "Avvisat",
  CORRECTED: "Korrigerat",
  OUTDATED: "Inaktuellt",
};

const STATUS_BADGE_CLASSES: Record<AnnualReportReviewStatus, string> = {
  UNVERIFIED: "bg-slate-100 text-slate-500",
  VERIFIED: "bg-emerald-100 text-emerald-700",
  REJECTED: "bg-red-100 text-red-700",
  CORRECTED: "bg-blue-100 text-blue-700",
  OUTDATED: "bg-slate-100 text-slate-400",
};

type ReviewFilter = "ALL" | "UNVERIFIED" | "VERIFIED" | "CORRECTED" | "REJECTED";

const REVIEW_FILTER_OPTIONS: ReviewFilter[] = ["ALL", "UNVERIFIED", "VERIFIED", "CORRECTED", "REJECTED"];

const REVIEW_FILTER_LABELS: Record<ReviewFilter, string> = {
  ALL: "Alla",
  UNVERIFIED: "Ogranskade",
  VERIFIED: "Godkända",
  CORRECTED: "Korrigerade",
  REJECTED: "Avvisade",
};

// BRF-041B DEL 2: samma UI-princip som STATUS_LABELS/STATUS_BADGE_CLASSES ovan.
const MANAGEMENT_TYPE_LABELS: Record<ManagementType, string> = {
  ECONOMIC: "Ekonomisk förvaltning",
  TECHNICAL: "Teknisk förvaltning",
  BOTH: "Ekonomisk & teknisk förvaltning",
  UNKNOWN: "Förvaltning (typ ej angiven)",
};

// BRF-041B DEL 17: diskreta, korta förklaringar till varför ett fynd INTE
// (ännu) kan appliceras till Brf.managingAgentId - visas som en liten,
// odramatisk text bredvid statusen, aldrig som ett felmeddelande.
const MANAGING_AGENT_BLOCK_REASON_LABELS: Record<ManagingAgentApplyBlockReason, string> = {
  NOT_APPROVED: "Väntar på granskning",
  TYPE_NOT_RELEVANT: "Rent teknisk - appliceras inte",
  UNMATCHED_MANAGING_AGENT: "Ej identifierad som befintlig förvaltare",
  MULTIPLE_MANAGING_AGENTS: "Flera olika förvaltare angivna",
  DIFFERENT_AGENT_ALREADY_SET: "Föreningen har redan en annan förvaltare satt",
};

function matchesFilter(review: AnnualReportFindingReview, filter: ReviewFilter): boolean {
  return filter === "ALL" || review.status === filter;
}

function hasVisibleObservation(summary: AnnualReportFieldSummary, filter: ReviewFilter): boolean {
  return (
    summary.observations.some((o) => matchesFilter(o.review, filter)) ||
    summary.derivedObservations.some((o) => matchesFilter(o.review, filter)) ||
    summary.additionalObservations.some((o) => matchesFilter(o.review, filter))
  );
}

function formatValue(unit: FieldUnit, value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "number") return String(value);
  const n = value.toLocaleString("sv-SE");
  switch (unit) {
    case "kr":
      return `${n} kr`;
    case "krPerSqm":
      return `${n} kr/kvm`;
    case "sqm":
      return `${n} m²`;
    case "percent":
      return `${n} %`;
    default:
      return n;
  }
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("sv-SE");
}

/** BRF-039 DEL 5: visar det korrigerade värdet (om ett sådant satts för just detta fält) i stället för det ursprungliga - originalvärdet (`observation.value`) förblir alltid åtkomligt separat, aldrig skrivet över. */
function resolvedValue(field: string, observation: AnnualReportFieldObservation): unknown {
  const corrected = observation.review.correctedFields;
  if (observation.review.status === "CORRECTED" && corrected && field in corrected) {
    return corrected[field];
  }
  return observation.value;
}

function ProvenanceLink({ observation }: { observation: AnnualReportFieldObservation }) {
  return (
    <Link
      href={`/documents/${observation.document.id}?page=${observation.pageNumber}`}
      target="_blank"
      title={observation.excerpt || undefined}
      className="text-[11px] text-blue-600 hover:underline"
    >
      📄 {observation.document.title} · sida {observation.pageNumber}
      {observation.document.fiscalYear ? ` · ${observation.document.fiscalYear}` : ""}
    </Link>
  );
}

/**
 * BRF-039 DEL 5: diskreta ✓/✕/✎-kontroller för ETT enskilt fynd. ✎ öppnar
 * ett litet inline-fält (korrekt värde + valfri kommentar) - ingen egen
 * sida/modal. `fieldKey` saknas för lånefynd (se DEL 5-notering i
 * LoanFindingCard) - då visas endast godkänn/avvisa.
 */
function ReviewControls({
  findingId,
  review,
  fieldKey,
  currentValue,
  onReviewed,
}: {
  findingId: string;
  review: AnnualReportFindingReview;
  fieldKey?: string;
  currentValue?: unknown;
  onReviewed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showCorrect, setShowCorrect] = useState(false);
  const [correctValue, setCorrectValue] = useState(() => (currentValue !== undefined ? String(currentValue) : ""));
  const [comment, setComment] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  async function act(action: "approve" | "reject") {
    setBusy(true);
    setLocalError(null);
    try {
      await reviewAnnualReportFinding(findingId, { action });
      onReviewed();
    } catch {
      setLocalError("Kunde inte spara.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCorrection() {
    if (!fieldKey || correctValue.trim() === "") return;
    setBusy(true);
    setLocalError(null);
    try {
      const numeric = Number(correctValue.replace(/\s/g, "").replace(",", "."));
      const value =
        typeof currentValue === "number" && !Number.isNaN(numeric) ? numeric : correctValue.trim();
      await reviewAnnualReportFinding(findingId, {
        action: "correct",
        correctedFields: { [fieldKey]: value },
        comment: comment.trim() || undefined,
      });
      setShowCorrect(false);
      setComment("");
      onReviewed();
    } catch {
      setLocalError("Kunde inte spara korrigeringen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${STATUS_BADGE_CLASSES[review.status]}`}>
        {STATUS_LABELS[review.status]}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => act("approve")}
        title="Godkänn"
        className="rounded px-1 text-xs leading-none text-emerald-600 hover:bg-emerald-50 disabled:opacity-40"
      >
        ✓
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => act("reject")}
        title="Avvisa"
        className="rounded px-1 text-xs leading-none text-red-600 hover:bg-red-50 disabled:opacity-40"
      >
        ✕
      </button>
      {fieldKey && (
        <button
          type="button"
          disabled={busy}
          onClick={() => setShowCorrect((v) => !v)}
          title="Korrigera"
          className="rounded px-1 text-xs leading-none text-blue-600 hover:bg-blue-50 disabled:opacity-40"
        >
          ✎
        </button>
      )}
      {showCorrect && fieldKey && (
        <span className="ml-1 inline-flex flex-wrap items-center gap-1">
          <input
            value={correctValue}
            onChange={(e) => setCorrectValue(e.target.value)}
            className="w-24 rounded border border-slate-300 px-1 py-0.5 text-xs"
            placeholder="Korrekt värde"
          />
          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="w-36 rounded border border-slate-300 px-1 py-0.5 text-xs"
            placeholder="Kommentar (valfritt)"
          />
          <button
            type="button"
            disabled={busy || correctValue.trim() === ""}
            onClick={submitCorrection}
            className="rounded bg-blue-600 px-1.5 py-0.5 text-[11px] text-white disabled:opacity-40"
          >
            Spara
          </button>
        </span>
      )}
      {localError && <span className="text-[10px] text-red-600">{localError}</span>}
    </span>
  );
}

/**
 * BRF-040 DEL 10: visar en "Applicera"-knapp ENDAST när servern redan
 * beräknat att fältet är apply-eligible (`apply.eligible`) - denna
 * komponent gissar aldrig själv. Ingen `confirmOverwrite`-knapp erbjuds
 * (medvetet, se DEL 6/10 i sprintrapporten) - en precedence-konflikt visas
 * bara som ett felmeddelande, aldrig med en "skriv över ändå"-genväg.
 */
function ApplyControl({
  findingId,
  field,
  apply,
  reviewStatus,
  onApplied,
}: {
  findingId: string;
  field: string;
  apply: AnnualReportFieldObservation["apply"];
  reviewStatus: AnnualReportReviewStatus;
  onApplied: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!apply.eligible) return null;

  if (apply.applied) {
    return (
      <span
        className="inline-block rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700"
        title={apply.appliedAt ? `Applicerad ${new Date(apply.appliedAt).toLocaleString("sv-SE")}` : undefined}
      >
        ✓ Applicerad
      </span>
    );
  }

  if (reviewStatus !== "VERIFIED" && reviewStatus !== "CORRECTED") return null;

  async function handleApply() {
    setBusy(true);
    setError(null);
    try {
      await applyAnnualReportFinding(findingId, { field });
      onApplied();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Kunde inte applicera.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        disabled={busy}
        onClick={handleApply}
        title="Skriv detta värde till föreningens grunduppgifter"
        className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
      >
        Applicera
      </button>
      {error && <span className="text-[10px] text-red-600">{error}</span>}
    </span>
  );
}

function ObservationRow({
  field,
  unit,
  observation,
  badge,
  onReviewed,
}: {
  field: string;
  unit: FieldUnit;
  observation: AnnualReportFieldObservation;
  badge?: string;
  onReviewed: () => void;
}) {
  const value = resolvedValue(field, observation);
  const wasCorrected = observation.review.status === "CORRECTED" && value !== observation.value;
  return (
    <li className="flex flex-wrap items-center gap-2 py-0.5">
      {badge && (
        <span className="inline-block rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
          {badge}
        </span>
      )}
      <span
        className="text-sm font-medium text-slate-900"
        title={wasCorrected ? `Ursprungligen extraherat: ${formatValue(unit, observation.value)}` : undefined}
      >
        {formatValue(unit, value)}
        {wasCorrected && <span className="ml-1 text-[10px] font-normal text-slate-400">(korrigerat)</span>}
      </span>
      <ProvenanceLink observation={observation} />
      <ReviewControls
        findingId={observation.findingId}
        review={observation.review}
        fieldKey={field}
        currentValue={observation.value}
        onReviewed={onReviewed}
      />
      <ApplyControl
        findingId={observation.findingId}
        field={field}
        apply={observation.apply}
        reviewStatus={observation.review.status}
        onApplied={onReviewed}
      />
    </li>
  );
}

function FieldRow({
  label,
  unit,
  summary,
  filter,
  onReviewed,
}: {
  label: string;
  unit: FieldUnit;
  summary: AnnualReportFieldSummary;
  filter: ReviewFilter;
  onReviewed: () => void;
}) {
  const observations = summary.observations.filter((o) => matchesFilter(o.review, filter));
  const derived = summary.derivedObservations.filter((o) => matchesFilter(o.review, filter));
  const additional = summary.additionalObservations.filter((o) => matchesFilter(o.review, filter));
  if (observations.length === 0 && derived.length === 0 && additional.length === 0) return null;

  return (
    <div className="border-b border-slate-100 py-2 last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm text-slate-600">{label}</span>
        {summary.conflicting && (
          <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700">
            ⚠ Motstridiga uppgifter
          </span>
        )}
      </div>
      {observations.length > 0 && (
        <ul className="mt-0.5 space-y-1">
          {observations.map((obs) => (
            <ObservationRow key={obs.findingId} field={summary.field} unit={unit} observation={obs} onReviewed={onReviewed} />
          ))}
        </ul>
      )}
      {derived.length > 0 && (
        <ul className="mt-1 space-y-1 rounded-md bg-slate-50 px-2 py-1">
          {derived.map((obs) => (
            <ObservationRow key={obs.findingId} field={summary.field} unit={unit} observation={obs} badge="Beräknat" onReviewed={onReviewed} />
          ))}
        </ul>
      )}
      {additional.length > 0 && (
        <div className="mt-1">
          <p className="text-[11px] text-slate-400">
            Föreningen äger fler fastigheter ({additional.length} till):
          </p>
          <ul className="mt-0.5 space-y-1">
            {additional.map((obs) => (
              <ObservationRow key={obs.findingId} field={summary.field} unit={unit} observation={obs} onReviewed={onReviewed} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function FieldSection({
  title,
  labels,
  units,
  summaries,
  filter,
  onReviewed,
}: {
  title: string;
  labels: Record<string, string>;
  units: Record<string, FieldUnit>;
  summaries: AnnualReportFieldSummary[];
  filter: ReviewFilter;
  onReviewed: () => void;
}) {
  // BRF-034 DEL 8: resultUnit är källformatets ENHET (kr/tkr), inte ett
  // eget sakfält - resultAfterFinancialItemsKr är redan normaliserat till
  // hela kronor, så resultUnit visas inte som en egen rad.
  const visible = summaries.filter(
    (s) => s.field !== "resultUnit" && labels[s.field] && hasVisibleObservation(s, filter),
  );
  if (visible.length === 0) return null;
  const sorted = [...visible].sort((a, b) => (labels[a.field] ?? "").localeCompare(labels[b.field] ?? "", "sv"));
  return (
    <div className="mb-4">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</h3>
      <div>
        {sorted.map((s) => (
          <FieldRow key={s.field} label={labels[s.field]} unit={units[s.field] ?? "text"} summary={s} filter={filter} onReviewed={onReviewed} />
        ))}
      </div>
    </div>
  );
}

function LoanFindingCard({
  finding,
  filter,
  onReviewed,
}: {
  finding: AnnualReportLoanFindingSummary;
  filter: ReviewFilter;
  onReviewed: () => void;
}) {
  if (!matchesFilter(finding.review, filter)) return null;
  const totalKnown = finding.totalInterestBearingDebtKr !== undefined;
  const comparable = finding.allLoanLinesHaveAmount && totalKnown;
  const diff =
    comparable && finding.summedLoanLinesKr !== undefined
      ? Math.abs(finding.summedLoanLinesKr - (finding.totalInterestBearingDebtKr as number))
      : null;

  return (
    <div className="mb-4 rounded-lg border border-slate-200 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <Link
          href={`/documents/${finding.document.id}?page=${finding.pageNumber}`}
          target="_blank"
          title={finding.excerpt || undefined}
          className="text-[11px] text-blue-600 hover:underline"
        >
          📄 {finding.document.title} · sida {finding.pageNumber}
          {finding.document.fiscalYear ? ` · ${finding.document.fiscalYear}` : ""}
        </Link>
        {/* BRF-039 DEL 5: lånefynd korrigeras inte inline (loans är en
            lista, inte ett enskilt fält) - endast godkänn/avvisa (fieldKey
            utelämnad avsiktligt). */}
        <ReviewControls findingId={finding.findingId} review={finding.review} onReviewed={onReviewed} />
      </div>

      {finding.loans.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-[11px] uppercase tracking-wide text-slate-400">
                <th className="pb-1 pr-3 font-medium">Långivare</th>
                <th className="pb-1 pr-3 font-medium">Belopp</th>
                <th className="pb-1 pr-3 font-medium">Ränta</th>
                <th className="pb-1 font-medium">Bindning/förfall</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {finding.loans.map((loan, i) => (
                <tr key={i}>
                  <td className="py-1 pr-3 text-slate-900" title={loan.lenderOriginal !== loan.lender ? `Källtext: "${loan.lenderOriginal}"` : undefined}>
                    {loan.lender}
                  </td>
                  <td className="py-1 pr-3">
                    {loan.principalAmountKr !== undefined ? (
                      `${loan.principalAmountKr.toLocaleString("sv-SE")} kr`
                    ) : (
                      <span className="text-slate-400">okänt</span>
                    )}
                  </td>
                  <td className="py-1 pr-3 text-slate-700">{loan.interestRatePercent.toLocaleString("sv-SE")} %</td>
                  <td className="py-1 text-slate-700">{formatDate(loan.maturityOrRateChangeDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs">
        <p className="text-slate-600">
          Summa enligt not:{" "}
          <span className="font-medium text-slate-900">
            {totalKnown ? `${(finding.totalInterestBearingDebtKr as number).toLocaleString("sv-SE")} kr` : "ej angiven"}
          </span>
        </p>
        <p className="text-slate-600">
          Summerat av enskilda lånerader:{" "}
          <span className="font-medium text-slate-900">
            {finding.summedLoanLinesKr !== undefined ? `${finding.summedLoanLinesKr.toLocaleString("sv-SE")} kr` : "–"}
          </span>
        </p>
        {!finding.allLoanLinesHaveAmount && (
          <p className="text-slate-400">Ej jämförbart - minst en lånerad saknar ett känt belopp i källtexten.</p>
        )}
        {comparable && diff !== null && diff <= 1 && (
          <p className="text-emerald-700">✓ Summan stämmer mot notens egen totalsumma.</p>
        )}
        {comparable && diff !== null && diff > 1 && (
          <p className="font-medium text-amber-700">
            ⚠ Avviker med {diff.toLocaleString("sv-SE")} kr mot notens egen totalsumma - se källdokumentet.
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * BRF-041B DEL 2: godkänn/avvisa/korrigera för ETT förvaltarfynd. Skiljer
 * sig från den generella `ReviewControls` ovan genom att en korrigering här
 * kan gälla TVÅ oberoende fält samtidigt (normaliserat namn + typklassificering,
 * se ALLOWED_CORRECTION_KEYS för MANAGEMENT_COMPANY_MENTION i backend) -
 * samma visuella princip (diskreta ✓/✕/✎, inline-korrigeringsfält, ingen
 * egen sida/modal), men ett eget, litet formulär istället för ett enda
 * textfält.
 */
function ManagementReviewControls({
  finding,
  onReviewed,
}: {
  finding: AnnualReportManagementCompanyFindingSummary;
  onReviewed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showCorrect, setShowCorrect] = useState(false);
  const [name, setName] = useState(finding.normalizedName);
  const [type, setType] = useState<ManagementType>(finding.managementType);
  const [comment, setComment] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  async function act(action: "approve" | "reject") {
    setBusy(true);
    setLocalError(null);
    try {
      await reviewAnnualReportFinding(finding.findingId, { action });
      onReviewed();
    } catch {
      setLocalError("Kunde inte spara.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCorrection() {
    if (name.trim() === "") return;
    setBusy(true);
    setLocalError(null);
    try {
      const correctedFields: Record<string, unknown> = {};
      if (name.trim() !== finding.normalizedName) correctedFields.normalizedName = name.trim();
      if (type !== finding.managementType) correctedFields.managementType = type;
      if (Object.keys(correctedFields).length === 0) {
        setLocalError("Ingen ändring att spara.");
        return;
      }
      await reviewAnnualReportFinding(finding.findingId, {
        action: "correct",
        correctedFields,
        comment: comment.trim() || undefined,
      });
      setShowCorrect(false);
      setComment("");
      onReviewed();
    } catch {
      setLocalError("Kunde inte spara korrigeringen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${STATUS_BADGE_CLASSES[finding.review.status]}`}>
        {STATUS_LABELS[finding.review.status]}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => act("approve")}
        title="Godkänn"
        className="rounded px-1 text-xs leading-none text-emerald-600 hover:bg-emerald-50 disabled:opacity-40"
      >
        ✓
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => act("reject")}
        title="Avvisa"
        className="rounded px-1 text-xs leading-none text-red-600 hover:bg-red-50 disabled:opacity-40"
      >
        ✕
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => setShowCorrect((v) => !v)}
        title="Korrigera"
        className="rounded px-1 text-xs leading-none text-blue-600 hover:bg-blue-50 disabled:opacity-40"
      >
        ✎
      </button>
      {showCorrect && (
        <span className="ml-1 inline-flex flex-wrap items-center gap-1">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-32 rounded border border-slate-300 px-1 py-0.5 text-xs"
            placeholder="Namn"
          />
          <select
            value={type}
            onChange={(e) => setType(e.target.value as ManagementType)}
            className="rounded border border-slate-300 px-1 py-0.5 text-xs"
          >
            {(Object.keys(MANAGEMENT_TYPE_LABELS) as ManagementType[]).map((t) => (
              <option key={t} value={t}>
                {MANAGEMENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="w-36 rounded border border-slate-300 px-1 py-0.5 text-xs"
            placeholder="Kommentar (valfritt)"
          />
          <button
            type="button"
            disabled={busy || name.trim() === ""}
            onClick={submitCorrection}
            className="rounded bg-blue-600 px-1.5 py-0.5 text-[11px] text-white disabled:opacity-40"
          >
            Spara
          </button>
        </span>
      )}
      {localError && <span className="text-[10px] text-red-600">{localError}</span>}
    </span>
  );
}

/**
 * BRF-041B DEL 2/17: samma "servern avgör, klienten gissar aldrig"-princip
 * som `ApplyControl` (BRF-040), men med `blockReason` synligt istället för
 * att bara dölja knappen - review-UI:t ska visa VARFÖR ett fynd inte (ännu)
 * kan appliceras till Brf.managingAgentId (UNMATCHED_MANAGING_AGENT/
 * MULTIPLE_MANAGING_AGENTS/... se apply/managing-agent-apply.ts). Ingen
 * `confirmOverwrite`-genväg erbjuds (samma medvetna begränsning som DEL 10
 * i BRF-040).
 */
function ManagingAgentApplyControl({
  findingId,
  apply,
  onApplied,
}: {
  findingId: string;
  apply: ManagingAgentApplyState;
  onApplied: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (apply.applied) {
    return (
      <span
        className="inline-block rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700"
        title={apply.appliedAt ? `Applicerad ${new Date(apply.appliedAt).toLocaleString("sv-SE")}` : undefined}
      >
        ✓ Applicerad
      </span>
    );
  }

  if (apply.eligible) {
    async function handleApply() {
      setBusy(true);
      setError(null);
      try {
        await applyAnnualReportFinding(findingId, { field: "managingAgentId" });
        onApplied();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Kunde inte applicera.");
      } finally {
        setBusy(false);
      }
    }
    return (
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          disabled={busy}
          onClick={handleApply}
          title="Skriv denna förvaltare till föreningens grunduppgifter"
          className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
        >
          Applicera
        </button>
        {error && <span className="text-[10px] text-red-600">{error}</span>}
      </span>
    );
  }

  if (!apply.blockReason) return null;
  return (
    <span
      className="inline-block rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-400"
      title={apply.targetManagingAgentName ? `Förvaltare: ${apply.targetManagingAgentName}` : undefined}
    >
      {MANAGING_AGENT_BLOCK_REASON_LABELS[apply.blockReason]}
    </span>
  );
}

/**
 * BRF-041B DEL 2: en rad per (leverantör, typ)-fynd, mirrorar LoanFindingCards
 * "eget litet kort"-princip (finding-per-rad, inte fält-grupperat).
 */
function ManagementCompanyFindingCard({
  finding,
  filter,
  onReviewed,
}: {
  finding: AnnualReportManagementCompanyFindingSummary;
  filter: ReviewFilter;
  onReviewed: () => void;
}) {
  if (!matchesFilter(finding.review, filter)) return null;
  const correctedName =
    finding.review.status === "CORRECTED" && finding.review.correctedFields?.normalizedName
      ? String(finding.review.correctedFields.normalizedName)
      : finding.normalizedName;
  const correctedType =
    finding.review.status === "CORRECTED" && finding.review.correctedFields?.managementType
      ? (finding.review.correctedFields.managementType as ManagementType)
      : finding.managementType;
  const wasCorrected = correctedName !== finding.normalizedName || correctedType !== finding.managementType;

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 border-b border-slate-100 py-1.5 last:border-0">
      <span className="inline-block rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
        {MANAGEMENT_TYPE_LABELS[correctedType]}
      </span>
      <span
        className="text-sm font-medium text-slate-900"
        title={
          finding.providerNameRaw !== correctedName ? `Källtext: "${finding.providerNameRaw}"` : undefined
        }
      >
        {correctedName}
        {wasCorrected && <span className="ml-1 text-[10px] font-normal text-slate-400">(korrigerat)</span>}
      </span>
      <Link
        href={`/documents/${finding.document.id}?page=${finding.pageNumber}`}
        target="_blank"
        title={finding.excerpt || undefined}
        className="text-[11px] text-blue-600 hover:underline"
      >
        📄 {finding.document.title} · sida {finding.pageNumber}
        {finding.document.fiscalYear ? ` · ${finding.document.fiscalYear}` : ""}
      </Link>
      <ManagementReviewControls finding={finding} onReviewed={onReviewed} />
      <ManagingAgentApplyControl findingId={finding.findingId} apply={finding.apply} onApplied={onReviewed} />
    </div>
  );
}

function TvBroadbandMention({ finding }: { finding: TvBroadbandFinding }) {
  const f = finding.proposedFields;
  const bits: string[] = [];
  if (f.supplierNameCandidate) bits.push(f.supplierNameCandidate);
  if (f.costAmount !== undefined) bits.push(`${f.costAmount.toLocaleString("sv-SE")} kr`);
  if (f.speedDownMbps !== undefined) bits.push(`${f.speedDownMbps} Mbit/s ner`);
  if (f.tvPackageName) bits.push(f.tvPackageName);

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
          {TV_BROADBAND_FINDING_TYPE_LABELS[finding.findingType]}
        </span>
        {bits.length > 0 && <span className="text-sm text-slate-800">{bits.join(" · ")}</span>}
      </div>
      {finding.document && finding.pageNumber && (
        <Link
          href={`/documents/${finding.document.id}?page=${finding.pageNumber}`}
          target="_blank"
          title={finding.excerpt || undefined}
          className="text-[11px] text-blue-600 hover:underline"
        >
          📄 {finding.document.title} · sida {finding.pageNumber}
        </Link>
      )}
    </li>
  );
}

export function AnnualReportFindingsCard({ brfId }: { brfId: string }) {
  const [fiscalYears, setFiscalYears] = useState<number[]>([]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [summary, setSummary] = useState<AnnualReportFindingsSummary | null>(null);
  const [tvBroadband, setTvBroadband] = useState<TvBroadbandFinding[]>([]);
  const [yearsLoading, setYearsLoading] = useState(true);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("ALL");
  const [refreshToken, setRefreshToken] = useState(0);
  const loading = yearsLoading || summaryLoading;

  useEffect(() => {
    let cancelled = false;
    async function loadYears() {
      try {
        const [{ fiscalYears: years }, tvFindings] = await Promise.all([
          fetchAnnualReportFiscalYears(brfId),
          fetchTvBroadbandFindings({ brfId }),
        ]);
        if (cancelled) return;
        setFiscalYears(years);
        setTvBroadband(tvFindings);
        // BRF-036 DEL 13: default = senaste år med verifierad dokument/data.
        setSelectedYear(years.length > 0 ? years[0] : null);
      } catch {
        if (!cancelled) {
          setFiscalYears([]);
          setTvBroadband([]);
        }
      } finally {
        if (!cancelled) setYearsLoading(false);
      }
    }
    loadYears();
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  useEffect(() => {
    if (selectedYear === null) return;
    let cancelled = false;
    async function loadSummary() {
      setSummaryLoading(true);
      setError(null);
      try {
        const data = await fetchAnnualReportFindingsSummary(brfId, selectedYear as number);
        if (!cancelled) setSummary(data);
      } catch {
        if (!cancelled) setError("Kunde inte hämta årsredovisningsdata.");
      } finally {
        if (!cancelled) setSummaryLoading(false);
      }
    }
    loadSummary();
    return () => {
      cancelled = true;
    };
    // BRF-039 DEL 5: refreshToken triggar en ren omhämtning efter en
    // godkänn/avvisa/korrigera-åtgärd - enklast korrekta sättet att hålla
    // vyn i synk (ingen optimistisk lokal state-mutation som riskerar att
    // driva isär från servern).
  }, [brfId, selectedYear, refreshToken]);

  const tvBroadbandForYear = useMemo(
    () => tvBroadband.filter((f) => f.document.fiscalYear === selectedYear),
    [tvBroadband, selectedYear],
  );

  function handleReviewed() {
    setRefreshToken((t) => t + 1);
  }

  if (fiscalYears.length === 0 && !loading) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Årsredovisningsdata</h2>
        <p className="text-sm text-slate-400">Ingen strukturerad årsredovisningsdata extraherad ännu.</p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Årsredovisningsdata</h2>
        <div className="flex flex-wrap gap-1">
          {fiscalYears.map((year) => (
            <button
              key={year}
              onClick={() => setSelectedYear(year)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                selectedYear === year
                  ? "bg-blue-600 text-white"
                  : "border border-slate-300 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {year}
            </button>
          ))}
        </div>
      </div>

      {/* BRF-039 DEL 6: enkelt klientfilter - återanvänder samma summary-data, ingen egen sida/eget endpoint. */}
      <div className="mb-3 flex flex-wrap gap-1">
        {REVIEW_FILTER_OPTIONS.map((f) => (
          <button
            key={f}
            onClick={() => setReviewFilter(f)}
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              reviewFilter === f ? "bg-slate-700 text-white" : "border border-slate-200 text-slate-500 hover:bg-slate-50"
            }`}
          >
            {REVIEW_FILTER_LABELS[f]}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && summary && (
        <>
          <FieldSection
            title="Fastighet"
            labels={PROPERTY_FIELD_LABELS}
            units={PROPERTY_FIELD_UNITS}
            summaries={summary.property}
            filter={reviewFilter}
            onReviewed={handleReviewed}
          />
          <FieldSection
            title="Ekonomi"
            labels={KEY_METRICS_FIELD_LABELS}
            units={KEY_METRICS_FIELD_UNITS}
            summaries={summary.keyMetrics}
            filter={reviewFilter}
            onReviewed={handleReviewed}
          />

          {summary.loanFindings.filter((lf) => matchesFilter(lf.review, reviewFilter)).length > 0 && (
            <div className="mb-4">
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Lån</h3>
              {summary.loanFindings.length > 1 && (
                <p className="mb-2 text-[11px] text-slate-400">
                  Flera dokument/sidor med lånedata för detta räkenskapsår - visas var för sig, ingen sammanslagning görs.
                </p>
              )}
              {summary.loanFindings.map((lf) => (
                <LoanFindingCard key={lf.findingId} finding={lf} filter={reviewFilter} onReviewed={handleReviewed} />
              ))}
            </div>
          )}

          {summary.managementCompanyFindings.filter((f) => matchesFilter(f.review, reviewFilter)).length > 0 && (
            <div className="mb-4">
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Förvaltare</h3>
              {summary.managementCompanyFindings.map((f) => (
                <ManagementCompanyFindingCard
                  key={f.findingId}
                  finding={f}
                  filter={reviewFilter}
                  onReviewed={handleReviewed}
                />
              ))}
            </div>
          )}

          {summary.property.length === 0 &&
            summary.keyMetrics.length === 0 &&
            summary.loanFindings.length === 0 &&
            summary.managementCompanyFindings.length === 0 && (
              <p className="mb-4 text-sm text-slate-400">
                Inga strukturerade fastighets-/ekonomi-/lån-/förvaltarfynd för räkenskapsår {selectedYear}.
              </p>
            )}

          {tvBroadbandForYear.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">TV &amp; bredband (textfynd)</h3>
              <p className="mb-1 text-[11px] text-slate-400">
                Omnämnanden i årsredovisningstexten - INTE nödvändigtvis ett avtal, ofta bara en kostnadsrad. Se
                granskningskön för att koppla till ett avtal.
              </p>
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {tvBroadbandForYear.map((f) => (
                  <TvBroadbandMention key={f.id} finding={f} />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
