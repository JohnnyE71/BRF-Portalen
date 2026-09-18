#!/usr/bin/env node
/**
 * BRF-126 — ren orkestrering ovanpå REDAN BEFINTLIGA, testade HTTP-endpoints
 * (Deep Check, Dokumentinkorgen, årsredovisningsextraktion). Bygger INGEN ny
 * discovery-/fetch-/importlogik - anropar exakt samma endpoints som UI:t
 * redan använder, i den ordning sprintuppdraget kräver. Ingen Prisma-åtkomst
 * här (allt går via HTTP mot den redan körande dev-backend:en, port 4100) -
 * kräver alltså INTE att dev-servern stoppas/byggs om (BRF-094 gäller bara
 * kod som körs UTANFÖR den körande processen).
 *
 * Körs:
 *   node backend/src/deep-check/pilot/brf126-map-recovery-orchestrator.mjs \
 *     --input=<targets.json> --output=<results.json>
 *
 * Indatafilen: JSON-array av { id: string, priorityReason: string }.
 * Utdatafilen skrivs efter VARJE mål (checkpoint) - en avbruten körning kan
 * återupptas genom att köra om med SAMMA input/output: redan klara BRF-id:n
 * (närvarande i output-filen) hoppas över, ingen ökande offset (STEG 25).
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = process.env.BRF126_API_URL || 'http://localhost:4100';
const YEARS_PRIORITY = [2025, 2024, 2023];
const DEEP_CHECK_POLL_MS = 4000;
const DEEP_CHECK_MAX_POLLS = 150; // ~10 min per BRF max

function parseArg(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function apiGet(path) {
  const res = await fetch(`${API}${path}`);
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
}

async function apiPost(path, payload) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: payload ? { 'content-type': 'application/json' } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
}

/** Startar (eller återanvänder, Deep Check DEL 58 gör detta självt) en Deep Check-körning och pollar tills terminal status. */
async function runDeepCheck(brfId) {
  const start = await apiPost('/deep-check/runs', { brfId });
  if (!start.ok) {
    return { outcome: 'START_FAILED', detail: start.body };
  }
  const runId = start.body.runId;
  for (let i = 0; i < DEEP_CHECK_MAX_POLLS; i++) {
    const run = await apiGet(`/deep-check/runs/${runId}`);
    if (!run.ok) return { outcome: 'POLL_FAILED', runId, detail: run.body };
    const status = run.body?.status;
    if (status === 'COMPLETED' || status === 'PARTIAL' || status === 'FAILED') {
      return { outcome: status, runId };
    }
    await sleep(DEEP_CHECK_POLL_MS);
  }
  return { outcome: 'TIMEOUT', runId };
}

/** STEG 5: läser BEFINTLIGT läge via dokumentinkorgen - ingen egen dedup-logik. */
async function findReadyCandidates(brfId) {
  const resp = await apiGet(
    `/document-inbox?brfId=${encodeURIComponent(brfId)}&onlyNotImported=true&pageSize=50`,
  );
  if (!resp.ok) return [];
  const items = (resp.body?.items ?? []).filter(
    (t) =>
      t.documentType === 'ANNUAL_REPORT' &&
      YEARS_PRIORITY.includes(t.fiscalYear) &&
      t.state === 'READY_TO_IMPORT',
  );
  items.sort((a, b) => b.fiscalYear - a.fiscalYear);
  return items;
}

/**
 * STEG 9-11: canonical check-fetch-status (BRF-113B §15: robots-only-
 * kontroll, ETT anrop, aldrig PDF:en) → fetch-preview → commit. Servern
 * hämtar ENDAST en redan ALLOWED URL. `fetchStatus` kan fortfarande stå
 * kvar som UNKNOWN på en NYSS upptäckt kandidat (Deep Check skapar
 * referensen men gör INTE robots-kontrollen) - utan detta steg avvisar
 * `fetch-preview` alltid med `FETCH_NOT_ALLOWED`, oavsett om sidan
 * faktiskt tillåter hämtning.
 */
