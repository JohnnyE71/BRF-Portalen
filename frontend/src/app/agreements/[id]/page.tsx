"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AgreementDetail,
  AgreementServiceDetail,
  ApiError,
  FieldEvidenceItem,
  PRICE_UNIT_LABELS,
  PriceRecordItem,
  SERVICE_TYPE_LABELS,
  fetchAgreement,
  terminateAgreement,
} from "@/lib/api";
import { AgreementStatusBadge } from "@/components/AgreementStatusBadge";
import { DataQualityBadge } from "@/components/DataQualityBadge";
import { EditAgreementDialog } from "@/components/EditAgreementDialog";
import { AddPriceDialog } from "@/components/AddPriceDialog";

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function Card({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900">{value ?? "–"}</dd>
    </div>
  );
}

function evidenceValue(e: FieldEvidenceItem): string {
  if (e.valueDate !== undefined && e.valueDate !== null) return formatDate(e.valueDate);
  if (e.valueBool !== undefined && e.valueBool !== null) return e.valueBool ? "Ja" : "Nej";
  if (e.valueText !== undefined && e.valueText !== null) return e.valueText;
  if (e.valueSupplierName !== undefined && e.valueSupplierName !== null) return e.valueSupplierName;
  if (e.valueInt !== undefined && e.valueInt !== null) return String(e.valueInt);
  return "–";
}

