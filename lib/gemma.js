// lib/gemma.js — Gemma 4 via the official Gemini API (plain REST, no SDK).
// Pipeline: Phase A (Gemma picks & calls safety-check tools) -> safety net ->
// Phase B (fresh request, no tools, strict JSON verdict) -> normalise + guardrails.

import { SYSTEM_PROMPT, VERDICT_SCHEMA, buildPhaseAInstruction, buildPhaseBInstruction, schemaTextForPrompt } from "./prompt.js";
import { FUNCTION_DECLARATIONS, runTool, extractEntities, entityKey } from "./tools.js";
import { normaliseVerdict, applyGuardrails } from "./validate.js";

// Constants set from scripts/API_FINDINGS.md (Milestone 0):
// - Function calling works on both Gemma 4 models -> Phase A tool loop is the main path.
// - gemma-4-26b-a4b-it answered in ~3-12 s while gemma-4-31b-it took ~25-65 s under load,
//   so the faster model is primary and 31b is the fallback.
// - JSON mode: responseMimeType "application/json" (mimeOnly) returns strict JSON quickly;
//   responseJsonSchema / responseSchema were accepted by the API but with the full verdict
//   schema they did not return within 60 s, so they are not used.
export const PRIMARY_MODEL = "gemma-4-26b-a4b-it";
export const FALLBACK_MODEL = "gemma-4-31b-it";
export const JSON_MODE = "mimeOnly"; // "jsonSchema" | "schema" | "mimeOnly" | "promptOnly"

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const PRIMARY_TIMEOUT_MS = 18000; // per attempt on the fast model (26b Phase B success seen at ~15 s)
const FALLBACK_TIMEOUT_MS = 42000; // 31b needs 20-60 s, so it runs alongside primary retries
const MAX_TOOL_ROUNDS = 3;
const VALID_TOOLS = new Set(["check_url", "check_upi_id", "check_phone"]);
export const BUSY_MESSAGE = "The AI service is busy. Please try again in a few seconds.";
export const FALLBACK_SUMMARY = "Couldn't fully analyse this. Treat it with caution and verify through official channels.";