async function importCandidate(candidateId) {
  const status = await apiPost(`/document-inbox/${candidateId}/check-fetch-status`);
  if (!status.ok) {
    return { imported: false, stage: 'CHECK_FETCH_STATUS_FAILED', detail: status.body };
  }
  if (status.body?.fetchStatus !== 'ALLOWED') {
    return {
      imported: false,
      stage: 'FETCH_NOT_ALLOWED',
      fetchStatus: status.body?.fetchStatus ?? 'UNKNOWN',
    };
  }
  const fp = await apiPost(`/document-inbox/${candidateId}/fetch-preview`);
  if (!fp.ok) {
    return { imported: false, stage: 'FETCH_PREVIEW_FAILED', detail: fp.body };
  }
  const preview = fp.body;
  if (preview.verdict !== 'READY') {
    return {
      imported: false,
      stage: 'PREVIEW_NOT_READY',
      status: preview.status,
      blockCode: preview.blockCode,
      blockers: preview.blockers,
    };
  }
  const commit = await apiPost(`/document-inbox/${candidateId}/commit`, {
    previewId: preview.previewId,
  });
  if (!commit.ok) {
    return { imported: false, stage: 'COMMIT_FAILED', detail: commit.body };
  }
  // commit() returnerar ett PLATT objekt { documentId, candidateId,
  // fiscalYear, alreadyExisted, attemptId } - INTE { document: { id } }.
  const documentId = commit.body?.documentId ?? null;
  return { imported: true, documentId };
}

/** STEG 12: reextract (textlager) + befintlig PROPERTY_FACTS-extraktion. */
async function extractDocument(documentId) {
  const re = await apiPost(`/documents/${documentId}/reextract`);
  if (!re.ok) {
    return { extracted: false, stage: 'REEXTRACT_FAILED', detail: re.body };
  }
  const facts = await apiPost(
    `/documents/${documentId}/annual-report-extraction/run`,
  );
  if (!facts.ok) {
    return {
      extracted: true,
      factsRun: false,
      stage: 'FACTS_RUN_FAILED',
      detail: facts.body,
    };
  }
  return { extracted: true, factsRun: true, summary: facts.body };
}

async function processTarget(target) {
  const result = {
    brfId: target.id,
    priorityReason: target.priorityReason ?? null,
    deepCheck: null,
    candidatesFound: 0,
    imports: [],
    error: null,
  };
  try {
    const dc = await runDeepCheck(target.id);
    result.deepCheck = dc.outcome;
    const candidates = await findReadyCandidates(target.id);
    result.candidatesFound = candidates.length;
    for (const c of candidates) {
      const imp = await importCandidate(c.primaryCandidateId);
      const entry = {
        fiscalYear: c.fiscalYear,
        candidateId: c.primaryCandidateId,
        ...imp,
      };
      if (imp.imported && imp.documentId) {
        const ext = await extractDocument(imp.documentId);
        Object.assign(entry, ext);
      }
      result.imports.push(entry);
    }
  } catch (err) {
    result.error = err instanceof Error ? err.stack || err.message : String(err);
  }
  return result;
}

async function main() {
  const inputPath = parseArg('input');
  const outputPath = parseArg('output');
  if (!inputPath || !outputPath) {
    console.error(
      'STOPP: --input=<targets.json> och --output=<results.json> krävs.',
    );
    process.exitCode = 1;
    return;
  }
  const targets = JSON.parse(readFileSync(inputPath, 'utf8'));

  let results = [];
  if (existsSync(outputPath)) {
    try {
      results = JSON.parse(readFileSync(outputPath, 'utf8'));
    } catch {
      results = [];
    }
  }
  // STEG 25: en post med ett `error` (t.ex. "fetch failed" vid ett backend-
  // avbrott, se BRF-064-mönstret) räknas INTE som klar - den togs bort ur
  // checkpointen och görs om. Endast en riktigt terminal, felfri post
  // (`error: null`) är "redan klar" i återupptagningens mening.
  results = results.filter((r) => !r.error);
  const doneIds = new Set(results.map((r) => r.brfId));

  console.log(
    `=== BRF-126: map-recovery-orkestrering (${targets.length} mål, ${doneIds.size} redan klara) ===`,
  );

  for (const target of targets) {
    if (doneIds.has(target.id)) {
      console.log(`HOPPAR ÖVER (redan klar, checkpoint): ${target.id}`);
      continue;
    }
    console.log(`\n=== ${target.id} (${target.priorityReason ?? '–'}) ===`);
    const result = await processTarget(target);
    console.log(JSON.stringify(result));
    results.push(result);
    writeFileSync(outputPath, JSON.stringify(results, null, 2));
  }

  console.log('\nRESULTAT: KLART');
}

void main();