function EvidenceTable({ items }: { items: FieldEvidenceItem[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-slate-500">Ingen källa/evidens registrerad ännu.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-slate-200 bg-slate-50 uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2 font-medium">Fält</th>
            <th className="px-3 py-2 font-medium">Värde</th>
            <th className="px-3 py-2 font-medium">Kvalitet</th>
            <th className="px-3 py-2 font-medium">Källa</th>
            <th className="px-3 py-2 font-medium">Registrerad</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((e) => (
            <tr key={e.id} className={`align-middle ${e.retractedAt ? "opacity-50" : ""}`}>
              <td className="px-3 py-2 font-medium text-slate-900">{e.fieldName}</td>
              <td className="px-3 py-2 text-slate-700">{evidenceValue(e)}</td>
              <td className="px-3 py-2">
                <DataQualityBadge quality={e.dataQuality} />
              </td>
              <td className="px-3 py-2 text-slate-600">
                {e.source.documentTitle ? (
                  <span>
                    {e.source.documentTitle}
                    {e.sourceReference.pageNumber ? `, sida ${e.sourceReference.pageNumber}` : ""}
                  </span>
                ) : (
                  <span>{e.source.type === "MANUAL_ENTRY" ? "Manuellt registrerad" : e.source.type}</span>
                )}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-slate-500">{formatDateTime(e.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PriceHistoryList({ prices }: { prices: PriceRecordItem[] }) {
  if (prices.length === 0) return <p className="text-xs text-slate-400">Ingen prishistorik.</p>;
  return (
    <ul className="space-y-1.5">
      {prices.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-slate-900">
            {p.amount.toLocaleString("sv-SE")} {PRICE_UNIT_LABELS[p.unit]}
          </span>
          <DataQualityBadge quality={p.dataQuality} />
          <span className="text-slate-500">från {formatDate(p.validFrom)}</span>
          {p.derivedPrices.map((d) => (
            <span key={d.unit} className="text-slate-400">
              · {d.amount.toLocaleString("sv-SE")} {PRICE_UNIT_LABELS[d.unit]} (beräknat)
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

function ServiceCard({
  service,
  onAddPrice,
}: {
  service: AgreementServiceDetail;
  onAddPrice: () => void;
}) {
  return (
    <div className="rounded-lg border border-slate-200 p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900">{SERVICE_TYPE_LABELS[service.serviceType]}</h3>
        <button onClick={onAddPrice} className="text-xs font-medium text-blue-600 hover:underline">
          + Lägg till pris
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Leverantör" value={service.supplierName} />
        {service.serviceType === "BROADBAND" ? (
          <Field
            label="Hastighet"
            value={
              service.speedDownMbps || service.speedUpMbps
                ? `${service.speedDownMbps ?? "?"}/${service.speedUpMbps ?? "?"} Mbit/s`
                : null
            }
          />
        ) : service.serviceType === "TV" ? (
          <>
            <Field label="Paket" value={service.tvPackageName} />
            <Field label="Antal boxar" value={service.tvBoxCount} />
          </>
        ) : null}
        <Field
          label="Gruppavtal"
          value={service.groupAgreement === null ? "Okänt" : service.groupAgreement ? "Ja" : "Nej"}
        />
        <Field label="Giltig från" value={formatDate(service.validFrom)} />
        <Field label="Giltig till" value={formatDate(service.validTo)} />
      </dl>
      {service.notes && <p className="mt-2 text-xs text-slate-500">{service.notes}</p>}

      <div className="mt-3">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Prishistorik</p>
        <PriceHistoryList prices={service.priceHistory} />
      </div>

      <div className="mt-3">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Källa/evidens</p>
        <EvidenceTable items={service.fieldEvidence} />
      </div>
    </div>
  );
}

export default function AgreementDetailPage() {
  const params = useParams<{ id: string }>();
  const [agreement, setAgreement] = useState<AgreementDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showEdit, setShowEdit] = useState(false);
  const [showTerminateConfirm, setShowTerminateConfirm] = useState(false);
  const [terminating, setTerminating] = useState(false);
  const [addPriceTarget, setAddPriceTarget] = useState<{ agreementId: string } | { agreementServiceId: string } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchAgreement(params.id);
        if (!cancelled) setAgreement(data);
      } catch {
        if (!cancelled) setError("Kunde inte hämta avtalet. Det kanske inte finns.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [params.id]);

  async function handleTerminate() {
    setTerminating(true);
    try {
      const updated = await terminateAgreement(params.id);
      setAgreement(updated);
      setShowTerminateConfirm(false);
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : "Kunde inte avsluta avtalet.");
    } finally {
      setTerminating(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      {agreement && (
        <Link href={`/brf/${agreement.brf.id}`} className="mb-4 inline-block text-sm text-blue-600 hover:underline">
          ← Tillbaka till {agreement.brf.name}
        </Link>
      )}

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {agreement && (
        <>
          <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                  {agreement.name || "Namnlöst avtal"}
                </h1>
                <AgreementStatusBadge status={agreement.status} />
              </div>
              <p className="mt-1 text-sm text-slate-500">{agreement.brf.name}</p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setShowEdit(true)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Redigera
              </button>
              {agreement.status !== "TERMINATED" && !showTerminateConfirm && (
                <button
                  onClick={() => setShowTerminateConfirm(true)}
                  className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                >
                  Avsluta avtal i förtid
                </button>
              )}
            </div>
          </header>

          {showTerminateConfirm && (
            <div className="mb-6 rounded-lg border border-red-200 bg-red-50 p-3">
              <p className="mb-2 text-sm text-red-800">
                Är du säker på att avtalet ska markeras som avslutat i förtid? Detta går inte att ångra via
                redigering.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={handleTerminate}
                  disabled={terminating}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {terminating ? "Avslutar…" : "Ja, avsluta avtalet"}
                </button>
                <button
                  onClick={() => setShowTerminateConfirm(false)}
                  disabled={terminating}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Avbryt
                </button>
              </div>
            </div>
          )}

          <div className="space-y-6">
            <Card title="Avtalsperiod">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Field label="Startdatum" value={formatDate(agreement.startDate)} />
                <Field label="Avtalslut" value={formatDate(agreement.endDate)} />
                <Field label="Uppsägningstid" value={agreement.noticePeriodMonths !== null ? `${agreement.noticePeriodMonths} månader` : null} />
                <Field
                  label="Automatisk förlängning"
                  value={
                    agreement.autoRenew === null
                      ? "Okänt"
                      : agreement.autoRenew
                        ? `Ja${agreement.renewalPeriodMonths ? ` (${agreement.renewalPeriodMonths} månader)` : ""}`
                        : "Nej"
                  }
                />
              </dl>
              {agreement.comment && (
                <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{agreement.comment}</p>
              )}
            </Card>

            <Card
              title="Tjänster"
              action={
                agreement.services.length === 0 ? (
                  <span className="text-xs text-slate-400">Lägg till tjänster från BRF-sidan</span>
                ) : undefined
              }
            >
              {agreement.services.length === 0 ? (
                <p className="text-sm text-slate-500">Inga tjänster kopplade till detta avtal ännu.</p>
              ) : (
                <div className="space-y-4">
                  {agreement.services.map((s) => (
                    <ServiceCard key={s.id} service={s} onAddPrice={() => setAddPriceTarget({ agreementServiceId: s.id })} />
                  ))}
                </div>
              )}
            </Card>

            {(agreement.priceHistory.length > 0 || agreement.services.length === 0) && (
              <Card
                title="Avtalsnivå-pris"
                action={
                  <button
                    onClick={() => setAddPriceTarget({ agreementId: agreement.id })}
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    + Lägg till pris
                  </button>
                }
              >
                <p className="mb-2 text-xs text-slate-500">
                  Pris kopplat till hela avtalet (t.ex. ett kombinerat gruppavtalspris), skilt från per-tjänst-priser.
                </p>
                <PriceHistoryList prices={agreement.priceHistory} />
              </Card>
            )}

            <Card title="Källa/evidens (avtal) & historik">
              <EvidenceTable items={agreement.fieldEvidence} />
            </Card>
          </div>

          {showEdit && (
            <EditAgreementDialog
              agreement={agreement}
              onClose={() => setShowEdit(false)}
              onSaved={(updated) => {
                setAgreement(updated);
                setShowEdit(false);
              }}
            />
          )}

          {addPriceTarget && (
            <AddPriceDialog
              target={addPriceTarget}
              onClose={() => setAddPriceTarget(null)}
              onSaved={(updated) => {
                setAgreement(updated);
                setAddPriceTarget(null);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
