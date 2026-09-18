/**
 * BRF-116C — Deep Check som åtgärdsorienterad kontrollrapport.
 *
 * Ren, testbar modul (inga runtime-imports, inga React-beroenden) som
 * härleder det användaren ska se efter en körning:
 *
 *  - svenska stegnamn (§6) och källetiketter,
 *  - aktivitetsloggen i användarspråk med den tekniska händelsen bakom
 *    "Visa teknisk information" (§7),
 *  - förenklade källstatusar Kontrollerad / Fynd / Inga fynd / Inte använd /
 *    Pausad / Fel (§11),
 *  - "Vad händer nu?" under körning (§13),
 *  - slutsammanfattningen HITTAT / KRÄVER ÅTGÄRD / SAKNAS + nästa steg (§3-§5).
 *
 * Sammanfattningen bygger ENBART på kanonisk data: körningens egna,
 * target-scopade fynd (BRF-115A), BRF:ens Datakomplettering (`completeness`,
 * BRF-113B) och dokumentinkorgens uppgifter (BRF-113). Ingen egen statusmotor:
 * vilket steg som är nästa avgörs av `recommendedAction` från backend; modulen
 * väljer bara VERBET (t.ex. "Ladda upp årsredovisning 2025") utifrån inkorgens
 * likaledes kanoniska hämtningsstatus (§5).
 *
 * Testas med Node:s inbyggda testkörare (`npm test`), se
 * `deep-check-summary.test.ts`.
 */

import type { BrfCompleteness, CompletenessStep, InboxTask } from "@/lib/api";

// ---------------------------------------------------------------------------
// Steg och källor
// ---------------------------------------------------------------------------

/** §6: användarnamn per tekniskt steg. Stegkoden visas endast i diagnostik. */
export const DEEP_CHECK_STEP_USER_LABELS: Record<string, string> = {
  IDENTITY: "Identifiera föreningen",
  BOLAGSVERKET: "Kontrollera officiella uppgifter",
  SCB: "Kontrollera grunddata",
  EXISTING_SOURCES: "Gå igenom kända källor",
  WEBSITE: "Sök föreningens webbplats",
  MANAGER: "Kontrollera förvaltarkälla",
  BROKER: "Sök mäklarsidor",
  ANNUAL_REPORTS: "Sök årsredovisningar och dokument",
  BOARD: "Kontrollera styrelse",
  CONTACT: "Kontrollera kontaktuppgifter",
  TELECOM: "Kontrollera TV & bredband",
  COMPARISON: "Sammanställ resultat",
};

export function stepUserLabel(step: string | null | undefined): string {
  if (!step) return "";
  return DEEP_CHECK_STEP_USER_LABELS[step] ?? step;
}

export const DEEP_CHECK_SOURCE_LABELS: Record<string, { label: string; sub: string }> = {
  BOLAGSVERKET: { label: "Bolagsverket", sub: "Officiella uppgifter" },
  SCB: { label: "SCB", sub: "Grunddata" },
  BRF_WEBSITE: { label: "Föreningens webbplats", sub: "Dokument & fakta" },
  WEBSITE: { label: "Föreningens webbplats", sub: "Dokument & fakta" },
  BROKER: { label: "Mäklarsidor", sub: "Annonser" },
  BJURFORS: { label: "Bjurfors", sub: "Mäklarannonser i kommunen" },
  LUNDIN: { label: "Lundin Fastighetsbyrå", sub: "Mäklarannonser i kommunen" },
  DOCUMENT_DISCOVERY: { label: "Dokumentkällor", sub: "Årsredovisningar" },
  SVENSKBRF: { label: "SvenskBRF", sub: "Dokumentarkiv" },
  BRAVE: { label: "Webbsökning", sub: "Dokument" },
  MANAGER: { label: "Förvaltare", sub: "HSB/Riksbyggen" },
};

export function sourceUserLabel(source: string | null | undefined): string {
  if (!source) return "";
  return DEEP_CHECK_SOURCE_LABELS[source]?.label ?? source;
}

/** Källor som SÖKER (utan träff = "Inga fynd") till skillnad från register som JÄMFÖRS (= "Kontrollerad"). */
const SEARCH_SOURCES = new Set(["BRF_WEBSITE", "WEBSITE", "BROKER", "BJURFORS", "LUNDIN", "DOCUMENT_DISCOVERY", "SVENSKBRF", "BRAVE"]);

