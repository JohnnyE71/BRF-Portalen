"use client";

import { FormEvent, useEffect, useState } from "react";
import {
  AgreementDetail,
  ApiError,
  DataQualityLevel,
  PriceUnit,
  ServiceType,
  Supplier,
  createAgreementService,
  createSupplier,
  fetchSuppliers,
} from "@/lib/api";

const SERVICE_TYPE_OPTIONS: { value: ServiceType; label: string }[] = [
  { value: "BROADBAND", label: "Bredband" },
  { value: "TV", label: "TV" },
  { value: "TELEPHONY", label: "Telefoni" },
  { value: "OTHER", label: "Övrigt" },
];

const DATA_QUALITY_OPTIONS: DataQualityLevel[] = ["VERIFIED", "CALCULATED", "INFERRED", "UNKNOWN"];

interface Props {
  agreementId: string;
  agreementStartDate: string | null;
  onClose: () => void;
  onSaved: (agreement: AgreementDetail) => void;
}

/** Tri-state: null = okänt (BRF-006 krav #7 - "gruppavtal ja/nej/okänt"). */
type GroupAgreementChoice = "unknown" | "yes" | "no";

function triStateToBoolean(choice: GroupAgreementChoice): boolean | undefined {
  return choice === "unknown" ? undefined : choice === "yes";
}

