/**
 * BRF-116C §23 — regressionstester för Deep Checks sammanfattningslogik.
 * Körs med Node:s inbyggda testkörare: `npm test` (node --test, TypeScript
 * strippas nativt av Node ≥ 22.6/24 - inget extra testramverk).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { BrfCompleteness, InboxTask } from "./api";
import {
  DEEP_CHECK_STEP_USER_LABELS,
  deriveDeepCheckSummary,
  deriveSourceStatuses,
  describeCurrentActivity,
  describeEvent,
  isListingDiagnostic,
  stepUserLabel,
  type SummaryEvent,
} from "./deep-check-summary.ts";

// ---------------------------------------------------------------------------
// Fixturer (formen är hämtad från verkliga körningar, värdena syntetiska)
// ---------------------------------------------------------------------------

const BRF_ID = "brf-target-1";

function ev(partial: Partial<SummaryEvent> & Pick<SummaryEvent, "type" | "step" | "message">): SummaryEvent {
  return { at: "2026-09-08T10:00:00.000Z", source: null, status: "INFO", metadata: {}, ...partial };
}

const DALEN_EVENTS: SummaryEvent[] = [
  ev({ type: "FINDING", step: "IDENTITY", status: "SUCCESS", message: "BRF identifierad: Brf Exempel nr 1", metadata: { brfId: BRF_ID } }),
  ev({ type: "STEP_FINISHED", step: "IDENTITY", status: "SUCCESS", message: "Steget IDENTITY gav 1 fynd" }),
  ev({ type: "SOURCE_REUSED", step: "BOLAGSVERKET", source: "BOLAGSVERKET", message: "Återanvänder lagrad Bolagsverket-uppgift (FRESH)", metadata: { freshness: "FRESH" } }),
  ev({ type: "SOURCE_RESULT", step: "BOLAGSVERKET", source: "BOLAGSVERKET", status: "SUCCESS", message: "10 fält kontrollerade · 6 nya uppgifter · 0 avvikande · 1 bekräftade (lagrad uppgift)" }),
  ev({ type: "SOURCE_REUSED", step: "SCB", source: "SCB", status: "SUCCESS", message: "Kontrollerad nyligen - återanvänder lagrat resultat" }),
  ev({ type: "SOURCE_REQUEST", step: "WEBSITE", source: "BRF_WEBSITE", status: "RUNNING", message: "Söker efter officiell webbplats" }),
  ev({ type: "SOURCE_RESULT", step: "WEBSITE", source: "BRF_WEBSITE", message: "Sökning genomförd - 0 kandidat(er), ingen verifierad", metadata: { verified: false } }),
  ev({ type: "SOURCE_NOT_USED", step: "MANAGER", source: "MANAGER", message: "Förvaltarkontroll pausad", metadata: { reason: "PAUSED" } }),
  ev({ type: "SOURCE_REQUEST", step: "BROKER", source: "BJURFORS", status: "RUNNING", message: "Kontrollerar Bjurfors i Mölndal kommun", metadata: { broker: "BJURFORS", brokerName: "Bjurfors", municipality: "Mölndal" } }),
  ev({ type: "FINDING", step: "BROKER", source: "BJURFORS", message: "0 möjliga träffar i kommunindexet", metadata: { total: 507, relevant: 0, brokerName: "Bjurfors" } }),
  ev({ type: "SOURCE_REUSED", step: "BROKER", source: "BJURFORS", message: "Återanvänder kommunindex (507 annonser)", metadata: { listings: 507 } }),
  ev({ type: "SOURCE_REQUEST", step: "BROKER", source: "LUNDIN", status: "RUNNING", message: "Kontrollerar Lundin i Mölndal kommun", metadata: { broker: "LUNDIN", brokerName: "Lundin Fastighetsbyrå", municipality: "Mölndal" } }),
  ev({ type: "FINDING", step: "BROKER", source: "LUNDIN", message: "20 annonser att analysera (av 20)", metadata: { total: 20, relevant: 20, brokerName: "Lundin Fastighetsbyrå" } }),
  ev({ type: "SOURCE_RESULT", step: "BROKER", source: "LUNDIN", message: "Annons analyserad: Exempelgatan 1", metadata: { url: "https://broker.example/a1", statedBrfName: "Brf Exempel nr 1" } }),
  ev({ type: "FINDING", step: "BROKER", source: "LUNDIN", status: "SUCCESS", message: "Identitet MEDIUM: Brf Exempel nr 1", metadata: { brfId: BRF_ID, level: "MEDIUM", brokerName: "Lundin Fastighetsbyrå" } }),
  ev({ type: "FINDING", step: "BROKER", source: "LUNDIN", status: "SUCCESS", message: "Årsredovisning 2025 (DOCUMENT_FOUND_BUT_BLOCKED)", metadata: { url: "https://broker.example/doc/ar", brfId: BRF_ID, access: "DOCUMENT_FOUND_BUT_BLOCKED", documentType: "ANNUAL_REPORT", fiscalYear: 2025, brokerName: "Lundin Fastighetsbyrå", persisted: true } }),
  ev({ type: "FINDING", step: "BROKER", source: "LUNDIN", status: "SUCCESS", message: "Stadgar (DOCUMENT_FOUND_BUT_BLOCKED)", metadata: { url: "https://broker.example/doc/stadgar", brfId: BRF_ID, access: "DOCUMENT_FOUND_BUT_BLOCKED", documentType: "BYLAWS", fiscalYear: null, brokerName: "Lundin Fastighetsbyrå", persisted: true } }),
  ev({ type: "FINDING", step: "BROKER", source: "LUNDIN", status: "SUCCESS", message: "Energideklaration (DOCUMENT_FOUND_BUT_BLOCKED)", metadata: { url: "https://broker.example/doc/energi", brfId: BRF_ID, access: "DOCUMENT_FOUND_BUT_BLOCKED", documentType: "ENERGY_DECLARATION", fiscalYear: null, brokerName: "Lundin Fastighetsbyrå", persisted: true } }),
  // En annan förenings dokument får ALDRIG bli ett fynd för målet (BRF-115A) - filtreras på brfId.
  ev({ type: "FINDING", step: "BROKER", source: "LUNDIN", status: "SUCCESS", message: "Årsredovisning 2024 (DOCUMENT_FOUND_BUT_BLOCKED)", metadata: { url: "https://broker.example/doc/other", brfId: "brf-other", access: "DOCUMENT_FOUND_BUT_BLOCKED", documentType: "ANNUAL_REPORT", fiscalYear: 2024, brokerName: "Lundin Fastighetsbyrå" } }),
  ev({ type: "SOURCE_RESULT", step: "BROKER", source: "LUNDIN", message: "Annons analyserad: Annan gata 2", metadata: { url: "https://broker.example/a2", statedBrfName: "Brf Annan" } }),
  ev({ type: "STEP_FINISHED", step: "BROKER", status: "SUCCESS", message: "Kommunindex återanvänt" }),
  ev({ type: "SOURCE_UNAVAILABLE", step: "ANNUAL_REPORTS", source: "BOLAGSVERKET", status: "WARNING", message: "Bolagsverkets dokumenthämtning är inte aktiverad", metadata: { status: "NOT_CONFIGURED" } }),
  ev({ type: "SOURCE_REQUEST", step: "ANNUAL_REPORTS", source: "DOCUMENT_DISCOVERY", status: "RUNNING", message: "Söker årsredovisning (3 år saknas)" }),
  ev({ type: "SOURCE_RESULT", step: "ANNUAL_REPORTS", source: "DOCUMENT_DISCOVERY", message: "Sökning genomförd - inga nya dokument (kontrollerade 2025, 2024, 2023)" }),
  ev({ type: "COMPARISON", step: "COMPARISON", status: "SUCCESS", message: "6 nya fynd" }),
  ev({ type: "STEP_FINISHED", step: "COMPARISON", status: "SUCCESS", message: "Steget COMPARISON gav 1 fynd" }),
];

function completenessOf(steps: BrfCompleteness["steps"], recommendedAction: BrfCompleteness["recommendedAction"]): BrfCompleteness {
  const completed = steps.filter((s) => s.status === "KLAR" || s.status === "KLAR_AKTUELL").length;
  return {
    steps,
    nextAction: { label: recommendedAction.label, step: recommendedAction.sourceStep },
    recommendedAction,
    completedSteps: completed,
    totalSteps: steps.length,
    annualReportCurrency: { latestKnownYear: null, currency: "UNKNOWN", hasDocumentWithUnknownYear: false },
  };
}

const DALEN_COMPLETENESS = completenessOf(
  [
    { step: "GRUNDUPPGIFTER", status: "KLAR", detail: "Bekräftad mot Bolagsverket." },
    { step: "WEBBKALLA", status: "SAKNAS", detail: "Ingen sökning gjord ännu." },
    { step: "ARSREDOVISNING", status: "KRAVER_GRANSKNING", detail: "Dokumentkandidat väntar på granskning." },
    { step: "STYRELSE", status: "SAKNAS", detail: "Ingen styrelseinformation ännu." },
    { step: "KONTAKT", status: "SAKNAS", detail: "Ingen kontaktsökning gjord ännu." },
    { step: "TV_BREDBAND", status: "SAKNAS", detail: "Inget TV-/bredbandsavtal registrerat." },
  ],
  { actionType: "MANUAL_REVIEW", label: "Granska dokumentkandidat/årtal", reason: "Dokumentkandidat väntar på granskning.", sourceStep: "ARSREDOVISNING", currentStatus: "KRAVER_GRANSKNING", blocked: false, requiresHumanApproval: true },
);

function task(partial: Partial<InboxTask> & { fiscalYear: number; state: InboxTask["state"]; provider: string }): InboxTask {
  const { provider, ...rest } = partial;
  const base: InboxTask = {
    taskKey: `${BRF_ID}:ANNUAL_REPORT:${partial.fiscalYear}`,
    brf: { id: BRF_ID, name: "Brf Exempel nr 1", organisationNumber: "7696211437", municipality: "Mölndal" },
    documentType: "ANNUAL_REPORT",
    fiscalYear: partial.fiscalYear,
    isActiveYear: true,
    state: partial.state,
    existingDocumentId: null,
    sourceKinds: ["BROKER"],
    providers: [provider.toUpperCase()],
    observationCount: 1,
    observations: [
      {
        candidateId: `cand-${partial.fiscalYear}`,
        url: "https://broker.example/doc",
        browsableUrl: "https://broker.example/doc",
        sourcePageUrl: "https://broker.example/listing",
        browsableSourcePageUrl: "https://broker.example/listing",
        sourceDomain: "broker.example",
        discoveryMethod: "BROKER_LISTING",
        sourceKind: "BROKER",
        provider: provider.toUpperCase(),
        providerLabel: provider,
        title: null,
        suggestedFiscalYear: partial.fiscalYear,
        fiscalYearBasis: null,
        identityConfidence: "MEDIUM",
        fetchStatus: "BLOCKED_BY_ROBOTS",
        fetchStatusCheckedAt: null,
        serverFetchAllowed: false,
        status: "PENDING",
        reviewOutcome: null,
        reviewNote: null,
        firstSeenAt: "2026-09-07T00:00:00.000Z",
        lastSeenAt: "2026-09-08T00:00:00.000Z",
        importedDocumentId: null,
        pdfInspectedAt: null,
      },
    ],
    primaryCandidateId: `cand-${partial.fiscalYear}`,
    firstSeenAt: "2026-09-07T00:00:00.000Z",
    lastSeenAt: "2026-09-08T00:00:00.000Z",
  };
  return { ...base, ...rest } as InboxTask;
}

function run(over: Partial<Parameters<typeof deriveDeepCheckSummary>[0]["run"]> = {}) {
  return {
    status: "COMPLETED",
    brf: { id: BRF_ID, name: "Brf Exempel nr 1" },
    events: DALEN_EVENTS,
    summary: { newInformation: 6, newSources: 0, newBrokerListings: 0, newDocuments: 0, alreadyKnownDocuments: 3 },
    result: { website: { verifiedWebsite: null, newCandidates: 0 } },
    stepHistory: [{ step: "BROKER", outcome: "SUCCESS", errors: [], note: null }],
    errors: [],
    ...over,
  };
}

// ---------------------------------------------------------------------------
// §6 stegnamn
// ---------------------------------------------------------------------------

describe("svenska stegnamn (§6)", () => {
  it("har ett användarnamn för samtliga tolv tekniska steg", () => {
    const steps = ["IDENTITY", "BOLAGSVERKET", "SCB", "EXISTING_SOURCES", "WEBSITE", "MANAGER", "BROKER", "ANNUAL_REPORTS", "BOARD", "CONTACT", "TELECOM", "COMPARISON"];
    for (const s of steps) {
      assert.ok(DEEP_CHECK_STEP_USER_LABELS[s], `saknar etikett för ${s}`);
      assert.notEqual(stepUserLabel(s), s);
    }
    assert.equal(stepUserLabel("ANNUAL_REPORTS"), "Sök årsredovisningar och dokument");
    assert.equal(stepUserLabel("BROKER"), "Sök mäklarsidor");
  });
});

// ---------------------------------------------------------------------------
// §7 aktivitetslogg i användarspråk
// ---------------------------------------------------------------------------

describe("händelsetext i användarspråk (§7)", () => {
  it("beskriver ett blockerat dokumentfynd utan råa koder, med teknisk typ separat", () => {
    const e = DALEN_EVENTS.find((x) => x.metadata.documentType === "ANNUAL_REPORT" && x.metadata.brfId === BRF_ID)!;
    const d = describeEvent(e);
    assert.equal(d.text, "Årsredovisning 2025 hittad hos Lundin Fastighetsbyrå. Dokumentet kan inte hämtas automatiskt – ladda upp PDF-filen manuellt.");
    assert.ok(!d.text.includes("DOCUMENT_FOUND_BUT_BLOCKED"));
    assert.ok(!d.text.includes("BLOCKED_BY_ROBOTS"));
    assert.equal(d.technical, "FINDING · SUCCESS · LUNDIN · BROKER");
  });

  it("översätter stegavslut, identitetsmatchning, källåteranvändning och sammanställning", () => {
    assert.equal(describeEvent(ev({ type: "STEP_FINISHED", step: "BOARD", message: "Steget BOARD gav 0 fynd" })).text, "Kontrollera styrelse: inga fynd");
    assert.equal(describeEvent(DALEN_EVENTS.find((x) => x.message.startsWith("Identitet MEDIUM"))!).text, "Annons hos Lundin Fastighetsbyrå kopplad till Brf Exempel nr 1 (namnmatchning).");
    assert.equal(describeEvent(DALEN_EVENTS.find((x) => x.message.startsWith("Återanvänder lagrad Bolagsverket"))!).text, "Bolagsverket: nyligen kontrollerad – den lagrade uppgiften återanvänds.");
    assert.equal(describeEvent(DALEN_EVENTS.find((x) => x.message === "0 möjliga träffar i kommunindexet")!).text, "Bjurfors: inga möjliga annonser för föreningen i kommunen.");
    assert.equal(describeEvent(DALEN_EVENTS.find((x) => x.message === "6 nya fynd")!).text, "Sammanställning: 6 nya uppgifter – inga ändringar har applicerats automatiskt.");
    assert.equal(describeEvent(DALEN_EVENTS.find((x) => x.message.startsWith("Kontrollerar Bjurfors"))!).text, "Söker mäklarannonser hos Bjurfors i Mölndal.");
  });

  it("markerar annons-för-annons-händelser som diagnostik (dolda som standard)", () => {
    assert.equal(isListingDiagnostic(DALEN_EVENTS.find((x) => x.message.startsWith("Annons analyserad"))!), true);
    assert.equal(isListingDiagnostic(DALEN_EVENTS.find((x) => x.message.startsWith("Identitet MEDIUM"))!), false);
  });
});

// ---------------------------------------------------------------------------
// §11 källpanel
// ---------------------------------------------------------------------------

describe("förenklad källstatus (§11)", () => {
  it("skiljer Kontrollerad / Fynd / Inga fynd / Pausad efter avslutad körning", () => {
    const rows = Object.fromEntries(deriveSourceStatuses(DALEN_EVENTS, false).map((r) => [r.source, r]));
    assert.equal(rows.BOLAGSVERKET.status, "Kontrollerad");
    assert.equal(rows.SCB.status, "Kontrollerad");
    assert.equal(rows.BRF_WEBSITE.status, "Inga fynd");
    assert.equal(rows.MANAGER.status, "Pausad");
    assert.equal(rows.BJURFORS.status, "Inga fynd");
    assert.equal(rows.LUNDIN.status, "Fynd");
    assert.equal(rows.LUNDIN.detail, "4 dokumentreferenser · 2 annonser analyserade");
    assert.equal(rows.DOCUMENT_DISCOVERY.status, "Inga fynd");
    assert.equal(rows.LUNDIN.label, "Lundin Fastighetsbyrå");
  });

  it("visar Pågår för en obesvarad källa under körning och Fel för en källa med fel", () => {
    const partial = DALEN_EVENTS.slice(0, DALEN_EVENTS.findIndex((x) => x.message.startsWith("Kontrollerar Lundin")) + 1);
    assert.equal(deriveSourceStatuses(partial, true).find((r) => r.source === "LUNDIN")!.status, "Pågår");
    const withError = [...DALEN_EVENTS, ev({ type: "SOURCE_UNAVAILABLE", step: "ANNUAL_REPORTS", source: "SVENSKBRF", status: "ERROR", message: "Steget ANNUAL_REPORTS överskred tidsgränsen." })];
    assert.equal(deriveSourceStatuses(withError, false).find((r) => r.source === "SVENSKBRF")!.status, "Fel");
    // §19: den verkliga formen - felet namnger källan bara i run.errors, ingen egen händelse.
    const viaErrors = deriveSourceStatuses(DALEN_EVENTS, false, ["Dokumentkälla SVENSKBRF: Steget ANNUAL_REPORTS överskred tidsgränsen."]);
    assert.equal(viaErrors.find((r) => r.source === "SVENSKBRF")!.status, "Fel");
    assert.equal(viaErrors.find((r) => r.source === "SVENSKBRF")!.label, "SvenskBRF");
    assert.equal(viaErrors.find((r) => r.source === "LUNDIN")!.status, "Fynd", "övriga källor påverkas inte");
  });
});

// ---------------------------------------------------------------------------
// §13 under körning
// ---------------------------------------------------------------------------

describe("Vad händer nu? (§13)", () => {
  it("beskriver pågående källa, analyserade annonser och kvarvarande anrop", () => {
    const upTo = DALEN_EVENTS.slice(0, DALEN_EVENTS.findIndex((x) => x.message === "Annons analyserad: Exempelgatan 1") + 1);
    const a = describeCurrentActivity(upTo, { currentStep: 7, totalSteps: 12, stepName: "BROKER", externalRequestCount: 8 }, 50);
    assert.equal(a.headline, "Söker mäklarannonser hos Lundin Fastighetsbyrå i Mölndal");
    assert.deepEqual(a.details, ["1 av 20 annonser analyserade", "42 externa anrop kvar"]);
  });
});

// ---------------------------------------------------------------------------
// §3-§5, §14-§19 slutsammanfattning
// ---------------------------------------------------------------------------

describe("slutsammanfattning", () => {
  it("Dalen-fallet (§16): tre target-scopade dokumentreferenser, källa, blockerad årsredovisning och nästa steg = ladda upp", () => {
    const s = deriveDeepCheckSummary({
      run: run(),
      completeness: DALEN_COMPLETENESS,
      inboxTasks: [task({ fiscalYear: 2025, state: "FETCH_BLOCKED", provider: "Lundin Fastighetsbyrå" })],
    });
    assert.equal(s.headline, "Kontroll klar");
    assert.equal(s.tone, "success");
    const newDocs = s.found.filter((i) => i.kind === "NEW" && i.key.startsWith("run-doc-"));
    assert.deepEqual(newDocs.map((i) => i.title), ["Årsredovisning 2025", "Stadgar", "Energideklaration"]);
    assert.ok(newDocs.every((i) => i.detail === "Hittad hos Lundin Fastighetsbyrå · kan inte hämtas automatiskt"));
    // Den andra föreningens dokument (brf-other) finns INTE med.
    assert.ok(!s.found.some((i) => i.title === "Årsredovisning 2024"));
    assert.deepEqual(s.facts.slice(0, 3), ["3 dokumentreferenser hittade", "2 källor med fynd", "1 kräver manuell åtgärd"]); // Lundin + Bolagsverket (6 nya officiella uppgifter)
    assert.ok(s.facts.includes("0 automatiska ändringar applicerade"));
    assert.ok(s.facts.includes("Befintlig information: 1 av 6 steg klara"));
    const blocked = s.needsAction.find((i) => i.kind === "BLOCKED")!;
    assert.equal(blocked.title, "Årsredovisning 2025 kan inte hämtas automatiskt");
    assert.equal(blocked.detail, "Hittad hos Lundin Fastighetsbyrå · Åtgärd: ladda upp PDF-filen manuellt");
    // §4: årsredovisningssteget dubbleras inte som separat "kräver granskning"/"saknas".
    assert.equal(s.needsAction.filter((i) => i.key === "step-ARSREDOVISNING").length, 0);
    assert.equal(s.missing.filter((i) => i.key === "step-ARSREDOVISNING").length, 0);
    assert.deepEqual(s.missing.map((i) => i.title), ["Webbplats saknas", "Styrelse saknas", "Kontaktuppgifter saknas", "TV & bredband saknas"]);
    assert.equal(s.nextStep?.label, "Ladda upp årsredovisning 2025");
    assert.equal(s.nextStep?.kind, "UPLOAD_PDF");
    assert.equal(s.nextStep?.taskKey, `${BRF_ID}:ANNUAL_REPORT:2025`);
    assert.equal(s.nextStep?.href, `/brf/${BRF_ID}#sektion-arsredovisning`);
    assert.equal(s.noNewFindings, false);
  });

  it("Kerstins-fallet (§17): importerad årsredovisning och godkänd styrelse är HITTAT/finns redan, 2024-referensen är historik och nästa steg följer Datakompletteringen", () => {
    const completeness = completenessOf(
      [
        { step: "GRUNDUPPGIFTER", status: "KLAR", detail: "Bekräftad mot Bolagsverket." },
        { step: "WEBBKALLA", status: "SAKNAS", detail: "Ingen sökning gjord ännu." },
        { step: "ARSREDOVISNING", status: "KLAR_AKTUELL", year: 2025, detail: "Aktuell årsredovisning finns (2025)." },
        { step: "STYRELSE", status: "KLAR", year: 2025, detail: "Godkänd styrelse från årsredovisning 2025 (9 personer)." },
        { step: "KONTAKT", status: "SAKNAS", detail: "Ingen kontaktsökning gjord ännu." },
        { step: "TV_BREDBAND", status: "SAKNAS", detail: "Inget TV-/bredbandsavtal registrerat." },
      ],
      { actionType: "FIND_WEBSITE", label: "Leta efter webbplats", reason: "Ingen sökning gjord ännu.", sourceStep: "WEBBKALLA", currentStatus: "SAKNAS", blocked: false, requiresHumanApproval: true },
    );
    const doc = (type: string, year: number | null, url: string) =>
      ev({ type: "FINDING", step: "BROKER", source: "BJURFORS", status: "SUCCESS", message: `${type} (DOCUMENT_FOUND_BUT_BLOCKED)`, metadata: { url, brfId: BRF_ID, access: "DOCUMENT_FOUND_BUT_BLOCKED", documentType: type, fiscalYear: year, brokerName: "Bjurfors", persisted: true } });
    // Två annonser för samma förening: samma energideklaration två gånger, ÅR 2025 (sedan importerad) och ÅR 2024.
    const kerstinsEvents = [doc("ENERGY_DECLARATION", null, "https://b.example/1/energi.pdf"), doc("ANNUAL_REPORT", 2025, "https://b.example/1/ar2025.pdf"), doc("ENERGY_DECLARATION", null, "https://b.example/2/energi.pdf"), doc("ANNUAL_REPORT", 2024, "https://b.example/2/ar2024.pdf")];
    const importedTask = { ...task({ fiscalYear: 2025, state: "ALREADY_EXISTS", provider: "Bjurfors" }), existingDocumentId: "doc-2025" };
    const s = deriveDeepCheckSummary({
      run: run({ events: kerstinsEvents, summary: { newInformation: 0, newSources: 0, newBrokerListings: 0, newDocuments: 0, alreadyKnownDocuments: 1 } }),
      completeness,
      inboxTasks: [importedTask, task({ fiscalYear: 2024, state: "NEEDS_MANUAL_UPLOAD", provider: "Bjurfors" })],
    });
    // Ett fynd per dokument - inte en rad per annons.
    const energi = s.found.filter((i) => i.title === "Energideklaration");
    assert.equal(energi.length, 1);
    assert.equal(energi[0].detail, "Hittad hos Bjurfors · 2 referenser · kan inte hämtas automatiskt");
    // ÅR 2025 hittades i körningen och är redan importerad: EN rad, "redan importerad", aldrig "Nytt fynd".
    const ar2025 = s.found.filter((i) => i.title.startsWith("Årsredovisning 2025"));
    assert.equal(ar2025.length, 1);
    assert.equal(ar2025[0].kind, "EXISTING");
    assert.equal(ar2025[0].detail, "Hittad hos Bjurfors · redan importerad i portalen");
    // ÅR 2024: körningens fynd och inkorgens historikrad är SAMMA referens - en rad, markerad som historik.
    const ar2024 = s.found.filter((i) => i.title.startsWith("Årsredovisning 2024"));
    assert.equal(ar2024.length, 1);
    assert.equal(ar2024[0].kind, "HISTORICAL");
    assert.match(ar2024[0].detail ?? "", /äldre år, årsredovisning 2025 är redan importerad/);
    assert.deepEqual(s.facts.slice(0, 2), ["4 dokumentreferenser hittade", "1 källa med fynd"]);
    assert.ok(s.found.some((i) => i.title === "Styrelse godkänd (årsredovisning 2025)" && i.kind === "APPROVED"));
    assert.equal(s.needsAction.length, 0, "inget ska kräva åtgärd - varken uppladdning av 2025 eller styrelsegranskning");
    assert.equal(s.nextStep?.label, "Leta efter webbplats");
    assert.equal(s.nextStep?.kind, "LINK");
    assert.equal(s.nextStep?.href, `/brf/${BRF_ID}#sektion-webbkalla`);
    assert.ok(!s.nextStep?.label.includes("Ladda upp"));
  });

  it("§15: en identifierad men inte godkänd styrelse presenteras som åtgärd, aldrig som godkänd", () => {
    const completeness = completenessOf(
      [
        { step: "GRUNDUPPGIFTER", status: "KLAR", detail: "Bekräftad mot Bolagsverket." },
        { step: "WEBBKALLA", status: "SAKNAS", detail: "Ingen sökning gjord ännu." },
        { step: "ARSREDOVISNING", status: "KLAR_AKTUELL", year: 2025, detail: "Aktuell årsredovisning finns (2025)." },
        { step: "STYRELSE", status: "KRAVER_GRANSKNING", detail: "9 styrelseobservationer väntar på granskning." },
        { step: "KONTAKT", status: "SAKNAS", detail: "Ingen kontaktsökning gjord ännu." },
        { step: "TV_BREDBAND", status: "SAKNAS", detail: "Inget TV-/bredbandsavtal registrerat." },
      ],
      { actionType: "REVIEW_BOARD", label: "Granska styrelse", reason: "9 styrelseobservationer väntar på granskning.", sourceStep: "STYRELSE", currentStatus: "KRAVER_GRANSKNING", blocked: false, requiresHumanApproval: true },
    );
    const s = deriveDeepCheckSummary({ run: run({ events: [], summary: null }), completeness, inboxTasks: [] });
    assert.ok(s.needsAction.some((i) => i.title === "Styrelse identifierad – inte godkänd ännu" && i.kind === "REVIEW"));
    assert.ok(!s.found.some((i) => i.title.startsWith("Styrelse godkänd")));
    assert.equal(s.nextStep?.label, "Granska styrelse");
    assert.equal(s.nextStep?.href, `/brf/${BRF_ID}#sektion-styrelse-kontakt`);
  });

  it("§18: inga nya fynd ger en tydlig nollrad, befintlig information och ett nästa steg", () => {
    const completeness = completenessOf(
      [
        { step: "GRUNDUPPGIFTER", status: "KLAR", detail: "Bekräftad mot Bolagsverket." },
        { step: "WEBBKALLA", status: "SAKNAS", detail: "Ingen sökning gjord ännu." },
        { step: "ARSREDOVISNING", status: "SAKNAS", detail: "Ingen årsredovisning hittad ännu." },
        { step: "STYRELSE", status: "SAKNAS", detail: "Ingen styrelseinformation ännu." },
        { step: "KONTAKT", status: "SAKNAS", detail: "Ingen kontaktsökning gjord ännu." },
        { step: "TV_BREDBAND", status: "SAKNAS", detail: "Inget TV-/bredbandsavtal registrerat." },
      ],
      { actionType: "FIND_WEBSITE", label: "Leta efter webbplats", reason: "Ingen sökning gjord ännu.", sourceStep: "WEBBKALLA", currentStatus: "SAKNAS", blocked: false, requiresHumanApproval: true },
    );
    const s = deriveDeepCheckSummary({ run: run({ events: [], summary: { newInformation: 0, newSources: 0, newBrokerListings: 0, newDocuments: 0, alreadyKnownDocuments: 0 } }), completeness, inboxTasks: [] });
    assert.equal(s.noNewFindings, true);
    assert.equal(s.facts[0], "Inga nya fynd i denna körning.");
    // Ett fall med enbart nya officiella uppgifter är INTE noll fynd - men dokumentraden ska säga "Inga nya dokumentreferenser".
    const onlyOfficial = deriveDeepCheckSummary({ run: run({ events: [], summary: { newInformation: 2, newSources: 0, newBrokerListings: 0, newDocuments: 0, alreadyKnownDocuments: 0 } }), completeness, inboxTasks: [] });
    assert.equal(onlyOfficial.noNewFindings, false);
    assert.deepEqual(onlyOfficial.facts.slice(0, 3), ["Inga nya dokumentreferenser", "1 källa med fynd", "2 nya officiella uppgifter"]);
    assert.ok(s.facts.includes("Befintlig information: 1 av 6 steg klara"));
    assert.equal(s.found.filter((i) => i.kind === "NEW").length, 0);
    assert.equal(s.nextStep?.label, "Leta efter webbplats");
    assert.equal(s.missing.length, 5);
  });

  it("§19: ett steg som misslyckades ger 'Kontroll klar med varning' och en läsbar källnotis - inte en misslyckad kontroll", () => {
    const s = deriveDeepCheckSummary({
      run: run({
        status: "PARTIAL",
        stepHistory: [{ step: "ANNUAL_REPORTS", outcome: "FAILED", errors: ["Dokumentkälla SVENSKBRF: Steget ANNUAL_REPORTS överskred tidsgränsen."], note: null }],
        errors: ["Dokumentkälla SVENSKBRF: Steget ANNUAL_REPORTS överskred tidsgränsen."],
      }),
      completeness: DALEN_COMPLETENESS,
      inboxTasks: [],
    });
    assert.equal(s.headline, "Kontroll klar med varning");
    assert.equal(s.tone, "warning");
    assert.deepEqual(s.sourceIssues, ['Dokumentkälla SvenskBRF: Steget "Sök årsredovisningar och dokument" överskred tidsgränsen.']);
    assert.ok(s.facts.includes("1 källa gav tillfälligt fel"));
    // Resultaten från övriga steg finns kvar.
    assert.equal(s.found.filter((i) => i.key.startsWith("run-doc-")).length, 3);
  });

  it("en avbruten körning och en pågående körning får egna rubriker", () => {
    assert.equal(deriveDeepCheckSummary({ run: run({ status: "FAILED", errors: ["Backend startades om"] }), completeness: null, inboxTasks: null }).headline, "Kontrollen avbröts");
    const running = deriveDeepCheckSummary({ run: run({ status: "RUNNING" }), completeness: null, inboxTasks: null });
    assert.equal(running.headline, "Kontroll pågår");
    assert.equal(running.nextStep, null);
  });

  it("utan Datakomplettering (föreningen saknas i portalen) ges inget nästa steg och inga påhittade grupper", () => {
    const s = deriveDeepCheckSummary({ run: run({ brf: null }), completeness: null, inboxTasks: null });
    assert.equal(s.nextStep, null);
    assert.equal(s.missing.length, 0);
    assert.equal(s.completeness, null);
  });
});
