"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ApiError,
  SearchDiscoverySettings,
  UpdateDocumentDiscoverySettingsInput,
  fetchDocumentDiscoverySettings,
  fetchSearchDiscoverySettings,
  updateDocumentDiscoverySettings,
} from "@/lib/api";
import { BrokerSourcesSettings } from "@/components/BrokerSourcesSettings";

/**
 * BRF-024E0 DEL 13: Inställningar-sidan - just nu en enda sektion
 * ("SearchProvider & API"). API-nyckeln finns ALDRIG i svaret denna sida
 * konsumerar (se search-settings.controller.ts) - endast `configured:
 * true/false` (DEL 24).
 */

function formatSek(value: number): string {
  return `${value.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kr`;
}

function formatCount(value: number): string {
  return value.toLocaleString("sv-SE");
}

// BRF-024E1 DEL 20: OFFICIAL_WEBSITE (Steg 2)/ANNUAL_REPORT_EXTERNAL (Steg 4) - null är äldre/ospecificerade BRF-024E0-rader.
const INTENT_LABELS: Record<string, string> = {
  OFFICIAL_WEBSITE: "Webbplatssökning (Steg 2)",
  ANNUAL_REPORT_EXTERNAL: "Årsredovisningssökning (Steg 4)",
  // BRF-026B: "Kompletterande källor" - separat, budgeterat steg.
  MANAGER_PAGE: "HSB / Riksbyggen",
  BROKER_SITE: "Mäklarsajter",
};
function intentLabel(intent: string | null): string {
  if (!intent) return "Ospecificerad (äldre körning)";
  return INTENT_LABELS[intent] ?? intent;
}