export function AddServiceDialog({ agreementId, agreementStartDate, onClose, onSaved }: Props) {
  const [serviceType, setServiceType] = useState<ServiceType>("BROADBAND");
  const [supplierName, setSupplierName] = useState("");
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [validFrom, setValidFrom] = useState(agreementStartDate?.slice(0, 10) ?? "");
  const [validTo, setValidTo] = useState("");
  const [groupAgreement, setGroupAgreement] = useState<GroupAgreementChoice>("unknown");
  const [includedInFee, setIncludedInFee] = useState<GroupAgreementChoice>("unknown");

  const [speedDownMbps, setSpeedDownMbps] = useState("");
  const [speedUpMbps, setSpeedUpMbps] = useState("");
  const [tvPackageName, setTvPackageName] = useState("");
  const [tvBoxCount, setTvBoxCount] = useState("");
  // BRF-025A DEL 10/18: endast relevanta för BROADBAND.
  const [fiberToProperty, setFiberToProperty] = useState<GroupAgreementChoice>("unknown");
  const [openNetwork, setOpenNetwork] = useState<GroupAgreementChoice>("unknown");
  const [networkOwnerName, setNetworkOwnerName] = useState("");
  const [communicationsOperatorName, setCommunicationsOperatorName] = useState("");
  const [notes, setNotes] = useState("");

  const [priceAmount, setPriceAmount] = useState("");
  const [priceUnit, setPriceUnit] = useState<PriceUnit>("PER_APARTMENT_MONTH");
  const [priceDataQuality, setPriceDataQuality] = useState<DataQualityLevel>("VERIFIED");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSuppliers()
      .then(setSuppliers)
      .catch(() => setSuppliers([]));
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      let supplierId: string | undefined;
      if (supplierName.trim()) {
        const supplier = await createSupplier(supplierName.trim());
        supplierId = supplier.id;
      }
      let networkOwnerId: string | undefined;
      if (serviceType === "BROADBAND" && networkOwnerName.trim()) {
        const supplier = await createSupplier(networkOwnerName.trim());
        networkOwnerId = supplier.id;
      }
      let communicationsOperatorId: string | undefined;
      if (serviceType === "BROADBAND" && communicationsOperatorName.trim()) {
        const supplier = await createSupplier(communicationsOperatorName.trim());
        communicationsOperatorId = supplier.id;
      }

      const anyManualFieldSet =
        supplierId ||
        speedDownMbps ||
        tvPackageName ||
        groupAgreement !== "unknown" ||
        includedInFee !== "unknown" ||
        fiberToProperty !== "unknown" ||
        openNetwork !== "unknown" ||
        networkOwnerId ||
        communicationsOperatorId;

      const agreement = await createAgreementService(agreementId, {
        serviceType,
        supplierId,
        validFrom: validFrom || undefined,
        validTo: validTo || undefined,
        groupAgreement: triStateToBoolean(groupAgreement),
        includedInFee: triStateToBoolean(includedInFee),
        fiberToProperty: serviceType === "BROADBAND" ? triStateToBoolean(fiberToProperty) : undefined,
        openNetwork: serviceType === "BROADBAND" ? triStateToBoolean(openNetwork) : undefined,
        networkOwnerId: serviceType === "BROADBAND" ? networkOwnerId : undefined,
        communicationsOperatorId: serviceType === "BROADBAND" ? communicationsOperatorId : undefined,
        speedDownMbps: speedDownMbps ? Number(speedDownMbps) : undefined,
        speedUpMbps: speedUpMbps ? Number(speedUpMbps) : undefined,
        tvPackageName: tvPackageName.trim() || undefined,
        tvBoxCount: tvBoxCount ? Number(tvBoxCount) : undefined,
        notes: notes.trim() || undefined,
        source: anyManualFieldSet ? { dataQuality: priceDataQuality } : undefined,
        price: priceAmount
          ? { amount: Number(priceAmount), unit: priceUnit, dataQuality: priceDataQuality }
          : undefined,
      });
      onSaved(agreement);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Tjänsten kunde inte skapas.");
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
        <h2 className="mb-4 text-lg font-semibold text-slate-900">Lägg till tjänst</h2>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Tjänstetyp</label>
            <select value={serviceType} onChange={(e) => setServiceType(e.target.value as ServiceType)} className={inputClass}>
              {SERVICE_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelClass}>Leverantör</label>
            <input
              list="supplier-options"
              type="text"
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              placeholder="T.ex. Tele2"
              className={inputClass}
            />
            <datalist id="supplier-options">
              {suppliers.map((s) => (
                <option key={s.id} value={s.name} />
              ))}
            </datalist>
            <p className="mt-1 text-xs text-slate-400">Ny leverantör skapas automatiskt om namnet inte redan finns.</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Avtalsstart</label>
              <input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Avtalsslut</label>
              <input type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} className={inputClass} />
            </div>
          </div>

          {serviceType === "BROADBAND" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Hastighet ned (Mbit/s)</label>
                  <input type="number" min={0} value={speedDownMbps} onChange={(e) => setSpeedDownMbps(e.target.value)} className={inputClass} />
                </div>
                <div>
                  <label className={labelClass}>Hastighet upp (Mbit/s)</label>
                  <input type="number" min={0} value={speedUpMbps} onChange={(e) => setSpeedUpMbps(e.target.value)} className={inputClass} />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Fiber till fastigheten</label>
                  <select value={fiberToProperty} onChange={(e) => setFiberToProperty(e.target.value as GroupAgreementChoice)} className={inputClass}>
                    <option value="unknown">Okänt</option>
                    <option value="yes">Ja</option>
                    <option value="no">Nej</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Öppet nät</label>
                  <select value={openNetwork} onChange={(e) => setOpenNetwork(e.target.value as GroupAgreementChoice)} className={inputClass}>
                    <option value="unknown">Okänt</option>
                    <option value="yes">Ja</option>
                    <option value="no">Nej</option>
                  </select>
                </div>
              </div>

              <div>
                <label className={labelClass}>Nätägare</label>
                <input
                  list="supplier-options"
                  type="text"
                  value={networkOwnerName}
                  onChange={(e) => setNetworkOwnerName(e.target.value)}
                  placeholder="T.ex. Zitius"
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Kommunikationsoperatör</label>
                <input
                  list="supplier-options"
                  type="text"
                  value={communicationsOperatorName}
                  onChange={(e) => setCommunicationsOperatorName(e.target.value)}
                  placeholder="T.ex. iTUX"
                  className={inputClass}
                />
              </div>
            </>
          )}

          {serviceType === "TV" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Paketnamn</label>
                <input type="text" value={tvPackageName} onChange={(e) => setTvPackageName(e.target.value)} placeholder="T.ex. TV Bas" className={inputClass} />
              </div>
              <div>
                <label className={labelClass}>Antal boxar</label>
                <input type="number" min={0} value={tvBoxCount} onChange={(e) => setTvBoxCount(e.target.value)} className={inputClass} />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Gruppavtal</label>
              <select value={groupAgreement} onChange={(e) => setGroupAgreement(e.target.value as GroupAgreementChoice)} className={inputClass}>
                <option value="unknown">Okänt</option>
                <option value="yes">Ja</option>
                <option value="no">Nej</option>
              </select>
            </div>
            <div>
              <label className={labelClass}>Ingår i avgiften</label>
              <select value={includedInFee} onChange={(e) => setIncludedInFee(e.target.value as GroupAgreementChoice)} className={inputClass}>
                <option value="unknown">Okänt</option>
                <option value="yes">Ja</option>
                <option value="no">Nej</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelClass}>Kommentar</label>
            <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
          </div>

          <div className="border-t border-slate-200 pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Pris (valfritt)</p>
            <div className="grid grid-cols-2 gap-3">
              <input
                type="number"
                min={0}
                step="0.01"
                value={priceAmount}
                onChange={(e) => setPriceAmount(e.target.value)}
                placeholder="Belopp"
                className={inputClass}
              />
              <select value={priceUnit} onChange={(e) => setPriceUnit(e.target.value as PriceUnit)} className={inputClass}>
                <option value="PER_APARTMENT_MONTH">kr/lgh/mån</option>
                <option value="TOTAL_MONTH">kr/mån totalt</option>
                <option value="TOTAL_YEAR">kr/år totalt</option>
              </select>
            </div>
            {priceAmount && (
              <select
                value={priceDataQuality}
                onChange={(e) => setPriceDataQuality(e.target.value as DataQualityLevel)}
                className={`${inputClass} mt-2`}
              >
                {DATA_QUALITY_OPTIONS.map((q) => (
                  <option key={q} value={q}>
                    Datakvalitet: {q}
                  </option>
                ))}
              </select>
            )}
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
              {submitting ? "Sparar…" : "Lägg till tjänst"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