// --- REST call ---------------------------------------------------------------------
// One generateContent request with a timeout and optional external abort signal.
// Error bodies are discarded; for 429 only the retryDelay metadata is read.
async function callOnce(apiKey, model, body, timeoutMs, outerSignal) {
  const started = Date.now();
  const ctrl = new AbortController();
  let timedOut = false;
  let cancelled = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, Math.max(1, timeoutMs));
  const onOuterAbort = () => { cancelled = true; ctrl.abort(); };
  if (outerSignal) {
    if (outerSignal.aborted) onOuterAbort();
    else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  try {
    const res = await fetch(`${API_BASE}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const elapsedMs = Date.now() - started;
    if (!res.ok) {
      let retryAfterMs = null;
      if (res.status === 429) {
        try {
          const text = await res.text();
          const m = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
          if (m) retryAfterMs = Math.round(Number(m[1]) * 1000);
        } catch { /* ignore */ }
        const h = res.headers.get("retry-after");
        if (retryAfterMs === null && h && /^\d+$/.test(h.trim())) retryAfterMs = Number(h.trim()) * 1000;
      } else {
        try { await res.body?.cancel(); } catch { /* ignore */ }
      }
      return { ok: false, model, status: res.status, elapsedMs, reason: `http_${res.status}`, retryAfterMs };
    }
    const json = await res.json();
    return { ok: true, model, status: res.status, elapsedMs, json };
  } catch {
    const elapsedMs = Date.now() - started;
    const reason = cancelled ? "cancelled" : timedOut ? "timeout" : "network_error";
    return { ok: false, model, status: 0, elapsedMs, reason };
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener("abort", onOuterAbort);
  }
}

// 4xx responses that mean "this model/request will never work, switch model".
const SWITCH_MODEL_STATUS = new Set([400, 401, 403, 404, 413]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const jitter = (spread) => Math.floor(Math.random() * spread);
const MAX_RETRY_AFTER_MS = 30000;

// Like Promise.race([promise, sleep(ms)]), but clears its timer so no dangling timers remain.
function raceTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, ms)); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
// First of several promises, or null when the deadline passes (timer always cleared).
function raceUntil(deadline, ...promises) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())); });
  return Promise.race([...promises, timeout]).finally(() => clearTimeout(timer));
}
// Resolves after ms or as soon as signal aborts; removes its abort listener either way.
function waitAbortable(ms, signal) {
  return new Promise((resolve) => {
    let timer;
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    timer = setTimeout(done, Math.max(0, ms));
    if (signal.aborted) done(); else signal.addEventListener("abort", done, { once: true });
  });
}

// How long to wait before asking the same model again.
// The free Gemma tier allows roughly 15 requests per minute per model, and a 429
// response carries a retryDelay. Hammering faster only burns quota, so we pause
// ~4-5 s after a 503, ~1.5 s after a timeout (the attempt already took 15 s) and
// honour the API's own retryDelay (capped at 30 s) after a 429.
function pauseAfter(resp, isFallback) {
  if (resp.status === 429) {
    const apiWait = Number.isFinite(resp.retryAfterMs) ? resp.retryAfterMs : 0;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(apiWait, isFallback ? 12000 : 5000));
  }
  if (resp.reason === "timeout") return (isFallback ? 2500 : 1200) + jitter(800);
  if (resp.reason === "network_error") return 2000 + jitter(1000);
  return (isFallback ? 6500 : 3800) + jitter(isFallback ? 2500 : 1400);
}

// Model fallback with paced retries, tuned for the API's "503 high demand" bursts:
// - The primary model is retried with ~4-5 s pauses (staying under the free-tier RPM).
// - The slow fallback model runs in parallel with its own longer timeout, so it never
//   blocks primary retries; whichever succeeds first wins and the other is aborted.
// - A configuration error on the primary (e.g. 404 for a wrong model name) stops
//   primary retries and waits for the fallback instead.
// Every attempt is reported through onAttempt (metadata only, for logs).
async function callWithFallback(apiKey, body, onAttempt, deadline = Infinity, primaryTimeoutMs = PRIMARY_TIMEOUT_MS) {
  if (deadline - Date.now() < 900) return { ok: false, model: PRIMARY_MODEL, status: 0, elapsedMs: 0, reason: "deadline" };

  const ctrl = new AbortController();
  const signal = ctrl.signal;
  let last = null;
  let resolveWinner;
  let resolveFallbackDone;
  const winPromise = new Promise((resolve) => { resolveWinner = resolve; });
  const fallbackDone = new Promise((resolve) => { resolveFallbackDone = resolve; });
  const record = (r) => {
    if (onAttempt && r.reason !== "cancelled") onAttempt(r);
    return r;
  };

  // Fallback runner: one long request per try, paced between failures.
  const fallbackRun = (async () => {
    let pause = 0;
    while (!signal.aborted && Date.now() < deadline - 800) {
      if (pause > 0) {
        await waitAbortable(pause, signal);
        if (signal.aborted) break;
      }
      const left = deadline - Date.now();
      if (left < 800) break;
      const r = await callOnce(apiKey, FALLBACK_MODEL, body, Math.min(FALLBACK_TIMEOUT_MS, left), signal);
      if (signal.aborted) break;
      record(r);
      if (r.ok) { resolveWinner(r); break; }
      if (SWITCH_MODEL_STATUS.has(r.status)) break; // fallback itself cannot work
      pause = pauseAfter(r, true);
    }
    resolveFallbackDone(null);
  })();

  // Primary runner.
  let waitMs = 0;
  while (!signal.aborted) {
    if (waitMs > 0) {
      const won = await raceTimeout(winPromise, waitMs);
      waitMs = 0;
      if (won) { ctrl.abort(); return won; }
      if (signal.aborted) break;
    }
    const left = deadline - Date.now();
    if (left < 900) break;
    const r = await Promise.race([
      callOnce(apiKey, PRIMARY_MODEL, body, Math.min(primaryTimeoutMs, left), signal),
      winPromise,
    ]);
    if (r && r.ok) { // primary answered, or the fallback won while primary was in flight
      if (r.model === PRIMARY_MODEL) record(r);
      ctrl.abort();
      return r;
    }
    if (signal.aborted) break;
    record(r);
    if (r && r.model === PRIMARY_MODEL) last = r;
    if (r && r.model === PRIMARY_MODEL && SWITCH_MODEL_STATUS.has(r.status)) break; // fall back
    waitMs = pauseAfter(r || { status: 0, reason: "network_error" }, false);
    if (deadline - Date.now() <= waitMs + 1000) break;
  }

  // Primary stopped (wrong model / deadline near): if time remains, wait for the fallback
  // unless it has already given up too (e.g. both models reject the same request with 400).
  if (!signal.aborted && deadline - Date.now() > 400) {
    const late = await raceUntil(deadline, winPromise, fallbackDone);
    if (late) { ctrl.abort(); return late; }
  }
  ctrl.abort();
  fallbackRun.catch(() => {}); // ends on abort; never an unhandled rejection
  return last || { ok: false, model: PRIMARY_MODEL, status: 0, elapsedMs: 0, reason: "deadline" };
}

// --- response parsing ---------------------------------------------------------------
// Reads candidates[0].content.parts. Ignores parts with thought === true.
export function parseGemmaResponse(json) {
  const content = json?.candidates?.[0]?.content || null;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const text = parts
    .filter((p) => p && p.thought !== true && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  const calls = parts
    .filter((p) => p && p.functionCall && typeof p.functionCall.name === "string")
    .map((p) => ({ name: p.functionCall.name, args: p.functionCall.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {} }));
  return { text, calls, content, hasThoughts: parts.some((p) => p && p.thought === true) };
}

// Parse JSON from model text; if plain JSON.parse fails, try the {...} substring.
export function parseJsonLoose(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates = [stripped];
  const first = stripped.indexOf("{"), last = stripped.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(stripped.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* try next */ }
  }
  return null;
}

function hasRequiredFields(obj) {
  if (!obj || typeof obj !== "object") return false;
  const keys = ["verdict", "risk_score", "scam_type", "summary", "red_flags", "entities", "what_to_do", "if_already_paid", "report_summary_en"];
  return keys.every((k) => obj[k] !== undefined && obj[k] !== null) && typeof obj.verdict === "string";
}

// --- Phase A: Gemma decides which checks to run, then the safety net fills gaps -----
async function runPhaseA({ apiKey, imagePart, text, trace, deadline }) {
  const parts = [{ text: buildPhaseAInstruction(text) }];
  if (imagePart) parts.push(imagePart);
  const contents = [{ role: "user", parts }];
  const checks = [];
  const seen = new Set();
  let modelText = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (round > 0 && Date.now() > deadline - 2500) break; // leave time for Phase B
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
      generationConfig: { temperature: 0.2 },
    };
    const resp = await callWithFallback(apiKey, body, (a) => trace.push({ phase: "A", model: a.model, ok: a.ok, status: a.status, ms: a.elapsedMs, reason: a.reason }), deadline, 12000);
    if (!resp.ok) break; // Phase A gave up; safety net + Phase B still run.
    const parsed = parseGemmaResponse(resp.json);
    modelText += `\n${parsed.text}\n${parsed.calls.map((c) => JSON.stringify(c.args)).join("\n")}`;
    if (!parsed.calls.length) break;

    // Run all requested tools in parallel, then record the new (deduped) checks.
    const results = await Promise.all(parsed.calls.map(async (call) => {
      const result = await runTool(call.name, call.args);
      return { tool: call.name, input: call.args, result };
    }));
    for (const c of results) {
      if (!VALID_TOOLS.has(c.tool)) continue;
      const key = entityKey(c.tool, c.input);
      if (seen.has(key)) continue;
      seen.add(key);
      checks.push(c);
    }

    // Send the model's content back exactly as returned, then one functionResponse per call.
    if (parsed.content) contents.push(parsed.content);
    contents.push({
      role: "user",
      parts: parsed.calls.map((call, i) => ({
        functionResponse: { name: call.name, response: { result: results[i].result } },
      })),
    });
  }

  // Safety net: regex-extract entities from user text + all Phase A model text and
  // run the matching tool for anything not already checked.
  const extracted = extractEntities(`${text}\n${modelText}`);
  const pending = [];
  const addPending = (tool, input, key) => {
    if (seen.has(key)) return;
    seen.add(key);
    pending.push({ tool, input, key });
  };
  for (const url of extracted.urls) addPending("check_url", { url }, entityKey("check_url", { url }));
  for (const upi of extracted.upi_ids) addPending("check_upi_id", { upi_id: upi }, entityKey("check_upi_id", { upi_id: upi }));
  for (const number of extracted.phones) addPending("check_phone", { number }, entityKey("check_phone", { number }));
  const extra = await Promise.all(pending.map(async (p) => ({ tool: p.tool, input: p.input, result: await runTool(p.tool, p.input) })));
  checks.push(...extra);
  return checks;
}

// --- Phase B: fresh request, no tools, JSON verdict -------------------------------
function buildGenerationConfig() {
  const base = { temperature: 0.2 };
  if (JSON_MODE === "jsonSchema") return { ...base, responseMimeType: "application/json", responseJsonSchema: VERDICT_SCHEMA };
  if (JSON_MODE === "schema") return { ...base, responseMimeType: "application/json", responseSchema: VERDICT_SCHEMA };
  if (JSON_MODE === "mimeOnly") return { ...base, responseMimeType: "application/json" };
  return base;
}

async function runPhaseB({ apiKey, imagePart, text, lang, checks, trace, deadline }) {
  let instruction = buildPhaseBInstruction({ lang, checks, text });
  if (JSON_MODE === "promptOnly" || JSON_MODE === "mimeOnly") instruction += schemaTextForPrompt();
  const parts = [{ text: instruction }];
  if (imagePart) parts.push(imagePart);
  const userContent = { role: "user", parts };

  const ask = (contents) => callWithFallback(apiKey, {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents,
    generationConfig: buildGenerationConfig(),
  }, (a) => trace.push({ phase: "B", model: a.model, ok: a.ok, status: a.status, ms: a.elapsedMs, reason: a.reason }), deadline);

  let resp = await ask([userContent]);
  if (!resp.ok) return { ok: false, reason: "upstream", model: resp.model };
  let parsed = parseGemmaResponse(resp.json);
  let raw = parseJsonLoose(parsed.text);
  let model = resp.model;

  // Retry once if the reply was not parseable JSON or required fields are missing.
  if (!raw || !hasRequiredFields(raw)) {
    const retryContents = [userContent];
    if (parsed.content) retryContents.push(parsed.content);
    retryContents.push({ role: "user", parts: [{ text: "Your last reply was not valid JSON. Return only the JSON object." }] });
    const second = await ask(retryContents);
    if (second.ok) {
      model = second.model;
      parsed = parseGemmaResponse(second.json);
      raw = parseJsonLoose(parsed.text);
    }
  }
  if (!raw || !hasRequiredFields(raw) || typeof raw !== "object") return { ok: false, reason: "bad_json", model };
  return { ok: true, raw, model };
}

// --- public entry point -------------------------------------------------------------
export async function analyzeWithGemma({ apiKey, image, mimeType, text = "", lang = "en" }) {
  const started = Date.now();
  const imagePart = image ? { inlineData: { mimeType, data: image } } : null;
  const trace = [];

  // Phase A has a tight budget (tool choice is optional; the safety net fills in checks),
  // leaving most of the time budget to Phase B, which must return the JSON verdict.
  const checks = await runPhaseA({ apiKey, imagePart, text, trace, deadline: started + 18000 });
  const phaseB = await runPhaseB({ apiKey, imagePart, text, lang, checks, trace, deadline: started + 56000 });

  if (!phaseB.ok && phaseB.reason === "upstream") {
    return { ok: false, busy: true, error: BUSY_MESSAGE, trace, elapsedMs: Date.now() - started };
  }

  let verdict;
  let model = phaseB.model || trace.filter((t) => t.ok).pop()?.model || PRIMARY_MODEL;
  if (phaseB.ok) {
    verdict = normaliseVerdict(phaseB.raw);
    const flagText = verdict.red_flags.map((f) => `${f.flag} ${f.evidence}`).join("\n");
    const context = [text, verdict.summary, verdict.report_summary_en, flagText].join("\n");
    verdict = applyGuardrails(verdict, checks, context);
  } else {
    // Both JSON attempts failed: safe SUSPICIOUS verdict plus whatever checks we have.
    verdict = normaliseVerdict({ verdict: "SUSPICIOUS", risk_score: 55, scam_type: "other", summary: FALLBACK_SUMMARY });
    verdict.report_summary_en = FALLBACK_SUMMARY;
  }

  return { ok: true, model, verdict, checks, trace, elapsedMs: Date.now() - started };
}
