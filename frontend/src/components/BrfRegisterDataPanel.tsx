"use client";

import { useEffect, useState } from "react";
import {
  ApiError,
  BrfRegisterDataResponse,
  PHYSICAL_IDENTITY_STATUS_LABELS,
  REGISTER_COMPARISON_LABELS,
  RegisterComparisonOutcome,
  SCB_REGISTER_STATUS_LABELS,
  fetchBrfRegisterData,
} from "@/lib/api";

/**
 * BRF-141 — External Register Data Workspace. Ren läsvy: visar vad
 * respektive externt register FAKTISKT innehåller (redan lagrat), skild
 * från BRF-Portalens bearbetade/canonical data (Översikt) och "Fysisk
 * identitet" (den bearbetade identity-/granskningsarbetsytan, rörs inte
 * härifrån). Ingen redigering, ingen apply-knapp, inget externt anrop.
 */
interface Props {
  brfId: string;
}

const STATUS_TONE: Record<string, string> = {
  VERIFIED: "bg-emerald-100 text-emerald-700",
  MATCHED: "bg-emerald-100 text-emerald-700",
  AVAILABLE: "bg-emerald-100 text-emerald-700",
  CANDIDATE: "bg-amber-100 text-amber-700",
  MUNICIPALITY_CONFLICT: "bg-amber-100 text-amber-700",
  CONFLICT: "bg-red-100 text-red-700",
  DUPLICATE_ORG_NUMBER: "bg-red-100 text-red-700",
  UNRESOLVED: "bg-slate-100 text-slate-600",
  NO_BRF: "bg-slate-100 text-slate-600",
  NOT_AVAILABLE: "bg-slate-100 text-slate-500",
};