const DOCUMENT_TYPE_USER_LABELS: Record<string, string> = {
  ANNUAL_REPORT: "Årsredovisning",
  BYLAWS: "Stadgar",
  ENERGY_DECLARATION: "Energideklaration",
  ECONOMIC_PLAN: "Ekonomisk plan",
  MANAGEMENT_REPORT: "Förvaltningsberättelse",
  AGREEMENT: "Avtal",
  OTHER: "Dokument",
};

export function documentTypeUserLabel(type: unknown): string {
  return DOCUMENT_TYPE_USER_LABELS[String(type)] ?? "Dokument";
}

// ---------------------------------------------------------------------------
// Händelser
// ---------------------------------------------------------------------------

export interface SummaryEvent {
  at: string;
  type: string;
  step: string;
  source: string | null;
  status: "RUNNING" | "SUCCESS" | "WARNING" | "ERROR" | "INFO";
  message: string;
  metadata: Record<string, unknown>;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function brokerOf(e: SummaryEvent): string {
  return str(e.metadata.brokerName) ?? sourceUserLabel(str(e.metadata.broker) ?? e.source) ?? "extern källa";
}

function isBlockedAccess(access: unknown): boolean {
  return access === "DOCUMENT_FOUND_BUT_BLOCKED";
}

/** Byter tekniska koder i en fri text mot användarspråk. */
function humanizeText(message: string): string {
  let out = message;
  for (const [code, label] of Object.entries(DEEP_CHECK_STEP_USER_LABELS)) {
    out = out.replace(new RegExp(`\\bSteget ${code}\\b`, "g"), `Steget "${label}"`);
    out = out.replace(new RegExp(`\\b${code}\\b`, "g"), label);
  }
  for (const [code, { label }] of Object.entries(DEEP_CHECK_SOURCE_LABELS)) {
    if (code !== label && code !== "WEBSITE" && code !== "BROKER" && code !== "MANAGER") out = out.replace(new RegExp(`\\b${code}\\b`, "g"), label);
  }
  out = out
    .replace(/\s*\((FRESH|STALE|DOCUMENT_FOUND_BUT_BLOCKED|DOCUMENT_FOUND_ACCESSIBLE|DOCUMENT_FOUND_TOO_OLD|DOCUMENT_FOUND_UNKNOWN_YEAR)\)/g, "")
    .replace(/kommunindexet/g, "mäklarens annonslista för kommunen")
    .replace(/kommunindex/g, "annonslistan för kommunen")
    .replace(/\s+-\s+/g, " – ");
  return out;
}

/**
 * §7: en händelse i användarspråk. `technical` är den råa händelsen
 * (typ · status · källa · steg) som visas bakom "Visa teknisk information".
 */
export function describeEvent(e: SummaryEvent): { text: string; technical: string } {
  const technical = [e.type, e.status, e.source ?? null, e.step].filter(Boolean).join(" · ");
  const md = e.metadata ?? {};
  let text: string | null = null;

  if (e.type === "STEP_FINISHED") {
    const m = /^Steget (\w+) gav (\d+) fynd$/.exec(e.message);
    if (m) {
      const n = Number(m[2]);
      text = `${stepUserLabel(m[1])}: ${n === 0 ? "inga fynd" : n === 1 ? "1 fynd" : `${n} fynd`}`;
    } else {
      text = `${stepUserLabel(e.step)}: ${humanizeText(e.message)}`;
    }
  } else if (e.type === "FINDING" && str(md.documentType)) {
    const year = num(md.fiscalYear);
    const label = documentTypeUserLabel(md.documentType);
    text = `${label}${year ? ` ${year}` : ""} hittad hos ${brokerOf(e)}.`;
    if (isBlockedAccess(md.access)) text += " Dokumentet kan inte hämtas automatiskt – ladda upp PDF-filen manuellt.";
    else if (md.access === "DOCUMENT_FOUND_ACCESSIBLE") text += " Dokumentet kan hämtas.";
  } else if (e.type === "FINDING" && /^Identitet (HIGH|MEDIUM|LOW|CONFLICT|VERY_HIGH): /.test(e.message)) {
    const m = /^Identitet (\w+): (.+)$/.exec(e.message)!;
    const how = m[1] === "HIGH" || m[1] === "VERY_HIGH" ? "verifierad identitet" : m[1] === "MEDIUM" ? "namnmatchning" : m[1] === "CONFLICT" ? "motstridig identitet" : "svag matchning";
    text = `Annons hos ${brokerOf(e)} kopplad till ${m[2]} (${how}).`;
  } else if (e.type === "FINDING" && /möjliga träffar i kommunindexet$/.test(e.message)) {
    const n = num(md.relevant) ?? 0;
    text = `${brokerOf(e)}: ${n === 0 ? "inga" : n} möjliga annonser för föreningen i kommunen.`;
  } else if (e.type === "FINDING" && /annonser att analysera/.test(e.message)) {
    const n = num(md.relevant) ?? 0;
    text = `${brokerOf(e)}: ${n} annonser att analysera.`;
  } else if (e.type === "SOURCE_REQUEST" && /^Kontrollerar .+ i .+ kommun$/.test(e.message)) {
    text = `Söker mäklarannonser hos ${brokerOf(e)} i ${str(md.municipality) ?? "kommunen"}.`;
  } else if (e.type === "SOURCE_REUSED") {
    if (/Bolagsverket/.test(e.message)) text = "Bolagsverket: nyligen kontrollerad – den lagrade uppgiften återanvänds.";
    else if (/kommunindex/.test(e.message)) text = `${brokerOf(e)}: annonslistan för kommunen återanvänds${num(md.listings) ? ` (${md.listings} annonser)` : ""}.`;
    else text = `${sourceUserLabel(e.source)}: ${humanizeText(e.message)}`;
  } else if (e.type === "SOURCE_RESULT" && /^Sökning genomförd .*ingen verifierad/.test(e.message)) {
    text = "Webbplatssökning klar – ingen verifierad webbplats hittades.";
  } else if (e.type === "SOURCE_RESULT" && /^Återanvänder .*kommunindex/.test(e.message)) {
    text = `${brokerOf(e)}: annonslistan för kommunen återanvänds${num(md.listings) ? ` (${md.listings} annonser)` : ""}.`;
  } else if (e.type === "COMPARISON" && /^(\d+) nya fynd$/.test(e.message)) {
    const n = Number(/^(\d+)/.exec(e.message)![1]);
    text = n === 0 ? "Sammanställning: inga nya uppgifter." : `Sammanställning: ${n} nya uppgifter – inga ändringar har applicerats automatiskt.`;
  } else if (e.type === "COMPARISON" && /prioriterade år saknas$/.test(e.message)) {
    const years = Array.isArray(md.missingYears) ? (md.missingYears as unknown[]).join(", ") : null;
    text = `Årsredovisning saknas för ${years ?? e.message.replace(/ prioriterade år saknas$/, "")}.`;
  }

  return { text: text ?? humanizeText(e.message), technical };
}

/** Annons-för-annons-diagnostik (BRF-115A) – aldrig fynd, döljs som standard. */
export function isListingDiagnostic(e: SummaryEvent): boolean {
  return e.type === "SOURCE_RESULT" && e.status === "INFO" && !!e.metadata && Object.prototype.hasOwnProperty.call(e.metadata, "statedBrfName");
}

// ---------------------------------------------------------------------------
// Källstatus (§11)
// ---------------------------------------------------------------------------

export type SimpleSourceStatus = "Kontrollerad" | "Fynd" | "Inga fynd" | "Inte använd" | "Pausad" | "Fel" | "Pågår";

export interface SourceStatusRow {
  source: string;
  label: string;
  sub: string;
  status: SimpleSourceStatus;
  detail: string | null;
}

/** Källor som ett körningsfel pekar ut ("Dokumentkälla SVENSKBRF: …"). */
export function sourcesNamedInErrors(errors: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const e of errors ?? []) {
    const m = /^(?:Dokumentkälla|Källa)\s+([A-Z_]+):/.exec(e);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export function deriveSourceStatuses(events: SummaryEvent[], running: boolean, errors: readonly string[] | null = null): SourceStatusRow[] {
  type Acc = {
    request: boolean;
    resolved: boolean;
    result: boolean;
    reused: boolean;
    findings: number;
    documents: number;
    analyzed: number;
    error: boolean;
    paused: boolean;
    notUsedOnly: boolean;
    detail: string | null;
  };
  const acc = new Map<string, Acc>();
  const get = (s: string) => {
    let a = acc.get(s);
    if (!a) {
      a = { request: false, resolved: true, result: false, reused: false, findings: 0, documents: 0, analyzed: 0, error: false, paused: false, notUsedOnly: false, detail: null };
      acc.set(s, a);
    }
    return a;
  };
  for (const e of events) {
    if (!e.source) continue;
    const a = get(e.source);
    switch (e.type) {
      case "SOURCE_REQUEST":
        a.request = true;
        a.resolved = false;
        break;
      case "SOURCE_RESULT":
        a.resolved = true;
        if (isListingDiagnostic(e)) a.analyzed += 1;
        else a.result = true;
        if (e.status === "ERROR") a.error = true;
        break;
      case "SOURCE_REUSED":
        a.resolved = true;
        a.reused = true;
        break;
      case "SOURCE_UNAVAILABLE":
        a.resolved = true;
        if (e.status === "ERROR") a.error = true;
        else if (!a.result && !a.reused) a.notUsedOnly = true;
        break;
      case "SOURCE_NOT_USED":
        a.resolved = true;
        if (e.metadata?.reason === "PAUSED") a.paused = true;
        else a.notUsedOnly = true;
        break;
      case "FINDING":
        if (e.status === "SUCCESS") {
          a.findings += 1;
          if (str(e.metadata?.documentType)) a.documents += 1;
        }
        break;
      case "STEP_FINISHED":
        break;
    }
  }
  // §19: ett körningsfel som namnger en källa markerar den som Fel - även om källan aldrig hann skicka en egen händelse.
  for (const s of sourcesNamedInErrors(errors)) get(s).error = true;
  const rows: SourceStatusRow[] = [];
  for (const [source, a] of acc) {
    let status: SimpleSourceStatus;
    if (a.error) status = "Fel";
    else if (running && a.request && !a.resolved) status = "Pågår";
    else if (a.findings > 0) status = "Fynd";
    else if (a.paused && !a.result && !a.reused) status = "Pausad";
    else if (a.notUsedOnly && !a.result && !a.reused) status = "Inte använd";
    else if (a.result || a.reused) status = SEARCH_SOURCES.has(source) ? "Inga fynd" : "Kontrollerad";
    else if (a.request && !a.resolved) status = "Fel"; // körningen avslutades utan svar
    else status = "Inte använd";
    const details: string[] = [];
    if (a.documents > 0) details.push(`${a.documents} dokumentreferens${a.documents === 1 ? "" : "er"}`);
    if (a.analyzed > 0) details.push(`${a.analyzed} annonser analyserade`);
    if (a.reused && a.findings === 0) details.push("lagrad uppgift återanvänd");
    rows.push({
      source,
      label: sourceUserLabel(source),
      sub: DEEP_CHECK_SOURCE_LABELS[source]?.sub ?? "",
      status,
      detail: details.length > 0 ? details.join(" · ") : null,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// "Vad händer nu?" (§13)
// ---------------------------------------------------------------------------

export interface CurrentActivity {
  headline: string;
  details: string[];
}

export function describeCurrentActivity(
  events: SummaryEvent[],
  run: { currentStep: number | null; totalSteps: number | null; stepName: string | null; externalRequestCount: number },
  requestCap: number,
): CurrentActivity {
  const details: string[] = [];
  let headline = run.stepName ? `${stepUserLabel(run.stepName)}…` : "Startar kontrollen…";
  let lastRequestIndex = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "SOURCE_REQUEST") {
      lastRequestIndex = i;
      break;
    }
  }
  if (lastRequestIndex >= 0) {
    const req = events[lastRequestIndex];
    const after = events.slice(lastRequestIndex + 1);
    const resolved = after.some((e) => (e.type === "SOURCE_RESULT" && !isListingDiagnostic(e) && e.source === req.source) || (e.type === "SOURCE_UNAVAILABLE" && e.source === req.source) || (e.type === "STEP_FINISHED" && e.step === req.step));
    if (!resolved) {
      headline = describeEvent(req).text.replace(/\.$/, "");
      const analyzed = after.filter((e) => isListingDiagnostic(e) && e.source === req.source).length;
      const total = after.map((e) => (e.type === "FINDING" && e.source === req.source ? num(e.metadata.relevant) : null)).find((n) => n !== null) ?? null;
      if (analyzed > 0 || total) details.push(`${analyzed} av ${total ?? "?"} annonser analyserade`);
    }
  }
  const left = Math.max(0, requestCap - run.externalRequestCount);
  details.push(`${left} externa anrop kvar`);
  return { headline, details };
}

// ---------------------------------------------------------------------------
// Slutsammanfattning (§3-§5, §14-§19)
// ---------------------------------------------------------------------------

export type SummaryItemKind = "NEW" | "EXISTING" | "APPROVED" | "HISTORICAL" | "BLOCKED" | "REVIEW" | "CONFLICT" | "MISSING";

export interface SummaryItem {
  key: string;
  title: string;
  detail: string | null;
  kind: SummaryItemKind;
  /** Länk vidare (BRF-sidans sektion, granskningsvy). */
  href: string | null;
  /** Inkorgsuppgiften som bär den riktiga åtgärden ("Ladda upp PDF"). */
  taskKey: string | null;
}

export type NextStepKind = "UPLOAD_PDF" | "LINK" | "DONE";

export interface NextStep {
  label: string;
  reason: string | null;
  kind: NextStepKind;
  href: string;
  taskKey: string | null;
  blocked: boolean;
}

export interface DeepCheckSummary {
  headline: string;
  tone: "success" | "warning" | "error" | "running";
  facts: string[];
  noNewFindings: boolean;
  found: SummaryItem[];
  needsAction: SummaryItem[];
  missing: SummaryItem[];
  completeness: { completed: number; total: number } | null;
  nextStep: NextStep | null;
  sourceIssues: string[];
}

export interface SummaryRunInput {
  status: string;
  brf: { id: string; name: string } | null;
  events: SummaryEvent[];
  summary: { newInformation: number; newSources: number; newBrokerListings: number; newDocuments: number; alreadyKnownDocuments: number } | null;
  result: Record<string, unknown> | null;
  stepHistory: { step: string; outcome: string; errors: string[]; note: string | null }[] | null;
  errors: string[] | null;
}

export interface DeepCheckSummaryInput {
  run: SummaryRunInput;
  completeness: BrfCompleteness | null;
  inboxTasks: InboxTask[] | null;
}

const COMPLETENESS_STEP_TITLES: Record<CompletenessStep, string> = {
  GRUNDUPPGIFTER: "Grunduppgifter",
  WEBBKALLA: "Webbplats",
  ARSREDOVISNING: "Årsredovisning",
  STYRELSE: "Styrelse",
  KONTAKT: "Kontaktuppgifter",
  TV_BREDBAND: "TV & bredband",
};

const STEP_SECTION: Record<CompletenessStep, string> = {
  GRUNDUPPGIFTER: "sektion-grunduppgifter",
  WEBBKALLA: "sektion-webbkalla",
  ARSREDOVISNING: "sektion-arsredovisning",
  STYRELSE: "sektion-styrelse-kontakt",
  KONTAKT: "sektion-kontakt",
  TV_BREDBAND: "sektion-tv-bredband",
};

export function brfSectionHref(brfId: string, step: CompletenessStep | null): string {
  return step ? `/brf/${brfId}#${STEP_SECTION[step]}` : `/brf/${brfId}`;
}

const OPEN_TASK_STATES = new Set(["PENDING_REVIEW", "VERIFIED_REFERENCE", "FETCH_BLOCKED", "NEEDS_MANUAL_UPLOAD", "READY_TO_IMPORT", "LINK_UNAVAILABLE", "CONFLICT"]);
const BLOCKED_TASK_STATES = new Set(["FETCH_BLOCKED", "NEEDS_MANUAL_UPLOAD", "LINK_UNAVAILABLE"]);

function taskProviders(task: InboxTask): string {
  const names = [...new Set(task.observations.map((o) => o.providerLabel ?? o.sourceDomain))];
  return names.join(", ");
}

function taskTitle(task: InboxTask): string {
  return `${documentTypeUserLabel(task.documentType ?? "OTHER")} ${task.fiscalYear ?? "(okänt år)"}`;
}

export function deriveDeepCheckSummary(input: DeepCheckSummaryInput): DeepCheckSummary {
  const { run, completeness, inboxTasks } = input;
  const brfId = run.brf?.id ?? null;
  const events = run.events ?? [];
  const running = run.status === "PENDING" || run.status === "RUNNING";

  // --- Fynd i DENNA körning (target-scopade händelser, BRF-115A) ------------
  const seenUrls = new Set<string>();
  const runDocuments = events.filter((e) => {
    if (e.type !== "FINDING" || e.status !== "SUCCESS" || !str(e.metadata?.documentType)) return false;
    if (brfId && str(e.metadata.brfId) && e.metadata.brfId !== brfId) return false;
    const url = str(e.metadata.url) ?? `${e.at}-${e.message}`;
    if (seenUrls.has(url)) return false;
    seenUrls.add(url);
    return true;
  });
  const website = (run.result?.website ?? null) as { verifiedWebsite?: string | null; newCandidates?: number } | null;
  const verifiedWebsite = str(website?.verifiedWebsite);
  const newInformation = run.summary?.newInformation ?? 0;
  const sourcesWithFindings = new Set(runDocuments.map((e) => e.source ?? "")).size + (verifiedWebsite ? 1 : 0) + (newInformation > 0 ? 1 : 0);

  const found: SummaryItem[] = [];
  const needsAction: SummaryItem[] = [];
  const missing: SummaryItem[] = [];

  // Samma dokument (typ · år · källa) från flera annonser är ETT fynd med N referenser - aldrig N rader.
  const DOC_ORDER = ["ANNUAL_REPORT", "BYLAWS", "ECONOMIC_PLAN", "MANAGEMENT_REPORT", "ENERGY_DECLARATION"];
  type RunDoc = { type: string; year: number | null; broker: string; blocked: boolean; refs: number; source: string | null };
  const runDocs = new Map<string, RunDoc>();
  for (const e of runDocuments) {
    const type = String(e.metadata.documentType);
    const year = type === "ANNUAL_REPORT" ? num(e.metadata.fiscalYear) : null;
    const broker = brokerOf(e);
    const key = `${type}::${year ?? ""}::${broker}`;
    const cur = runDocs.get(key);
    if (cur) {
      cur.refs += 1;
      cur.blocked = cur.blocked && isBlockedAccess(e.metadata.access);
    } else runDocs.set(key, { type, year, broker, blocked: isBlockedAccess(e.metadata.access), refs: 1, source: e.source });
  }
  const sortedRunDocs = [...runDocs.values()].sort((a, b) => {
    const pa = DOC_ORDER.indexOf(a.type), pb = DOC_ORDER.indexOf(b.type);
    if (pa !== pb) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
    return (b.year ?? 0) - (a.year ?? 0);
  });
  const importedYears = new Set((inboxTasks ?? []).filter((x) => x.documentType === "ANNUAL_REPORT" && (x.existingDocumentId || x.state === "IMPORTED" || x.state === "ALREADY_EXISTS")).map((x) => x.fiscalYear));
  const runDocYears = new Set(sortedRunDocs.filter((d) => d.type === "ANNUAL_REPORT" && d.year !== null).map((d) => d.year as number));
  for (const d of sortedRunDocs) {
    const alreadyImported = d.type === "ANNUAL_REPORT" && d.year !== null && importedYears.has(d.year);
    found.push({
      key: `run-doc-${d.type}-${d.year ?? ""}-${d.broker}`,
      title: `${documentTypeUserLabel(d.type)}${d.year ? ` ${d.year}` : ""}`,
      detail: `Hittad hos ${d.broker}${d.refs > 1 ? ` · ${d.refs} referenser` : ""}${alreadyImported ? " · redan importerad i portalen" : d.blocked ? " · kan inte hämtas automatiskt" : ""}`,
      kind: alreadyImported ? "EXISTING" : "NEW",
      href: brfId ? brfSectionHref(brfId, "ARSREDOVISNING") : null,
      taskKey: null,
    });
  }
  if (verifiedWebsite) {
    found.push({ key: "run-website", title: "Webbplats verifierad", detail: verifiedWebsite, kind: "NEW", href: brfId ? brfSectionHref(brfId, "WEBBKALLA") : null, taskKey: null });
  }
  if (newInformation > 0) {
    found.push({
      key: "run-official",
      title: `${newInformation} ${newInformation === 1 ? "ny officiell uppgift" : "nya officiella uppgifter"} från Bolagsverket`,
      detail: "Upptäckta – inte automatiskt applicerade",
      kind: "NEW",
      href: brfId ? brfSectionHref(brfId, "GRUNDUPPGIFTER") : null,
      taskKey: null,
    });
  }

  // --- Kanonisk Datakomplettering ------------------------------------------
  const stepOf = (s: CompletenessStep) => completeness?.steps.find((x) => x.step === s) ?? null;
  const annualStep = stepOf("ARSREDOVISNING");
  const annualDone = annualStep?.status === "KLAR" || annualStep?.status === "KLAR_AKTUELL";
  const importedYear = annualDone ? (annualStep?.year ?? null) : null;

  // --- Dokumentinkorgen (kanonisk hämtningsstatus) -------------------------
  const openTasks = (inboxTasks ?? [])
    .filter((t) => OPEN_TASK_STATES.has(t.state) && !t.existingDocumentId)
    .sort((a, b) => (b.fiscalYear ?? 0) - (a.fiscalYear ?? 0));
  let primaryTask: InboxTask | null = null;
  for (const task of openTasks) {
    const providers = taskProviders(task);
    const blocked = BLOCKED_TASK_STATES.has(task.state);
    const olderThanImported = importedYear !== null && (task.fiscalYear ?? 0) < importedYear;
    if (annualDone && (olderThanImported || task.fiscalYear === importedYear)) {
      // §17: en extern referens för ett äldre år är historik, ingen åtgärd.
      const runItem = task.documentType === "ANNUAL_REPORT" && task.fiscalYear !== null && runDocYears.has(task.fiscalYear) ? found.find((f) => f.key.startsWith(`run-doc-ANNUAL_REPORT-${task.fiscalYear}-`)) : undefined;
      if (runItem) {
        // Samma referens hittades i denna körning - EN rad, inte två.
        runItem.kind = "HISTORICAL";
        runItem.detail = `${runItem.detail} · äldre år, årsredovisning ${importedYear} är redan importerad`;
        runItem.taskKey = task.taskKey;
        continue;
      }
      found.push({
        key: `task-${task.taskKey}`,
        title: `${taskTitle(task)} – extern referens`,
        detail: `Hittad hos ${providers}${blocked ? " · kan inte hämtas automatiskt" : ""} · äldre år, årsredovisning ${importedYear} är redan importerad`,
        kind: "HISTORICAL",
        href: brfId ? brfSectionHref(brfId, "ARSREDOVISNING") : null,
        taskKey: task.taskKey,
      });
      continue;
    }
    const kind: SummaryItemKind = task.state === "CONFLICT" ? "CONFLICT" : blocked ? "BLOCKED" : "REVIEW";
    needsAction.push({
      key: `task-${task.taskKey}`,
      title: blocked ? `${taskTitle(task)} kan inte hämtas automatiskt` : task.state === "CONFLICT" ? `${taskTitle(task)} – motstridig identitet` : `${taskTitle(task)} väntar på granskning`,
      detail: `Hittad hos ${providers}${blocked ? " · Åtgärd: ladda upp PDF-filen manuellt" : task.state === "READY_TO_IMPORT" ? " · Åtgärd: godkänn importen" : " · Åtgärd: granska referensen"}`,
      kind,
      href: brfId ? brfSectionHref(brfId, "ARSREDOVISNING") : null,
      taskKey: task.taskKey,
    });
    if (!primaryTask) primaryTask = task;
  }
  const annualCoveredByTask = needsAction.some((i) => i.taskKey !== null);

  for (const s of completeness?.steps ?? []) {
    const title = COMPLETENESS_STEP_TITLES[s.step];
    const href = brfId ? brfSectionHref(brfId, s.step) : null;
    const yearSuffix = s.year ? ` ${s.year}` : "";
    switch (s.status) {
      case "KLAR":
      case "KLAR_AKTUELL":
        if (s.step === "ARSREDOVISNING" && s.year && runDocYears.has(s.year) && importedYears.has(s.year)) break; // redan visad som "redan importerad"
        found.push({
          key: `step-${s.step}`,
          title:
            s.step === "ARSREDOVISNING"
              ? `Årsredovisning${yearSuffix} importerad`
              : s.step === "STYRELSE"
                ? `Styrelse godkänd${yearSuffix ? ` (årsredovisning${yearSuffix})` : ""}`
                : s.step === "WEBBKALLA"
                  ? "Webbplats verifierad"
                  : s.step === "GRUNDUPPGIFTER"
                    ? "Grunduppgifter bekräftade"
                    : `${title} registrerad`,
          detail: s.detail,
          kind: s.step === "STYRELSE" ? "APPROVED" : "EXISTING",
          href,
          taskKey: null,
        });
        break;
      case "KRAVER_GRANSKNING":
      case "GRANSKAT_EJ_VERIFIERAT":
      case "BLOCKERAD":
      case "PAGAR":
        if (s.step === "ARSREDOVISNING" && annualCoveredByTask) break; // §4: ingen dubblett av inkorgsuppgiften
        needsAction.push({
          key: `step-${s.step}`,
          title:
            s.step === "STYRELSE"
              ? "Styrelse identifierad – inte godkänd ännu"
              : s.status === "BLOCKERAD"
                ? `${title} blockerad`
                : s.status === "PAGAR"
                  ? `${title} pågår`
                  : `${title} kräver granskning`,
          detail: s.detail,
          kind: s.status === "BLOCKERAD" ? "BLOCKED" : "REVIEW",
          href,
          taskKey: null,
        });
        break;
      case "SAKNAS":
      case "SOKT_INGA_FYND":
      case "ENDAST_HISTORISK":
        if (s.step === "ARSREDOVISNING" && annualCoveredByTask) break;
        missing.push({
          key: `step-${s.step}`,
          title: s.status === "ENDAST_HISTORISK" ? `${title}: endast äldre år` : s.status === "SOKT_INGA_FYND" ? `${title} saknas – sökt utan fynd` : `${title} saknas`,
          detail: s.detail,
          kind: s.status === "ENDAST_HISTORISK" ? "HISTORICAL" : "MISSING",
          href,
          taskKey: null,
        });
        break;
    }
  }

  // --- Nästa steg (§5): kanonisk recommendedAction, verbet från inkorgen ----
  let nextStep: NextStep | null = null;
  const rec = completeness?.recommendedAction ?? null;
  if (rec && brfId) {
    if (rec.actionType === "NONE") {
      nextStep = { label: "Klar – samtliga steg genomförda", reason: null, kind: "DONE", href: `/brf/${brfId}`, taskKey: null, blocked: false };
    } else if (rec.sourceStep === "ARSREDOVISNING" && primaryTask && rec.actionType !== "RUN_OCR") {
      const blocked = BLOCKED_TASK_STATES.has(primaryTask.state);
      nextStep = {
        label: blocked ? `Ladda upp årsredovisning ${primaryTask.fiscalYear ?? ""}`.trim() : `Granska årsredovisning ${primaryTask.fiscalYear ?? ""}`.trim(),
        reason: `Hittad hos ${taskProviders(primaryTask)}${blocked ? " – dokumentet kan inte hämtas automatiskt." : "."}`,
        kind: blocked ? "UPLOAD_PDF" : "LINK",
        href: brfSectionHref(brfId, "ARSREDOVISNING"),
        taskKey: primaryTask.taskKey,
        blocked: rec.blocked,
      };
    } else {
      nextStep = { label: rec.label, reason: rec.reason, kind: "LINK", href: brfSectionHref(brfId, rec.sourceStep), taskKey: null, blocked: rec.blocked };
    }
  }

  // --- Rubrik, ton, fakta ---------------------------------------------------
  const failedSteps = (run.stepHistory ?? []).filter((s) => s.outcome === "FAILED" || s.outcome === "PARTIAL");
  const sourceIssues = [...new Set([...(run.errors ?? []), ...failedSteps.flatMap((s) => s.errors)])].map(humanizeText);
  let headline: string;
  let tone: DeepCheckSummary["tone"];
  if (running) {
    headline = "Kontroll pågår";
    tone = "running";
  } else if (run.status === "FAILED") {
    headline = "Kontrollen avbröts";
    tone = "error";
  } else if (sourceIssues.length > 0 || run.status === "PARTIAL") {
    headline = "Kontroll klar med varning";
    tone = "warning";
  } else {
    headline = "Kontroll klar";
    tone = "success";
  }

  const noNewFindings = runDocuments.length === 0 && !verifiedWebsite && newInformation === 0 && (run.summary?.newSources ?? 0) === 0 && (run.summary?.newBrokerListings ?? 0) === 0;
  const facts: string[] = [];
  if (noNewFindings) facts.push("Inga nya fynd i denna körning.");
  else {
    facts.push(runDocuments.length === 0 ? "Inga nya dokumentreferenser" : `${runDocuments.length} ${runDocuments.length === 1 ? "dokumentreferens hittad" : "dokumentreferenser hittade"}`);
    facts.push(`${sourcesWithFindings} ${sourcesWithFindings === 1 ? "källa" : "källor"} med fynd`);
    if (runDocuments.length === 0 && newInformation > 0) facts.push(`${newInformation} ${newInformation === 1 ? "ny officiell uppgift" : "nya officiella uppgifter"}`);
  }
  const blockedCount = needsAction.filter((i) => i.kind === "BLOCKED").length;
  if (blockedCount > 0) facts.push(`${blockedCount} ${blockedCount === 1 ? "kräver manuell åtgärd" : "kräver manuell åtgärd"}`);
  facts.push("0 automatiska ändringar applicerade");
  if (completeness) facts.push(`Befintlig information: ${completeness.completedSteps} av ${completeness.totalSteps} steg klara`);
  if (sourceIssues.length > 0) facts.push(`${sourceIssues.length} ${sourceIssues.length === 1 ? "källa gav tillfälligt fel" : "källor gav tillfälligt fel"}`);

  return {
    headline,
    tone,
    facts,
    noNewFindings,
    found,
    needsAction,
    missing,
    completeness: completeness ? { completed: completeness.completedSteps, total: completeness.totalSteps } : null,
    nextStep,
    sourceIssues,
  };
}
