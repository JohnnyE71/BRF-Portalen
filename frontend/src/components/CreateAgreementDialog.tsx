"use client";

import { FormEvent, useState } from "react";
import {
  AgreementDetail,
  ApiError,
  DataQualityLevel,
  DocumentItem,
  createAgreement,
} from "@/lib/api";

const DATA_QUALITY_OPTIONS: DataQualityLevel[] = ["VERIFIED", "CALCULATED", "INFERRED", "UNKNOWN"];

interface Props {
  brfId: string;
  documents: DocumentItem[];
  onClose: () => void;
  onCreated: (agreement: AgreementDetail) => void;
}

/**
 * Skapar bara avtalshöljet (BRF-Portalen skiljer avtal från tjänster - se
 * ARCHITECTURE.md). Leverantör hör hemma på TJÄNSTEN, inte avtalet, så nästa
 * steg efter att detta avtal skapats är att lägga till en tjänst.
 */
export function CreateAgreementDialog({ brfId, documents, onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [noticePeriodMonths, setNoticePeriodMonths] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);
  const [renewalPeriodMonths, setRenewalPeriodMonths] = useState("");
  const [comment, setComment] = useState("");

  const [sourceDocumentId, setSourceDocumentId] = useState("");
  const [sourcePageNumber, setSourcePageNumber] = useState("");
  const [dataQuality, setDataQuality] = useState<DataQualityLevel>("VERIFIED");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const hasAnyField =
        name.trim() || startDate || endDate || noticePeriodMonths || autoRenew || comment.trim();
      const agreement = await createAgreement(brfId, {
        name: name.trim() || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        noticePeriodMonths: noticePeriodMonths ? Number(noticePeriodMonths) : undefined,
        autoRenew: autoRenew || undefined,
        renewalPeriodMonths: autoRenew && renewalPeriodMonths ? Number(renewalPeriodMonths) : undefined,
        comment: comment.trim() || undefined,
        source: hasAnyField
          ? {
              documentId: sourceDocumentId || undefined,
              pageNumber: sourceDocumentId && sourcePageNumber ? Number(sourcePageNumber) : undefined,
              dataQuality,
            }
          : undefined,
      });
      onCreated(agreement);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Avtalet kunde inte skapas.");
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
        <h2 className="mb-1 text-lg font-semibold text-slate-900">Lägg till avtal</h2>
        <p className="mb-4 text-xs text-slate-500">
          Skapar avtalshöljet. Leverantör och tjänster (bredband/TV) läggs till i nästa steg.
        </p>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Avtalsnamn</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="T.ex. Tele2 gruppavtal 2024–2029"
              className={inputClass}
            />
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
              id="autoRenew"
              type="checkbox"
              checked={autoRenew}
              onChange={(e) => setAutoRenew(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            <label htmlFor="autoRenew" className="text-sm text-slate-700">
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
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={2}
              className={inputClass}
            />
          </div>

          <div className="border-t border-slate-200 pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Källa (valfritt)</p>
            <div className="space-y-2">
              <select
                value={sourceDocumentId}
                onChange={(e) => setSourceDocumentId(e.target.value)}
                className={inputClass}
              >
                <option value="">Manuellt registrerad (inget dokument)</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                    {d.fiscalYear ? ` (${d.fiscalYear})` : ""}
                  </option>
                ))}
              </select>
              {sourceDocumentId && (
                <input
                  type="number"
                  min={1}
                  value={sourcePageNumber}
                  onChange={(e) => setSourcePageNumber(e.target.value)}
                  placeholder="Sida (valfritt)"
                  className={inputClass}
                />
              )}
              <select
                value={dataQuality}
                onChange={(e) => setDataQuality(e.target.value as DataQualityLevel)}
                className={inputClass}
              >
                {DATA_QUALITY_OPTIONS.map((q) => (
                  <option key={q} value={q}>
                    Datakvalitet: {q}
                  </option>
                ))}
              </select>
            </div>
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
              {submitting ? "Skapar…" : "Skapa avtal"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