function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[status] ?? "bg-slate-100 text-slate-600"}`}>
      {label}
    </span>
  );
}

const COMPARISON_TONE: Record<RegisterComparisonOutcome, string> = {
  OVERENSSTAMMER: "text-emerald-700",
  AVVIKER: "text-amber-700",
  EJ_JAMFORBART: "text-slate-500",
  SAKNAS: "text-slate-400",
};

function Field({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="text-sm text-slate-700">{value ?? "—"}</dd>
    </div>
  );
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

export function BrfRegisterDataPanel({ brfId }: Props) {
  const [data, setData] = useState<BrfRegisterDataResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchBrfRegisterData(brfId)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta registerdata.");
      });
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <p className="text-sm text-slate-400">Laddar registerdata…</p>;

  return (
    <div className="space-y-4">
      {/* KÄLLSAMMANFATTNING */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-700">Registerkällor</h3>
        <div className="mt-2 flex flex-wrap gap-4 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-slate-500">Bolagsverket</span>
            <StatusBadge
              status={data.bolagsverket.status}
              label={data.bolagsverket.status === "AVAILABLE" ? "Tillgänglig" : "Saknas"}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-slate-500">SCB</span>
            <StatusBadge status={data.scb.status} label={SCB_REGISTER_STATUS_LABELS[data.scb.status]} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-slate-500">Lantmäteriet</span>
            <StatusBadge
              status={data.lantmateriet.status}
              label={PHYSICAL_IDENTITY_STATUS_LABELS[data.lantmateriet.status]}
            />
          </div>
        </div>
      </section>

      {/* BOLAGSVERKET */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-700">Bolagsverket</h3>
        {data.bolagsverket.data ? (
          <>
            <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Field label="Organisationsnummer" value={data.bolagsverket.data.organisationNumber} />
              <Field label="Registrerat namn" value={data.bolagsverket.data.name} />
              <Field label="Juridisk form" value={data.bolagsverket.data.organisationForm} />
              <Field label="Status" value={data.bolagsverket.data.organisationStatus} />
              <Field
                label="Registrerad adress"
                value={[data.bolagsverket.data.correspondenceCareOf, data.bolagsverket.data.correspondenceStreet].filter(Boolean).join(", ") || null}
              />
              <Field
                label="Postnummer/ort"
                value={[data.bolagsverket.data.correspondencePostalCode, data.bolagsverket.data.correspondencePostalCity].filter(Boolean).join(" ") || null}
              />
              <Field label="Registreringsdatum" value={data.bolagsverket.data.registeredAt?.slice(0, 10) ?? null} />
            </dl>
            <p className="mt-2 text-xs text-slate-400">Källa: Bolagsverket · Senast hämtad {formatDateTime(data.bolagsverket.data.fetchedAt)}</p>
          </>
        ) : (
          <p className="mt-2 text-sm text-slate-500">Ingen lagrad Bolagsverket-information finns för föreningen.</p>
        )}
      </section>

      {/* SCB */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-700">SCB</h3>
        {data.scb.data ? (
          <>
            <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Field label="Matchstatus" value={SCB_REGISTER_STATUS_LABELS[data.scb.status]} />
              <Field label="Organisationsnummer" value={data.scb.data.organisationNumber} />
              <Field label="Företagsnamn (SCB)" value={data.scb.data.scbName} />
              <Field label="Kommun" value={data.scb.data.municipalityName} />
              <Field label="Telefonstatus" value={data.scb.data.phoneStatus} />
              <Field label="E-poststatus" value={data.scb.data.emailStatus} />
            </dl>
            <p className="mt-2 text-xs text-slate-400">Källa: SCB Företagsregister · Senast hämtad {formatDateTime(data.scb.data.fetchedAt)}</p>
          </>
        ) : (
          <p className="mt-2 text-sm text-slate-500">Ingen matchad SCB-post finns.</p>
        )}
      </section>

      {/* LANTMÄTERIET */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-700">Lantmäteriet</h3>
        {data.lantmateriet.status === "VERIFIED" ? (
          <>
            <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Field
                label="Verifieringsmetod"
                value={data.lantmateriet.verificationMode === "ADDRESS_BASED" ? "Adressbaserad" : data.lantmateriet.verificationMode === "REGISTER_UNIT_BASED" ? "Registerenhetsbaserad" : "Okänd"}
              />
              <Field
                label="Fysisk adress"
                value={
                  data.lantmateriet.primaryAddress
                    ? [data.lantmateriet.primaryAddress.street, [data.lantmateriet.primaryAddress.postalCode, data.lantmateriet.primaryAddress.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")
                    : null
                }
              />
            </dl>

            <div className="mt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Fastigheter ({data.lantmateriet.properties.length})</p>
              <ul className="mt-1 space-y-1">
                {data.lantmateriet.properties.map((p) => (
                  <li key={p.objectId} className="text-sm text-slate-700">
                    {p.designation ?? "(okänd beteckning)"}
                    {p.arealSqm ? <span className="text-slate-400"> · {p.arealSqm.toLocaleString("sv-SE")} m²</span> : null}
                  </li>
                ))}
                {data.lantmateriet.properties.length === 0 && <li className="text-sm text-slate-400">Inga fastigheter registrerade.</li>}
              </ul>
            </div>

            <div className="mt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Byggnader ({data.lantmateriet.buildings.length})</p>
              <ul className="mt-1 space-y-1">
                {data.lantmateriet.buildings.map((b) => (
                  <li key={b.objectId} className="text-sm text-slate-700">
                    Byggnad {b.objectId.slice(0, 8)}
                    {b.isMainBuilding ? <span className="ml-1 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] text-blue-700">huvudbyggnad</span> : null}
                    {b.constructionYear ? <span className="text-slate-400"> · byggår {b.constructionYear}</span> : null}
                  </li>
                ))}
                {data.lantmateriet.buildings.length === 0 && <li className="text-sm text-slate-400">Inga byggnader registrerade.</li>}
              </ul>
            </div>

            <p className="mt-3 text-xs text-slate-400">
              Källa: {data.lantmateriet.provenance.addressSource}
              {data.lantmateriet.provenance.firstVerifiedAt && ` · Först verifierad ${formatDateTime(data.lantmateriet.provenance.firstVerifiedAt)}`}
              {data.lantmateriet.provenance.lastVerifiedAt && ` · Senast verifierad ${formatDateTime(data.lantmateriet.provenance.lastVerifiedAt)}`}
            </p>
          </>
        ) : (
          <p className="mt-2 text-sm text-slate-500">
            {data.lantmateriet.status === "UNRESOLVED"
              ? "Ingen verifierad fysisk identitet finns ännu."
              : data.lantmateriet.status === "CONFLICT"
                ? "Fysisk identitet kräver mänsklig granskning (konflikt) - se fliken Fysisk identitet."
                : "Fysisk identitet är en kandidat, ännu inte verifierad."}
          </p>
        )}
      </section>

      {/* KÄLLJÄMFÖRELSE */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-700">Källjämförelse</h3>
        <dl className="mt-3 grid grid-cols-2 gap-y-2 sm:grid-cols-4">
          {(
            [
              ["organisationNumber", "Organisationsnummer"],
              ["name", "Namn"],
              ["municipality", "Kommun"],
              ["correspondenceAddress", "Registrerad adress"],
            ] as const
          ).map(([key, label]) => (
            <div key={key}>
              <dt className="text-xs text-slate-400">{label}</dt>
              <dd className={`text-sm font-medium ${COMPARISON_TONE[data.comparison[key]]}`}>{REGISTER_COMPARISON_LABELS[data.comparison[key]]}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-slate-400">
          Registrerad/postal adress (Bolagsverket) och fysisk byggnadsadress (Lantmäteriet) är olika typer av uppgifter och jämförs aldrig mot varandra här - en avvikelse mellan dem betyder inte en konflikt.
        </p>
      </section>
    </div>
  );
}
