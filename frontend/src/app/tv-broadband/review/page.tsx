"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  ANNUAL_REPORT_CURRENCY_LABELS,
  AgreementServiceItem,
  ApiError,
  ApproveTvBroadbandFindingInput,
  ApprovedTvBroadbandFieldsInput,
  ContactRecordVerificationStatus,
  DATA_QUALITY_LABELS,
  FIELD_COMPARISON_STATUS_LABELS,
  FieldComparisonRow,
  MATCH_STRENGTH_LABELS,
  MatchStrength,
  PRICE_UNIT_LABELS,
  PriceUnit,
  SERVICE_TYPE_LABELS,
  ServiceMatchCandidate,
  TV_BROADBAND_FINDING_TYPE_LABELS,
  TV_BROADBAND_MATCH_STATE_LABELS,
  TvBroadbandFinding,
  TvBroadbandMatchState,
  TvBroadbandProposedFields,
  approveTvBroadbandFinding,
  fetchAgreementsForBrf,
  fetchTvBroadbandFieldComparison,
  fetchTvBroadbandFindings,
  fetchTvBroadbandMatchCandidates,
  rejectTvBroadbandFinding,
} from "@/lib/api";

const STATUS_OPTIONS: ContactRecordVerificationStatus[] = ["UNVERIFIED", "VERIFIED", "REJECTED"];

const STATUS_STYLES: Record<ContactRecordVerificationStatus, string> = {
  UNVERIFIED: "bg-slate-100 text-slate-600",
  VERIFIED: "bg-emerald-100 text-emerald-700",
  REJECTED: "bg-red-100 text-red-700",
  OUTDATED: "bg-amber-100 text-amber-700",
};

const STATUS_LABELS: Record<ContactRecordVerificationStatus, string> = {
  UNVERIFIED: "Ej granskad",
  VERIFIED: "Godkänd",
  REJECTED: "Avvisad",
  OUTDATED: "Inaktuell",
};

const MATCH_STRENGTH_STYLES: Record<MatchStrength, string> = {
  EXACT: "bg-emerald-100 text-emerald-700",
  LIKELY: "bg-blue-100 text-blue-700",
  WEAK: "bg-slate-100 text-slate-600",
  NONE: "bg-slate-100 text-slate-400",
};

const FIELD_COMPARISON_STATUS_STYLES: Record<FieldComparisonRow["status"], string> = {
  NYTT_FALT: "bg-emerald-100 text-emerald-700",
  SAMMA_VARDE: "bg-slate-100 text-slate-600",
  KONFLIKT: "bg-red-100 text-red-700",
  SVAGARE_EVIDENS: "bg-amber-100 text-amber-700",
  STARKARE_NYARE_EVIDENS: "bg-amber-100 text-amber-700",
};

function StatusBadge({ status }: { status: ContactRecordVerificationStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${STATUS_STYLES[status]}`}>
      {STATUS_LABELS[status]}
    </span>
  );
}

function CurrencyBadge({ currency }: { currency: TvBroadbandFinding["currency"] }) {
  const styles: Record<TvBroadbandFinding["currency"], string> = {
    CURRENT_PRIORITY: "bg-emerald-100 text-emerald-700",
    RECENT: "bg-blue-100 text-blue-700",
    HISTORICAL: "bg-amber-100 text-amber-700",
    UNKNOWN: "bg-slate-100 text-slate-500",
  };
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${styles[currency]}`}>
      {ANNUAL_REPORT_CURRENCY_LABELS[currency]}
    </span>
  );
}

const MATCH_STATE_STYLES: Record<TvBroadbandMatchState, string> = {
  INGEN_TJANST: "bg-slate-100 text-slate-500",
  MOJLIG_MATCH: "bg-blue-100 text-blue-700",
  KONFLIKT: "bg-red-100 text-red-700",
  SAMMA_LEVERANTOR_TYP: "bg-emerald-100 text-emerald-700",
};

