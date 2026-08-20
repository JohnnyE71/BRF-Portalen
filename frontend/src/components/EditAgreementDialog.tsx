"use client";

import { FormEvent, useState } from "react";
import { AgreementDetail, ApiError, updateAgreement } from "@/lib/api";

interface Props {
  agreement: AgreementDetail;
  onClose: () => void;
  onSaved: (agreement: AgreementDetail) => void;
}

/** Redigering (BRF-006 krav #22) - status kan INTE ändras här (se "Avsluta avtal i förtid"). */
export function EditAgreementDialog({ agreement, onClose, onSaved }: Props) {
  const [name, setName] = useState(agreement.name ?? "");
  const [startDate, setStartDate] = useState(agreement.startDate?.slice(0, 10) ?? "");
  const [endDate, setEndDate] = useState(agreement.endDate?.slice(0, 10) ?? "");
  const [noticePeriodMonths, setNoticePeriodMonths] = useState(
    agreement.noticePeriodMonths !== null ? String(agreement.noticePeriodMonths) : "",
  );
  const [autoRenew, setAutoRenew] = useState(agreement.autoRenew ?? false);
  const [renewalPeriodMonths, setRenewalPeriodMonths] = useState(
    agreement.renewalPeriodMonths !== null ? String(agreement.renewalPeriodMonths) : "",
  );
  const [comment, setComment] = useState(agreement.comment ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const updated = await updateAgreement(agreement.id, {
        name: name.trim() || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        noticePeriodMonths: noticePeriodMonths ? Number(noticePeriodMonths) : undefined,
        autoRenew,
        renewalPeriodMonths: autoRenew && renewalPeriodMonths ? Number(renewalPeriodMonths) : undefined,
        comment: comment.trim() || undefined,
        source: { dataQuality: "VERIFIED" },
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Avtalet kunde inte uppdateras.");
    } finally {
      setSubmitting(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500";
  const labelClass = "mb-1 block text-sm font-medium text-slate-700";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4 py-8 overflow-y-auto">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <h2 className="mb-4 text-lg font-semibold text-slate-900">Redigera avtal</h2>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Avtalsnamn</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Startdatum</label>
              <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Slutdatum</label>
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={inputClass} />
            </div>
          </div>
          <div>
            <label className={labelClass}>Uppsägningstid (månader)</label>
            <input
              type="number"
              min={0}
              value={noticePeriodMonths}
              onChange={(e) => setNoticePeriodMonths(e.target.value)}
              className={inputClass}
            />
          </div>
          <div className="flex items-center gap-2">
            <input
              id="editAutoRenew"
              type="checkbox"
              checked={autoRenew}
              onChange={(e) => setAutoRenew(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            <label htmlFor="editAutoRenew" className="text-sm text-slate-700">
              Förlängs automatiskt
            </label>
          </div>
          {autoRenew && (
            <div>
              <label className={labelClass}>Förlängningsperiod (månader)</label>
              <input
                type="number"
                min={0}
                value={renewalPeriodMonths}
                onChange={(e) => setRenewalPeriodMonths(e.target.value)}
                className={inputClass}
              />
            </div>
          )}
          <div>
            <label className={labelClass}>Kommentar</label>
            <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className={inputClass} />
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
              {submitting ? "Sparar…" : "Spara"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
