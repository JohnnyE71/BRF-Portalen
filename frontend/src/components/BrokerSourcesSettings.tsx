"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * BRF-102 (tillägg): sektionen "Mäklarsidor" i Inställningar.
 *
 * Bärande princip: gränssnittet får ALDRIG ge intryck av att en funktion
 * fungerar bara för att en kryssruta finns. Vad varje källa faktiskt kan
 * bestäms av backendens register (kod), och en förmåga som inte är byggd
 * renderas som inaktiverad med en ärlig förklaring - inte som en tom ruta att
 * kryssa i.
 *
 * Detta är samma konfiguration som mäklardiscoveryn och Deep Check läser.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

type BrokerStatus =
  | "IMPLEMENTED"
  | "DISCOVERY_ONLY"
  | "NOT_IMPLEMENTED"
  | "POLICY_DISABLED";

interface BrokerSource {
  id: string;
  name: string;
  status: BrokerStatus;
  note: string;
  supports: {
    municipalityDiscovery: boolean;
    identityCheck: boolean;
    telecom: boolean;
    documents: boolean;
  };
  enabled: boolean;
  priority: number;
  municipalityDiscoveryEnabled: boolean;
  identityCheckEnabled: boolean;
  telecomEnabled: boolean;
  documentDiscoveryEnabled: boolean;
  configurable: boolean;
}

const STATUS_LABELS: Record<BrokerStatus, string> = {
  IMPLEMENTED: "Implementerad",
  DISCOVERY_ONLY: "Endast discovery",
  NOT_IMPLEMENTED: "Ej implementerad",
  POLICY_DISABLED: "Policy-avstängd",
};

const STATUS_TONE: Record<BrokerStatus, string> = {
  IMPLEMENTED: "bg-emerald-100 text-emerald-700",
  DISCOVERY_ONLY: "bg-blue-100 text-blue-700",
  NOT_IMPLEMENTED: "bg-slate-100 text-slate-500",
  POLICY_DISABLED: "bg-amber-100 text-amber-800",
};

const CAPABILITIES = [
  {
    key: "municipalityDiscoveryEnabled",
    supportKey: "municipalityDiscovery",
    label: "Kommun-discovery",
  },
  {
    key: "identityCheckEnabled",
    supportKey: "identityCheck",
    label: "Identitetskontroll",
  },
  { key: "telecomEnabled", supportKey: "telecom", label: "Telekom" },
  {
    key: "documentDiscoveryEnabled",
    supportKey: "documents",
    label: "Dokument",
  },
] as const;

export function BrokerSourcesSettings() {
  const [sources, setSources] = useState<BrokerSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${API_URL}/broker-discovery/sources`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSources((await response.json()) as BrokerSource[]);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Kunde inte läsa mäklarkällor: ${err.message}`
          : "Kunde inte läsa mäklarkällor.",
      );
    }
  }, []);

  // Hämtningen startas som en promise-kedja i stället för ett direkt anrop i
  // effektkroppen: all tillståndsuppdatering sker då efter att effekten
  // returnerat, vilket undviker den kaskad av omrenderingar som ett synkront
  // setState i en effekt ger (samma mönster som övriga sidor i portalen).
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  async function patch(id: string, body: Record<string, boolean | number>) {
    setSavingId(id);
    try {
      const response = await fetch(
        `${API_URL}/broker-discovery/sources/${id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) {
        const detail = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        throw new Error(detail?.message ?? `HTTP ${response.status}`);
      }
      await load();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kunde inte spara.");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <section className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-900">Mäklarsidor</h2>
      <p className="mt-1 text-sm text-slate-500">
        Vilka mäklarkällor portalen använder. Statusen speglar vad som
        <strong> faktiskt är byggt</strong> — en källa utan connector går inte
        att aktivera, oavsett hur användbar den vore. Samma inställningar
        används av kommun-discovery och av BRF-kontrollens mäklarsteg.
      </p>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {!sources && !error && (
        <p className="mt-3 text-sm text-slate-500">Laddar…</p>
      )}

      <ul className="mt-4 space-y-3">
        {sources?.map((source) => (
          <li
            key={source.id}
            className={`rounded-lg border p-4 ${
              source.enabled
                ? "border-slate-200"
                : "border-slate-200 bg-slate-50"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-900">
                {source.name}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[source.status]}`}
              >
                {STATUS_LABELS[source.status]}
              </span>
              <span className="text-[11px] text-slate-400">
                Prioritet {source.priority}
              </span>

              <label className="ml-auto inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={source.enabled}
                  disabled={!source.configurable || savingId === source.id}
                  onChange={(e) =>
                    void patch(source.id, { enabled: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-slate-300 disabled:opacity-40"
                />
                <span
                  className={
                    source.configurable ? "text-slate-700" : "text-slate-400"
                  }
                >
                  Aktiv
                </span>
              </label>
            </div>

            <p className="mt-1.5 text-xs text-slate-500">{source.note}</p>

            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
              {CAPABILITIES.map((capability) => {
                const supported = source.supports[capability.supportKey];
                const checked = source[capability.key];
                return (
                  <label
                    key={capability.key}
                    className="inline-flex items-center gap-1.5 text-xs"
                    title={
                      supported
                        ? undefined
                        : `${source.name} har ingen implementation för ${capability.label.toLowerCase()}.`
                    }
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={
                        !supported ||
                        !source.enabled ||
                        savingId === source.id
                      }
                      onChange={(e) =>
                        void patch(source.id, {
                          [capability.key]: e.target.checked,
                        })
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 disabled:opacity-40"
                    />
                    <span
                      className={
                        supported ? "text-slate-700" : "text-slate-400 line-through"
                      }
                    >
                      {capability.label}
                    </span>
                  </label>
                );
              })}
            </div>
          </li>
        ))}
      </ul>

      <p className="mt-4 text-[11px] text-slate-400">
        En överstruken förmåga saknar implementation i dagens kod. Att den syns
        här betyder att den är kartlagd — inte att den går att slå på.
      </p>
    </section>
  );
}