function MatchStateBadge({ matchState }: { matchState: TvBroadbandMatchState }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${MATCH_STATE_STYLES[matchState]}`}>
      {TV_BROADBAND_MATCH_STATE_LABELS[matchState]}
    </span>
  );
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatValue(v: string | number | boolean | null): string {
  if (v === null) return "–";
  if (typeof v === "boolean") return v ? "Ja" : "Nej";
  return String(v);
}

// BRF-025B DEL 22: en läsbar etikett + värde per fält som FAKTISKT finns i
// proposedFields - frånvarande fält visas INTE alls (frånvaro = okänt, se
// tv-broadband-field-proposal.ts), aldrig som "–" eller 0.
function proposedFieldEntries(fields: TvBroadbandProposedFields): { key: string; label: string; value: string }[] {
  const entries: { key: string; label: string; value: string }[] = [];
  const boolLabel = (v: boolean) => (v ? "Ja" : "Nej");
  if (fields.serviceType) entries.push({ key: "serviceType", label: "Tjänstetyp", value: fields.serviceType === "TV" ? "TV" : "Bredband" });
  if (fields.supplierNameCandidate) entries.push({ key: "supplierNameCandidate", label: "Leverantör (kandidat)", value: fields.supplierNameCandidate });
  if (fields.speedDownMbps !== undefined || fields.speedUpMbps !== undefined) {
    entries.push({ key: "speed", label: "Hastighet", value: `${fields.speedDownMbps ?? "?"}/${fields.speedUpMbps ?? "?"} Mbit/s` });
  }
  if (fields.groupAgreement !== undefined) entries.push({ key: "groupAgreement", label: "Gruppavtal", value: boolLabel(fields.groupAgreement) });
  if (fields.includedInFee !== undefined) entries.push({ key: "includedInFee", label: "Ingår i avgiften", value: boolLabel(fields.includedInFee) });
  if (fields.fiberToProperty !== undefined) entries.push({ key: "fiberToProperty", label: "Fiber till fastigheten", value: boolLabel(fields.fiberToProperty) });
  if (fields.openNetwork !== undefined) entries.push({ key: "openNetwork", label: "Öppet nät", value: boolLabel(fields.openNetwork) });
  if (fields.networkOwnerNameCandidate) entries.push({ key: "networkOwnerNameCandidate", label: "Nätägare (kandidat)", value: fields.networkOwnerNameCandidate });
  if (fields.communicationsOperatorNameCandidate)
    entries.push({ key: "communicationsOperatorNameCandidate", label: "Kommunikationsoperatör (kandidat)", value: fields.communicationsOperatorNameCandidate });
  if (fields.tvPackageName) entries.push({ key: "tvPackageName", label: "TV-paket", value: fields.tvPackageName });
  if (fields.tvBoxCount !== undefined) entries.push({ key: "tvBoxCount", label: "Antal TV-boxar", value: String(fields.tvBoxCount) });
  if (fields.costAmount !== undefined) entries.push({ key: "costAmount", label: "Kostnadsbelopp (ej nödvändigtvis pris)", value: `${fields.costAmount} kr` });
  if (fields.validFromText) entries.push({ key: "validFromText", label: "Startdatum (råtext)", value: fields.validFromText });
  if (fields.validToText) entries.push({ key: "validToText", label: "Slutdatum (råtext)", value: fields.validToText });
  return entries;
}

// BRF-025C DEL 6: kompakt kort för EN befintlig tjänst - visar aldrig ett
// tomt fält som om det vore känt ("–" istället).
function ExistingServiceCard({
  service,
  match,
  selected,
  onSelect,
}: {
  service: AgreementServiceItem;
  match: ServiceMatchCandidate | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full rounded-lg border p-3 text-left text-sm transition-colors ${
        selected ? "border-blue-400 bg-blue-50" : "border-slate-200 bg-white hover:bg-slate-50"
      }`}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <span className="font-semibold text-slate-900">{SERVICE_TYPE_LABELS[service.serviceType]}</span>
        {match && (
          <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${MATCH_STRENGTH_STYLES[match.strength]}`}>
            {MATCH_STRENGTH_LABELS[match.strength]}
          </span>
        )}
      </div>
      <dl className="space-y-0.5 text-xs text-slate-600">
        <div className="flex justify-between gap-2">
          <dt>Leverantör</dt>
          <dd className="text-slate-900">{service.supplierName ?? "–"}</dd>
        </div>
        {service.serviceType === "BROADBAND" ? (
          <div className="flex justify-between gap-2">
            <dt>Hastighet</dt>
            <dd className="text-slate-900">
              {service.speedDownMbps !== null || service.speedUpMbps !== null
                ? `${service.speedDownMbps ?? "?"}/${service.speedUpMbps ?? "?"} Mbit/s`
                : "–"}
            </dd>
          </div>
        ) : (
          <div className="flex justify-between gap-2">
            <dt>Paket</dt>
            <dd className="text-slate-900">{service.tvPackageName ?? "–"}</dd>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <dt>Gruppavtal</dt>
          <dd className="text-slate-900">{formatValue(service.groupAgreement)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Ingår i avgiften</dt>
          <dd className="text-slate-900">{formatValue(service.includedInFee)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Giltighet</dt>
          <dd className="text-slate-900">
            {formatDate(service.validFrom)} – {service.validTo ? formatDate(service.validTo) : "tillsvidare"}
          </dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Senaste evidens</dt>
          <dd className="text-right text-slate-900">
            {service.source ? (
              <>
                {service.source.label}
                <span className="ml-1 text-[10px] text-slate-400">({DATA_QUALITY_LABELS[service.source.dataQuality]})</span>
              </>
            ) : (
              "Manuellt registrerad"
            )}
          </dd>
        </div>
        {service.source?.documentCurrency === "HISTORICAL" && (
          <p className="mt-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">Historisk uppgift</p>
        )}
      </dl>
      {match && match.reasons.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 border-t border-slate-100 pt-1.5 text-[10px] text-slate-500">
          {match.reasons.map((r, i) => (
            <li key={i}>• {r}</li>
          ))}
        </ul>
      )}
    </button>
  );
}

// BRF-025C DEL 8/9: fält-för-fält-jämförelse - checkbox default AV för
// allt som kräver bekräftelse (DEL 10: "behåll befintligt" är default).
function FieldComparisonTable({
  rows,
  checkedFields,
  onToggleField,
  confirmedConflicts,
  onToggleConfirm,
}: {
  rows: FieldComparisonRow[];
  checkedFields: Set<string>;
  onToggleField: (field: string) => void;
  confirmedConflicts: Set<string>;
  onToggleConfirm: (field: string) => void;
}) {
  if (rows.length === 0) {
    return <p className="text-xs text-slate-400">Fyndet föreslår inga fält som går att jämföra mot denna tjänst.</p>;
  }
  return (
    <div className="space-y-2">
      {rows.map((row) => {
        const checked = checkedFields.has(row.field);
        const conflictConfirmed = confirmedConflicts.has(row.field);
        return (
          <div key={row.field} className="rounded-md border border-slate-200 p-2 text-xs">
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <label className="flex items-center gap-1.5 font-medium text-slate-800">
                <input type="checkbox" checked={checked} onChange={() => onToggleField(row.field)} />
                {row.label}
              </label>
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${FIELD_COMPARISON_STATUS_STYLES[row.status]}`}>
                {FIELD_COMPARISON_STATUS_LABELS[row.status]}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-slate-600">
              <div>
                <p className="text-[10px] uppercase text-slate-400">Befintligt</p>
                <p className="text-slate-900">
                  {formatValue(row.existingValue)}
                  {row.existingDataQuality && (
                    <span className="ml-1 text-[10px] text-slate-400">({DATA_QUALITY_LABELS[row.existingDataQuality]})</span>
                  )}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-slate-400">Föreslaget</p>
                <p className="text-slate-900">{formatValue(row.proposedValue)}</p>
              </div>
            </div>
            {row.requiresConfirmation && (
              <label className={`mt-1.5 flex items-center gap-1.5 rounded px-1.5 py-1 ${checked ? "bg-amber-50" : "bg-slate-50 opacity-60"}`}>
                <input
                  type="checkbox"
                  checked={conflictConfirmed}
                  disabled={!checked}
                  onChange={() => onToggleConfirm(row.field)}
                />
                <span className="text-amber-800">Bekräfta att det nya värdet ska skriva över det befintliga</span>
              </label>
            )}
          </div>
        );
      })}
    </div>
  );
}

