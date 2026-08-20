"use client";

import { FormEvent, useState } from "react";
import { AgreementDetail, ApiError, DataQualityLevel, PriceUnit, addPriceToAgreement, addPriceToService } from "@/lib/api";

const DATA_QUALITY_OPTIONS: DataQualityLevel[] = ["VERIFIED", "CALCULATED", "INFERRED", "UNKNOWN"];

interface Props {
  target: { agreementId: string } | { agreementServiceId: string };
  onClose: () => void;
  onSaved: (agreement: AgreementDetail) => void;
}

/** Prishistorik är append-only (CLAUDE.md §14) - detta lägger alltid till en NY rad, ersätter aldrig en gammal. */
export function AddPriceDialog({ target, onClose, onSaved }: Props) {
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<PriceUnit>("PER_APARTMENT_MONTH");
  const [dataQuality, setDataQuality] = useState<DataQualityLevel>("VERIFIED");
  const [validFrom, setValidFrom] = useState(new Date().toISOString().slice(0, 10));
  const [vatIncluded, setVatIncluded] = useState<"unknown" | "yes" | "no">("unknown");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!amount) {
      setError("Ange ett belopp.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const dto = {
        amount: Number(amount),
        unit,
        dataQuality,
        validFrom: validFrom || undefined,
        vatIncluded: vatIncluded === "unknown" ? undefined : vatIncluded === "yes",
        source: { dataQuality },
      };
      const agreement =
        "agreementId" in target
          ? await addPriceToAgreement(target.agreementId, dto)
          : await addPriceToService(target.agreementServiceId, dto);
      onSaved(agreement);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Priset kunde inte sparas.");
    } finally {
      setSubmitting(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500";
  const labelClass = "mb-1 block text-sm font-medium text-slate-700";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4 py-8 overflow-y-auto">
      <div className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl">
        <h2 className="mb-1 text-lg font-semibold text-slate-900">Lägg till pris</h2>
        <p className="mb-4 text-xs text-slate-500">Ny prisrad - ersätter inte tidigare prishistorik.</p>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Belopp (kr)</label>
              <input type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} autoFocus />
            </div>
            <div>
              <label className={labelClass}>Enhet</label>
              <select value={unit} onChange={(e) => setUnit(e.target.value as PriceUnit)} className={inputClass}>
                <option value="PER_APARTMENT_MONTH">kr/lgh/mån</option>
                <option value="TOTAL_MONTH">kr/mån totalt</option>
                <option value="TOTAL_YEAR">kr/år totalt</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelClass}>Gäller från</label>
            <input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Moms ingår</label>
            <select value={vatIncluded} onChange={(e) => setVatIncluded(e.target.value as "unknown" | "yes" | "no")} className={inputClass}>
              <option value="unknown">Okänt</option>
              <option value="yes">Ja</option>
              <option value="no">Nej</option>
            </select>
          </div>
          <div>
            <label className={labelClass}>Datakvalitet</label>
            <select value={dataQuality} onChange={(e) => setDataQuality(e.target.value as DataQualityLevel)} className={inputClass}>
              {DATA_QUALITY_OPTIONS.map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Avbryt
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? "Sparar…" : "Lägg till pris"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