function UsageCell({ label, requestCount, estimatedCostSek }: { label: string; requestCount: number; estimatedCostSek: number }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold text-slate-900">{formatCount(requestCount)} anrop</p>
      <p className="text-xs text-slate-500">{formatSek(estimatedCostSek)}</p>
    </div>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<SearchDiscoverySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchSearchDiscoverySettings();
        if (!cancelled) setSettings(res);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta inställningar.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Inställningar</h1>
        <p className="mt-1 text-sm text-slate-500">Systeminställningar för BRF-Portalen.</p>
      </header>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {settings && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">SearchProvider &amp; API</h2>
          <p className="mt-1 text-sm text-slate-500">
            Extern sökleverantör för webb-/dokumentdiscovery (BRF-024D/024E). Se{" "}
            <Link href="/brfs/discovery/search" className="text-blue-600 hover:underline">
              Hitta webb &amp; dokument
            </Link>
            .
          </p>

          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Aktiv provider</dt>
              <dd className="mt-0.5 text-slate-900">{settings.providerLabel}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Status</dt>
              <dd className="mt-0.5">
                <span
                  className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                    settings.configured ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {settings.configured ? "Konfigurerad" : "Ej konfigurerad"}
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Standard sökbudget</dt>
              <dd className="mt-0.5 text-slate-900">{settings.defaultQueriesPerBrf} sökningar per BRF</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Pris</dt>
              <dd className="mt-0.5 text-slate-900">{settings.costPer1000RequestsSek} kr / 1 000 sökningar</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Månadsvarningstak</dt>
              <dd className="mt-0.5 text-slate-900">{formatSek(settings.monthlyCostWarningSek)}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Stor körning varnar vid</dt>
              <dd className="mt-0.5 text-slate-900">
                &gt;{formatCount(settings.largeRunRequestThreshold)} anrop eller &gt;{formatSek(settings.largeRunCostWarningSek)}
              </dd>
            </div>
          </dl>

          <p className="mt-4 text-xs text-slate-500">
            Nedanstående är BRF-Portalens egen beräknade uppskattning (anrop × pris/anrop) - <strong>inte</strong> en läst leverantörsfaktura.
            Eventuell leverantörskredit/rabatt är inte avräknad.
          </p>

          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <UsageCell label="Denna månad" requestCount={settings.usage.thisMonth.requestCount} estimatedCostSek={settings.usage.thisMonth.estimatedCostSek} />
            <UsageCell label="Förra månaden" requestCount={settings.usage.lastMonth.requestCount} estimatedCostSek={settings.usage.lastMonth.estimatedCostSek} />
            <UsageCell label="Totalt" requestCount={settings.usage.total.requestCount} estimatedCostSek={settings.usage.total.estimatedCostSek} />
          </div>

          {settings.usage.byProvider.length > 0 && (
            <div className="mt-5">
              <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">Per provider</p>
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-slate-100">
                  {settings.usage.byProvider.map((row) => (
                    <tr key={row.provider}>
                      <td className="py-1.5 pr-4 text-slate-700">{row.provider}</td>
                      <td className="py-1.5 pr-4 text-slate-500">{formatCount(row.requestCount)} anrop</td>
                      <td className="py-1.5 text-slate-500">{formatSek(row.estimatedCostSek)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {settings.usage.byIntent.length > 0 && (
            <div className="mt-5">
              <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">Per steg (Steg 2 vs Steg 4)</p>
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-slate-100">
                  {settings.usage.byIntent.map((row) => (
                    <tr key={row.intent ?? "null"}>
                      <td className="py-1.5 pr-4 text-slate-700">{intentLabel(row.intent)}</td>
                      <td className="py-1.5 pr-4 text-slate-500">{formatCount(row.requestCount)} anrop</td>
                      <td className="py-1.5 text-slate-500">{formatSek(row.estimatedCostSek)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {settings.usage.byMunicipality.length > 0 && (
            <div className="mt-5">
              <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">Per kommun (endast verkliga körningar)</p>
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-slate-100">
                  {settings.usage.byMunicipality.map((row) => (
                    <tr key={row.municipalityCode}>
                      <td className="py-1.5 pr-4 text-slate-700">{row.municipalityName ?? row.municipalityCode}</td>
                      <td className="py-1.5 pr-4 text-slate-500">{formatCount(row.requestCount)} anrop</td>
                      <td className="py-1.5 text-slate-500">{formatSek(row.estimatedCostSek)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {settings.usage.total.requestCount === 0 && (
            <p className="mt-5 text-sm text-slate-500">Inga SearchProvider-anrop har registrerats ännu.</p>
          )}
        </section>
      )}

      <div className="mt-6">
        <DocumentDiscoverySettingsSection costPer1000RequestsSek={settings?.costPer1000RequestsSek ?? null} />
        {/* BRF-102: mäklarkällor - samma konfiguration som discovery/Deep Check läser. */}
        <BrokerSourcesSettings />
      </div>
    </div>
  );
}

/**
 * BRF-026A DEL 4/5/6: administrerbar dokumentdiscovery-konfiguration -
 * dokumenttyper, prioriterade år, budget/toggles. `costPer1000RequestsSek`
 * kommer från den REDAN hämtade SearchProvider-inställningssektionen ovan
 * (samma källa, search-cost-config.ts) - hårdkodas aldrig här (DEL 6).
 */
function DocumentDiscoverySettingsSection({ costPer1000RequestsSek }: { costPer1000RequestsSek: number | null }) {
  const [draft, setDraft] = useState<UpdateDocumentDiscoverySettingsInput | null>(null);
  const [yearsText, setYearsText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchDocumentDiscoverySettings();
        if (!cancelled) {
          setDraft(res);
          setYearsText(res.priorityYears.join(", "));
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta dokumentdiscovery-inställningar.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, []);

  function parseYears(): number[] {
    return yearsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n));
  }

  async function handleSave() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const input: UpdateDocumentDiscoverySettingsInput = { ...draft, priorityYears: parseYears() };
      const updated = await updateDocumentDiscoverySettings(input);
      setDraft(updated);
      setYearsText(updated.priorityYears.join(", "));
      setSavedMessage("Sparat.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte spara inställningarna.");
    } finally {
      setSaving(false);
    }
  }

  // DEL 6: kostnadsprognos - "156 BRF × 2 queries = max 312 anrop = max 15,60 kr"-mönstret,
  // med det REDAN administrerade antalet BRF:er (approximerat: totalt registrerade BRF visas inte
  // här, så prognosen visas per BRF och skalas av granskaren mot faktiskt urval i discovery-UI:t).
  const maxRequestsPerBrf = draft ? draft.queriesPerBrf : 0;
  const maxCostPerBrf = costPer1000RequestsSek !== null ? (maxRequestsPerBrf * costPer1000RequestsSek) / 1000 : null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-900">Dokumentdiscovery</h2>
      <p className="mt-1 text-sm text-slate-500">
        Styr vilka dokumenttyper och räkenskapsår systemet aktivt letar efter, samt hur mycket extern sökbudget som får
        användas per BRF. Se{" "}
        <Link href="/brfs/discovery/search" className="text-blue-600 hover:underline">
          Hitta webb &amp; dokument
        </Link>
        .
      </p>

      {loading && <p className="mt-3 text-sm text-slate-500">Laddar…</p>}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {draft && (
        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={draft.annualReportEnabled}
                onChange={(e) => setDraft({ ...draft, annualReportEnabled: e.target.checked })}
              />
              Sök årsredovisningar
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={draft.managementReportEnabled}
                onChange={(e) => setDraft({ ...draft, managementReportEnabled: e.target.checked })}
              />
              Sök förvaltningsberättelser
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={draft.localCrawlEnabled}
                onChange={(e) => setDraft({ ...draft, localCrawlEnabled: e.target.checked })}
              />
              Lokal webbplatscrawl
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={draft.externalSearchEnabled}
                onChange={(e) => setDraft({ ...draft, externalSearchEnabled: e.target.checked })}
              />
              Extern SearchProvider-fallback
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={draft.earlyStopEnabled}
                onChange={(e) => setDraft({ ...draft, earlyStopEnabled: e.target.checked })}
              />
              Early-stop efter verifierat prioriterat dokument
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={draft.allowUnknownYearToReview}
                onChange={(e) => setDraft({ ...draft, allowUnknownYearToReview: e.target.checked })}
              />
              Tillåt verifierade dokument med okänt år till granskning
            </label>
          </div>

          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Kompletterande källor</p>
            <p className="mt-0.5 text-xs text-slate-500">
              Riktade sökningar mot kända förvaltar-/mäklarsajter, utöver föreningens egen webbplats och den generella
              extern-sökningen ovan. Körs som ett eget, separat budgeterat steg.
            </p>
            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={draft.hsbRiksbyggenEnabled}
                  onChange={(e) => setDraft({ ...draft, hsbRiksbyggenEnabled: e.target.checked })}
                />
                Sök HSB / Riksbyggen
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={draft.brokerSiteEnabled}
                  onChange={(e) => setDraft({ ...draft, brokerSiteEnabled: e.target.checked })}
                />
                Sök mäklarsajter (Hemnet m.fl.)
              </label>
            </div>
            <p className="mt-1.5 text-xs text-amber-700">
              Av som standard: Hemnets användarvillkor har tidigare flaggats som en möjlig begränsning för automatiserad
              hämtning. Sökningen är riktad ({"site:hemnet.se"}) och identitetskontrollen respekterar robots.txt, men
              aktivera medvetet.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                Prioriterade räkenskapsår (viktigast först)
              </label>
              <input
                type="text"
                value={yearsText}
                onChange={(e) => setYearsText(e.target.value)}
                placeholder="2025, 2024, 2023, 2022"
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">Viktigaste räkenskapsår</label>
              <input
                type="number"
                value={draft.primaryYear}
                onChange={(e) => setDraft({ ...draft, primaryYear: Number(e.target.value) })}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">SearchProvider querybudget / BRF</label>
              <input
                type="number"
                min={1}
                max={6}
                value={draft.queriesPerBrf}
                onChange={(e) => setDraft({ ...draft, queriesPerBrf: Number(e.target.value) })}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </div>
          </div>

          <div className="rounded-md bg-slate-50 p-3 text-xs text-slate-600">
            <p className="font-medium text-slate-800">Kostnadsprognos per BRF</p>
            <p className="mt-0.5">
              Max {maxRequestsPerBrf} sökningar/BRF
              {maxCostPerBrf !== null && costPer1000RequestsSek !== null && (
                <> × {costPer1000RequestsSek} kr / 1 000 sökningar = max {maxCostPerBrf.toFixed(4)} kr/BRF.</>
              )}
            </p>
            <p className="mt-0.5 text-slate-500">
              Exakt totalkostnad för ett urval BRF:er visas i kostnadsgaten på{" "}
              <Link href="/brfs/discovery/search" className="text-blue-600 hover:underline">
                Hitta webb &amp; dokument
              </Link>{" "}
              innan någon sökning startas.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleSave}
              disabled={saving}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? "Sparar…" : "Spara inställningar"}
            </button>
            {savedMessage && <span className="text-sm text-emerald-700">{savedMessage}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