function fieldValueForApprovedInput(field: string, value: string | number | boolean): Partial<ApprovedTvBroadbandFieldsInput> {
  // DEL 9: `row.field` använder redan exakt samma nycklar som ApprovedTvBroadbandFieldsInput.
  return { [field]: value } as Partial<ApprovedTvBroadbandFieldsInput>;
}

function ReviewDialog({
  finding,
  onClose,
  onApproved,
}: {
  finding: TvBroadbandFinding;
  onClose: () => void;
  onApproved: () => void;
}) {
  const fields = finding.proposedFields;
  // DEL 7: inget implicit default - användaren måste själv välja väg.
  const [step, setStep] = useState<"choose" | "existing" | "new">("choose");

  // Stängknapp/ESC/overlay-klick: rent UI-avbrytande - INGEN dataändring,
  // INGET API-anrop. Fokus återgår till elementet som hade fokus (den
  // "Granska"-knapp som öppnade dialogen) när den stängs.
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
  }, []);

  function handleClose() {
    previouslyFocusedRef.current?.focus();
    onClose();
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") handleClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [services, setServices] = useState<AgreementServiceItem[] | null>(null);
  const [matchCandidates, setMatchCandidates] = useState<ServiceMatchCandidate[]>([]);
  const [contextError, setContextError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchAgreementsForBrf(finding.brf.id), fetchTvBroadbandMatchCandidates(finding.id)])
      .then(([agreements, candidates]) => {
        if (cancelled) return;
        setServices(agreements.flatMap((a) => a.services));
        setMatchCandidates(candidates);
      })
      .catch(() => {
        if (!cancelled) setContextError("Kunde inte hämta befintliga tjänster/matchförslag.");
      });
    return () => {
      cancelled = true;
    };
  }, [finding.id, finding.brf.id]);

  // ---- DEL 8/9/10: koppla till befintlig ----
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [comparisonRows, setComparisonRows] = useState<FieldComparisonRow[] | null>(null);
  const [checkedFields, setCheckedFields] = useState<Set<string>>(new Set());
  const [confirmedConflicts, setConfirmedConflicts] = useState<Set<string>>(new Set());
  const [existingBusy, setExistingBusy] = useState(false);
  const [existingError, setExistingError] = useState<string | null>(null);

  async function handleSelectService(serviceId: string) {
    setSelectedServiceId(serviceId);
    setComparisonRows(null);
    setExistingError(null);
    try {
      const rows = await fetchTvBroadbandFieldComparison(finding.id, serviceId);
      setComparisonRows(rows);
      // DEL 10: default = säkert (NYTT_FÄLT/SAMMA_VÄRDE ikryssat), konflikt AV.
      setCheckedFields(new Set(rows.filter((r) => !r.requiresConfirmation).map((r) => r.field)));
      setConfirmedConflicts(new Set());
    } catch {
      setExistingError("Kunde inte hämta fältjämförelse för denna tjänst.");
    }
  }

  function toggleField(field: string) {
    setCheckedFields((prev) => {
      const next = new Set(prev);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });
  }
  function toggleConfirm(field: string) {
    setConfirmedConflicts((prev) => {
      const next = new Set(prev);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });
  }

  async function handleSubmitExisting() {
    if (!selectedServiceId || !comparisonRows) return;
    setExistingBusy(true);
    setExistingError(null);
    let approvedFields: ApprovedTvBroadbandFieldsInput = {};
    for (const row of comparisonRows) {
      if (!checkedFields.has(row.field)) continue;
      approvedFields = { ...approvedFields, ...fieldValueForApprovedInput(row.field, row.proposedValue) };
    }
    try {
      await approveTvBroadbandFinding(finding.id, {
        approvedFields,
        existingAgreementServiceId: selectedServiceId,
        confirmedConflictFields: [...confirmedConflicts],
      });
      onApproved();
    } catch (err) {
      setExistingError(err instanceof ApiError ? err.message : "Godkännande misslyckades.");
    } finally {
      setExistingBusy(false);
    }
  }

  // ---- DEL 17/18: skapa ny tjänst ----
  const [includeServiceType, setIncludeServiceType] = useState(!!fields.serviceType);
  const [serviceType, setServiceType] = useState<"BROADBAND" | "TV">(fields.serviceType ?? "BROADBAND");
  const [includeSupplier, setIncludeSupplier] = useState(false);
  const [supplierName, setSupplierName] = useState(fields.supplierNameCandidate ?? "");
  const [includeSpeed, setIncludeSpeed] = useState(false);
  const [speedDown, setSpeedDown] = useState(fields.speedDownMbps ?? 0);
  const [speedUp, setSpeedUp] = useState(fields.speedUpMbps ?? 0);
  const [includeGroupAgreement, setIncludeGroupAgreement] = useState(false);
  const [groupAgreement, setGroupAgreement] = useState(fields.groupAgreement ?? false);
  const [includeIncludedInFee, setIncludeIncludedInFee] = useState(false);
  const [includedInFee, setIncludedInFee] = useState(fields.includedInFee ?? false);
  const [includeFiber, setIncludeFiber] = useState(false);
  const [fiberToProperty, setFiberToProperty] = useState(fields.fiberToProperty ?? false);
  const [includeOpenNetwork, setIncludeOpenNetwork] = useState(false);
  const [openNetwork, setOpenNetwork] = useState(fields.openNetwork ?? false);
  const [includeNetworkOwner, setIncludeNetworkOwner] = useState(false);
  const [networkOwnerName, setNetworkOwnerName] = useState(fields.networkOwnerNameCandidate ?? "");
  const [includeKo, setIncludeKo] = useState(false);
  const [communicationsOperatorName, setCommunicationsOperatorName] = useState(fields.communicationsOperatorNameCandidate ?? "");
  const [includeTvPackage, setIncludeTvPackage] = useState(false);
  const [tvPackageName, setTvPackageName] = useState(fields.tvPackageName ?? "");
  const [includePrice, setIncludePrice] = useState(false);
  const [priceAmount, setPriceAmount] = useState(fields.costAmount ?? 0);
  const [priceUnit, setPriceUnit] = useState<PriceUnit>("PER_APARTMENT_MONTH");
  const [validFrom, setValidFrom] = useState("");
  const [confirmDuplicateCreate, setConfirmDuplicateCreate] = useState(false);

  const [newBusy, setNewBusy] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);
  const [duplicateBlocked, setDuplicateBlocked] = useState(false);

  const canSubmitNew = validFrom.trim().length > 0;

  async function handleSubmitNew() {
    if (!validFrom.trim()) {
      setNewError("Startdatum (validFrom) krävs - gissas aldrig automatiskt.");
      return;
    }
    setNewBusy(true);
    setNewError(null);
    const dto: ApproveTvBroadbandFindingInput = {
      approvedFields: {
        ...(includeServiceType ? { serviceType } : {}),
        ...(includeSupplier && supplierName.trim() ? { supplierName: supplierName.trim() } : {}),
        ...(includeSpeed ? { speedDownMbps: speedDown, speedUpMbps: speedUp } : {}),
        ...(includeGroupAgreement ? { groupAgreement } : {}),
        ...(includeIncludedInFee ? { includedInFee } : {}),
        ...(includeFiber ? { fiberToProperty } : {}),
        ...(includeOpenNetwork ? { openNetwork } : {}),
        ...(includeNetworkOwner && networkOwnerName.trim() ? { networkOwnerName: networkOwnerName.trim() } : {}),
        ...(includeKo && communicationsOperatorName.trim() ? { communicationsOperatorName: communicationsOperatorName.trim() } : {}),
        ...(includeTvPackage && tvPackageName.trim() ? { tvPackageName: tvPackageName.trim() } : {}),
      },
      validFrom,
      ...(includePrice ? { approvedPrice: { amount: priceAmount, unit: priceUnit } } : {}),
      ...(confirmDuplicateCreate ? { confirmDuplicateCreate: true } : {}),
    };
    try {
      await approveTvBroadbandFinding(finding.id, dto);
      onApproved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        setDuplicateBlocked(true);
        setNewError(err.message);
      } else {
        setNewError(err instanceof ApiError ? err.message : "Godkännande misslyckades.");
      }
    } finally {
      setNewBusy(false);
    }
  }

  const matchByServiceId = useMemo(
    () => new Map(matchCandidates.map((c) => [c.agreementServiceId, c])),
    [matchCandidates],
  );
  // DEL 5: sortera föreslagna matchningar överst.
  const sortedServices = useMemo(() => {
    if (!services) return [];
    const rank: Record<MatchStrength, number> = { EXACT: 3, LIKELY: 2, WEAK: 1, NONE: 0 };
    return [...services].sort((a, b) => {
      const ra = matchByServiceId.get(a.id)?.strength;
      const rb = matchByServiceId.get(b.id)?.strength;
      return (rb ? rank[rb] : -1) - (ra ? rank[ra] : -1);
    });
  }, [services, matchByServiceId]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/30 p-4"
      onClick={handleClose}
    >
      <div
        className="my-8 w-full max-w-4xl rounded-xl bg-white p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-start justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">Granska textfynd</h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Stäng"
            title="Stäng"
            className="-mr-1 -mt-1 rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="mb-3 text-xs text-slate-500">
          {finding.brf.name} · {finding.document.title}
          {finding.document.fiscalYear ? ` (${finding.document.fiscalYear})` : ""} · sida {finding.pageNumber ?? "?"}
        </p>

        <blockquote className="mb-3 rounded-md border border-slate-200 bg-slate-50 p-2.5 text-sm italic text-slate-700">
          &ldquo;{finding.excerpt}&rdquo;
        </blockquote>

        {contextError && <p className="mb-2 text-xs text-red-600">{contextError}</p>}

        {step === "choose" && (
          <div>
            <p className="mb-3 text-xs text-slate-500">
              Ett textfynd är inte ett avtal. Välj hur fyndet ska hanteras - inget skapas eller ändras förrän du
              bekräftar i nästa steg.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setStep("existing")}
                className="rounded-lg border border-blue-300 bg-blue-50 p-4 text-left hover:bg-blue-100"
              >
                <p className="text-sm font-semibold text-blue-900">Koppla till befintlig tjänst</p>
                <p className="mt-1 text-xs text-blue-800">
                  {services === null
                    ? "Laddar…"
                    : `${services.length} befintlig(a) TV-/bredbandstjänst(er) för denna BRF.`}
                </p>
              </button>
              <button
                type="button"
                onClick={() => setStep("new")}
                className="rounded-lg border border-slate-300 bg-white p-4 text-left hover:bg-slate-50"
              >
                <p className="text-sm font-semibold text-slate-800">Skapa ny tjänst</p>
                <p className="mt-1 text-xs text-slate-500">Använd endast om ingen befintlig tjänst rimligen stämmer.</p>
              </button>
            </div>
          </div>
        )}

        {step === "existing" && (
          <div>
            <button type="button" onClick={() => setStep("choose")} className="mb-3 text-xs text-blue-600 hover:underline">
              ← Byt val
            </button>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Befintliga tjänster</p>
                {services !== null && services.length === 0 && (
                  <p className="text-xs text-slate-400">Inga befintliga TV-/bredbandstjänster för denna BRF ännu.</p>
                )}
                <div className="max-h-80 space-y-2 overflow-y-auto">
                  {sortedServices.map((s) => (
                    <ExistingServiceCard
                      key={s.id}
                      service={s}
                      match={matchByServiceId.get(s.id)}
                      selected={selectedServiceId === s.id}
                      onSelect={() => handleSelectService(s.id)}
                    />
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Fältjämförelse</p>
                {!selectedServiceId && <p className="text-xs text-slate-400">Välj en tjänst till vänster för att se fältjämförelsen.</p>}
                {selectedServiceId && comparisonRows === null && !existingError && <p className="text-xs text-slate-400">Laddar…</p>}
                {selectedServiceId && comparisonRows && (
                  <FieldComparisonTable
                    rows={comparisonRows}
                    checkedFields={checkedFields}
                    onToggleField={toggleField}
                    confirmedConflicts={confirmedConflicts}
                    onToggleConfirm={toggleConfirm}
                  />
                )}
              </div>
            </div>
            {existingError && <p className="mt-2 text-xs text-red-600">{existingError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={onClose} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50">
                Avbryt
              </button>
              <button
                onClick={handleSubmitExisting}
                disabled={existingBusy || !selectedServiceId || checkedFields.size === 0}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {existingBusy ? "Kopplar…" : "Koppla och godkänn valda fält"}
              </button>
            </div>
          </div>
        )}

        {step === "new" && (
          <div>
            <button type="button" onClick={() => setStep("choose")} className="mb-3 text-xs text-blue-600 hover:underline">
              ← Byt val
            </button>
            <p className="mb-2 text-xs text-slate-500">
              Kryssa i ENDAST de fält texten ovan faktiskt styrker. Ett textfynd är inte ett avtal - varje fält skrivs
              bara om du uttryckligen bekräftar det.
            </p>

            <div className="space-y-2">
              {fields.serviceType && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeServiceType} onChange={(e) => setIncludeServiceType(e.target.checked)} />
                  Tjänstetyp:
                  <select
                    value={serviceType}
                    onChange={(e) => setServiceType(e.target.value as "BROADBAND" | "TV")}
                    disabled={!includeServiceType}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  >
                    <option value="BROADBAND">Bredband</option>
                    <option value="TV">TV</option>
                  </select>
                </label>
              )}

              {fields.supplierNameCandidate && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeSupplier} onChange={(e) => setIncludeSupplier(e.target.checked)} />
                  Leverantör:
                  <input
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    disabled={!includeSupplier}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  />
                </label>
              )}

              {(fields.speedDownMbps !== undefined || fields.speedUpMbps !== undefined) && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeSpeed} onChange={(e) => setIncludeSpeed(e.target.checked)} />
                  Hastighet:
                  <input
                    type="number"
                    min={0}
                    value={speedDown}
                    onChange={(e) => setSpeedDown(Number(e.target.value))}
                    disabled={!includeSpeed}
                    className="w-20 rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  />
                  /
                  <input
                    type="number"
                    min={0}
                    value={speedUp}
                    onChange={(e) => setSpeedUp(Number(e.target.value))}
                    disabled={!includeSpeed}
                    className="w-20 rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  />
                  Mbit/s
                </label>
              )}

              {fields.groupAgreement !== undefined && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeGroupAgreement} onChange={(e) => setIncludeGroupAgreement(e.target.checked)} />
                  Gruppavtal:
                  <select
                    value={groupAgreement ? "true" : "false"}
                    onChange={(e) => setGroupAgreement(e.target.value === "true")}
                    disabled={!includeGroupAgreement}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  >
                    <option value="true">Ja</option>
                    <option value="false">Nej</option>
                  </select>
                </label>
              )}

              {fields.includedInFee !== undefined && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeIncludedInFee} onChange={(e) => setIncludeIncludedInFee(e.target.checked)} />
                  Ingår i avgiften:
                  <select
                    value={includedInFee ? "true" : "false"}
                    onChange={(e) => setIncludedInFee(e.target.value === "true")}
                    disabled={!includeIncludedInFee}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  >
                    <option value="true">Ja</option>
                    <option value="false">Nej</option>
                  </select>
                </label>
              )}

              {fields.fiberToProperty !== undefined && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeFiber} onChange={(e) => setIncludeFiber(e.target.checked)} />
                  Fiber till fastigheten:
                  <select
                    value={fiberToProperty ? "true" : "false"}
                    onChange={(e) => setFiberToProperty(e.target.value === "true")}
                    disabled={!includeFiber}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  >
                    <option value="true">Ja</option>
                    <option value="false">Nej</option>
                  </select>
                </label>
              )}

              {fields.openNetwork !== undefined && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeOpenNetwork} onChange={(e) => setIncludeOpenNetwork(e.target.checked)} />
                  Öppet nät:
                  <select
                    value={openNetwork ? "true" : "false"}
                    onChange={(e) => setOpenNetwork(e.target.value === "true")}
                    disabled={!includeOpenNetwork}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  >
                    <option value="true">Ja</option>
                    <option value="false">Nej</option>
                  </select>
                </label>
              )}

              {fields.networkOwnerNameCandidate && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeNetworkOwner} onChange={(e) => setIncludeNetworkOwner(e.target.checked)} />
                  Nätägare:
                  <input
                    value={networkOwnerName}
                    onChange={(e) => setNetworkOwnerName(e.target.value)}
                    disabled={!includeNetworkOwner}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  />
                </label>
              )}

              {fields.communicationsOperatorNameCandidate && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeKo} onChange={(e) => setIncludeKo(e.target.checked)} />
                  Kommunikationsoperatör:
                  <input
                    value={communicationsOperatorName}
                    onChange={(e) => setCommunicationsOperatorName(e.target.value)}
                    disabled={!includeKo}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  />
                </label>
              )}

              {fields.tvPackageName && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeTvPackage} onChange={(e) => setIncludeTvPackage(e.target.checked)} />
                  TV-paket:
                  <input
                    value={tvPackageName}
                    onChange={(e) => setTvPackageName(e.target.value)}
                    disabled={!includeTvPackage}
                    className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                  />
                </label>
              )}

              {fields.costAmount !== undefined && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-2">
                  <label className="flex flex-wrap items-center gap-2 text-sm">
                    <input type="checkbox" checked={includePrice} onChange={(e) => setIncludePrice(e.target.checked)} />
                    Bekräfta att detta ÄR ett tjänstepris (inte bara en kostnadsrad i en not/tabell):
                    <input
                      type="number"
                      value={priceAmount}
                      onChange={(e) => setPriceAmount(Number(e.target.value))}
                      disabled={!includePrice}
                      className="w-28 rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                    />
                    <select
                      value={priceUnit}
                      onChange={(e) => setPriceUnit(e.target.value as PriceUnit)}
                      disabled={!includePrice}
                      className="rounded-md border border-slate-300 px-1.5 py-0.5 text-sm disabled:opacity-50"
                    >
                      {(Object.entries(PRICE_UNIT_LABELS) as [PriceUnit, string][]).map(([unit, label]) => (
                        <option key={unit} value={unit}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="mt-1 text-[11px] text-amber-700">
                    Kostnadsbeloppet ({fields.costAmount} kr) är ENDAST ett textutdrag, inte automatiskt uttolkat som
                    pris - se excerptet ovan innan du bekräftar.
                  </p>
                </div>
              )}
            </div>

            <label className="mt-3 block text-xs font-medium text-slate-600">
              Startdatum för tjänsten (validFrom) - krävs, gissas aldrig automatiskt
            </label>
            <input
              type="date"
              value={validFrom}
              onChange={(e) => setValidFrom(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />

            {duplicateBlocked && (
              <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-2">
                <label className="flex items-start gap-2 text-xs text-amber-800">
                  <input
                    type="checkbox"
                    checked={confirmDuplicateCreate}
                    onChange={(e) => {
                      setConfirmDuplicateCreate(e.target.checked);
                      if (e.target.checked) setNewError(null);
                    }}
                  />
                  Jag har kontrollerat de befintliga tjänsterna och vill ändå skapa en ny, separat tjänst.
                </label>
              </div>
            )}
            {newError && <p className="mt-2 text-xs text-red-600">{newError}</p>}

            <div className="mt-4 flex justify-end gap-2">
              <button onClick={onClose} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50">
                Avbryt
              </button>
              <button
                onClick={handleSubmitNew}
                disabled={newBusy || !canSubmitNew || (duplicateBlocked && !confirmDuplicateCreate)}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {newBusy ? "Skapar…" : "Skapa ny tjänst och godkänn valda fält"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TvBroadbandReviewPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const status = (searchParams.get("status") as ContactRecordVerificationStatus | null) ?? "UNVERIFIED";
  const brfId = searchParams.get("brfId") ?? undefined;
  // BRF-025C DEL 24: kompletterande, KLIENTSIDES aktualitetsfilter -
  // ingen ny tung sökmotor, bara ett filter över redan hämtad data
  // (finding.currency finns redan i varje svar).
  const currencyFilter = (searchParams.get("aktualitet") as "HISTORICAL" | "CURRENT" | null) ?? "ALL";

  const [items, setItems] = useState<TvBroadbandFinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [approveTarget, setApproveTarget] = useState<TvBroadbandFinding | null>(null);

  function setParam(key: string, value: string | null) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    router.push(`/tv-broadband/review?${params.toString()}`);
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchTvBroadbandFindings({ status, brfId });
        if (!cancelled) setItems(data);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta granskningskön.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [status, brfId, refreshToken]);

  async function handleReject(finding: TvBroadbandFinding) {
    setBusyId(finding.id);
    try {
      await rejectTvBroadbandFinding(finding.id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Avvisning misslyckades.");
    } finally {
      setBusyId(null);
    }
  }

  const counts = useMemo(() => {
    const byStatus: Record<string, number> = {};
    for (const s of STATUS_OPTIONS) byStatus[s] = items.filter((i) => i.verificationStatus === s).length;
    return byStatus;
  }, [items]);

  const visibleItems = useMemo(() => {
    if (currencyFilter === "ALL") return items;
    if (currencyFilter === "HISTORICAL") return items.filter((i) => i.currency === "HISTORICAL");
    return items.filter((i) => i.currency === "CURRENT_PRIORITY" || i.currency === "RECENT");
  }, [items, currencyFilter]);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">TV &amp; bredband — Granskning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Textfynd från årsredovisningar. Ett fynd är ENDAST ett förslag - inget AgreementService/Agreement skapas
          förrän du uttryckligen godkänner specifika fält nedan. Ingen &quot;godkänn alla&quot;-funktion finns
          medvetet.
        </p>
        {brfId && (
          <button
            onClick={() => setParam("brfId", null)}
            className="mt-2 inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
          >
            Filtrerat till en BRF ✕
          </button>
        )}
      </header>

      <div className="mb-2 flex flex-wrap items-center gap-2">
        {STATUS_OPTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setParam("status", s)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              status === s ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {STATUS_LABELS[s]} ({counts[s] ?? 0})
          </button>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-slate-400">Aktualitet:</span>
        {(["ALL", "CURRENT", "HISTORICAL"] as const).map((f) => (
          <button
            key={f}
            onClick={() => setParam("aktualitet", f === "ALL" ? null : f)}
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${
              currencyFilter === f ? "border border-blue-600 bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {f === "ALL" ? "Alla" : f === "CURRENT" ? "Aktuell/nyligen" : "Historisk"}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && visibleItems.length === 0 && (
        <p className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
          Inga fynd matchar de valda filtren.
        </p>
      )}

      <div className="space-y-3">
        {visibleItems.map((finding) => (
          <div key={finding.id} className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/brf/${finding.brf.id}#sektion-tv-bredband`} className="text-sm font-medium text-blue-700 hover:underline">
                  {finding.brf.name}
                </Link>
                <span className="text-xs text-slate-400">·</span>
                <span className="text-xs text-slate-600">
                  {finding.document.title}
                  {finding.document.fiscalYear ? ` (${finding.document.fiscalYear})` : ""} · sida {finding.pageNumber ?? "?"}
                </span>
                <CurrencyBadge currency={finding.currency} />
                {finding.matchState && <MatchStateBadge matchState={finding.matchState} />}
              </div>
              <div className="flex items-center gap-2">
                <span className="inline-block whitespace-nowrap rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                  {TV_BROADBAND_FINDING_TYPE_LABELS[finding.findingType]}
                </span>
                <StatusBadge status={finding.verificationStatus} />
              </div>
            </div>

            <blockquote className="mb-2 rounded-md border border-slate-100 bg-slate-50 p-2 text-sm italic text-slate-700">
              &ldquo;{finding.excerpt}&rdquo;
            </blockquote>

            <div className="mb-2 flex flex-wrap gap-1.5">
              {proposedFieldEntries(finding.proposedFields).map((entry) => (
                <span key={entry.key} className="inline-block rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                  {entry.label}: {entry.value}
                </span>
              ))}
              {finding.identifiedSupplier && (
                <span className="inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                  Matchad leverantör: {finding.identifiedSupplier.name}
                </span>
              )}
            </div>

            {finding.verificationStatus === "VERIFIED" && finding.linkedAgreementService && (
              <p className="mb-2 text-xs text-emerald-700">
                Godkänt {formatDate(finding.verifiedAt)} →{" "}
                <Link href={`/agreements/${finding.linkedAgreementService.agreementId}`} className="underline">
                  Visa tjänst →
                </Link>
              </p>
            )}

            {finding.verificationStatus === "UNVERIFIED" && (
              <div className="flex gap-2">
                <button
                  onClick={() => setApproveTarget(finding)}
                  className="rounded-md border border-emerald-300 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                >
                  Granska
                </button>
                <button
                  onClick={() => handleReject(finding)}
                  disabled={busyId === finding.id}
                  className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  Avvisa
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {approveTarget && (
        <ReviewDialog
          finding={approveTarget}
          onClose={() => setApproveTarget(null)}
          onApproved={() => {
            setApproveTarget(null);
            setRefreshToken((t) => t + 1);
          }}
        />
      )}
    </div>
  );
}

export default function TvBroadbandReviewPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <TvBroadbandReviewPageInner />
    </Suspense>
  );
}
