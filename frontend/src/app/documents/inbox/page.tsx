"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  DISCOVERY_METHOD_LABELS,
  FETCH_STATUS_LABELS,
  INBOX_STATE_LABELS,
  listDocumentInbox,
  REVIEW_OUTCOME_LABELS,
  SOURCE_KIND_LABELS,
  type DocumentSourceKind,
  type InboxListResponse,
  type InboxTask,
  type InboxTaskState,
  type DiscoveryMethod,
} from "@/lib/api";
import { ObservationActions } from "@/components/InboxObservationActions";

/**
 * BRF-113/113A/113B - Dokumentfynd: den KANONISKA gransknings- och
 * importvyn för dokument. Legacy-sidan "Dokumentkandidater" omdirigerar hit.
 *
 * Åtgärderna styrs av persisterad status (BRF-113B §7), aldrig generiskt:
 *   ALLOWED            Förhandsgranska (server hämtar kandidatens lagrade URL)
 *   BLOCKED_BY_ROBOTS  Öppna original + Ladda upp PDF (aldrig server-hämtning)
 *   UNKNOWN/FAILED     Kontrollera hämtning (robots-only) / Öppna original / Ladda upp PDF
 *   LINK_UNAVAILABLE   Öppna källsida + Markera länk saknas
 *   ALREADY_EXISTS     Öppna dokument
 *   IMPORTED           Öppna dokument
 *   CONFLICT           Granska konflikt
 *   REJECTED           Visa avvisningsorsak
 *
 * Alla inmatningsvägar (server-hämtning, manuell fil, drag-and-drop,
 * inklistring) landar i EXAKT samma serververifiering, preview, audit och
 * explicita commit. Godkänn import renderas bara när servern gett en
 * preview-biljett. Inget importeras automatiskt.
 *
 * Använder useSearchParams under page-level Suspense - verifiera i
 * produktionsbuild (Next 16.3.2/Turbopack, se CLAUDE.md).
 */

const STATE_STYLES: Record<InboxTaskState, string> = {
  READY_TO_IMPORT: "bg-emerald-100 text-emerald-800",
  VERIFIED_REFERENCE: "bg-emerald-50 text-emerald-700",
  NEEDS_MANUAL_UPLOAD: "bg-amber-100 text-amber-800",
  FETCH_BLOCKED: "bg-amber-50 text-amber-700",
  PENDING_REVIEW: "bg-slate-100 text-slate-700",
  CONFLICT: "bg-rose-100 text-rose-800",
  LINK_UNAVAILABLE: "bg-slate-200 text-slate-600",
  ALREADY_EXISTS: "bg-sky-100 text-sky-800",
  IMPORTED: "bg-sky-50 text-sky-700",
  REJECTED: "bg-slate-200 text-slate-500",
};

const SOURCE_STYLES: Record<DocumentSourceKind, string> = {
  WEBSITE: "bg-indigo-50 text-indigo-700 border-indigo-200",
  MANAGER_HOSTED: "bg-purple-50 text-purple-700 border-purple-200",
  BROKER: "bg-orange-50 text-orange-700 border-orange-200",
  SVENSKBRF: "bg-teal-50 text-teal-700 border-teal-200",
  SEARCH: "bg-slate-50 text-slate-600 border-slate-200",
  MANUAL: "bg-slate-50 text-slate-600 border-slate-200",
  OTHER: "bg-slate-50 text-slate-600 border-slate-200",
};

function fmtDate(iso: string | null): string {
  if (!iso) return "–";
  return iso.slice(0, 10);
}

/** Läsbar "fynd"-etikett: var referensen hittades (sista segmentet av källsidan, t.ex. helgas-vag-17) + dokumentets titel. */

/** Chrome/Edge (localhost/HTTPS): öppna filväljaren direkt i Hämtade filer. Annars null -> vanlig <input type=file>. */

export default function DocumentInboxPage() {
  return (
    <Suspense
      fallback={
        <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">
          Laddar dokumentfynd…
        </div>
      }
    >
      <DocumentInboxInner />
    </Suspense>
  );
}

function DocumentInboxInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const params = useMemo(() => {
    const get = (k: string) => searchParams.get(k) ?? "";
    return {
      brfId: get("brfId") || undefined,
      candidateId: get("candidate") || undefined,
      fiscalYear: get("year") ? Number(get("year")) : undefined,
      municipality: get("municipality") || undefined,
      sourceKind: (get("sourceKind") || undefined) as DocumentSourceKind | undefined,
      provider: get("provider") || undefined,
      state: (get("state") || undefined) as InboxTaskState | undefined,
      onlyFetchBlocked: get("blocked") === "1" ? true : undefined,
      onlyNotImported: get("all") === "1" ? false : undefined,
      search: get("q") || undefined,
      page: get("page") ? Number(get("page")) : 1,
    };
  }, [searchParams]);

  const [data, setData] = useState<InboxListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [searchDraft, setSearchDraft] = useState(params.search ?? "");

  const [refreshKey, setRefreshKey] = useState(0);
  const load = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    listDocumentInbox({ ...params, pageSize: 50 })
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError(null);
        setLoading(false);
        // Deep-link: expandera uppgiften som innehåller kandidaten.
        if (params.candidateId) {
          const t = d.items.find((x) => x.observations.some((o) => o.candidateId === params.candidateId));
          if (t && t.observationCount > 1) setExpanded((e) => ({ ...e, [t.taskKey]: true }));
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [params, refreshKey]);

  const setParam = (updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (!v) next.delete(k);
      else next.set(k, v);
    }
    if (!("page" in updates)) next.delete("page");
    router.push(`/documents/inbox?${next.toString()}`);
  };

  const years = data ? Object.keys(data.facets.years).filter((y) => y !== "okänt").sort((a, b) => Number(b) - Number(a)) : [];
  const providers = data ? Object.keys(data.facets.providers).sort() : [];
  const scopedBrf = params.brfId && data?.items[0]?.brf.id === params.brfId ? data.items[0].brf : null;

  return (
    <div className="w-full min-w-0 px-4 py-6 sm:px-6 lg:px-8">
      <header className="mb-4">
        <h1 className="text-xl font-semibold text-slate-900">Dokumentfynd</h1>
        <p className="mt-1 text-sm text-slate-600">
          Årsredovisningar som discovery hittat men som inte är importerade. Aktiva år:{" "}
          {data ? data.activeYears.join(", ") : "…"}. En rad = en förening och ett räkenskapsår; flera källor
          visas under raden. Inget importeras utan förhandsgranskning och uttryckligt godkännande.
        </p>
      </header>

      {(params.brfId || params.candidateId) && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-sm" data-testid="scope-chip">
          {params.brfId && (
            <span>
              Visar dokumentfynd för <span className="font-medium">{scopedBrf?.name ?? "vald BRF"}</span>
              {scopedBrf?.organisationNumber ? ` (${scopedBrf.organisationNumber})` : ""}
              {" · "}
              <Link href={`/brf/${params.brfId}`} className="underline">
                BRF-sidan
              </Link>
            </span>
          )}
          {params.candidateId && <span>Fokus: dokumentkandidat <span className="font-mono">{params.candidateId}</span></span>}
          <button className="ml-auto rounded border px-2 py-0.5 text-xs" onClick={() => setParam({ brfId: undefined, candidate: undefined })}>
            Visa alla
          </button>
        </div>
      )}

      {/* Filter - server-side via query-parametrar */}
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">År</span>
          <select className="rounded border border-slate-300 px-2 py-1" value={params.fiscalYear ?? ""} onChange={(e) => setParam({ year: e.target.value })}>
            <option value="">Alla</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y} ({data?.facets.years[y]})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">Källa</span>
          <select className="rounded border border-slate-300 px-2 py-1" value={params.sourceKind ?? ""} onChange={(e) => setParam({ sourceKind: e.target.value })}>
            <option value="">Alla</option>
            {(Object.keys(SOURCE_KIND_LABELS) as DocumentSourceKind[]).map((k) => (
              <option key={k} value={k}>
                {SOURCE_KIND_LABELS[k]}
                {data?.facets.sourceKinds[k] ? ` (${data.facets.sourceKinds[k]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">Provider</span>
          <select className="rounded border border-slate-300 px-2 py-1" value={params.provider ?? ""} onChange={(e) => setParam({ provider: e.target.value })}>
            <option value="">Alla</option>
            {providers.map((p) => (
              <option key={p} value={p}>
                {p} ({data?.facets.providers[p]})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">Status</span>
          <select className="rounded border border-slate-300 px-2 py-1" value={params.state ?? ""} onChange={(e) => setParam({ state: e.target.value })}>
            <option value="">Alla</option>
            {(Object.keys(INBOX_STATE_LABELS) as InboxTaskState[]).map((s) => (
              <option key={s} value={s}>
                {INBOX_STATE_LABELS[s]}
                {data?.facets.states[s] ? ` (${data.facets.states[s]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-slate-500">Kommun</span>
          <input className="rounded border border-slate-300 px-2 py-1" defaultValue={params.municipality ?? ""} onBlur={(e) => setParam({ municipality: e.target.value })} placeholder="t.ex. Göteborg" />
        </label>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setParam({ q: searchDraft });
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="text-xs text-slate-500">Sök BRF / org.nr</span>
            <input className="rounded border border-slate-300 px-2 py-1" value={searchDraft} onChange={(e) => setSearchDraft(e.target.value)} />
          </label>
          <button type="submit" className="rounded bg-slate-800 px-3 py-1 text-white">
            Sök
          </button>
        </form>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={params.onlyFetchBlocked === true} onChange={(e) => setParam({ blocked: e.target.checked ? "1" : undefined })} />
          <span>Endast hämtningsblockerade</span>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={params.onlyNotImported === false} onChange={(e) => setParam({ all: e.target.checked ? "1" : undefined })} />
          <span>Visa även importerade/avvisade</span>
        </label>
      </div>

      {error && <div className="mb-3 rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">Kunde inte hämta dokumentfynd: {error}</div>}

      {loading && !data ? (
        <div className="text-sm text-slate-500">Hämtar arbetskön…</div>
      ) : data && data.items.length === 0 ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-600">Inga fynd matchar filtret.</div>
      ) : (
        data && (
          <>
            <div className="mb-2 text-xs text-slate-500">
              {data.total} uppgifter · sida {data.page} av {Math.max(1, Math.ceil(data.total / data.pageSize))}
              {loading ? " · uppdaterar…" : ""}
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">BRF</th>
                    <th className="px-3 py-2">År</th>
                    <th className="px-3 py-2">Dokument</th>
                    <th className="px-3 py-2">Källa</th>
                    <th className="px-3 py-2">Upptäckt</th>
                    <th className="px-3 py-2">Senast sedd</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Åtgärd</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((task) => (
                    <TaskRows
                      key={task.taskKey}
                      task={task}
                      focusCandidateId={params.candidateId}
                      expanded={!!expanded[task.taskKey]}
                      onToggle={() => setExpanded((e) => ({ ...e, [task.taskKey]: !e[task.taskKey] }))}
                      onChanged={load}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex items-center gap-2 text-sm">
              <button className="rounded border px-3 py-1 disabled:opacity-40" disabled={data.page <= 1} onClick={() => setParam({ page: String(data.page - 1) })}>
                Föregående
              </button>
              <button className="rounded border px-3 py-1 disabled:opacity-40" disabled={data.page * data.pageSize >= data.total} onClick={() => setParam({ page: String(data.page + 1) })}>
                Nästa
              </button>
            </div>
          </>
        )
      )}
    </div>
  );
}

function TaskRows({ task, focusCandidateId, expanded, onToggle, onChanged }: { task: InboxTask; focusCandidateId?: string; expanded: boolean; onToggle: () => void; onChanged: () => void }) {
  const primary = task.observations.find((o) => o.candidateId === task.primaryCandidateId) ?? task.observations[0];
  const multi = task.observationCount > 1;
  const focused = !!focusCandidateId && task.observations.some((o) => o.candidateId === focusCandidateId);
  return (
    <>
      <tr className={`border-t border-slate-100 align-top ${focused ? "bg-indigo-50/40" : ""}`} data-testid={focused ? "focused-task" : undefined}>
        <td className="px-3 py-2">
          <div className="font-medium text-slate-900">{task.brf.name}</div>
          <div className="text-xs text-slate-500">
            {task.brf.organisationNumber ?? "org.nr saknas"} · {task.brf.municipality ?? "–"}
          </div>
        </td>
        <td className="px-3 py-2">
          <span className={task.isActiveYear ? "font-semibold" : "text-slate-500"}>{task.fiscalYear ?? "okänt"}</span>
        </td>
        <td className="px-3 py-2">Årsredovisning</td>
        <td className="px-3 py-2">
          <div className="flex flex-wrap gap-1">
            {task.sourceKinds.map((k) => (
              <span key={k} className={`rounded border px-1.5 py-0.5 text-xs ${SOURCE_STYLES[k]}`}>
                {SOURCE_KIND_LABELS[k]}
              </span>
            ))}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {[...new Set(task.observations.map((o) => o.providerLabel ?? o.sourceDomain))].join(", ")}
            {" · "}
            {DISCOVERY_METHOD_LABELS[primary.discoveryMethod as DiscoveryMethod] ?? primary.discoveryMethod}
            {multi && (
              <button className="ml-2 underline" onClick={onToggle}>
                {expanded ? "Dölj källor ▲" : `Visa alla källor (${task.observationCount}) ▼`}
              </button>
            )}
          </div>
        </td>
        <td className="px-3 py-2 text-xs text-slate-600">{fmtDate(task.firstSeenAt)}</td>
        <td className="px-3 py-2 text-xs text-slate-600">{fmtDate(task.lastSeenAt)}</td>
        <td className="px-3 py-2">
          <span className={`rounded px-2 py-0.5 text-xs ${STATE_STYLES[task.state]}`}>{INBOX_STATE_LABELS[task.state]}</span>
          <div className="mt-1 text-xs text-slate-500">
            {FETCH_STATUS_LABELS[primary.fetchStatus]} · identitet {primary.identityConfidence}
          </div>
          {task.existingDocumentId && task.state !== "IMPORTED" && <div className="mt-1 text-xs text-sky-700">Permanent dokument finns redan</div>}
        </td>
        <td className="px-3 py-2">
          <ObservationActions obs={primary} task={task} onChanged={onChanged} />
        </td>
      </tr>
      {expanded &&
        task.observations.map((o) => (
          <tr key={o.candidateId} className={`border-t border-dashed border-slate-100 text-xs ${o.candidateId === focusCandidateId ? "bg-indigo-50/60" : "bg-slate-50/60"}`}>
            <td className="px-3 py-2 pl-8 text-slate-500">källa</td>
            <td className="px-3 py-2">{o.suggestedFiscalYear ?? "–"}</td>
            <td className="px-3 py-2 text-slate-600">{o.title ?? "–"}</td>
            <td className="px-3 py-2">
              <span className={`rounded border px-1.5 py-0.5 ${SOURCE_STYLES[o.sourceKind]}`}>{SOURCE_KIND_LABELS[o.sourceKind]}</span>{" "}
              <span className="text-slate-500">
                {o.providerLabel ?? o.sourceDomain} · {DISCOVERY_METHOD_LABELS[o.discoveryMethod as DiscoveryMethod] ?? o.discoveryMethod}
              </span>
            </td>
            <td className="px-3 py-2 text-slate-600">{fmtDate(o.firstSeenAt)}</td>
            <td className="px-3 py-2 text-slate-600">{fmtDate(o.lastSeenAt)}</td>
            <td className="px-3 py-2 text-slate-600">
              {FETCH_STATUS_LABELS[o.fetchStatus]} · identitet {o.identityConfidence}
              {o.reviewOutcome && <div className="text-slate-500">{REVIEW_OUTCOME_LABELS[o.reviewOutcome]}</div>}
            </td>
            <td className="px-3 py-2">
              <ObservationActions obs={o} task={task} onChanged={onChanged} compact />
            </td>
          </tr>
        ))}
    </>
  );
}
