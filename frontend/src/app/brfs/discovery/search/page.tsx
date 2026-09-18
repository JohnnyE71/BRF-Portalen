"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ApiError,
  Brf,
  DOCUMENT_TYPE_LABELS,
  DocumentType,
  PipelineStageFourResult,
  PipelineStageOneResult,
  PipelineSupplementarySourceResult,
  SearchCostEstimate,
  SearchMethod,
  SEARCH_METHOD_DESCRIPTIONS,
  SEARCH_METHOD_LABELS,
  SUPPLEMENTARY_SOURCE_STATUS_LABELS,
  estimatePipelineExternalDocumentCost,
  estimatePipelineSupplementarySourceCost,
  estimatePipelineWebsiteCost,
  fetchBrfs,
  fetchDocumentCoverage,
  runPipelineExternalDocumentSearch,
  runPipelineSupplementarySourceSearch,
  runPipelineWebsiteAndCrawl,
} from "@/lib/api";

/**
 * BRF-024E1: den officiella, källprioriterade pipelinen - SCB (redan känd
 * BRF-lista) -> Steg 2 (Brave, högst 1 webbplatsquery/BRF) -> Steg 3 (lokal
 * dokumentcrawl, 0 Brave-anrop) -> STOPP/kostnadsgate -> Steg 4 (Brave,
 * extern dokumentsökning, ENDAST för BRF:er utan lokalt fynd). Ersätter
 * BRF-024E0:s direkta "sök båda intents samtidigt"-flöde som huvudväg för
 * BRAVE_API - se DOKUMENTATION.md/ARCHITECTURE.md för den fulla
 * motiveringen. GOOGLE_MANUAL/KNOWN_SOURCES_ONLY är oförändrade från
 * BRF-024E0.
 */

const WEBSITE_STATUS_LABELS: Record<string, string> = {
  ALREADY_KNOWN: "Redan känd",
  FOUND_VIA_BRAVE: "Hittad via Brave",
  NOT_FOUND: "Ingen träff",
  PROVIDER_NOT_CONFIGURED: "Ingen sökleverantör konfigurerad",
  TECHNICAL_ERROR: "Tekniskt fel",
};

const LOCAL_REPORT_STATUS_LABELS: Record<string, string> = {
  NOT_ATTEMPTED: "Ej försökt (ingen webbplats)",
  ALREADY_KNOWN: "Redan känd sedan tidigare",
  FOUND_LOCALLY: "Hittad på egen webbplats",
  NOT_FOUND_LOCALLY: "Ej hittad på egen webbplats",
};

const EXTERNAL_STATUS_LABELS: Record<string, string> = {
  VERIFIED_DOCUMENT_FOUND: "Verifierad årsredovisning hittad",
  NO_VERIFIED_DOCUMENT: "Ingen verifierad årsredovisning",
  PROVIDER_NOT_CONFIGURED: "Ingen sökleverantör konfigurerad",
  TECHNICAL_ERROR: "Tekniskt fel",
};

const SEARCH_METHODS: SearchMethod[] = ["BRAVE_API", "GOOGLE_MANUAL", "KNOWN_SOURCES_ONLY"];

/**
 * BRF-024E0/E1 DEL 3/14: rent klientsidesbyggda, deterministiska Google-
 * frågor - i pipelinens ordning (webbplats FÖRST, dokument SIST). Ingen
 * skrapning, inget automatiskt anrop mot google.com.
 */
function buildGoogleWebsiteQueries(brf: Brf): string[] {
  const queries: string[] = [];
  const name = brf.name.trim();
  if (name) {
    queries.push(`"${name}"`);
    if (brf.municipality) queries.push(`"${name}" ${brf.municipality}`);
  }
  if (brf.organisationNumber) queries.push(`"${brf.organisationNumber}"`);
  return queries;
}

function buildGoogleDocumentQueries(brf: Brf): string[] {
  const queries: string[] = [];
  const name = brf.name.trim();
  if (name) {
    queries.push(`"${name}" årsredovisning`);
    queries.push(`"${name}" årsredovisning pdf`);
  }
  if (brf.organisationNumber) queries.push(`"${brf.organisationNumber}" årsredovisning`);
  return queries;
}

function googleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

export default function SearchDiscoveryPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <SearchDiscoveryInner />
    </Suspense>
  );
}

function SearchDiscoveryInner() {
  const searchParams = useSearchParams();
  const municipality = searchParams.get("municipality") ?? "";

  const [brfs, setBrfs] = useState<Brf[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchMethod, setSearchMethod] = useState<SearchMethod>("BRAVE_API");
  const [showGoogleWebsite, setShowGoogleWebsite] = useState(false);
  const [showGoogleDocument, setShowGoogleDocument] = useState(false);

  // Steg 2/3 - kostnadsgate + resultat.
  const [step1Estimate, setStep1Estimate] = useState<SearchCostEstimate | null>(null);
  const [showStep1Confirm, setShowStep1Confirm] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [step1Running, setStep1Running] = useState(false);
  const [stage1Results, setStage1Results] = useState<Record<string, PipelineStageOneResult>>({});

  // Steg 4 - kostnadsgate + resultat.
  const [queriesPerBrfStep4, setQueriesPerBrfStep4] = useState<number>(2);
  const [step4Estimate, setStep4Estimate] = useState<SearchCostEstimate | null>(null);
  const [showStep4Confirm, setShowStep4Confirm] = useState(false);
  const [step4Error, setStep4Error] = useState<string | null>(null);
  const [step4Running, setStep4Running] = useState(false);
  const [stage4Results, setStage4Results] = useState<Record<string, PipelineStageFourResult>>({});

  // BRF-026A DEL 17: en ärlig förhandsvisning av vilka mål (typ x prioriterat
  // år) som faktiskt SAKNAS för de BRF:er som Steg 4 skulle köras mot -
  // hämtas från det redan befintliga täckningsläsmodellet
  // (`/document-coverage/:brfId`), INGEN ny backend-logik. Visas innan
  // kostnadsgaten godkänns.
  const [missingTargetsPreview, setMissingTargetsPreview] = useState<Partial<Record<DocumentType, number>> | null>(null);
  const [missingTargetsLoading, setMissingTargetsLoading] = useState(false);

  // BRF-026B: Kompletterande källor (HSB/Riksbyggen + mäklarsajter) - eget,
  // separat budgeterat steg. Körs oberoende av Steg 4 (mot HELA brfs-listan,
  // inte bara de som saknar årsredovisning).
  const [supplementaryEstimate, setSupplementaryEstimate] = useState<SearchCostEstimate | null>(null);
  const [showSupplementaryConfirm, setShowSupplementaryConfirm] = useState(false);
  const [supplementaryError, setSupplementaryError] = useState<string | null>(null);
  const [supplementaryRunning, setSupplementaryRunning] = useState(false);
  const [supplementaryResults, setSupplementaryResults] = useState<Record<string, PipelineSupplementarySourceResult>>({});

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchBrfs({ municipality: municipality || undefined, pageSize: 50, sortBy: "name", sortOrder: "asc" });
        if (!cancelled) setBrfs(res.items);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta BRF:er.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [municipality]);

  // DEL 7/10: BRF-listan som ännu inte behöver Steg 4 - beräknas ENDAST från Steg 1+3:s faktiska resultat.
  const needsExternalSearchIds = useMemo(
    () => Object.values(stage1Results).filter((r) => r.needsExternalDocumentSearch).map((r) => r.brfId),
    [stage1Results],
  );

  async function handleStartStep1() {
    if (brfs.length === 0) return;
    if (searchMethod === "GOOGLE_MANUAL") {
      setShowGoogleWebsite(true);
      return;
    }
    if (searchMethod === "KNOWN_SOURCES_ONLY") {
      return;
    }
    setStep1Error(null);
    try {
      const estimate = await estimatePipelineWebsiteCost(brfs.map((b) => b.id));
      setStep1Estimate(estimate);
      setShowStep1Confirm(true);
    } catch (err) {
      setStep1Error(err instanceof ApiError ? err.message : "Kunde inte hämta kostnadsuppskattning.");
    }
  }

  async function handleRunStep1() {
    setShowStep1Confirm(false);
    setStep1Running(true);
    setStep1Error(null);
    setStage4Results({});
    try {
      const results = await runPipelineWebsiteAndCrawl(brfs.map((b) => b.id));
      const byId: Record<string, PipelineStageOneResult> = {};
      for (const r of results) byId[r.brfId] = r;
      setStage1Results(byId);
    } catch (err) {
      setStep1Error(err instanceof ApiError ? err.message : "Steg 2/3 misslyckades.");
    } finally {
      setStep1Running(false);
    }
  }

  async function handleRequestSupplementarySources() {
    if (brfs.length === 0) return;
    setSupplementaryError(null);
    try {
      const estimate = await estimatePipelineSupplementarySourceCost(brfs.map((b) => b.id));
      setSupplementaryEstimate(estimate);
      setShowSupplementaryConfirm(true);
    } catch (err) {
      setSupplementaryError(err instanceof ApiError ? err.message : "Kunde inte hämta kostnadsuppskattning.");
    }
  }

  async function handleRunSupplementarySources() {
    setShowSupplementaryConfirm(false);
    setSupplementaryRunning(true);
    setSupplementaryError(null);
    try {
      const results = await runPipelineSupplementarySourceSearch(brfs.map((b) => b.id));
      const byId: Record<string, PipelineSupplementarySourceResult> = {};
      for (const r of results) byId[r.brfId] = r;
      setSupplementaryResults(byId);
    } catch (err) {
      setSupplementaryError(err instanceof ApiError ? err.message : "Kompletterande källor misslyckades.");
    } finally {
      setSupplementaryRunning(false);
    }
  }

  async function handleRequestStep4() {
    if (needsExternalSearchIds.length === 0) return;
    setStep4Error(null);
    try {
      const estimate = await estimatePipelineExternalDocumentCost(needsExternalSearchIds, queriesPerBrfStep4);
      setStep4Estimate(estimate);
      setShowStep4Confirm(true);
    } catch (err) {
      setStep4Error(err instanceof ApiError ? err.message : "Kunde inte hämta kostnadsuppskattning.");
    }

    // DEL 17: förhandsvisning av saknade mål - fristående från kostnads-
    // gatens estimat och tillåts misslyckas tyst per BRF (visar bara det som
    // faktiskt kunde hämtas).
    setMissingTargetsLoading(true);
    setMissingTargetsPreview(null);
    try {
      const coverages = await Promise.all(
        needsExternalSearchIds.map((id) => fetchDocumentCoverage(id).catch(() => null)),
      );
      const totals: Partial<Record<DocumentType, number>> = {};
      for (const coverage of coverages) {
        if (!coverage) continue;
        for (const cell of coverage.cells) {
          if (cell.status !== "MISSING") continue;
          totals[cell.documentType] = (totals[cell.documentType] ?? 0) + 1;
        }
      }
      setMissingTargetsPreview(totals);
    } finally {
      setMissingTargetsLoading(false);
    }
  }

  async function handleRunStep4() {
    setShowStep4Confirm(false);
    setStep4Running(true);
    setStep4Error(null);
    try {
      const results = await runPipelineExternalDocumentSearch(needsExternalSearchIds, queriesPerBrfStep4);
      setStage4Results((prev) => {
        const next = { ...prev };
        for (const r of results) next[r.brfId] = r;
        return next;
      });
    } catch (err) {
      setStep4Error(err instanceof ApiError ? err.message : "Steg 4 misslyckades.");
    } finally {
      setStep4Running(false);
    }
  }

  const stage1List = Object.values(stage1Results);
  const batchSummary =
    stage1List.length > 0
      ? {
          analyzed: stage1List.length,
          websitesFound: stage1List.filter((r) => r.websiteStatus === "ALREADY_KNOWN" || r.websiteStatus === "FOUND_VIA_BRAVE").length,
          foundLocally: stage1List.filter((r) => r.localReportStatus === "FOUND_LOCALLY").length,
          alreadyKnownReport: stage1List.filter((r) => r.localReportStatus === "ALREADY_KNOWN").length,
          needsExternal: needsExternalSearchIds.length,
          braveWebsiteRequests: stage1List.reduce((sum, r) => sum + r.websiteRequestsUsed, 0),
        }
      : null;
  const stage4List = Object.values(stage4Results);
  const foundExternally = stage4List.filter((r) => r.status === "VERIFIED_DOCUMENT_FOUND").length;
  const externalRequests = stage4List.reduce((sum, r) => sum + r.requestsUsed, 0);
  // BRF-024E3 DEL 19: klientsidesberäknad resultatstatistik - inga nya
  // API-fält, samma additiva observations[]-data som redan returneras.
  const allStage4Observations = stage4List.flatMap((r) => r.observations);
  const directPdfHits = allStage4Observations.filter((o) => o.sourceClassification === "DIRECT_PDF").length;
  const landingPagesWithPdf = allStage4Observations.filter((o) => o.sourceClassification === "DOCUMENT_LANDING_PAGE").length;
  const directoryOrListingHits = allStage4Observations.filter((o) =>
    ["PROPERTY_LISTING", "COMPANY_DIRECTORY", "DIRECTORY_REFERENCE"].includes(o.sourceClassification),
  ).length;
  const earlyStopSavedRequests = stage4List.reduce(
    (sum, r) => sum + (r.earlyStopped ? Math.max(0, queriesPerBrfStep4 - r.requestsUsed) : 0),
    0,
  );

  // BRF-026B: Kompletterande källor - klientsidesberäknad resultatstatistik.
  const supplementaryList = Object.values(supplementaryResults);
  const supplementaryRequests = supplementaryList.reduce(
    (sum, r) => sum + r.managerPageRequestsUsed + r.brokerSiteRequestsUsed,
    0,
  );
  const managerPageFound = supplementaryList.filter((r) => r.managerPageStatus === "FOUND_VIA_BRAVE").length;
  const brokerSiteFound = supplementaryList.filter((r) => r.brokerSiteStatus === "FOUND_VIA_BRAVE").length;

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/brfs/discovery" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Leta upp & lägg till BRF:er
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Webb- & dokumentdiscovery via sökleverantör</h1>
        <p className="mt-1 text-sm text-slate-500">
          Officiell pipeline: 1) BRF-identitet (SCB) → 2) hitta webbplats → 3) sök årsredovisning på webbplatsen → 4) sök externt endast vid
          behov → 5) granska kandidater. Brave används så lite som möjligt. Sökträffar är alltid enbart observationer — de blir aldrig en
          godkänd källa, ett Document eller Brf.website utan uttrycklig granskning.
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          defaultValue={municipality}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const url = new URL(window.location.href);
              url.searchParams.set("municipality", (e.target as HTMLInputElement).value);
              window.location.href = url.toString();
            }
          }}
          placeholder="Kommun (t.ex. Partille) — Enter för att filtrera…"
          className="w-72 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>

      <div className="mb-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="mb-2 text-sm font-medium text-slate-900">Sökmetod</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {SEARCH_METHODS.map((method) => (
            <label
              key={method}
              className={`flex cursor-pointer flex-col rounded-md border px-3 py-2 text-sm ${
                searchMethod === method ? "border-blue-400 bg-blue-50" : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <span className="flex items-center gap-1.5 font-medium text-slate-900">
                <input
                  type="radio"
                  name="search-method"
                  checked={searchMethod === method}
                  onChange={() => {
                    setSearchMethod(method);
                    setShowGoogleWebsite(false);
                    setShowGoogleDocument(false);
                    setShowStep1Confirm(false);
                    setShowStep4Confirm(false);
                  }}
                />
                {SEARCH_METHOD_LABELS[method]}
              </span>
              <span className="mt-0.5 text-xs text-slate-500">{SEARCH_METHOD_DESCRIPTIONS[method]}</span>
            </label>
          ))}
        </div>

        {searchMethod === "BRAVE_API" && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              onClick={handleStartStep1}
              disabled={step1Running || brfs.length === 0}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {step1Running ? "Söker…" : `Steg 2+3: Hitta webbplats & sök lokalt (${brfs.length} BRF)`}
            </button>
            <button
              onClick={handleRequestSupplementarySources}
              disabled={supplementaryRunning || brfs.length === 0}
              className="rounded-md bg-teal-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
              title="Riktade sökningar mot HSB/Riksbyggens regionala webbplatser och mäklarsajter (Hemnet m.fl.)"
            >
              {supplementaryRunning ? "Söker…" : `Kompletterande källor: HSB/Riksbyggen & mäklarsajter (${brfs.length} BRF)`}
            </button>
            {needsExternalSearchIds.length > 0 && (
              <>
                <select
                  value={queriesPerBrfStep4}
                  onChange={(e) => setQueriesPerBrfStep4(Number(e.target.value))}
                  className="rounded-md border border-slate-300 px-1.5 py-1 text-xs"
                >
                  <option value={1}>1 dokumentquery/BRF</option>
                  <option value={2}>2 dokumentqueries/BRF</option>
                  <option value={3}>3 dokumentqueries/BRF</option>
                </select>
                <button
                  onClick={handleRequestStep4}
                  disabled={step4Running}
                  className="rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {step4Running ? "Söker…" : `Steg 4: Sök externt vid behov (${needsExternalSearchIds.length} BRF)`}
                </button>
              </>
            )}
          </div>
        )}

        {searchMethod === "GOOGLE_MANUAL" && (
          <div className="mt-3">
            <button
              onClick={handleStartStep1}
              disabled={brfs.length === 0}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Steg 2: Visa Google-sökfrågor för webbplats ({brfs.length} BRF)
            </button>
          </div>
        )}

        {searchMethod === "KNOWN_SOURCES_ONLY" && (
          <p className="mt-3 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
            Denna körning använder inga betalda webbsökningar. Endast redan registrerade webb-/dokumentkällor visas (se{" "}
            <Link href="/external-sources/review" className="text-blue-600 hover:underline">
              Externa källor
            </Link>
            ).
          </p>
        )}
      </div>

      {step1Error && <p className="mb-3 text-sm text-red-600">{step1Error}</p>}
      {step4Error && <p className="mb-3 text-sm text-red-600">{step4Error}</p>}

      {/* DEL 10: Steg 1/2-kostnadsgaten. */}
      {showStep1Confirm && step1Estimate && (
        <div className="mb-4 rounded-md border border-blue-300 bg-blue-50 p-3 text-sm">
          <p className="font-medium text-blue-900">Bekräfta betald webbsökning (Steg 2)</p>
          <ul className="mt-1 list-disc pl-5 text-blue-800">
            <li>{step1Estimate.totalBrfCount} BRF:er i listan</li>
            <li>BRF som ska sökas (redan känd webbkälla exkluderad): {step1Estimate.targetBrfCount}</li>
            <li>Sökbudget: {step1Estimate.queriesPerBrf} sökning per BRF</li>
            <li>
              Max antal sökningar: {step1Estimate.targetBrfCount} × {step1Estimate.queriesPerBrf} = {step1Estimate.maxRequests}
            </li>
            <li>Pris: {step1Estimate.costPer1000RequestsSek} kr / 1 000 sökningar</li>
            <li className="font-medium">Max initial kostnad: {step1Estimate.estimatedMaxCostSek.toFixed(2)} kr</li>
          </ul>
          <p className="mt-1.5 text-blue-800">
            Ytterligare dokumentsökningar kan tillkomma endast för föreningar där årsredovisning inte hittas på den egna webbplatsen (Steg 4,
            separat bekräftelse).
          </p>
          <div className="mt-2 flex gap-1.5">
            <button
              onClick={() => setShowStep1Confirm(false)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              Avbryt
            </button>
            <button onClick={handleRunStep1} className="rounded-md bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700">
              Starta – max ca {step1Estimate.estimatedMaxCostSek.toFixed(2)} kr
            </button>
          </div>
        </div>
      )}

      {/* DEL 17: saknade mål (typ x prioriterat år) innan kostnadsgaten godkänns. */}
      {showStep4Confirm && (
        <div className="mb-2 rounded-md border border-slate-200 bg-white p-3 text-sm">
          <p className="font-medium text-slate-900">Saknade mål bland dessa BRF:er</p>
          {missingTargetsLoading && <p className="mt-1 text-xs text-slate-500">Läser täckning…</p>}
          {!missingTargetsLoading && missingTargetsPreview && Object.keys(missingTargetsPreview).length === 0 && (
            <p className="mt-1 text-xs text-slate-500">Inga aktiva mål saknas enligt täckningsläsmodellen.</p>
          )}
          {!missingTargetsLoading && missingTargetsPreview && Object.keys(missingTargetsPreview).length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-3 text-xs text-slate-700">
              {(Object.entries(missingTargetsPreview) as [DocumentType, number][]).map(([type, count]) => (
                <li key={type}>
                  {DOCUMENT_TYPE_LABELS[type]}: <span className="font-semibold">{count}</span> saknade mål
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* BRF-026B: kostnadsgaten för Kompletterande källor. */}
      {showSupplementaryConfirm && supplementaryEstimate && (
        <div className="mb-4 rounded-md border border-teal-300 bg-teal-50 p-3 text-sm">
          <p className="font-medium text-teal-900">Bekräfta Kompletterande källor (HSB/Riksbyggen & mäklarsajter)</p>
          <ul className="mt-1 list-disc pl-5 text-teal-800">
            <li>{supplementaryEstimate.targetBrfCount} av {supplementaryEstimate.totalBrfCount} BRF saknar minst en aktiverad kompletterande källa</li>
            <li>Query-budget: {supplementaryEstimate.queriesPerBrf} queries per BRF (beror på vilka källor som är aktiverade i Inställningar)</li>
            <li>
              Max antal sökningar: {supplementaryEstimate.targetBrfCount} × {supplementaryEstimate.queriesPerBrf} = {supplementaryEstimate.maxRequests}
            </li>
            <li className="font-medium">Beräknad maximal kostnad: {supplementaryEstimate.estimatedMaxCostSek.toFixed(2)} kr</li>
          </ul>
          {supplementaryEstimate.queriesPerBrf === 0 && (
            <p className="mt-1 text-teal-800">Ingen kompletterande källa är aktiverad (se Inställningar → Dokumentdiscovery).</p>
          )}
          <div className="mt-2 flex gap-1.5">
            <button
              onClick={() => setShowSupplementaryConfirm(false)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              Avbryt
            </button>
            <button
              onClick={handleRunSupplementarySources}
              disabled={supplementaryEstimate.queriesPerBrf === 0}
              className="rounded-md bg-teal-600 px-2 py-1 text-xs font-medium text-white hover:bg-teal-700 disabled:opacity-50"
            >
              Starta – max ca {supplementaryEstimate.estimatedMaxCostSek.toFixed(2)} kr
            </button>
          </div>
        </div>
      )}
      {supplementaryError && <p className="mb-3 text-sm text-red-600">{supplementaryError}</p>}

      {/* DEL 11: Steg 4-kostnadsgaten - baserad på VERKLIGT antal kvarvarande BRF från Steg 1+3. */}
      {showStep4Confirm && step4Estimate && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-amber-900">Bekräfta extern dokumentsökning (Steg 4)</p>
          <ul className="mt-1 list-disc pl-5 text-amber-800">
            <li>{step4Estimate.targetBrfCount} BRF saknar årsredovisning efter Steg 2+3</li>
            <li>Vald dokumentquery-budget: {step4Estimate.queriesPerBrf} queries per BRF</li>
            <li>
              Max antal ytterligare sökningar: {step4Estimate.targetBrfCount} × {step4Estimate.queriesPerBrf} = {step4Estimate.maxRequests}
            </li>
            <li className="font-medium">Beräknad maximal ytterligare kostnad: {step4Estimate.estimatedMaxCostSek.toFixed(2)} kr</li>
          </ul>
          <div className="mt-2 flex gap-1.5">
            <button
              onClick={() => setShowStep4Confirm(false)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              Avbryt
            </button>
            <button onClick={handleRunStep4} className="rounded-md bg-amber-600 px-2 py-1 text-xs font-medium text-white hover:bg-amber-700">
              Starta Steg 4 – max ca {step4Estimate.estimatedMaxCostSek.toFixed(2)} kr
            </button>
          </div>
        </div>
      )}

      {/* DEL 3/14: Google-manual Steg 2 (webbplats). */}
      {searchMethod === "GOOGLE_MANUAL" && showGoogleWebsite && (
        <div className="mb-4 overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="mb-2 text-sm font-medium text-slate-900">Steg 2 — Google-sökfrågor för webbplats (öppnas manuellt i ny flik)</p>
          <div className="space-y-3">
            {brfs.map((brf) => (
              <div key={brf.id} className="border-b border-slate-100 pb-2 last:border-0">
                <p className="text-sm font-medium text-slate-800">{brf.name}</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {buildGoogleWebsiteQueries(brf).map((q) => (
                    <a
                      key={q}
                      href={googleSearchUrl(q)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-md border border-slate-300 px-2 py-1 text-xs text-blue-700 hover:bg-blue-50"
                    >
                      Öppna Google-sökning: {q}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            När du hittat/verifierat en webbplats: registrera den via det befintliga kontrollerade kandidatflödet (Externa källor), och
            crawla den sedan för dokument (Dokument/Dokumentfynd). Endast om ingen årsredovisning hittas där:
          </p>
          <button
            onClick={() => setShowGoogleDocument(true)}
            className="mt-2 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            Steg 4: Visa Google-sökfrågor för årsredovisning
          </button>
        </div>
      )}

      {searchMethod === "GOOGLE_MANUAL" && showGoogleDocument && (
        <div className="mb-4 overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="mb-2 text-sm font-medium text-slate-900">Steg 4 — Google-sökfrågor för årsredovisning (endast vid behov)</p>
          <div className="space-y-3">
            {brfs.map((brf) => (
              <div key={brf.id} className="border-b border-slate-100 pb-2 last:border-0">
                <p className="text-sm font-medium text-slate-800">{brf.name}</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {buildGoogleDocumentQueries(brf).map((q) => (
                    <a
                      key={q}
                      href={googleSearchUrl(q)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-md border border-slate-300 px-2 py-1 text-xs text-blue-700 hover:bg-blue-50"
                    >
                      Öppna Google-sökning: {q}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Registrera relevanta träffar via det befintliga kontrollerade kandidatflödet (Dokumentfynd).
          </p>
        </div>
      )}

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {!loading && brfs.length === 0 && <p className="text-sm text-slate-500">Ange en kommun för att se dess BRF:er.</p>}

      {/* DEL 18: batchsummary efter en Steg 2+3-körning. */}
      {batchSummary && (
        <div className="mb-4 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-6">
          <SummaryCell label="BRF analyserade" value={batchSummary.analyzed} />
          <SummaryCell label="Webbplatser hittade" value={batchSummary.websitesFound} />
          <SummaryCell label="Årsredovisning hittad lokalt" value={batchSummary.foundLocally} />
          <SummaryCell label="Redan känd årsredovisning" value={batchSummary.alreadyKnownReport} />
          <SummaryCell label="Behöver extern sökning" value={batchSummary.needsExternal} />
          <SummaryCell label="Brave-anrop (Steg 2)" value={batchSummary.braveWebsiteRequests} />
        </div>
      )}
      {Object.keys(stage4Results).length > 0 && (
        <div className="mb-4 grid grid-cols-2 gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 shadow-sm sm:grid-cols-4">
          <SummaryCell label="BRF sökta" value={stage4List.length} />
          <SummaryCell label="Brave-anrop (Steg 4)" value={externalRequests} />
          <SummaryCell label="Direkta PDF-träffar" value={directPdfHits} />
          <SummaryCell label="Landningssidor med PDF" value={landingPagesWithPdf} />
          <SummaryCell label="Katalog-/annonssidor" value={directoryOrListingHits} />
          <SummaryCell label="Verifierade årsredovisningar" value={foundExternally} />
          <SummaryCell label="Early-stop-besparade requests" value={earlyStopSavedRequests} />
          <SummaryCell
            label="Beräknad kostnad Steg 4"
            // BRF-026A DEL 6: återanvänder den REDAN hämtade kostnadskällan
            // (step4Estimate.costPer1000RequestsSek, samma
            // search-cost-config.ts som backend redan skickade i
            // kostnadsgaten) - inget pris hårdkodas i frontend.
            value={`${(externalRequests * ((step4Estimate?.costPer1000RequestsSek ?? 0) / 1000)).toFixed(2)} kr`}
          />
        </div>
      )}

      {/* BRF-026B: Kompletterande källor - EGET, kompakt resultatpanel (inte
          nya kolumner i huvudtabellen, som redan är bred - se sprintuppdragets
          UI-vägledning). */}
      {Object.keys(supplementaryResults).length > 0 && (
        <div className="mb-4 rounded-xl border border-teal-200 bg-teal-50 p-4 shadow-sm">
          <div className="mb-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <SummaryCell label="BRF sökta" value={supplementaryList.length} />
            <SummaryCell label="Brave-anrop" value={supplementaryRequests} />
            <SummaryCell label="HSB/Riksbyggen-källor hittade" value={managerPageFound} />
            <SummaryCell label="Mäklarsajt-källor hittade" value={brokerSiteFound} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-left text-xs">
              <thead className="text-teal-700">
                <tr>
                  <th className="px-2 py-1 font-medium">BRF</th>
                  <th className="px-2 py-1 font-medium">HSB / Riksbyggen</th>
                  <th className="px-2 py-1 font-medium">Mäklarsajt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-teal-100">
                {supplementaryList.map((r) => (
                  <tr key={r.brfId}>
                    <td className="px-2 py-1 font-medium text-slate-800">{r.brfName}</td>
                    <td className="px-2 py-1 text-slate-700">
                      {SUPPLEMENTARY_SOURCE_STATUS_LABELS[r.managerPageStatus]}
                      {r.managerPageUrl && (
                        <span className="ml-1 text-slate-400" title={r.managerPageUrl}>
                          ({hostnameOf(r.managerPageUrl)})
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1 text-slate-700">
                      {SUPPLEMENTARY_SOURCE_STATUS_LABELS[r.brokerSiteStatus]}
                      {r.brokerSiteUrl && (
                        <span className="ml-1 text-slate-400" title={r.brokerSiteUrl}>
                          ({hostnameOf(r.brokerSiteUrl)})
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-teal-700">
            Fynd blir aldrig en godkänd källa automatiskt - granska under{" "}
            <Link href="/external-sources/review" className="underline">
              Externa källor
            </Link>
            .
          </p>
        </div>
      )}

      {/* DEL 17: resultat per BRF. */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1080px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">BRF</th>
              <th className="px-3 py-2 font-medium">Ort</th>
              <th className="px-3 py-2 font-medium">Kommun</th>
              <th className="px-3 py-2 font-medium">Webbplats</th>
              <th className="px-3 py-2 font-medium">Årsredovisning på egen webb</th>
              <th className="px-3 py-2 font-medium">Extern dokumentsökning</th>
              <th className="px-3 py-2 font-medium">API-anrop</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {brfs.map((brf) => {
              const s1 = stage1Results[brf.id];
              const s4 = stage4Results[brf.id];
              const requests = (s1?.websiteRequestsUsed ?? 0) + (s4?.requestsUsed ?? 0);
              return (
                <tr key={brf.id} className="align-top">
                  <td className="max-w-[200px] px-3 py-2">
                    <Link href={`/brf/${brf.id}`} className="font-medium text-blue-700 hover:underline" title={brf.name}>
                      {brf.name}
                    </Link>
                    <p className="text-xs text-slate-400">{brf.organisationNumber ?? "–"}</p>
                  </td>
                  {/* BRF-026A (Geografisk discovery): Ort/Kommun är två SKILDA, redan
                      lagrade BRF-fält - `correspondencePostalCity` (postort, t.ex.
                      Sävedalen) respektive `municipality` (kommun, t.ex. Partille) -
                      härleds ALDRIG från webb/dokument/fritext. */}
                  <td className="px-3 py-2 text-xs text-slate-700">{brf.correspondencePostalCity ?? "–"}</td>
                  <td className="px-3 py-2 text-xs text-slate-700">{brf.municipality ?? "–"}</td>
                  <td className="px-3 py-2 text-xs">
                    {!s1 && <span className="text-slate-400">Ej sökt ännu</span>}
                    {s1 && (
                      <div>
                        <span className="font-medium text-slate-700">{WEBSITE_STATUS_LABELS[s1.websiteStatus]}</span>
                        {s1.websiteUrl && <p className="mt-0.5 truncate text-slate-500" title={s1.websiteUrl}>{s1.websiteUrl}</p>}
                        {s1.identityConfidence && <p className="mt-0.5 text-slate-400">identitet: {s1.identityConfidence}</p>}
                        {s1.directoryHitsIgnored > 0 && (
                          <p className="mt-0.5 text-slate-400">{s1.directoryHitsIgnored} katalogträff(ar) ignorerade</p>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {s1 && <span className="text-slate-700">{LOCAL_REPORT_STATUS_LABELS[s1.localReportStatus]}</span>}
                    {s1 && s1.localReportCandidateUrls.length > 0 && (
                      <ul className="mt-0.5 list-disc pl-4 text-slate-500">
                        {s1.localReportCandidateUrls.map((u) => (
                          <li key={u} className="truncate" title={u}>
                            {u}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {!s1 && <span className="text-slate-400">–</span>}
                    {s1 && !s1.needsExternalDocumentSearch && !s4 && <span className="text-slate-400">Ej behövd</span>}
                    {s1 && s1.needsExternalDocumentSearch && !s4 && <span className="text-amber-700">Väntar</span>}
                    {s4 && (
                      <div>
                        <span className="font-medium text-slate-700">{EXTERNAL_STATUS_LABELS[s4.status]}</span>
                        {s4.earlyStopped && <p className="mt-0.5 text-slate-400">early-stop</p>}
                        {s4.identityConflicts > 0 && <p className="mt-0.5 text-amber-700">{s4.identityConflicts} konflikt(er)</p>}
                        {s4.observations.length > 0 && (
                          // DEL 18: kort, icke-teknisk förklaring per observation -
                          // varför blev/blev inte detta en dokumentkandidat. Verifierade
                          // fynd (senaste årtal först, DEL 14) visas överst.
                          <ul className="mt-1 space-y-0.5">
                            {[...s4.observations]
                              .sort((a, b) => {
                                const rank = (o: typeof a) =>
                                  o.sourceClassification === "DIRECT_PDF" || o.sourceClassification === "DOCUMENT_LANDING_PAGE" ? 0 : 1;
                                if (rank(a) !== rank(b)) return rank(a) - rank(b);
                                return (b.suggestedFiscalYear ?? 0) - (a.suggestedFiscalYear ?? 0);
                              })
                              .map((o) => (
                                <li key={o.url} className="truncate text-slate-400" title={o.url}>
                                  <span className={o.documentUrl ? "font-medium text-emerald-700" : ""}>{hostnameOf(o.url)}</span>: {o.explanation}
                                  {o.suggestedFiscalYear ? ` (${o.suggestedFiscalYear})` : ""}
                                </li>
                              ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">{s1 || s4 ? requests : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function SummaryCell({ label, value }: { label: string; value: number | string }) {
  return (
    <div>
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-0.5 text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}
